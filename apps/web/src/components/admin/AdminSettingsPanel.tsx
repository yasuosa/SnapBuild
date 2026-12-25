import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Gauge,
  Globe,
  HelpCircle,
  Info,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type {
  AdminAuthIntegrationsResponse,
  AdminBackupItem,
  AdminOAuthProviderConfigView,
  AdminSmtpConfigView,
  AdminTestSmtpResponse,
  AdminUpdateAuthIntegrationsRequest,
  AuthConfigSource,
  OAuthProviderId,
  SiteOpsConfig,
} from '@snapbuild/shared';
import { api, ApiClientError } from '../../lib/api';
import { formatBytes } from '../../lib/attachmentFiles';
import { cn } from '../../lib/cn';
import { toast } from '../../stores/useToastStore';
import { formatDateTime, formatDurationMs, formatNumberCompact } from './adminFormat';

interface AdminSettingsPanelProps {
  onUnauthorized: () => void;
}

const DEFAULT_CONFIG: SiteOpsConfig = {
  announcement: {
    enabled: false,
    text: '',
    type: 'info',
  },
  allowPublicShares: true,
  allowStdioMcp: true,
  maxAgentSteps: 20,
  maxAutoContinuations: 1,
  maxTotalAgentSteps: 40,
  maxAgentDurationSec: 540,
  generateRateLimitPerMin: 0,
  requireLogin: true,
  allowUserRegistration: true,
  requireEmailVerification: true,
  defaultDailyRunLimit: 0,
  defaultDailyTokenLimit: 0,
  allowUserByok: true,
  allowGuestTrialRuns: 0,
  autoBackupEnabled: false,
  autoBackupIntervalHours: 24,
  autoBackupRetentionCount: 7,
  questionTimeoutSec: 300,
  questionTimeoutAction: 'auto_proceed',
  allowUserCustomSkills: true,
  allowUserCustomMcp: true,
  allowUserSkillScripts: false,
  enableSandboxCjkFonts: true,
  enableRenderCritic: true,
  enableRenderCriticVision: true,
  enableFullstackRuntime: true,
  enableNewPortal: true,
  enableChristmasEffects: true,
};

const AUTO_CONTINUATION_OPTIONS = [0, 1, 2, 3] as const;

const QUESTION_TIMEOUT_PRESETS: Array<{ label: string; value: number }> = [
  { label: '1分', value: 60 },
  { label: '3分', value: 180 },
  { label: '5分', value: 300 },
  { label: '10分', value: 600 },
];

const AGENT_DURATION_PRESETS: Array<{ label: string; value: number }> = [
  { label: '4分', value: 240 },
  { label: '7分', value: 420 },
  { label: '9分', value: 540 },
  { label: '12分', value: 720 },
  { label: '15分', value: 900 },
];

const DAILY_RUN_LIMIT_PRESETS: Array<{ label: string; value: number }> = [
  { label: '不限', value: 0 },
  { label: '10 次', value: 10 },
  { label: '30 次', value: 30 },
  { label: '100 次', value: 100 },
];

const DAILY_TOKEN_LIMIT_PRESETS: Array<{ label: string; value: number }> = [
  { label: '不限', value: 0 },
  { label: '200k', value: 200_000 },
  { label: '1M', value: 1_000_000 },
  { label: '5M', value: 5_000_000 },
];

const GUEST_TRIAL_OPTIONS = [0, 1, 2, 3, 4, 5] as const;

const BACKUP_INTERVAL_PRESETS: Array<{ label: string; value: number }> = [
  { label: '6h', value: 6 },
  { label: '12h', value: 12 },
  { label: '24h', value: 24 },
  { label: '72h', value: 72 },
  { label: '7 天', value: 168 },
];

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function formatBackupIntervalLabel(hours: number): string {
  const clamped = clampInt(hours, 1, 168, 24);
  if (clamped === 24) return '每 24 小时（每日一次）';
  if (clamped === 168) return '每 168 小时（每周一次）';
  if (clamped % 24 === 0) return `每 ${clamped} 小时（每 ${clamped / 24} 天）`;
  return `每 ${clamped} 小时`;
}

interface SmtpDraft {
  enabled: boolean;
  host: string;
  port: string;
  secure: boolean;
  username: string;
  password: string;
  clearPassword: boolean;
  fromEmail: string;
  fromName: string;
}

interface OAuthProviderDraft {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  clearClientSecret: boolean;
}

interface OAuthSectionDraft {
  publicBaseUrl: string;
  github: OAuthProviderDraft;
  google: OAuthProviderDraft;
}

const DEFAULT_SMTP_VIEW: AdminSmtpConfigView = {
  enabled: false,
  effectiveMode: 'local_preview',
  source: 'none',
  host: '',
  port: 465,
  secure: true,
  username: '',
  fromEmail: '',
  fromName: 'SnapBuild',
  hasPassword: false,
  maskedPassword: '',
};

const DEFAULT_OAUTH_VIEW: Record<OAuthProviderId, AdminOAuthProviderConfigView> = {
  github: {
    provider: 'github',
    enabled: false,
    effectiveEnabled: false,
    source: 'none',
    clientId: '',
    hasClientSecret: false,
    maskedClientSecret: '',
    callbackPath: '/api/auth/oauth/github/callback',
  },
  google: {
    provider: 'google',
    enabled: false,
    effectiveEnabled: false,
    source: 'none',
    clientId: '',
    hasClientSecret: false,
    maskedClientSecret: '',
    callbackPath: '/api/auth/oauth/google/callback',
  },
};

function isAdminUnauthorized(err: unknown): boolean {
  return (
    err instanceof ApiClientError &&
    (err.status === 401 || err.code === 'ADMIN_UNAUTHORIZED')
  );
}

function normalizeSiteConfig(raw: Partial<SiteOpsConfig> | undefined): SiteOpsConfig {
  const merged: SiteOpsConfig = {
    ...DEFAULT_CONFIG,
    ...raw,
    announcement: {
      ...DEFAULT_CONFIG.announcement,
      ...(raw?.announcement ?? {}),
    },
  };
  const maxAgentSteps = clampInt(merged.maxAgentSteps, 4, 35, DEFAULT_CONFIG.maxAgentSteps);
  return {
    ...merged,
    maxAgentSteps,
    maxAutoContinuations: clampInt(
      merged.maxAutoContinuations,
      0,
      3,
      DEFAULT_CONFIG.maxAutoContinuations,
    ),
    maxTotalAgentSteps: clampInt(
      merged.maxTotalAgentSteps,
      maxAgentSteps,
      60,
      Math.max(maxAgentSteps, DEFAULT_CONFIG.maxTotalAgentSteps),
    ),
    maxAgentDurationSec: clampInt(
      merged.maxAgentDurationSec,
      120,
      900,
      DEFAULT_CONFIG.maxAgentDurationSec,
    ),
    generateRateLimitPerMin: clampInt(
      merged.generateRateLimitPerMin,
      0,
      120,
      DEFAULT_CONFIG.generateRateLimitPerMin,
    ),
    defaultDailyRunLimit: clampInt(
      merged.defaultDailyRunLimit,
      0,
      10_000,
      DEFAULT_CONFIG.defaultDailyRunLimit,
    ),
    defaultDailyTokenLimit: clampInt(
      merged.defaultDailyTokenLimit,
      0,
      100_000_000,
      DEFAULT_CONFIG.defaultDailyTokenLimit,
    ),
    allowUserByok: Boolean(merged.allowUserByok),
    allowGuestTrialRuns: clampInt(
      merged.allowGuestTrialRuns,
      0,
      5,
      DEFAULT_CONFIG.allowGuestTrialRuns,
    ),
    autoBackupEnabled: Boolean(merged.autoBackupEnabled),
    autoBackupIntervalHours: clampInt(
      merged.autoBackupIntervalHours,
      1,
      168,
      DEFAULT_CONFIG.autoBackupIntervalHours,
    ),
    autoBackupRetentionCount: clampInt(
      merged.autoBackupRetentionCount,
      1,
      30,
      DEFAULT_CONFIG.autoBackupRetentionCount,
    ),
    questionTimeoutSec: clampInt(
      merged.questionTimeoutSec,
      60,
      600,
      DEFAULT_CONFIG.questionTimeoutSec,
    ),
    questionTimeoutAction:
      merged.questionTimeoutAction === 'pause_wait' ? 'pause_wait' : 'auto_proceed',
    allowUserCustomSkills: Boolean(merged.allowUserCustomSkills),
    allowUserCustomMcp: Boolean(merged.allowUserCustomMcp),
    allowUserSkillScripts: Boolean(merged.allowUserSkillScripts),
    enableSandboxCjkFonts:
      merged.enableSandboxCjkFonts === undefined ? true : Boolean(merged.enableSandboxCjkFonts),
    enableRenderCritic:
      merged.enableRenderCritic === undefined ? true : Boolean(merged.enableRenderCritic),
    enableRenderCriticVision:
      merged.enableRenderCriticVision === undefined
        ? true
        : Boolean(merged.enableRenderCriticVision),
    enableFullstackRuntime:
      merged.enableFullstackRuntime === undefined
        ? true
        : Boolean(merged.enableFullstackRuntime),
    enableNewPortal:
      merged.enableNewPortal === undefined ? true : Boolean(merged.enableNewPortal),
    enableChristmasEffects:
      merged.enableChristmasEffects === undefined
        ? true
        : Boolean(merged.enableChristmasEffects),
  };
}

function configsEqual(a: SiteOpsConfig, b: SiteOpsConfig): boolean {
  return (
    a.announcement.enabled === b.announcement.enabled &&
    a.announcement.text === b.announcement.text &&
    a.announcement.type === b.announcement.type &&
    a.allowPublicShares === b.allowPublicShares &&
    a.allowStdioMcp === b.allowStdioMcp &&
    a.maxAgentSteps === b.maxAgentSteps &&
    a.maxAutoContinuations === b.maxAutoContinuations &&
    a.maxTotalAgentSteps === b.maxTotalAgentSteps &&
    a.maxAgentDurationSec === b.maxAgentDurationSec &&
    a.generateRateLimitPerMin === b.generateRateLimitPerMin &&
    a.requireLogin === b.requireLogin &&
    a.allowUserRegistration === b.allowUserRegistration &&
    a.requireEmailVerification === b.requireEmailVerification &&
    a.defaultDailyRunLimit === b.defaultDailyRunLimit &&
    a.defaultDailyTokenLimit === b.defaultDailyTokenLimit &&
    a.allowUserByok === b.allowUserByok &&
    a.allowGuestTrialRuns === b.allowGuestTrialRuns &&
    a.autoBackupEnabled === b.autoBackupEnabled &&
    a.autoBackupIntervalHours === b.autoBackupIntervalHours &&
    a.autoBackupRetentionCount === b.autoBackupRetentionCount &&
    a.questionTimeoutSec === b.questionTimeoutSec &&
    a.questionTimeoutAction === b.questionTimeoutAction &&
    a.allowUserCustomSkills === b.allowUserCustomSkills &&
    a.allowUserCustomMcp === b.allowUserCustomMcp &&
    a.allowUserSkillScripts === b.allowUserSkillScripts &&
    a.enableSandboxCjkFonts === b.enableSandboxCjkFonts &&
    a.enableRenderCritic === b.enableRenderCritic &&
    a.enableRenderCriticVision === b.enableRenderCriticVision &&
    a.enableFullstackRuntime === b.enableFullstackRuntime &&
    a.enableNewPortal === b.enableNewPortal &&
    a.enableChristmasEffects === b.enableChristmasEffects
  );
}

function smtpViewToDraft(view: AdminSmtpConfigView): SmtpDraft {
  return {
    enabled: view.enabled,
    host: view.host ?? '',
    port: String(view.port || 465),
    secure: view.secure,
    username: view.username ?? '',
    password: '',
    clearPassword: false,
    fromEmail: view.fromEmail ?? '',
    fromName: view.fromName ?? '',
  };
}

function oauthViewsToDraft(res: AdminAuthIntegrationsResponse): OAuthSectionDraft {
  return {
    publicBaseUrl: res.publicBaseUrl ?? '',
    github: {
      enabled: res.oauth.github.enabled,
      clientId: res.oauth.github.clientId ?? '',
      clientSecret: '',
      clearClientSecret: false,
    },
    google: {
      enabled: res.oauth.google.enabled,
      clientId: res.oauth.google.clientId ?? '',
      clientSecret: '',
      clearClientSecret: false,
    },
  };
}

function isSmtpDirty(saved: AdminSmtpConfigView, draft: SmtpDraft): boolean {
  return (
    saved.enabled !== draft.enabled ||
    (saved.host ?? '') !== draft.host.trim() ||
    String(saved.port || 465) !== draft.port.trim() ||
    saved.secure !== draft.secure ||
    (saved.username ?? '') !== draft.username.trim() ||
    (saved.fromEmail ?? '') !== draft.fromEmail.trim() ||
    (saved.fromName ?? '') !== draft.fromName.trim() ||
    draft.password.length > 0 ||
    draft.clearPassword
  );
}

function isOAuthProviderDirty(
  saved: AdminOAuthProviderConfigView,
  draft: OAuthProviderDraft,
): boolean {
  return (
    saved.enabled !== draft.enabled ||
    (saved.clientId ?? '') !== draft.clientId.trim() ||
    draft.clientSecret.length > 0 ||
    draft.clearClientSecret
  );
}

function isOAuthSectionDirty(
  saved: AdminAuthIntegrationsResponse,
  draft: OAuthSectionDraft,
): boolean {
  return (
    (saved.publicBaseUrl ?? '') !== draft.publicBaseUrl.trim() ||
    isOAuthProviderDirty(saved.oauth.github, draft.github) ||
    isOAuthProviderDirty(saved.oauth.google, draft.google)
  );
}

function parseSmtpPort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return 465;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

function buildSmtpPayload(
  draft: SmtpDraft,
  port: number,
): NonNullable<AdminUpdateAuthIntegrationsRequest['smtp']> {
  const payload: NonNullable<AdminUpdateAuthIntegrationsRequest['smtp']> = {
    enabled: draft.enabled,
    host: draft.host.trim(),
    port,
    secure: draft.secure,
    username: draft.username.trim(),
    fromEmail: draft.fromEmail.trim(),
    fromName: draft.fromName.trim(),
  };
  if (draft.clearPassword) {
    payload.clearPassword = true;
  } else if (draft.password.length > 0) {
    payload.password = draft.password;
  }
  return payload;
}

function buildOAuthProviderPayload(
  draft: OAuthProviderDraft,
): NonNullable<NonNullable<AdminUpdateAuthIntegrationsRequest['oauth']>['github']> {
  const payload: NonNullable<NonNullable<AdminUpdateAuthIntegrationsRequest['oauth']>['github']> = {
    enabled: draft.enabled,
    clientId: draft.clientId.trim(),
  };
  if (draft.clearClientSecret) {
    payload.clearClientSecret = true;
  } else if (draft.clientSecret.length > 0) {
    payload.clientSecret = draft.clientSecret;
  }
  return payload;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 降级到 execCommand 兼容非 HTTPS 本机地址
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.remove();
  return ok;
}

function SwitchToggle({
  checked,
  onToggle,
  disabled,
  ariaLabel,
}: {
  checked: boolean;
  onToggle: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'relative h-5.5 w-10 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed',
        checked ? 'bg-[var(--action-primary-bg)]' : 'bg-[var(--border-strong)]',
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 left-0.5 h-4.5 w-4.5 rounded-full transition-transform',
          checked ? 'translate-x-4.5 bg-[var(--action-primary-fg)]' : 'bg-white',
        )}
      />
    </button>
  );
}

function SourceBadge({ source }: { source: AuthConfigSource }) {
  const map: Record<AuthConfigSource, { label: string; cls: string }> = {
    db: {
      label: '后台配置',
      cls: 'border-[var(--accent-focus)]/30 bg-[var(--accent-soft)] text-[var(--accent-focus)]',
    },
    env: {
      label: '环境变量',
      cls: 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
    },
    none: {
      label: '未配置',
      cls: 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
    },
  };
  const cfg = map[source];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
        cfg.cls,
      )}
    >
      {cfg.label}
    </span>
  );
}

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.94-2.86l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.96H1.27v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.33A7.2 7.2 0 0 1 4.9 12c0-.81.14-1.6.38-2.33v-3.1H1.27A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.43l4.01-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.45-3.45C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.57l4.01 3.1c.95-2.85 3.6-4.92 6.72-4.92Z"
      />
    </svg>
  );
}

export function AdminSettingsPanel({ onUnauthorized }: AdminSettingsPanelProps) {
  // 卡片 1：运行时运维策略
  const [savedConfig, setSavedConfig] = useState<SiteOpsConfig>(DEFAULT_CONFIG);
  const [draft, setDraft] = useState<SiteOpsConfig>(DEFAULT_CONFIG);
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // 卡片 2 & 3：认证集成（SMTP + OAuth）
  const [savedIntegrations, setSavedIntegrations] =
    useState<AdminAuthIntegrationsResponse | null>(null);
  const [loadingIntegrations, setLoadingIntegrations] = useState(true);
  const [integrationsError, setIntegrationsError] = useState<string | null>(null);

  const [smtpDraft, setSmtpDraft] = useState<SmtpDraft>(() => smtpViewToDraft(DEFAULT_SMTP_VIEW));
  const [showSmtpPassword, setShowSmtpPassword] = useState(false);
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testToEmail, setTestToEmail] = useState('');
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [smtpTestResult, setSmtpTestResult] = useState<{
    ok: boolean;
    mode?: AdminTestSmtpResponse['mode'];
    latencyMs?: number;
    message: string;
  } | null>(null);

  const [oauthDraft, setOAuthDraft] = useState<OAuthSectionDraft>({
    publicBaseUrl: '',
    github: { enabled: false, clientId: '', clientSecret: '', clearClientSecret: false },
    google: { enabled: false, clientId: '', clientSecret: '', clearClientSecret: false },
  });
  const [showSecretMap, setShowSecretMap] = useState<Record<OAuthProviderId, boolean>>({
    github: false,
    google: false,
  });
  const [savingOAuth, setSavingOAuth] = useState(false);
  const [copiedProvider, setCopiedProvider] = useState<OAuthProviderId | null>(null);

  // 卡片 4：SQLite 热备份
  const [backups, setBackups] = useState<AdminBackupItem[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(true);
  const [creatingBackup, setCreatingBackup] = useState(false);

  const loadSettingsAndBackups = useCallback(async () => {
    setLoadingSettings(true);
    setLoadingBackups(true);
    try {
      const [settingsRes, backupsRes] = await Promise.all([
        api.getAdminSettings(),
        api.listAdminBackups(),
      ]);
      const normalized = normalizeSiteConfig(settingsRes.config);
      setSavedConfig(normalized);
      setDraft(normalized);
      setBackups(backupsRes.backups);
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('加载站点配置与备份列表失败', err instanceof Error ? err.message : undefined);
    } finally {
      setLoadingSettings(false);
      setLoadingBackups(false);
    }
  }, [onUnauthorized]);

  const loadAuthIntegrations = useCallback(async () => {
    setLoadingIntegrations(true);
    setIntegrationsError(null);
    try {
      const res = await api.getAdminAuthIntegrations();
      setSavedIntegrations(res);
      setSmtpDraft(smtpViewToDraft(res.smtp));
      setOAuthDraft(oauthViewsToDraft(res));
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : '加载认证集成配置失败';
      setIntegrationsError(message);
      toast.error('加载 SMTP 与 OAuth 集成配置失败', message);
    } finally {
      setLoadingIntegrations(false);
    }
  }, [onUnauthorized]);

  const loadAll = useCallback(async () => {
    await Promise.all([loadSettingsAndBackups(), loadAuthIntegrations()]);
  }, [loadSettingsAndBackups, loadAuthIntegrations]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const isSiteDirty = !configsEqual(savedConfig, draft);

  const currentSmtpView = savedIntegrations?.smtp ?? DEFAULT_SMTP_VIEW;
  const currentOAuthViews = savedIntegrations?.oauth ?? DEFAULT_OAUTH_VIEW;

  const smtpDirty = useMemo(
    () => (savedIntegrations ? isSmtpDirty(savedIntegrations.smtp, smtpDraft) : false),
    [savedIntegrations, smtpDraft],
  );

  const oauthDirty = useMemo(
    () => (savedIntegrations ? isOAuthSectionDirty(savedIntegrations, oauthDraft) : false),
    [savedIntegrations, oauthDraft],
  );

  const effectiveBaseUrl = useMemo(() => {
    const raw =
      oauthDraft.publicBaseUrl.trim() ||
      savedIntegrations?.publicBaseUrl?.trim() ||
      (typeof window !== 'undefined' ? window.location.origin : '');
    return raw.replace(/\/+$/, '');
  }, [oauthDraft.publicBaseUrl, savedIntegrations?.publicBaseUrl]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSettings) return;

    const rawMaxAgentSteps = Math.round(Number(draft.maxAgentSteps));
    if (!Number.isFinite(rawMaxAgentSteps) || rawMaxAgentSteps < 4 || rawMaxAgentSteps > 35) {
      toast.error('单阶段最大步数无效', 'Agent 单阶段最大工具步数有效范围为 4 ~ 35 步');
      return;
    }
    const rawMaxAutoContinuations = Math.round(Number(draft.maxAutoContinuations));
    if (
      !Number.isFinite(rawMaxAutoContinuations) ||
      rawMaxAutoContinuations < 0 ||
      rawMaxAutoContinuations > 3
    ) {
      toast.error('自动续跑次数无效', '自动续跑最大次数有效范围为 0 ~ 3 次');
      return;
    }
    const rawMaxTotalSteps = Math.round(Number(draft.maxTotalAgentSteps));
    if (
      !Number.isFinite(rawMaxTotalSteps) ||
      rawMaxTotalSteps < rawMaxAgentSteps ||
      rawMaxTotalSteps > 60
    ) {
      toast.error(
        '总步数硬帽无效',
        `单次任务总步数硬帽需在 ${rawMaxAgentSteps} ~ 60 步之间（不可小于单阶段步数）`,
      );
      return;
    }
    const rawMaxDurationSec = Math.round(Number(draft.maxAgentDurationSec));
    if (
      !Number.isFinite(rawMaxDurationSec) ||
      rawMaxDurationSec < 120 ||
      rawMaxDurationSec > 900
    ) {
      toast.error('单次任务耗时硬帽无效', '单次任务总耗时硬帽有效范围为 120 ~ 900 秒');
      return;
    }
    const rawQuestionTimeoutSec = Math.round(Number(draft.questionTimeoutSec));
    if (
      !Number.isFinite(rawQuestionTimeoutSec) ||
      rawQuestionTimeoutSec < 60 ||
      rawQuestionTimeoutSec > 600
    ) {
      toast.error('反问等待超时无效', 'Agent 反问等待超时有效范围为 60 ~ 600 秒');
      return;
    }

    const clampedMaxAgentSteps = clampInt(rawMaxAgentSteps, 4, 35, DEFAULT_CONFIG.maxAgentSteps);
    const payload: SiteOpsConfig = {
      ...draft,
      announcement: {
        ...draft.announcement,
        text: draft.announcement.text.trim(),
      },
      maxAgentSteps: clampedMaxAgentSteps,
      maxAutoContinuations: clampInt(
        rawMaxAutoContinuations,
        0,
        3,
        DEFAULT_CONFIG.maxAutoContinuations,
      ),
      maxTotalAgentSteps: clampInt(
        rawMaxTotalSteps,
        clampedMaxAgentSteps,
        60,
        Math.max(clampedMaxAgentSteps, DEFAULT_CONFIG.maxTotalAgentSteps),
      ),
      maxAgentDurationSec: clampInt(
        rawMaxDurationSec,
        120,
        900,
        DEFAULT_CONFIG.maxAgentDurationSec,
      ),
      generateRateLimitPerMin: clampInt(
        draft.generateRateLimitPerMin,
        0,
        120,
        DEFAULT_CONFIG.generateRateLimitPerMin,
      ),
      defaultDailyRunLimit: clampInt(
        draft.defaultDailyRunLimit,
        0,
        10_000,
        DEFAULT_CONFIG.defaultDailyRunLimit,
      ),
      defaultDailyTokenLimit: clampInt(
        draft.defaultDailyTokenLimit,
        0,
        100_000_000,
        DEFAULT_CONFIG.defaultDailyTokenLimit,
      ),
      allowUserByok: Boolean(draft.allowUserByok),
      allowGuestTrialRuns: clampInt(
        draft.allowGuestTrialRuns,
        0,
        5,
        DEFAULT_CONFIG.allowGuestTrialRuns,
      ),
      autoBackupEnabled: Boolean(draft.autoBackupEnabled),
      autoBackupIntervalHours: clampInt(
        draft.autoBackupIntervalHours,
        1,
        168,
        DEFAULT_CONFIG.autoBackupIntervalHours,
      ),
      autoBackupRetentionCount: clampInt(
        draft.autoBackupRetentionCount,
        1,
        30,
        DEFAULT_CONFIG.autoBackupRetentionCount,
      ),
      questionTimeoutSec: clampInt(
        rawQuestionTimeoutSec,
        60,
        600,
        DEFAULT_CONFIG.questionTimeoutSec,
      ),
      questionTimeoutAction:
        draft.questionTimeoutAction === 'pause_wait' ? 'pause_wait' : 'auto_proceed',
      allowUserCustomSkills: Boolean(draft.allowUserCustomSkills),
      allowUserCustomMcp: Boolean(draft.allowUserCustomMcp),
      allowUserSkillScripts: Boolean(draft.allowUserSkillScripts),
      enableSandboxCjkFonts: Boolean(draft.enableSandboxCjkFonts),
      enableRenderCritic: Boolean(draft.enableRenderCritic),
      enableRenderCriticVision: Boolean(draft.enableRenderCriticVision),
      enableFullstackRuntime: Boolean(draft.enableFullstackRuntime),
      enableNewPortal: Boolean(draft.enableNewPortal),
      enableChristmasEffects: Boolean(draft.enableChristmasEffects),
    };

    setSavingSettings(true);
    try {
      const res = await api.updateAdminSettings(payload);
      const normalized = normalizeSiteConfig(res.config);
      setSavedConfig(normalized);
      setDraft(normalized);
      toast.success('站点配置已保存并立即热生效');
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('保存站点配置失败', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveSmtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSmtp) return;
    const port = parseSmtpPort(smtpDraft.port);
    if (port === null) {
      toast.error('SMTP 端口无效', '请输入 1 ~ 65535 之间的整数端口（常用 465 或 587）');
      return;
    }

    setSavingSmtp(true);
    try {
      const res = await api.updateAdminAuthIntegrations({
        smtp: buildSmtpPayload(smtpDraft, port),
      });
      setSavedIntegrations(res);
      // 仅重置 SMTP 草稿，避免冲掉管理员在 OAuth 卡片里尚未保存的编辑
      setSmtpDraft(smtpViewToDraft(res.smtp));
      setShowSmtpPassword(false);
      toast.success(
        'SMTP 发信配置已保存并热生效',
        res.smtp.effectiveMode === 'smtp'
          ? '当前已生效为真实 SMTP 发信模式'
          : '当前处于本机预览模式（未启用或配置未就绪）',
      );
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('保存 SMTP 配置失败', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingSmtp(false);
    }
  };

  const handleTestSmtp = async () => {
    if (testingSmtp) return;
    const targetEmail = testToEmail.trim();
    if (!targetEmail || !targetEmail.includes('@')) {
      toast.warning('请先填写有效的测试收件邮箱');
      return;
    }
    const port = parseSmtpPort(smtpDraft.port);
    if (port === null) {
      toast.error('SMTP 端口无效', '请输入 1 ~ 65535 之间的整数端口');
      return;
    }

    setTestingSmtp(true);
    setSmtpTestResult(null);
    try {
      const res = await api.testAdminSmtp({
        toEmail: targetEmail,
        overrides: buildSmtpPayload(smtpDraft, port),
      });
      setSmtpTestResult({
        ok: res.ok,
        mode: res.mode,
        latencyMs: res.latencyMs,
        message: res.message,
      });
      if (res.ok) {
        toast.success('测试邮件发送成功', `${res.message}（耗时 ${formatDurationMs(res.latencyMs)}）`);
      } else {
        toast.error('测试邮件发送失败', res.message);
      }
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      const message = err instanceof Error ? err.message : '测试发信请求失败';
      setSmtpTestResult({ ok: false, message });
      toast.error('测试发信失败', message);
    } finally {
      setTestingSmtp(false);
    }
  };

  const handleSaveOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingOAuth) return;

    setSavingOAuth(true);
    try {
      const res = await api.updateAdminAuthIntegrations({
        publicBaseUrl: oauthDraft.publicBaseUrl.trim(),
        oauth: {
          github: buildOAuthProviderPayload(oauthDraft.github),
          google: buildOAuthProviderPayload(oauthDraft.google),
        },
      });
      setSavedIntegrations(res);
      // 仅重置 OAuth 草稿，保留 SMTP 卡片中可能正在编辑的内容
      setOAuthDraft(oauthViewsToDraft(res));
      setShowSecretMap({ github: false, google: false });
      toast.success('OAuth 登录配置已保存并立即热生效');
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('保存 OAuth 配置失败', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingOAuth(false);
    }
  };

  const handleCopyCallbackUrl = async (provider: OAuthProviderId, url: string) => {
    const ok = await copyTextToClipboard(url);
    if (ok) {
      setCopiedProvider(provider);
      toast.success(`已复制 ${provider === 'github' ? 'GitHub' : 'Google'} 回调地址`);
      window.setTimeout(() => {
        setCopiedProvider((prev) => (prev === provider ? null : prev));
      }, 1800);
    } else {
      toast.error('复制失败，请手动选中复制');
    }
  };

  const handleCreateBackup = async () => {
    if (creatingBackup) return;
    setCreatingBackup(true);
    try {
      const res = await api.createAdminBackup();
      setBackups(res.backups);
      toast.success(
        'SQLite 在线热备份已生成',
        `${res.backup.filename}（${formatBytes(res.backup.sizeBytes)}）`,
      );
    } catch (err) {
      if (isAdminUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      toast.error('创建热备份失败', err instanceof Error ? err.message : undefined);
    } finally {
      setCreatingBackup(false);
    }
  };

  const refreshingAny = loadingSettings || loadingBackups || loadingIntegrations;

  return (
    <div className="space-y-6">
      {/* 顶部标题与全局刷新 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
            站点热生效配置、认证集成与在线热备份
          </h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            运维策略、账号准入开关、SMTP 发信与 OAuth 凭据保存后均无需重启服务即可实时热生效
          </p>
        </div>

        <button
          type="button"
          disabled={refreshingAny}
          onClick={() => void loadAll()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshingAny && 'animate-spin')} />
          <span>重新读取</span>
        </button>
      </div>

      {/* 卡片 1：SiteOpsConfig 运行时运维策略 & C 端账号准入 */}
      <form
        onSubmit={(e) => void handleSaveSettings(e)}
        className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[var(--accent-focus)]" />
            <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              运行时运维策略（热生效）
            </h3>
          </div>
          {isSiteDirty ? (
            <span className="rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warning)]">
              有未保存更改
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]">
              <Check className="h-3 w-3 text-[var(--status-success)]" />
              <span>已同步</span>
            </span>
          )}
        </div>

        {loadingSettings ? (
          <div className="flex h-44 items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>读取站点配置…</span>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {/* 1. 全站公告栏 */}
            <div className="p-5 space-y-3.5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    全站顶部公告栏
                  </div>
                  <div className="text-[11.5px] text-[var(--text-muted)]">
                    开启后将在主工作台顶栏下方展示一行可关闭的全局通告条
                  </div>
                </div>
                <SwitchToggle
                  ariaLabel="开关全站顶部公告栏"
                  checked={draft.announcement.enabled}
                  onToggle={() =>
                    setDraft((prev) => ({
                      ...prev,
                      announcement: { ...prev.announcement, enabled: !prev.announcement.enabled },
                    }))
                  }
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    公告级别
                  </label>
                  <div className="grid h-9 grid-cols-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5">
                    {(
                      [
                        { id: 'info', label: '通知' },
                        { id: 'warning', label: '警示' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            announcement: { ...prev.announcement, type: opt.id },
                          }))
                        }
                        className={cn(
                          'rounded-md text-[12px] font-medium transition-colors cursor-pointer',
                          draft.announcement.type === opt.id
                            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs border border-[var(--border-subtle)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-3 space-y-1.5">
                  <label className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    公告内容
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    value={draft.announcement.text}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        announcement: { ...prev.announcement, text: e.target.value },
                      }))
                    }
                    placeholder="例如：今晚 23:00 进行例行数据库维护，预计耗时 5 分钟…"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>
              </div>

              {draft.announcement.enabled && draft.announcement.text.trim() && (
                <div
                  className={cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[12px]',
                    draft.announcement.type === 'warning'
                      ? 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                      : 'border-[var(--accent-focus)]/25 bg-[var(--accent-soft)] text-[var(--text-primary)]',
                  )}
                >
                  {draft.announcement.type === 'warning' ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Info className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                  )}
                  <span className="truncate font-medium">预览：{draft.announcement.text}</span>
                </div>
              )}
            </div>

            {/* 1.5 门户首页版本与节日特效热开关 */}
            <div className="space-y-3 p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>门户首页与节日特效</span>
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  保存后访问首页即刻切换，无需重新构建
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      启用新版暗夜门户首页
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      开启后访客与未选会话态默认展示全新全画幅门户首页；关闭后自动切回原版经典工作台首页（URL 附加{' '}
                      <code className="font-mono">?ui=new</code> 或{' '}
                      <code className="font-mono">?ui=classic</code> 可临时强制预览）。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关启用新版暗夜门户首页"
                    checked={draft.enableNewPortal}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        enableNewPortal: !prev.enableNewPortal,
                      }))
                    }
                  />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      启用圣诞节雪花与星芒特效
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      开启后在新版门户叠加强清晰多景深晶体飘雪、暖香槟金圣诞星芒与节日徽标；节后可随时一键热关闭。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关启用圣诞节雪花与星芒特效"
                    checked={draft.enableChristmasEffects}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        enableChristmasEffects: !prev.enableChristmasEffects,
                      }))
                    }
                  />
                </div>
              </div>
            </div>

            {/* 2. C 端账号准入策略 */}
            <div className="space-y-3 p-5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>C 端账号准入策略</span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      强制登录后使用工作台
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      开启后访客需注册登录才能访问主工作台；公开分享{' '}
                      <code className="font-mono">/s/:slug</code> 与{' '}
                      <code className="font-mono">/admin</code> 不受影响。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关强制登录后使用工作台"
                    checked={draft.requireLogin}
                    onToggle={() =>
                      setDraft((prev) => ({ ...prev, requireLogin: !prev.requireLogin }))
                    }
                  />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      允许新用户注册
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      关闭后将停止新账号注册（含邮箱注册与首次 OAuth 登录建号），仅已有注册用户可正常登录。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关允许新用户注册"
                    checked={draft.allowUserRegistration}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        allowUserRegistration: !prev.allowUserRegistration,
                      }))
                    }
                  />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      注册需验证邮箱验证码
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      开启后新邮箱注册需校验 6 位邮箱验证码；未启用真实 SMTP 时将自动回退为本机预览模式。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关注册需验证邮箱验证码"
                    checked={draft.requireEmailVerification}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        requireEmailVerification: !prev.requireEmailVerification,
                      }))
                    }
                  />
                </div>
              </div>
            </div>

            {/* 3. 核心功能安全总开关 */}
            <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] md:grid-cols-2 md:divide-x md:divide-y-0">
              <div className="flex items-start justify-between gap-4 p-5">
                <div className="space-y-1">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    允许创建新的公开分享
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    关闭后工作台将禁止发布新的公开预览链接（已有活跃分享不受影响，仍可在分享审核面板单独下架）。
                  </p>
                </div>
                <div className="mt-0.5">
                  <SwitchToggle
                    ariaLabel="开关允许创建新的公开分享"
                    checked={draft.allowPublicShares}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        allowPublicShares: !prev.allowPublicShares,
                      }))
                    }
                  />
                </div>
              </div>

              <div className="flex items-start justify-between gap-4 p-5">
                <div className="space-y-1">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    允许本地 STDIO MCP 子进程
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    关闭后将<strong>立即断开并清理所有活跃的本地 stdio 子进程</strong>，并阻止新连接启动，仅保留远端 HTTP/SSE MCP。
                  </p>
                </div>
                <div className="mt-0.5">
                  <SwitchToggle
                    ariaLabel="开关允许本地 STDIO MCP 子进程"
                    checked={draft.allowStdioMcp}
                    onToggle={() =>
                      setDraft((prev) => ({ ...prev, allowStdioMcp: !prev.allowStdioMcp }))
                    }
                  />
                </div>
              </div>
            </div>

            {/* 4. Agent 执行上限、自动续跑与限流阈值 */}
            <div className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {/* 单阶段最大工具步数 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[13px] font-medium text-[var(--text-primary)]">
                      Agent 单阶段最大工具步数
                    </label>
                    <span className="rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono tabular-nums text-[12px] font-semibold text-[var(--text-primary)]">
                      {draft.maxAgentSteps} 步
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min={4}
                      max={35}
                      step={1}
                      value={clampInt(draft.maxAgentSteps, 4, 35, DEFAULT_CONFIG.maxAgentSteps)}
                      onChange={(e) => {
                        const nextSteps = Number(e.target.value);
                        setDraft((prev) => ({
                          ...prev,
                          maxAgentSteps: nextSteps,
                          maxTotalAgentSteps: Math.max(prev.maxTotalAgentSteps, nextSteps),
                        }));
                      }}
                      className="flex-1 accent-[var(--accent-focus)] cursor-pointer"
                    />
                    <input
                      type="number"
                      min={4}
                      max={35}
                      value={draft.maxAgentSteps}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          const nextSteps = Math.round(val);
                          setDraft((prev) => ({
                            ...prev,
                            maxAgentSteps: nextSteps,
                            maxTotalAgentSteps:
                              nextSteps >= 4 && nextSteps <= 35
                                ? Math.max(prev.maxTotalAgentSteps, nextSteps)
                                : prev.maxTotalAgentSteps,
                          }));
                        }
                      }}
                      className="h-8 w-16 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-center font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    有效范围 4 ~ 35 步（默认 20），控制 Agent 每个执行阶段内循环调用工具与构建自愈的步数上限。
                  </p>
                </div>

                {/* 每分钟生成请求限流 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[13px] font-medium text-[var(--text-primary)]">
                      每分钟生成请求限流
                    </label>
                    <span className="rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono tabular-nums text-[12px] font-semibold text-[var(--text-primary)]">
                      {draft.generateRateLimitPerMin === 0
                        ? '不限流'
                        : `${draft.generateRateLimitPerMin} 次/分`}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min={0}
                      max={120}
                      step={1}
                      value={draft.generateRateLimitPerMin}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          generateRateLimitPerMin: Number(e.target.value),
                        }))
                      }
                      className="flex-1 accent-[var(--accent-focus)] cursor-pointer"
                    />
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={draft.generateRateLimitPerMin}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          setDraft((prev) => ({ ...prev, generateRateLimitPerMin: val }));
                        }
                      }}
                      className="h-8 w-16 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-center font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    有效范围 0 ~ 120（0 表示关闭限流），用于防止公网部署时接口被高频刷爆。
                  </p>
                </div>
              </div>

              {/* 长任务有界自动续跑三项热配置旋钮 */}
              <div className="grid grid-cols-1 gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4 md:grid-cols-3">
                {/* 自动续跑次数上限 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      自动续跑次数上限
                    </label>
                    <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {draft.maxAutoContinuations === 0
                        ? '已关闭'
                        : `最多 ${draft.maxAutoContinuations} 次`}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                    {AUTO_CONTINUATION_OPTIONS.map((count) => {
                      const active = draft.maxAutoContinuations === count;
                      return (
                        <button
                          key={count}
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({ ...prev, maxAutoContinuations: count }))
                          }
                          className={cn(
                            'h-7 rounded-md font-mono text-[11.5px] font-medium transition-colors cursor-pointer',
                            active
                              ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                              : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          {count === 0 ? '关闭' : `${count}次`}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                    有效范围 0 ~ 3 次（默认 1，0 即关闭自动续跑），触顶且仍有未完成任务或报错时自动接力收尾。
                  </p>
                </div>

                {/* 单次任务总步数硬帽 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="site-max-total-agent-steps"
                      className="text-[12.5px] font-medium text-[var(--text-primary)]"
                    >
                      单次任务总步数硬帽
                    </label>
                    <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {draft.maxTotalAgentSteps} 步
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <input
                      type="range"
                      min={clampInt(draft.maxAgentSteps, 4, 35, DEFAULT_CONFIG.maxAgentSteps)}
                      max={60}
                      step={1}
                      value={clampInt(
                        draft.maxTotalAgentSteps,
                        clampInt(draft.maxAgentSteps, 4, 35, DEFAULT_CONFIG.maxAgentSteps),
                        60,
                        DEFAULT_CONFIG.maxTotalAgentSteps,
                      )}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          maxTotalAgentSteps: Number(e.target.value),
                        }))
                      }
                      className="flex-1 accent-[var(--accent-focus)] cursor-pointer"
                    />
                    <input
                      id="site-max-total-agent-steps"
                      type="number"
                      min={clampInt(draft.maxAgentSteps, 4, 35, DEFAULT_CONFIG.maxAgentSteps)}
                      max={60}
                      value={draft.maxTotalAgentSteps}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          setDraft((prev) => ({ ...prev, maxTotalAgentSteps: Math.round(val) }));
                        }
                      }}
                      className="h-8 w-16 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-center font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                    有效范围 {clampInt(draft.maxAgentSteps, 4, 35, DEFAULT_CONFIG.maxAgentSteps)} ~ 60 步（默认 40），跨自动续跑阶段的累计工具调用硬上限。
                  </p>
                </div>

                {/* 单次任务总耗时硬帽 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="site-max-agent-duration-sec"
                      className="text-[12.5px] font-medium text-[var(--text-primary)]"
                    >
                      单次任务总耗时硬帽
                    </label>
                    <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {draft.maxAgentDurationSec}s
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <input
                      type="range"
                      min={120}
                      max={900}
                      step={10}
                      value={clampInt(
                        draft.maxAgentDurationSec,
                        120,
                        900,
                        DEFAULT_CONFIG.maxAgentDurationSec,
                      )}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          maxAgentDurationSec: Number(e.target.value),
                        }))
                      }
                      className="flex-1 accent-[var(--accent-focus)] cursor-pointer"
                    />
                    <input
                      id="site-max-agent-duration-sec"
                      type="number"
                      min={120}
                      max={900}
                      step={10}
                      value={draft.maxAgentDurationSec}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          setDraft((prev) => ({ ...prev, maxAgentDurationSec: Math.round(val) }));
                        }
                      }}
                      className="h-8 w-18 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-center font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] text-[var(--text-muted)]">
                      120 ~ 900 秒（默认 540）
                    </span>
                    <div className="flex items-center gap-1">
                      {AGENT_DURATION_PRESETS.map((preset) => {
                        const active = draft.maxAgentDurationSec === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                maxAgentDurationSec: preset.value,
                              }))
                            }
                            className={cn(
                              'h-5.5 rounded border px-1.5 font-mono text-[10px] transition-colors cursor-pointer',
                              active
                                ? 'border-[var(--accent-focus)]/45 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 4.5 Agent 反问澄清策略 */}
            <div className="space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
                  <HelpCircle className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>Agent 反问澄清策略</span>
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  控制 Agent 向用户发起交互反问时的等待超时与兜底行为
                </span>
              </div>

              <div className="space-y-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4">
                {/* 反问等待超时时长 */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="site-question-timeout-sec"
                      className="text-[12.5px] font-medium text-[var(--text-primary)]"
                    >
                      反问等待超时（秒）
                    </label>
                    <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {draft.questionTimeoutSec} 秒（约 {Math.round(draft.questionTimeoutSec / 60)} 分钟）
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min={60}
                      max={600}
                      step={15}
                      value={clampInt(draft.questionTimeoutSec, 60, 600, DEFAULT_CONFIG.questionTimeoutSec)}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          questionTimeoutSec: Number(e.target.value),
                        }))
                      }
                      className="flex-1 accent-[var(--accent-focus)] cursor-pointer"
                    />
                    <input
                      id="site-question-timeout-sec"
                      type="number"
                      min={60}
                      max={600}
                      step={10}
                      value={draft.questionTimeoutSec}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          setDraft((prev) => ({
                            ...prev,
                            questionTimeoutSec: Math.round(val),
                          }));
                        }
                      }}
                      onBlur={() =>
                        setDraft((prev) => ({
                          ...prev,
                          questionTimeoutSec: clampInt(
                            prev.questionTimeoutSec,
                            60,
                            600,
                            DEFAULT_CONFIG.questionTimeoutSec,
                          ),
                        }))
                      }
                      className="h-8 w-20 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-center font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      有效范围 60 ~ 600 秒（默认 300 秒）。此等待时长为用户思考回答反问的时间，<strong>不计入 Agent 执行超时</strong>。
                    </p>
                    <div className="flex items-center gap-1">
                      {QUESTION_TIMEOUT_PRESETS.map((preset) => {
                        const active = draft.questionTimeoutSec === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                questionTimeoutSec: preset.value,
                              }))
                            }
                            className={cn(
                              'h-6 rounded border px-1.5 font-mono text-[10.5px] transition-colors cursor-pointer',
                              active
                                ? 'border-[var(--accent-focus)]/45 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 超时兜底动作单选卡片 */}
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3.5">
                  <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                    超时后处理策略
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({ ...prev, questionTimeoutAction: 'auto_proceed' }))
                      }
                      className={cn(
                        'flex items-start justify-between gap-3 rounded-lg border p-3.5 text-left transition-colors cursor-pointer',
                        draft.questionTimeoutAction === 'auto_proceed'
                          ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/50 shadow-xs'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)]',
                      )}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                          <span>1A：超时自动按推荐项继续</span>
                          <span className="rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                            推荐
                          </span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                          倒计时结束后自动采纳推荐项继续执行，不占用并发槽位，用户切回页面即可直接看到成品。
                        </p>
                      </div>
                      <span
                        className={cn(
                          'mt-0.5 h-4 w-4 shrink-0 rounded-full border flex items-center justify-center',
                          draft.questionTimeoutAction === 'auto_proceed'
                            ? 'border-[var(--accent-focus)] bg-[var(--accent-focus)]'
                            : 'border-[var(--border-strong)]',
                        )}
                      >
                        {draft.questionTimeoutAction === 'auto_proceed' && (
                          <span className="h-1.5 w-1.5 rounded-full bg-white" />
                        )}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({ ...prev, questionTimeoutAction: 'pause_wait' }))
                      }
                      className={cn(
                        'flex items-start justify-between gap-3 rounded-lg border p-3.5 text-left transition-colors cursor-pointer',
                        draft.questionTimeoutAction === 'pause_wait'
                          ? 'border-[var(--accent-focus)] bg-[var(--accent-soft)]/50 shadow-xs'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)]',
                      )}
                    >
                      <div className="space-y-1">
                        <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                          1B：超时暂停保留待答卡片
                        </div>
                        <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                          倒计时结束后温和暂停任务并保留待答卡片，不额外消耗 Token，用户回来提交答案后无缝免扣次续跑。
                        </p>
                      </div>
                      <span
                        className={cn(
                          'mt-0.5 h-4 w-4 shrink-0 rounded-full border flex items-center justify-center',
                          draft.questionTimeoutAction === 'pause_wait'
                            ? 'border-[var(--accent-focus)] bg-[var(--accent-focus)]'
                            : 'border-[var(--border-strong)]',
                        )}
                      >
                        {draft.questionTimeoutAction === 'pause_wait' && (
                          <span className="h-1.5 w-1.5 rounded-full bg-white" />
                        )}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* 4.6 用户自定义能力治理 */}
            <div className="space-y-3.5 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>用户自定义能力治理</span>
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  控制登录用户在工作台自主扩展个人 Skill 与个人 MCP 的安全边界
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      允许用户自建个人 Skill
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      允许登录用户在工作台新建与上传个人 Skill（含 <code className="font-mono">.zip</code> 导入），仅对本人会话私有生效，不影响全站公共技能库。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关允许登录用户在工作台新建与上传个人 Skill"
                    checked={draft.allowUserCustomSkills}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        allowUserCustomSkills: !prev.allowUserCustomSkills,
                      }))
                    }
                  />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      允许用户添加个人远程 MCP
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      允许登录用户在工作台添加个人远程 HTTP/SSE MCP 连接器（强制公网 SSRF 校验，禁用本机与内网地址，不支持本地 STDIO）。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关允许登录用户在工作台添加个人远程 HTTP/SSE MCP"
                    checked={draft.allowUserCustomMcp}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        allowUserCustomMcp: !prev.allowUserCustomMcp,
                      }))
                    }
                  />
                </div>

                <div
                  className={cn(
                    'flex flex-col justify-between gap-2.5 rounded-lg border p-3.5',
                    draft.allowUserSkillScripts
                      ? 'border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)]/45'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        允许执行用户个人 Skill 脚本
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                        默认关闭。开启后允许 Agent 在人工审批下执行普通用户个人 Skill 内携带的 <code className="font-mono">scripts/</code> 脚本。
                      </p>
                    </div>
                    <SwitchToggle
                      ariaLabel="开关允许执行用户个人 Skill 中的脚本"
                      checked={draft.allowUserSkillScripts}
                      onToggle={() =>
                        setDraft((prev) => ({
                          ...prev,
                          allowUserSkillScripts: !prev.allowUserSkillScripts,
                        }))
                      }
                    />
                  </div>
                  <div className="flex items-start gap-1.5 rounded-md border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-1.5 text-[10.5px] leading-snug text-[var(--status-warning)]">
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      公网主机执行风险提示：用户上传的脚本将在服务端宿主机隔离进程运行，公网多租户部署强烈建议保持关闭。
                    </span>
                  </div>
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      离线中文精选字体（Noto Sans SC / Serif SC 分片）
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      默认开启。预览沙箱按页面实际出现的汉字子集懒加载本地 WOFF2 分片字体，消除 Windows 下微软雅黑/宋体回退观感；若追求极致内网带宽节约可随时关闭。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关预览沙箱离线分片中文字体"
                    checked={draft.enableSandboxCjkFonts}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        enableSandboxCjkFonts: !prev.enableSandboxCjkFonts,
                      }))
                    }
                  />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      服务端双视口视觉自审（Render Critic + axe-core）
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      默认开启。首版或大幅变更编译通过后，使用本机无头浏览器在桌面（1440×900）与移动（390×844）双视口实测白屏、破图、溢出与 WCAG 对比度，发现硬伤自动静默修补（最多 1 轮）；无浏览器环境自动优雅跳过。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关服务端双视口视觉自审"
                    checked={draft.enableRenderCritic}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        enableRenderCritic: !prev.enableRenderCritic,
                      }))
                    }
                  />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      视觉自审启用多模态模型看图评审
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      需同时开启上方视觉自审并配置多模态视觉模型。将双视口截图与 DOM 事实一并交由视觉模型打分（&lt; 3.8 分自动返工 1 轮）；关闭时仅执行零模型成本的确定性 DOM 与 axe-core 门禁。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关视觉自审多模态看图评审"
                    checked={draft.enableRenderCriticVision}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        enableRenderCriticVision: !prev.enableRenderCriticVision,
                      }))
                    }
                  />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3.5">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      允许启动 L2 全栈后端实时运行态（Node / FastAPI / Go）
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      开启后用户可在全栈会话预览中一键拉起真实后端服务（优先 Docker 容器隔离，回退本机受控回环子进程，闲置 15 分钟自动回收），并通过受控反向代理实时联调与追踪 API 日志。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关 L2 全栈后端实时运行态"
                    checked={draft.enableFullstackRuntime}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        enableFullstackRuntime: !prev.enableFullstackRuntime,
                      }))
                    }
                  />
                </div>
              </div>
            </div>

            {/* 5. 用户额度、个人 BYOK 与游客体验 */}
            <div className="space-y-3.5 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
                  <Gauge className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>用户额度、个人 BYOK 与游客体验</span>
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  控制公网默认日额度、个人自带 Key 策略与游客免登录试跑门槛
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {/* 每日默认生成次数上限 */}
                <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="site-daily-run-limit"
                      className="text-[12.5px] font-medium text-[var(--text-primary)]"
                    >
                      每日默认生成次数上限
                    </label>
                    <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]">
                      {draft.defaultDailyRunLimit === 0
                        ? '不限'
                        : `${draft.defaultDailyRunLimit.toLocaleString()} 次/日`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="site-daily-run-limit"
                      type="number"
                      min={0}
                      max={10000}
                      step={1}
                      value={draft.defaultDailyRunLimit}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '') {
                          setDraft((prev) => ({ ...prev, defaultDailyRunLimit: 0 }));
                          return;
                        }
                        const val = Number(raw);
                        if (Number.isFinite(val)) {
                          setDraft((prev) => ({
                            ...prev,
                            defaultDailyRunLimit: Math.max(0, Math.min(10_000, Math.round(val))),
                          }));
                        }
                      }}
                      className="h-8.5 w-32 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <div className="flex flex-wrap items-center gap-1">
                      {DAILY_RUN_LIMIT_PRESETS.map((preset) => {
                        const active = draft.defaultDailyRunLimit === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                defaultDailyRunLimit: preset.value,
                              }))
                            }
                            className={cn(
                              'h-7 rounded-md border px-2 font-mono text-[11px] transition-colors cursor-pointer',
                              active
                                ? 'border-[var(--accent-focus)]/45 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                    有效范围 0 ~ 10,000（0 表示不限）；可在「用户管理」中为单个账号设置独立额度覆盖。
                  </p>
                </div>

                {/* 每日默认 Token 上限 */}
                <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="site-daily-token-limit"
                      className="text-[12.5px] font-medium text-[var(--text-primary)]"
                    >
                      每日默认 Token 上限
                    </label>
                    <span
                      title={
                        draft.defaultDailyTokenLimit === 0
                          ? '不限制每日 Token 消耗'
                          : `${draft.defaultDailyTokenLimit.toLocaleString()} Tokens / 日`
                      }
                      className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]"
                    >
                      {draft.defaultDailyTokenLimit === 0
                        ? '不限'
                        : `${formatNumberCompact(draft.defaultDailyTokenLimit)} / 日`}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="site-daily-token-limit"
                      type="number"
                      min={0}
                      max={100000000}
                      step={10000}
                      value={draft.defaultDailyTokenLimit}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === '') {
                          setDraft((prev) => ({ ...prev, defaultDailyTokenLimit: 0 }));
                          return;
                        }
                        const val = Number(raw);
                        if (Number.isFinite(val)) {
                          setDraft((prev) => ({
                            ...prev,
                            defaultDailyTokenLimit: Math.max(
                              0,
                              Math.min(100_000_000, Math.round(val)),
                            ),
                          }));
                        }
                      }}
                      className="h-8.5 w-36 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <div className="flex flex-wrap items-center gap-1">
                      {DAILY_TOKEN_LIMIT_PRESETS.map((preset) => {
                        const active = draft.defaultDailyTokenLimit === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                defaultDailyTokenLimit: preset.value,
                              }))
                            }
                            className={cn(
                              'h-7 rounded-md border px-2 font-mono text-[11px] transition-colors cursor-pointer',
                              active
                                ? 'border-[var(--accent-focus)]/45 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                    有效范围 0 ~ 100,000,000（0 表示不限）；达到上限后将提示次日重置或改用个人 BYOK。
                  </p>
                </div>

                {/* 允许普通用户配置个人 BYOK */}
                <div className="flex flex-col justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                        <span>允许普通用户配置加密个人自带 Key（BYOK）</span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                        开启后普通用户可在工作台加密保存个人模型 API Key；使用个人 Key 发起的生成任务
                        <strong>不扣减站点每日额度</strong>。
                      </p>
                    </div>
                    <SwitchToggle
                      ariaLabel="开关允许普通用户配置个人 BYOK"
                      checked={draft.allowUserByok}
                      onToggle={() =>
                        setDraft((prev) => ({ ...prev, allowUserByok: !prev.allowUserByok }))
                      }
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
                        draft.allowUserByok
                          ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]',
                      )}
                    >
                      <span
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          draft.allowUserByok
                            ? 'bg-[var(--status-success)]'
                            : 'bg-[var(--text-muted)]',
                        )}
                      />
                      <span>
                        {draft.allowUserByok
                          ? '已开启 · 个人 Key 免扣站点日额度'
                          : '已关闭 · 仅使用站点托管模型密钥'}
                      </span>
                    </span>
                  </div>
                </div>

                {/* 允许未登录游客免登录试跑次数 */}
                <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      未登录游客免登录试跑次数
                    </span>
                    <span
                      className={cn(
                        'rounded border px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold',
                        draft.allowGuestTrialRuns === 0
                          ? 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                          : 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
                      )}
                    >
                      {draft.allowGuestTrialRuns === 0
                        ? '0 次（关闭防刷）'
                        : `${draft.allowGuestTrialRuns} 次试跑`}
                    </span>
                  </div>

                  <div className="grid grid-cols-6 gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
                    {GUEST_TRIAL_OPTIONS.map((count) => {
                      const active = draft.allowGuestTrialRuns === count;
                      return (
                        <button
                          key={count}
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({ ...prev, allowGuestTrialRuns: count }))
                          }
                          className={cn(
                            'h-7.5 rounded-md font-mono text-[11.5px] font-medium transition-colors cursor-pointer',
                            active
                              ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]'
                              : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          {count === 0 ? '关闭' : `${count}次`}
                        </button>
                      );
                    })}
                  </div>

                  <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                    有效范围 0 ~ 5 次（默认 0 关闭防刷）；适合受控推广活动临时开启 1 次，试跑耗尽后自动引导登录。
                  </p>
                </div>
              </div>
            </div>

            {/* 6. SQLite 自动定时热备份 */}
            <div className="space-y-3.5 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
                  <Clock className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span>SQLite 自动定时热备份</span>
                </div>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium leading-none',
                    draft.autoBackupEnabled
                      ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]',
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      draft.autoBackupEnabled
                        ? 'bg-[var(--status-success)]'
                        : 'bg-[var(--text-muted)]',
                    )}
                  />
                  <span>
                    {draft.autoBackupEnabled
                      ? `已启用 · 每 ${draft.autoBackupIntervalHours}h / 保留 ${draft.autoBackupRetentionCount} 份`
                      : '未启用'}
                  </span>
                </span>
              </div>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-4 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      启用定时 <code className="font-mono">VACUUM INTO</code> 在线热备份
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      后台按固定间隔自动生成一致性 SQLite 数据库快照（不锁读写、不中断生成任务），并按保留份数自动轮转清理最早的自动备份。
                    </p>
                  </div>
                  <SwitchToggle
                    ariaLabel="开关 SQLite 自动定时热备份"
                    checked={draft.autoBackupEnabled}
                    onToggle={() =>
                      setDraft((prev) => ({
                        ...prev,
                        autoBackupEnabled: !prev.autoBackupEnabled,
                      }))
                    }
                  />
                </div>

                <div
                  className={cn(
                    'grid grid-cols-1 gap-4 border-t border-[var(--border-subtle)] pt-4 md:grid-cols-2 transition-opacity',
                    !draft.autoBackupEnabled && 'opacity-65',
                  )}
                >
                  {/* 备份间隔小时数 */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="site-auto-backup-interval"
                        className="text-[12.5px] font-medium text-[var(--text-primary)]"
                      >
                        备份间隔小时数
                      </label>
                      <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]">
                        {formatBackupIntervalLabel(draft.autoBackupIntervalHours)}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min={1}
                        max={168}
                        step={1}
                        value={clampInt(draft.autoBackupIntervalHours, 1, 168, 24)}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            autoBackupIntervalHours: Number(e.target.value),
                          }))
                        }
                        className="flex-1 accent-[var(--accent-focus)] cursor-pointer"
                      />
                      <input
                        id="site-auto-backup-interval"
                        type="number"
                        min={1}
                        max={168}
                        value={draft.autoBackupIntervalHours}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (Number.isFinite(val)) {
                            setDraft((prev) => ({
                              ...prev,
                              autoBackupIntervalHours: Math.round(val),
                            }));
                          }
                        }}
                        onBlur={() =>
                          setDraft((prev) => ({
                            ...prev,
                            autoBackupIntervalHours: clampInt(
                              prev.autoBackupIntervalHours,
                              1,
                              168,
                              24,
                            ),
                          }))
                        }
                        className="h-8 w-18 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-center font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--text-muted)]">
                        有效范围 1 ~ 168 小时（默认 24）
                      </span>
                      <div className="flex items-center gap-1">
                        {BACKUP_INTERVAL_PRESETS.map((preset) => {
                          const active = draft.autoBackupIntervalHours === preset.value;
                          return (
                            <button
                              key={preset.value}
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  autoBackupIntervalHours: preset.value,
                                }))
                              }
                              className={cn(
                                'h-6 rounded border px-1.5 font-mono text-[10.5px] transition-colors cursor-pointer',
                                active
                                  ? 'border-[var(--accent-focus)]/45 bg-[var(--accent-soft)] font-medium text-[var(--accent-focus)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]',
                              )}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* 保留最近自动备份份数 */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="site-auto-backup-retention"
                        className="text-[12.5px] font-medium text-[var(--text-primary)]"
                      >
                        保留最近自动备份份数
                      </label>
                      <span className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono tabular-nums text-[11.5px] font-semibold text-[var(--text-primary)]">
                        最近 {clampInt(draft.autoBackupRetentionCount, 1, 30, 7)} 份
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min={1}
                        max={30}
                        step={1}
                        value={clampInt(draft.autoBackupRetentionCount, 1, 30, 7)}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            autoBackupRetentionCount: Number(e.target.value),
                          }))
                        }
                        className="flex-1 accent-[var(--accent-focus)] cursor-pointer"
                      />
                      <input
                        id="site-auto-backup-retention"
                        type="number"
                        min={1}
                        max={30}
                        value={draft.autoBackupRetentionCount}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (Number.isFinite(val)) {
                            setDraft((prev) => ({
                              ...prev,
                              autoBackupRetentionCount: Math.round(val),
                            }));
                          }
                        }}
                        onBlur={() =>
                          setDraft((prev) => ({
                            ...prev,
                            autoBackupRetentionCount: clampInt(
                              prev.autoBackupRetentionCount,
                              1,
                              30,
                              7,
                            ),
                          }))
                        }
                        className="h-8 w-18 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-center font-mono tabular-nums text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                      />
                    </div>

                    <p className="text-[11px] text-[var(--text-muted)]">
                      有效范围 1 ~ 30 份（默认 7）；超额旧自动备份会被自动清理，手动快照不受影响。
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* 底部提交栏 */}
            <div className="flex items-center justify-end gap-2 bg-[var(--bg-canvas)]/60 px-5 py-3">
              {isSiteDirty && (
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => setDraft(savedConfig)}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>放弃更改</span>
                </button>
              )}
              <button
                type="submit"
                disabled={savingSettings || !isSiteDirty}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {savingSettings ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>保存并热生效</span>
              </button>
            </div>
          </div>
        )}
      </form>

      {/* 卡片 2：邮件发信（SMTP）热配置 + 一键测试发信 */}
      <form
        onSubmit={(e) => void handleSaveSmtp(e)}
        className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Mail className="h-4 w-4 text-[var(--accent-focus)]" />
            <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              邮件发信（SMTP）热配置
            </h3>
            {savedIntegrations && (
              <>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
                    currentSmtpView.effectiveMode === 'smtp'
                      ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                      : 'border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      currentSmtpView.effectiveMode === 'smtp'
                        ? 'bg-[var(--status-success)]'
                        : 'bg-[var(--status-warning)]',
                    )}
                  />
                  <span>
                    {currentSmtpView.effectiveMode === 'smtp' ? '真实 SMTP' : '本机预览模式'}
                  </span>
                </span>
                <SourceBadge source={currentSmtpView.source} />
              </>
            )}
          </div>

          {smtpDirty ? (
            <span className="rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warning)]">
              有未保存更改
            </span>
          ) : savedIntegrations ? (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]">
              <Check className="h-3 w-3 text-[var(--status-success)]" />
              <span>已同步</span>
            </span>
          ) : null}
        </div>

        {loadingIntegrations && !savedIntegrations ? (
          <div className="flex h-40 items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>读取邮件发信配置…</span>
          </div>
        ) : integrationsError && !savedIntegrations ? (
          <div className="p-5">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--status-danger)]">
              <span className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{integrationsError}</span>
              </span>
              <button
                type="button"
                onClick={() => void loadAuthIntegrations()}
                className="shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                重试
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            <div className="space-y-4 p-5">
              {/* 启用总开关 */}
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    启用真实 SMTP 邮件投递
                  </div>
                  <div className="text-[11.5px] text-[var(--text-muted)]">
                    用于发送注册邮箱验证码与找回密码验证码；关闭或凭据不完整时将降级为本机预览模式
                  </div>
                </div>
                <SwitchToggle
                  ariaLabel="开关真实 SMTP 发信"
                  checked={smtpDraft.enabled}
                  onToggle={() => setSmtpDraft((prev) => ({ ...prev, enabled: !prev.enabled }))}
                />
              </div>

              {/* 服务器与端口 */}
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-6">
                <div className="space-y-1.5 sm:col-span-3">
                  <label
                    htmlFor="smtp-host"
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    SMTP 服务器（Host）
                  </label>
                  <input
                    id="smtp-host"
                    type="text"
                    value={smtpDraft.host}
                    onChange={(e) => setSmtpDraft((prev) => ({ ...prev, host: e.target.value }))}
                    placeholder="例如：smtp.qq.com / smtp.resend.com"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-1">
                  <label
                    htmlFor="smtp-port"
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    端口（Port）
                  </label>
                  <input
                    id="smtp-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={smtpDraft.port}
                    onChange={(e) => setSmtpDraft((prev) => ({ ...prev, port: e.target.value }))}
                    placeholder="465"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono tabular-nums text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-2">
                  <span className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                    加密通道（SSL / TLS）
                  </span>
                  <div className="flex h-9 items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3">
                    <span className="text-[12px] text-[var(--text-secondary)]">
                      {smtpDraft.secure ? 'SSL/TLS（常用 465）' : 'STARTTLS（常用 587）'}
                    </span>
                    <SwitchToggle
                      ariaLabel="开关 SMTP SSL/TLS 加密"
                      checked={smtpDraft.secure}
                      onToggle={() =>
                        setSmtpDraft((prev) => ({ ...prev, secure: !prev.secure }))
                      }
                    />
                  </div>
                </div>
              </div>

              {/* 认证账号与密码 */}
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="smtp-username"
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    SMTP 用户名
                  </label>
                  <input
                    id="smtp-username"
                    type="text"
                    autoComplete="off"
                    value={smtpDraft.username}
                    onChange={(e) =>
                      setSmtpDraft((prev) => ({ ...prev, username: e.target.value }))
                    }
                    placeholder="例如：no-reply@example.com 或 resend"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="smtp-password"
                      className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                    >
                      SMTP 密码 / 授权码
                    </label>
                    {currentSmtpView.hasPassword && (
                      <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                        已存：{currentSmtpView.maskedPassword || '••••••••'}
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      id="smtp-password"
                      type={showSmtpPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      disabled={smtpDraft.clearPassword}
                      value={smtpDraft.password}
                      onChange={(e) =>
                        setSmtpDraft((prev) => ({
                          ...prev,
                          password: e.target.value,
                          clearPassword: false,
                        }))
                      }
                      placeholder={
                        smtpDraft.clearPassword
                          ? '保存后将清除已存储密码'
                          : currentSmtpView.hasPassword
                            ? `已配置（${currentSmtpView.maskedPassword || '••••'}），留空保留原密钥`
                            : '输入 SMTP 密码或客户端授权码…'
                      }
                      className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-3 pr-9 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] disabled:opacity-55 outline-none"
                    />
                    <button
                      type="button"
                      disabled={smtpDraft.clearPassword}
                      onClick={() => setShowSmtpPassword((v) => !v)}
                      aria-label={showSmtpPassword ? '隐藏 SMTP 密码' : '显示 SMTP 密码'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                    >
                      {showSmtpPassword ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  {currentSmtpView.hasPassword && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={smtpDraft.clearPassword}
                        onChange={(e) =>
                          setSmtpDraft((prev) => ({
                            ...prev,
                            clearPassword: e.target.checked,
                            password: e.target.checked ? '' : prev.password,
                          }))
                        }
                        className="accent-[var(--status-danger)]"
                      />
                      <span>清除已保存的 SMTP 密码</span>
                    </label>
                  )}
                </div>
              </div>

              {/* 发件人邮箱与名称 */}
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="smtp-from-email"
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    发件人邮箱（From Email）
                  </label>
                  <input
                    id="smtp-from-email"
                    type="email"
                    value={smtpDraft.fromEmail}
                    onChange={(e) =>
                      setSmtpDraft((prev) => ({ ...prev, fromEmail: e.target.value }))
                    }
                    placeholder="例如：no-reply@snapbuild.dev"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="smtp-from-name"
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    发件人名称（From Name）
                  </label>
                  <input
                    id="smtp-from-name"
                    type="text"
                    value={smtpDraft.fromName}
                    onChange={(e) =>
                      setSmtpDraft((prev) => ({ ...prev, fromName: e.target.value }))
                    }
                    placeholder="例如：SnapBuild"
                    className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                  />
                </div>
              </div>
            </div>

            {/* 一键测试发信区 */}
            <div className="space-y-3 bg-[var(--bg-canvas)]/35 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                    一键测试发信（实时使用当前表单参数）
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    无需先保存即可直接验证上方 SMTP 参数连通性与鉴权是否正确
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="email"
                  value={testToEmail}
                  onChange={(e) => setTestToEmail(e.target.value)}
                  placeholder="输入测试收件邮箱，例如 admin@example.com…"
                  className="h-9 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                />
                <button
                  type="button"
                  disabled={testingSmtp || !testToEmail.trim()}
                  onClick={() => void handleTestSmtp()}
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {testingSmtp ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  )}
                  <span>{testingSmtp ? '正在发送测试邮件…' : '发送测试邮件'}</span>
                </button>
              </div>

              {smtpTestResult && (
                <div
                  className={cn(
                    'flex flex-wrap items-start justify-between gap-2 rounded-lg border px-3 py-2 text-[12px]',
                    smtpTestResult.ok
                      ? 'border-[var(--status-success)]/35 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                      : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
                  )}
                >
                  <div className="flex items-start gap-2">
                    {smtpTestResult.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="leading-relaxed">{smtpTestResult.message}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums text-[11px]">
                    {smtpTestResult.mode && (
                      <span>
                        {smtpTestResult.mode === 'smtp' ? '真实 SMTP' : '本机预览模式'}
                      </span>
                    )}
                    {typeof smtpTestResult.latencyMs === 'number' && (
                      <span>耗时 {formatDurationMs(smtpTestResult.latencyMs)}</span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 底部提交栏 */}
            <div className="flex items-center justify-end gap-2 bg-[var(--bg-canvas)]/60 px-5 py-3">
              {smtpDirty && savedIntegrations && (
                <button
                  type="button"
                  disabled={savingSmtp}
                  onClick={() => {
                    setSmtpDraft(smtpViewToDraft(savedIntegrations.smtp));
                    setShowSmtpPassword(false);
                  }}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>放弃更改</span>
                </button>
              )}
              <button
                type="submit"
                disabled={savingSmtp || !smtpDirty}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {savingSmtp ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>保存 SMTP 配置</span>
              </button>
            </div>
          </div>
        )}
      </form>

      {/* 卡片 3：GitHub / Google OAuth 2.0 登录热配置 */}
      <form
        onSubmit={(e) => void handleSaveOAuth(e)}
        className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent-focus)]" />
            <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              GitHub / Google OAuth 2.0 登录热配置
            </h3>
          </div>

          {oauthDirty ? (
            <span className="rounded-full border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warning)]">
              有未保存更改
            </span>
          ) : savedIntegrations ? (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]">
              <Check className="h-3 w-3 text-[var(--status-success)]" />
              <span>已同步</span>
            </span>
          ) : null}
        </div>

        {loadingIntegrations && !savedIntegrations ? (
          <div className="flex h-40 items-center justify-center gap-2 text-[12.5px] text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>读取 OAuth 集成配置…</span>
          </div>
        ) : integrationsError && !savedIntegrations ? (
          <div className="p-5 text-[12px] text-[var(--text-muted)]">
            无法读取 OAuth 凭据配置，请点击上方「重试」或「重新读取」。
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {/* 站点公开回调基准地址 */}
            <div className="space-y-2 p-5">
              <div className="flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <label
                  htmlFor="oauth-public-base-url"
                  className="text-[12.5px] font-medium text-[var(--text-primary)]"
                >
                  站点公开回调基准地址（Public Base URL）
                </label>
              </div>
              <input
                id="oauth-public-base-url"
                type="url"
                value={oauthDraft.publicBaseUrl}
                onChange={(e) =>
                  setOAuthDraft((prev) => ({ ...prev, publicBaseUrl: e.target.value }))
                }
                placeholder="例如：http://127.0.0.1:3001 或 https://app.example.com"
                className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 font-mono text-[12.5px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
              />
              <p className="text-[11px] text-[var(--text-muted)]">
                用于生成并校验 OAuth 授权回调地址（末尾无需斜杠）；留空时将按当前浏览器访问来源预览回调 URL。
              </p>
            </div>

            {/* GitHub 与 Google 各自独立卡片 */}
            <div className="grid grid-cols-1 gap-4 p-5 lg:grid-cols-2">
              {(
                [
                  {
                    id: 'github' as const,
                    title: 'GitHub OAuth',
                    hint: '粘贴至 GitHub Developer Settings → OAuth Apps → Authorization callback URL',
                    Icon: GitHubIcon,
                  },
                  {
                    id: 'google' as const,
                    title: 'Google OAuth',
                    hint: '粘贴至 Google Cloud Console → 凭据 → 已获授权的重定向 URI',
                    Icon: GoogleIcon,
                  },
                ] as const
              ).map(({ id, title, hint, Icon }) => {
                const view = currentOAuthViews[id];
                const providerDraft = oauthDraft[id];
                const callbackPath = view.callbackPath || `/api/auth/oauth/${id}/callback`;
                const callbackUrl = effectiveBaseUrl
                  ? `${effectiveBaseUrl}${callbackPath}`
                  : callbackPath;
                const secretVisible = showSecretMap[id];

                return (
                  <div
                    key={id}
                    className="flex flex-col justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-4"
                  >
                    <div className="space-y-3.5">
                      {/* 卡片顶栏 */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]">
                            <Icon className="h-4 w-4" />
                          </span>
                          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                            {title}
                          </span>
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium leading-none',
                              view.effectiveEnabled
                                ? 'border-[var(--status-success)]/30 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]',
                            )}
                          >
                            <span
                              className={cn(
                                'h-1.5 w-1.5 rounded-full',
                                view.effectiveEnabled
                                  ? 'bg-[var(--status-success)]'
                                  : 'bg-[var(--text-muted)]',
                              )}
                            />
                            <span>{view.effectiveEnabled ? '已生效' : '未生效'}</span>
                          </span>
                          <SourceBadge source={view.source} />
                        </div>

                        <SwitchToggle
                          ariaLabel={`开关 ${title}`}
                          checked={providerDraft.enabled}
                          onToggle={() =>
                            setOAuthDraft((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], enabled: !prev[id].enabled },
                            }))
                          }
                        />
                      </div>

                      {/* Client ID */}
                      <div className="space-y-1.5">
                        <label
                          htmlFor={`oauth-${id}-client-id`}
                          className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                        >
                          Client ID
                        </label>
                        <input
                          id={`oauth-${id}-client-id`}
                          type="text"
                          autoComplete="off"
                          value={providerDraft.clientId}
                          onChange={(e) =>
                            setOAuthDraft((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], clientId: e.target.value },
                            }))
                          }
                          placeholder={`输入 ${title} Client ID…`}
                          className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 font-mono text-[12px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] outline-none"
                        />
                      </div>

                      {/* Client Secret */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={`oauth-${id}-client-secret`}
                            className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                          >
                            Client Secret
                          </label>
                          {view.hasClientSecret && (
                            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                              已存：{view.maskedClientSecret || '••••••••'}
                            </span>
                          )}
                        </div>
                        <div className="relative">
                          <input
                            id={`oauth-${id}-client-secret`}
                            type={secretVisible ? 'text' : 'password'}
                            autoComplete="new-password"
                            disabled={providerDraft.clearClientSecret}
                            value={providerDraft.clientSecret}
                            onChange={(e) =>
                              setOAuthDraft((prev) => ({
                                ...prev,
                                [id]: {
                                  ...prev[id],
                                  clientSecret: e.target.value,
                                  clearClientSecret: false,
                                },
                              }))
                            }
                            placeholder={
                              providerDraft.clearClientSecret
                                ? '保存后将清除已存储的 Client Secret'
                                : view.hasClientSecret
                                  ? `已配置（${view.maskedClientSecret || '••••'}），留空保留原密钥`
                                  : `输入 ${title} Client Secret…`
                            }
                            className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pl-3 pr-9 font-mono text-[12px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] disabled:opacity-55 outline-none"
                          />
                          <button
                            type="button"
                            disabled={providerDraft.clearClientSecret}
                            onClick={() =>
                              setShowSecretMap((prev) => ({ ...prev, [id]: !prev[id] }))
                            }
                            aria-label={secretVisible ? '隐藏 Client Secret' : '显示 Client Secret'}
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                          >
                            {secretVisible ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>

                        {view.hasClientSecret && (
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={providerDraft.clearClientSecret}
                              onChange={(e) =>
                                setOAuthDraft((prev) => ({
                                  ...prev,
                                  [id]: {
                                    ...prev[id],
                                    clearClientSecret: e.target.checked,
                                    clientSecret: e.target.checked ? '' : prev[id].clientSecret,
                                  },
                                }))
                              }
                              className="accent-[var(--status-danger)]"
                            />
                            <span>清除已保存的 Client Secret</span>
                          </label>
                        )}
                      </div>

                      {/* 只读回调 URL + 一键复制 */}
                      <div className="space-y-1.5">
                        <span className="block text-[11.5px] font-medium text-[var(--text-secondary)]">
                          回调 URL（只读）
                        </span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            readOnly
                            value={callbackUrl}
                            onFocus={(e) => e.currentTarget.select()}
                            className="h-8.5 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11.5px] text-[var(--text-secondary)] outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleCopyCallbackUrl(id, callbackUrl)}
                            className="inline-flex h-8.5 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                          >
                            {copiedProvider === id ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-[var(--status-success)]" />
                                <span className="text-[var(--status-success)]">已复制</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                <span>复制</span>
                              </>
                            )}
                          </button>
                        </div>
                        <p className="text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                          {hint}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 底部提交栏 */}
            <div className="flex items-center justify-end gap-2 bg-[var(--bg-canvas)]/60 px-5 py-3">
              {oauthDirty && savedIntegrations && (
                <button
                  type="button"
                  disabled={savingOAuth}
                  onClick={() => {
                    setOAuthDraft(oauthViewsToDraft(savedIntegrations));
                    setShowSecretMap({ github: false, google: false });
                  }}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>放弃更改</span>
                </button>
              )}
              <button
                type="submit"
                disabled={savingOAuth || !oauthDirty}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {savingOAuth ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>保存 OAuth 配置</span>
              </button>
            </div>
          </div>
        )}
      </form>

      {/* 卡片 4：SQLite VACUUM INTO 在线热备份 */}
      <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-[var(--text-secondary)]" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  SQLite 在线热备份（VACUUM INTO）
                </h3>
                {savedConfig.autoBackupEnabled && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-2 py-0.5 font-mono text-[10.5px] font-medium leading-none text-[var(--status-success)]">
                    <Clock className="h-2.5 w-2.5" />
                    <span>
                      自动热备：每 {savedConfig.autoBackupIntervalHours}h · 留{' '}
                      {savedConfig.autoBackupRetentionCount} 份
                    </span>
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                不锁读写、不中断正在进行的生成任务，生成独立可迁移的单文件数据库快照
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={creatingBackup}
            onClick={() => void handleCreateBackup()}
            className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[var(--action-primary-bg)] px-3.5 text-[12px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {creatingBackup ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Archive className="h-3.5 w-3.5" />
            )}
            <span>{creatingBackup ? '正在创建快照…' : '立即创建热备份'}</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 text-[11px] font-medium text-[var(--text-muted)]">
                <th className="px-5 py-2.5">快照文件名</th>
                <th className="px-3 py-2.5 text-right">体积</th>
                <th className="px-3 py-2.5">创建时间</th>
                <th className="px-5 py-2.5 text-right">下载</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {loadingBackups && backups.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>扫描本地备份目录…</span>
                    </span>
                  </td>
                </tr>
              ) : backups.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-[var(--text-muted)]">
                    尚无历史热备份快照，点击右上角按钮即可立即生成
                  </td>
                </tr>
              ) : (
                backups.map((item) => (
                  <tr
                    key={item.filename}
                    className="hover:bg-[var(--bg-hover)]/45 transition-colors"
                  >
                    <td className="px-5 py-3 font-mono text-[12px] text-[var(--text-primary)]">
                      {item.filename}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-[12px] text-[var(--text-secondary)] whitespace-nowrap">
                      {formatBytes(item.sizeBytes)}
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums text-[12px] text-[var(--text-muted)] whitespace-nowrap">
                      {formatDateTime(item.createdAt)}
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <a
                        href={api.getAdminBackupDownloadUrl(item.filename)}
                        download={item.filename}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                      >
                        <Download className="h-3 w-3" />
                        <span>下载</span>
                      </a>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
