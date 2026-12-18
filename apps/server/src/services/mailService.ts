import type { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';
import type {
  AdminSmtpConfigView,
  AdminTestSmtpResponse,
  AdminUpdateAuthIntegrationsRequest,
  AuthConfigSource,
  MailDeliveryMode,
} from '@snapbuild/shared';
import { getAppSetting, setAppSetting } from '../db/repositories.js';
import { decryptSecrets, encryptSecrets, maskSecret } from '../security/keyVault.js';
import { AppError } from '../utils/httpError.js';

export const AUTH_SMTP_CONFIG_KEY = 'auth_smtp_config';

const DEFAULT_SMTP_PORT = 587;
const DEFAULT_FROM_NAME = 'SnapBuild';
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface StoredSmtpConfig {
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  encryptedSecrets: string;
  fromEmail: string;
  fromName: string;
}

interface ResolvedSmtpRuntime {
  enabled: boolean;
  effectiveMode: MailDeliveryMode;
  source: AuthConfigSource;
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  fromEmail: string;
  fromName: string;
}

export type SmtpConfigPatch = NonNullable<AdminUpdateAuthIntegrationsRequest['smtp']>;

function parseEnvBoolean(raw: string | undefined, fallback = false): boolean {
  if (!raw) {
    return fallback;
  }
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') {
    return true;
  }
  if (lower === 'false' || lower === '0' || lower === 'no') {
    return false;
  }
  return fallback;
}

function parsePortSafe(raw: unknown, fallback = DEFAULT_SMTP_PORT): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (Number.isInteger(num) && num >= 1 && num <= 65535) {
    return num;
  }
  return fallback;
}

function readStoredSmtpConfig(db: DatabaseSync): StoredSmtpConfig | null {
  const raw = getAppSetting<unknown>(db, AUTH_SMTP_CONFIG_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: Boolean(obj.enabled),
    host: typeof obj.host === 'string' ? obj.host.trim() : '',
    port: parsePortSafe(obj.port, DEFAULT_SMTP_PORT),
    secure: Boolean(obj.secure),
    username: typeof obj.username === 'string' ? obj.username.trim() : '',
    encryptedSecrets: typeof obj.encryptedSecrets === 'string' ? obj.encryptedSecrets : '',
    fromEmail: typeof obj.fromEmail === 'string' ? obj.fromEmail.trim() : '',
    fromName:
      typeof obj.fromName === 'string' && obj.fromName.trim()
        ? obj.fromName.trim()
        : DEFAULT_FROM_NAME,
  };
}

function readEnvSmtpConfig(): Omit<ResolvedSmtpRuntime, 'effectiveMode' | 'source'> | null {
  const host = process.env.SMTP_HOST?.trim() ?? '';
  if (!host) {
    return null;
  }
  const secure = parseEnvBoolean(process.env.SMTP_SECURE, false);
  const port = parsePortSafe(process.env.SMTP_PORT, secure ? 465 : DEFAULT_SMTP_PORT);
  const username = process.env.SMTP_USER?.trim() ?? '';
  const password = process.env.SMTP_PASS ?? '';
  const fromEmail = process.env.SMTP_FROM_EMAIL?.trim() || username;
  const fromName = process.env.SMTP_FROM_NAME?.trim() || DEFAULT_FROM_NAME;
  return {
    enabled: true,
    host,
    port,
    secure,
    username,
    password,
    fromEmail,
    fromName,
  };
}

function resolveSmtpRuntime(
  db: DatabaseSync,
  overrides?: SmtpConfigPatch,
): ResolvedSmtpRuntime {
  const stored = readStoredSmtpConfig(db);
  const envCfg = readEnvSmtpConfig();

  let base: Omit<ResolvedSmtpRuntime, 'effectiveMode'>;
  if (stored) {
    const secrets = decryptSecrets(stored.encryptedSecrets);
    base = {
      source: 'db',
      enabled: stored.enabled,
      host: stored.host,
      port: stored.port,
      secure: stored.secure,
      username: stored.username,
      password: secrets.password ?? '',
      fromEmail: stored.fromEmail,
      fromName: stored.fromName,
    };
  } else if (envCfg) {
    base = {
      source: 'env',
      ...envCfg,
    };
  } else {
    base = {
      source: 'none',
      enabled: false,
      host: '',
      port: DEFAULT_SMTP_PORT,
      secure: false,
      username: '',
      password: '',
      fromEmail: '',
      fromName: DEFAULT_FROM_NAME,
    };
  }

  if (overrides) {
    if (overrides.enabled !== undefined) {
      base.enabled = Boolean(overrides.enabled);
    }
    if (overrides.host !== undefined) {
      base.host = overrides.host.trim();
    }
    if (overrides.port !== undefined) {
      base.port = parsePortSafe(overrides.port, base.port);
    }
    if (overrides.secure !== undefined) {
      base.secure = Boolean(overrides.secure);
    }
    if (overrides.username !== undefined) {
      base.username = overrides.username.trim();
    }
    if (overrides.clearPassword) {
      base.password = '';
    } else if (typeof overrides.password === 'string' && overrides.password.length > 0) {
      base.password = overrides.password;
    }
    if (overrides.fromEmail !== undefined) {
      base.fromEmail = overrides.fromEmail.trim();
    }
    if (overrides.fromName !== undefined) {
      base.fromName = overrides.fromName.trim() || DEFAULT_FROM_NAME;
    }
  }

  const effectiveMode: MailDeliveryMode =
    base.enabled && base.host.length > 0 ? 'smtp' : 'local_preview';

  return {
    ...base,
    effectiveMode,
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildFromHeader(cfg: ResolvedSmtpRuntime): string {
  const email = cfg.fromEmail.trim() || cfg.username.trim() || 'noreply@snapbuild.local';
  const name = cfg.fromName.trim().replace(/[\r\n"]/g, '');
  return name ? `"${name}" <${email}>` : email;
}

function createSmtpTransporter(cfg: ResolvedSmtpRuntime) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.username
      ? {
          user: cfg.username,
          pass: cfg.password,
        }
      : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
}

function validateSmtpHost(rawHost: string): string {
  const host = rawHost.trim();
  if (!host) {
    return '';
  }
  if (host.length > 255) {
    throw new AppError(400, 'INVALID_SMTP_CONFIG', 'SMTP 主机地址不能超过 255 字符');
  }
  if (/[\s\u0000-\u001f]/.test(host) || host.includes('://') || host.includes('/') || host.includes('@')) {
    throw new AppError(400, 'INVALID_SMTP_CONFIG', 'SMTP 主机地址仅允许填写纯域名或 IP，请勿包含协议前缀或路径');
  }
  const lower = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower.startsWith('169.254.') ||
    lower.startsWith('fe80:') ||
    lower === 'fd00:ec2::254' ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata.goog'
  ) {
    throw new AppError(400, 'INVALID_SMTP_CONFIG', '禁止将云元数据保留地址配置为 SMTP 主机');
  }
  return host;
}

function sanitizeMailError(err: unknown, secretPassword?: string): string {
  let msg = err instanceof Error ? err.message : String(err);
  if (secretPassword && secretPassword.length >= 3) {
    msg = msg.split(secretPassword).join('***');
  }
  return msg.replace(/[\r\n]+/g, ' ').slice(0, 260);
}

export function getEffectiveMailMode(db: DatabaseSync): MailDeliveryMode {
  return resolveSmtpRuntime(db).effectiveMode;
}

export function getAdminSmtpConfigView(db: DatabaseSync): AdminSmtpConfigView {
  const runtime = resolveSmtpRuntime(db);
  return {
    enabled: runtime.enabled,
    effectiveMode: runtime.effectiveMode,
    source: runtime.source,
    host: runtime.host,
    port: runtime.port,
    secure: runtime.secure,
    username: runtime.username,
    fromEmail: runtime.fromEmail,
    fromName: runtime.fromName,
    hasPassword: Boolean(runtime.password),
    maskedPassword: runtime.password ? maskSecret(runtime.password) : '',
  };
}

export function updateAdminSmtpConfig(
  db: DatabaseSync,
  patch: SmtpConfigPatch,
): AdminSmtpConfigView {
  const current = resolveSmtpRuntime(db);

  const nextHost =
    patch.host !== undefined ? validateSmtpHost(patch.host) : validateSmtpHost(current.host);

  let nextPort = current.port;
  if (patch.port !== undefined) {
    if (!Number.isInteger(patch.port) || patch.port < 1 || patch.port > 65535) {
      throw new AppError(400, 'INVALID_SMTP_CONFIG', 'SMTP 端口必须为 1~65535 之间的整数');
    }
    nextPort = patch.port;
  }

  const nextFromEmail =
    patch.fromEmail !== undefined ? patch.fromEmail.trim() : current.fromEmail;
  if (nextFromEmail && !SIMPLE_EMAIL_RE.test(nextFromEmail)) {
    throw new AppError(400, 'INVALID_SMTP_CONFIG', '发件人邮箱格式不正确');
  }

  const nextFromName =
    patch.fromName !== undefined
      ? patch.fromName.trim().slice(0, 100) || DEFAULT_FROM_NAME
      : current.fromName;

  const nextUsername =
    patch.username !== undefined ? patch.username.trim().slice(0, 200) : current.username;

  let nextPassword = current.password;
  if (patch.clearPassword) {
    nextPassword = '';
  } else if (typeof patch.password === 'string' && patch.password.length > 0) {
    nextPassword = patch.password;
  }

  const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
  const nextSecure = patch.secure !== undefined ? Boolean(patch.secure) : current.secure;

  const toStore: StoredSmtpConfig = {
    enabled: nextEnabled,
    host: nextHost,
    port: nextPort,
    secure: nextSecure,
    username: nextUsername,
    encryptedSecrets: nextPassword ? encryptSecrets({ password: nextPassword }) : '',
    fromEmail: nextFromEmail,
    fromName: nextFromName,
  };

  setAppSetting(db, AUTH_SMTP_CONFIG_KEY, toStore);
  return getAdminSmtpConfigView(db);
}

export async function sendVerificationCodeEmail(
  db: DatabaseSync,
  params: {
    toEmail: string;
    code: string;
    displayName?: string;
    expiresMinutes?: number;
  },
): Promise<{ mode: MailDeliveryMode }> {
  const cfg = resolveSmtpRuntime(db);
  const expiresMinutes = params.expiresMinutes ?? 10;

  if (cfg.effectiveMode === 'local_preview') {
    console.log(
      `[mail][local_preview] 邮箱验证码 -> ${params.toEmail}: ${params.code}（${expiresMinutes} 分钟内有效）`,
    );
    return { mode: 'local_preview' };
  }

  const safeName = escapeHtml(params.displayName?.trim() || '您好');
  const safeCode = escapeHtml(params.code);
  const transporter = createSmtpTransporter(cfg);

  try {
    await transporter.sendMail({
      from: buildFromHeader(cfg),
      to: params.toEmail,
      subject: `【SnapBuild】邮箱验证码：${params.code}`,
      text: `${params.displayName?.trim() || '您好'}：\n\n您正在验证 SnapBuild 账号邮箱，验证码为：${params.code}，${expiresMinutes} 分钟内有效。如非本人操作请忽略本邮件。`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
  <h2 style="margin:0 0 12px;color:#111827;font-size:18px;">SnapBuild 邮箱验证</h2>
  <p style="margin:0 0 16px;color:#374151;font-size:14px;">${safeName}，您的邮箱验证码如下（${expiresMinutes} 分钟内有效）：</p>
  <div style="font-size:28px;font-weight:700;letter-spacing:6px;color:#2563eb;background:#eff6ff;padding:14px 20px;border-radius:8px;text-align:center;">${safeCode}</div>
  <p style="margin:16px 0 0;color:#6b7280;font-size:12px;">如非本人操作，请直接忽略此邮件。</p>
</div>`,
    });
    return { mode: 'smtp' };
  } catch (err) {
    throw new AppError(
      502,
      'MAIL_SEND_FAILED',
      `验证邮件发送失败，请检查 SMTP 配置：${sanitizeMailError(err, cfg.password)}`,
    );
  } finally {
    transporter.close();
  }
}

export async function sendPasswordResetEmail(
  db: DatabaseSync,
  params: {
    toEmail: string;
    code: string;
    displayName?: string;
    expiresMinutes?: number;
  },
): Promise<{ mode: MailDeliveryMode }> {
  const cfg = resolveSmtpRuntime(db);
  const expiresMinutes = params.expiresMinutes ?? 10;

  if (cfg.effectiveMode === 'local_preview') {
    console.log(
      `[mail][local_preview] 密码重置验证码 -> ${params.toEmail}: ${params.code}（${expiresMinutes} 分钟内有效）`,
    );
    return { mode: 'local_preview' };
  }

  const safeName = escapeHtml(params.displayName?.trim() || '您好');
  const safeCode = escapeHtml(params.code);
  const transporter = createSmtpTransporter(cfg);

  try {
    await transporter.sendMail({
      from: buildFromHeader(cfg),
      to: params.toEmail,
      subject: `【SnapBuild】密码重置验证码：${params.code}`,
      text: `${params.displayName?.trim() || '您好'}：\n\n您正在申请重置 SnapBuild 登录密码，验证码为：${params.code}，${expiresMinutes} 分钟内有效。重置后所有已登录设备将自动下线。如非本人操作请忽略本邮件。`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
  <h2 style="margin:0 0 12px;color:#111827;font-size:18px;">SnapBuild 密码重置</h2>
  <p style="margin:0 0 16px;color:#374151;font-size:14px;">${safeName}，您正在重置账号登录密码，验证码如下（${expiresMinutes} 分钟内有效）：</p>
  <div style="font-size:28px;font-weight:700;letter-spacing:6px;color:#dc2626;background:#fef2f2;padding:14px 20px;border-radius:8px;text-align:center;">${safeCode}</div>
  <p style="margin:16px 0 0;color:#6b7280;font-size:12px;">重置密码后将自动注销全部已登录设备。如非本人操作，请忽略此邮件并保护好您的账号。</p>
</div>`,
    });
    return { mode: 'smtp' };
  } catch (err) {
    throw new AppError(
      502,
      'MAIL_SEND_FAILED',
      `重置密码邮件发送失败，请检查 SMTP 配置：${sanitizeMailError(err, cfg.password)}`,
    );
  } finally {
    transporter.close();
  }
}

export async function sendTestSmtpEmail(
  db: DatabaseSync,
  params: {
    toEmail: string;
    overrides?: SmtpConfigPatch;
  },
): Promise<AdminTestSmtpResponse> {
  const toEmail = params.toEmail.trim();
  if (!SIMPLE_EMAIL_RE.test(toEmail)) {
    throw new AppError(400, 'INVALID_EMAIL', '收件测试邮箱格式不正确');
  }

  const startedAt = Date.now();
  const cfg = resolveSmtpRuntime(db, params.overrides);

  if (cfg.effectiveMode === 'local_preview') {
    console.log(`[mail][local_preview] 管理员 SMTP 测试邮件（模拟）-> ${toEmail}`);
    return {
      ok: true,
      mode: 'local_preview',
      message: '当前未启用 SMTP 或未填写主机地址，已处于本地演示模式（local_preview）',
      latencyMs: Date.now() - startedAt,
    };
  }

  validateSmtpHost(cfg.host);
  const transporter = createSmtpTransporter(cfg);
  try {
    await transporter.verify();
    await transporter.sendMail({
      from: buildFromHeader(cfg),
      to: toEmail,
      subject: '【SnapBuild】SMTP 邮件连通性测试',
      text: `这是一封来自 SnapBuild 管理后台的 SMTP 测试邮件，发送时间：${new Date().toISOString()}。`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
  <h2 style="margin:0 0 12px;color:#111827;font-size:18px;">SnapBuild SMTP 连通性测试成功</h2>
  <p style="margin:0;color:#374151;font-size:14px;">您的 SMTP 邮件通道工作正常，C 端注册验证与找回密码邮件将通过此配置发信。</p>
</div>`,
    });
    return {
      ok: true,
      mode: 'smtp',
      message: `测试邮件已成功发送至 ${toEmail}`,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      mode: 'smtp',
      message: `SMTP 连通测试失败：${sanitizeMailError(err, cfg.password)}`,
      latencyMs: Date.now() - startedAt,
    };
  } finally {
    transporter.close();
  }
}
