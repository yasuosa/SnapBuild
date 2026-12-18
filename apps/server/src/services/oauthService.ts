import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context } from 'hono';
import type {
  AdminOAuthProviderConfigView,
  AdminUpdateAuthIntegrationsRequest,
  AuthConfigSource,
  OAuthProviderId,
} from '@snapbuild/shared';
import { withTransaction } from '../db/index.js';
import {
  createAuditLog,
  createUser,
  getAppSetting,
  getOAuthAccountByProviderUser,
  getOAuthAccountByUserAndProvider,
  getUserByEmail,
  getUserById,
  getUserByUsername,
  migrateAnonAssetsToUserAtomic,
  setAppSetting,
  touchUserLastLogin,
  upsertOAuthAccount,
  type UserRecord,
} from '../db/repositories.js';
import {
  buildSetCookieString,
  getAnonId,
  isHttpsRequest,
  parseCookieHeader,
} from '../security/anonIdentity.js';
import { getClientIp, hashIp } from '../security/clientIp.js';
import { decryptSecrets, deriveSubKey, encryptSecrets, maskSecret } from '../security/keyVault.js';
import { getCurrentUser, issueUserSessionCookie } from '../security/userAuth.js';
import { isValidUsernameFormat } from '../security/userValidation.js';
import { AppError } from '../utils/httpError.js';
import { siteConfigService } from './siteConfigService.js';

export const AUTH_OAUTH_CONFIG_KEY = 'auth_oauth_config';
export const OAUTH_STATE_COOKIE_NAME = 'sb_oauth_state';
const OAUTH_STATE_COOKIE_PATH = '/api/auth/oauth';
const OAUTH_STATE_MAX_AGE_SECONDS = 600;
const OAUTH_STATE_PURPOSE = 'snapbuild-oauth-state-v1';
const OAUTH_FETCH_TIMEOUT_MS = 15_000;

interface StoredOAuthProvider {
  enabled: boolean;
  clientId: string;
  encryptedSecrets: string;
}

interface StoredOAuthConfig {
  publicBaseUrl?: string;
  github?: StoredOAuthProvider;
  google?: StoredOAuthProvider;
}

interface ResolvedOAuthProviderRuntime {
  provider: OAuthProviderId;
  enabled: boolean;
  effectiveEnabled: boolean;
  source: AuthConfigSource;
  clientId: string;
  clientSecret: string;
  callbackPath: string;
}

interface OAuthStatePayload {
  nonce: string;
  provider: OAuthProviderId;
  mode: 'login' | 'link';
  userId?: string;
  redirect: string;
  codeVerifier?: string;
  exp: number;
}

interface OAuthProviderProfile {
  providerUserId: string;
  providerEmail: string | null;
  emailVerified: boolean;
  providerUsername: string | null;
  displayName: string;
  providerAvatarUrl: string | null;
}

function getCallbackPath(provider: OAuthProviderId): string {
  return `/api/auth/oauth/${provider}/callback`;
}

function normalizePublicBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(
      400,
      'INVALID_PUBLIC_BASE_URL',
      '站点公网地址（publicBaseUrl）格式无效，必须为合法的 http:// 或 https:// 地址',
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError(
      400,
      'INVALID_PUBLIC_BASE_URL',
      '站点公网地址仅支持 http:// 或 https:// 协议',
    );
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function readStoredOAuthConfig(db: DatabaseSync): StoredOAuthConfig {
  const raw = getAppSetting<unknown>(db, AUTH_OAUTH_CONFIG_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const out: StoredOAuthConfig = {};
  if (typeof obj.publicBaseUrl === 'string') {
    out.publicBaseUrl = obj.publicBaseUrl.trim().replace(/\/+$/, '');
  }
  for (const key of ['github', 'google'] as const) {
    const val = obj[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const p = val as Record<string, unknown>;
      out[key] = {
        enabled: Boolean(p.enabled),
        clientId: typeof p.clientId === 'string' ? p.clientId.trim() : '',
        encryptedSecrets: typeof p.encryptedSecrets === 'string' ? p.encryptedSecrets : '',
      };
    }
  }
  return out;
}

function readEnvProviderConfig(
  provider: OAuthProviderId,
): { clientId: string; clientSecret: string } | null {
  const clientId =
    provider === 'github'
      ? (process.env.GITHUB_OAUTH_CLIENT_ID?.trim() ?? '')
      : (process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '');
  const clientSecret =
    provider === 'github'
      ? (process.env.GITHUB_OAUTH_CLIENT_SECRET?.trim() ?? '')
      : (process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? '');
  if (!clientId && !clientSecret) {
    return null;
  }
  return { clientId, clientSecret };
}

function resolveProviderRuntime(
  db: DatabaseSync,
  provider: OAuthProviderId,
): ResolvedOAuthProviderRuntime {
  const stored = readStoredOAuthConfig(db)[provider];
  const envCfg = readEnvProviderConfig(provider);
  const callbackPath = getCallbackPath(provider);

  if (stored) {
    const secrets = decryptSecrets(stored.encryptedSecrets);
    const clientSecret = secrets.clientSecret ?? '';
    return {
      provider,
      enabled: stored.enabled,
      effectiveEnabled: stored.enabled && Boolean(stored.clientId) && Boolean(clientSecret),
      source: 'db',
      clientId: stored.clientId,
      clientSecret,
      callbackPath,
    };
  }

  if (envCfg) {
    const effective = Boolean(envCfg.clientId) && Boolean(envCfg.clientSecret);
    return {
      provider,
      enabled: effective,
      effectiveEnabled: effective,
      source: 'env',
      clientId: envCfg.clientId,
      clientSecret: envCfg.clientSecret,
      callbackPath,
    };
  }

  return {
    provider,
    enabled: false,
    effectiveEnabled: false,
    source: 'none',
    clientId: '',
    clientSecret: '',
    callbackPath,
  };
}

export function getPublicBaseUrl(db: DatabaseSync): string {
  const stored = readStoredOAuthConfig(db);
  if (typeof stored.publicBaseUrl === 'string' && stored.publicBaseUrl.length > 0) {
    return stored.publicBaseUrl;
  }
  return (process.env.APP_PUBLIC_URL?.trim() ?? '').replace(/\/+$/, '');
}

function toAdminProviderView(runtime: ResolvedOAuthProviderRuntime): AdminOAuthProviderConfigView {
  return {
    provider: runtime.provider,
    enabled: runtime.enabled,
    effectiveEnabled: runtime.effectiveEnabled,
    source: runtime.source,
    clientId: runtime.clientId,
    hasClientSecret: Boolean(runtime.clientSecret),
    maskedClientSecret: runtime.clientSecret ? maskSecret(runtime.clientSecret) : '',
    callbackPath: runtime.callbackPath,
  };
}

export function getAdminOAuthConfigView(db: DatabaseSync): {
  publicBaseUrl: string;
  oauth: {
    github: AdminOAuthProviderConfigView;
    google: AdminOAuthProviderConfigView;
  };
} {
  return {
    publicBaseUrl: getPublicBaseUrl(db),
    oauth: {
      github: toAdminProviderView(resolveProviderRuntime(db, 'github')),
      google: toAdminProviderView(resolveProviderRuntime(db, 'google')),
    },
  };
}

export function isOAuthProviderEffectiveEnabled(
  db: DatabaseSync,
  provider: OAuthProviderId,
): boolean {
  return resolveProviderRuntime(db, provider).effectiveEnabled;
}

export function updateAdminOAuthConfig(
  db: DatabaseSync,
  patch: {
    publicBaseUrl?: string;
    oauth?: AdminUpdateAuthIntegrationsRequest['oauth'];
  },
): {
  publicBaseUrl: string;
  oauth: {
    github: AdminOAuthProviderConfigView;
    google: AdminOAuthProviderConfigView;
  };
} {
  const stored = readStoredOAuthConfig(db);
  const next: StoredOAuthConfig = { ...stored };

  if (patch.publicBaseUrl !== undefined) {
    next.publicBaseUrl = normalizePublicBaseUrl(patch.publicBaseUrl);
  }

  for (const provider of ['github', 'google'] as const) {
    const pPatch = patch.oauth?.[provider];
    if (!pPatch) {
      continue;
    }
    const current = resolveProviderRuntime(db, provider);
    const nextClientId =
      pPatch.clientId !== undefined ? pPatch.clientId.trim().slice(0, 300) : current.clientId;

    let nextSecret = current.clientSecret;
    if (pPatch.clearClientSecret) {
      nextSecret = '';
    } else if (typeof pPatch.clientSecret === 'string' && pPatch.clientSecret.trim().length > 0) {
      nextSecret = pPatch.clientSecret.trim();
    }

    const nextEnabled =
      pPatch.enabled !== undefined ? Boolean(pPatch.enabled) : current.enabled;

    next[provider] = {
      enabled: nextEnabled,
      clientId: nextClientId,
      encryptedSecrets: nextSecret ? encryptSecrets({ clientSecret: nextSecret }) : '',
    };
  }

  setAppSetting(db, AUTH_OAUTH_CONFIG_KEY, next);
  return getAdminOAuthConfigView(db);
}

export function parseOAuthProviderParam(raw: string): OAuthProviderId {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'github' || normalized === 'google') {
    return normalized;
  }
  throw new AppError(400, 'INVALID_OAUTH_PROVIDER', `不支持的第三方登录渠道：${raw}`);
}

/**
 * 严格校验站内重定向路径，防止开放重定向攻击。
 */
export function sanitizeSafeRedirectPath(
  raw: string | undefined,
  fallback = '/',
): string {
  if (!raw || typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  if (/[\r\n\0\\]/.test(trimmed) || trimmed.length > 500) {
    return fallback;
  }
  try {
    const testUrl = new URL(trimmed, 'http://snapbuild.local');
    if (testUrl.origin !== 'http://snapbuild.local') {
      return fallback;
    }
    return `${testUrl.pathname}${testUrl.search}${testUrl.hash}`;
  } catch {
    return fallback;
  }
}

function appendQueryParam(pathWithQuery: string, key: string, value: string): string {
  const hashIdx = pathWithQuery.indexOf('#');
  const base = hashIdx >= 0 ? pathWithQuery.slice(0, hashIdx) : pathWithQuery;
  const hash = hashIdx >= 0 ? pathWithQuery.slice(hashIdx) : '';
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`;
}

function resolveCallbackUrl(db: DatabaseSync, c: Context, provider: OAuthProviderId): string {
  const configuredBase = getPublicBaseUrl(db);
  const callbackPath = getCallbackPath(provider);
  if (configuredBase) {
    return `${configuredBase}${callbackPath}`;
  }

  const proto = isHttpsRequest(c) ? 'https' : 'http';
  const forwardedHost =
    process.env.SNAPBUILD_TRUST_PROXY === 'true'
      ? c.req.header('x-forwarded-host')?.split(',')[0]?.trim()
      : undefined;
  const host = (forwardedHost || c.req.header('host') || '').trim();
  if (host) {
    return `${proto}://${host}${callbackPath}`;
  }

  try {
    const origin = new URL(c.req.url).origin;
    return `${origin}${callbackPath}`;
  } catch {
    return `http://127.0.0.1:3001${callbackPath}`;
  }
}

function signOAuthState(payload: OAuthStatePayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const key = deriveSubKey(OAUTH_STATE_PURPOSE);
  const sig = crypto.createHmac('sha256', key).update(encoded, 'utf8').digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyOAuthState(rawCookie: string | undefined): OAuthStatePayload | null {
  if (!rawCookie) {
    return null;
  }
  const dotIdx = rawCookie.lastIndexOf('.');
  if (dotIdx <= 0) {
    return null;
  }
  const encoded = rawCookie.slice(0, dotIdx);
  const providedSig = rawCookie.slice(dotIdx + 1);
  const key = deriveSubKey(OAUTH_STATE_PURPOSE);
  const expectedSig = crypto.createHmac('sha256', key).update(encoded, 'utf8').digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (
      typeof parsed.nonce !== 'string' ||
      (parsed.provider !== 'github' && parsed.provider !== 'google') ||
      (parsed.mode !== 'login' && parsed.mode !== 'link') ||
      typeof parsed.redirect !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return {
      nonce: parsed.nonce,
      provider: parsed.provider,
      mode: parsed.mode,
      userId: typeof parsed.userId === 'string' ? parsed.userId : undefined,
      redirect: sanitizeSafeRedirectPath(parsed.redirect, '/'),
      codeVerifier: typeof parsed.codeVerifier === 'string' ? parsed.codeVerifier : undefined,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

function setOAuthStateCookie(c: Context, signedValue: string): void {
  const cookieStr = buildSetCookieString(OAUTH_STATE_COOKIE_NAME, signedValue, {
    maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
    path: OAUTH_STATE_COOKIE_PATH,
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c),
  });
  c.header('Set-Cookie', cookieStr, { append: true });
}

function clearOAuthStateCookie(c: Context): void {
  const cookieStr = buildSetCookieString(OAUTH_STATE_COOKIE_NAME, '', {
    maxAge: 0,
    path: OAUTH_STATE_COOKIE_PATH,
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c),
  });
  c.header('Set-Cookie', cookieStr, { append: true });
}

export function buildOAuthStartRedirect(
  db: DatabaseSync,
  c: Context,
  provider: OAuthProviderId,
): string {
  const runtime = resolveProviderRuntime(db, provider);
  if (!runtime.effectiveEnabled) {
    throw new AppError(
      400,
      'OAUTH_PROVIDER_DISABLED',
      `${provider === 'github' ? 'GitHub' : 'Google'} OAuth 登录尚未在管理后台启用或配置完整`,
    );
  }

  const rawMode = (c.req.query('mode') ?? 'login').trim().toLowerCase();
  const mode: 'login' | 'link' = rawMode === 'link' ? 'link' : 'login';
  const currentUser = getCurrentUser(c);

  if (mode === 'link' && !currentUser) {
    throw new AppError(401, 'AUTH_REQUIRED', '绑定第三方账号前请先登录当前账号');
  }

  const defaultRedirect = mode === 'link' ? '/profile' : '/';
  const redirect = sanitizeSafeRedirectPath(c.req.query('redirect'), defaultRedirect);
  const nonce = crypto.randomBytes(24).toString('base64url');
  const callbackUrl = resolveCallbackUrl(db, c, provider);

  const statePayload: OAuthStatePayload = {
    nonce,
    provider,
    mode,
    userId: mode === 'link' ? currentUser?.id : undefined,
    redirect,
    exp: Date.now() + OAUTH_STATE_MAX_AGE_SECONDS * 1000,
  };

  let authorizeUrl: URL;
  if (provider === 'github') {
    authorizeUrl = new URL('https://github.com/login/oauth/authorize');
    authorizeUrl.searchParams.set('client_id', runtime.clientId);
    authorizeUrl.searchParams.set('redirect_uri', callbackUrl);
    authorizeUrl.searchParams.set('scope', 'read:user user:email');
    authorizeUrl.searchParams.set('state', nonce);
  } else {
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier, 'ascii')
      .digest('base64url');
    statePayload.codeVerifier = codeVerifier;

    authorizeUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authorizeUrl.searchParams.set('client_id', runtime.clientId);
    authorizeUrl.searchParams.set('redirect_uri', callbackUrl);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('scope', 'openid email profile');
    authorizeUrl.searchParams.set('state', nonce);
    authorizeUrl.searchParams.set('code_challenge', codeChallenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl.searchParams.set('prompt', 'select_account');
  }

  setOAuthStateCookie(c, signOAuthState(statePayload));
  return authorizeUrl.toString();
}

async function exchangeGithubProfile(
  runtime: ResolvedOAuthProviderRuntime,
  code: string,
  callbackUrl: string,
): Promise<OAuthProviderProfile> {
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'SnapBuild-OAuth',
    },
    body: JSON.stringify({
      client_id: runtime.clientId,
      client_secret: runtime.clientSecret,
      code,
      redirect_uri: callbackUrl,
    }),
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  });

  if (!tokenRes.ok) {
    throw new Error(`GitHub token HTTP ${tokenRes.status}`);
  }
  const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenData.access_token) {
    throw new Error(tokenData.error || 'GitHub 未返回 access_token');
  }

  const authHeaders = {
    Authorization: `Bearer ${tokenData.access_token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'SnapBuild-OAuth',
  };

  const userRes = await fetch('https://api.github.com/user', {
    headers: authHeaders,
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  });
  if (!userRes.ok) {
    throw new Error(`GitHub user HTTP ${userRes.status}`);
  }
  const ghUser = (await userRes.json()) as {
    id?: number | string;
    login?: string;
    name?: string | null;
    email?: string | null;
    avatar_url?: string | null;
  };
  if (ghUser.id === undefined || ghUser.id === null) {
    throw new Error('GitHub 用户信息缺少 id');
  }

  let providerEmail: string | null = null;
  let emailVerified = false;

  try {
    const emailsRes = await fetch('https://api.github.com/user/emails', {
      headers: authHeaders,
      signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
    });
    if (emailsRes.ok) {
      const emailList = (await emailsRes.json()) as Array<{
        email?: string;
        primary?: boolean;
        verified?: boolean;
      }>;
      if (Array.isArray(emailList)) {
        const primaryVerified = emailList.find((item) => item.primary && item.verified && item.email);
        const anyVerified = emailList.find((item) => item.verified && item.email);
        const primaryAny = emailList.find((item) => item.primary && item.email);
        if (primaryVerified?.email) {
          providerEmail = primaryVerified.email.trim().toLowerCase();
          emailVerified = true;
        } else if (anyVerified?.email) {
          providerEmail = anyVerified.email.trim().toLowerCase();
          emailVerified = true;
        } else if (primaryAny?.email) {
          providerEmail = primaryAny.email.trim().toLowerCase();
          emailVerified = false;
        }
      }
    }
  } catch {
    // 忽略邮箱子接口网络波动，降级采用 /user 返回字段
  }

  if (!providerEmail && typeof ghUser.email === 'string' && ghUser.email.trim()) {
    providerEmail = ghUser.email.trim().toLowerCase();
    emailVerified = false;
  }

  const providerUsername = typeof ghUser.login === 'string' && ghUser.login.trim() ? ghUser.login.trim() : null;
  const displayName =
    (typeof ghUser.name === 'string' && ghUser.name.trim()) ||
    providerUsername ||
    (providerEmail ? providerEmail.split('@')[0] : '') ||
    'GitHub 用户';

  return {
    providerUserId: String(ghUser.id),
    providerEmail,
    emailVerified,
    providerUsername,
    displayName: displayName.slice(0, 60),
    providerAvatarUrl:
      typeof ghUser.avatar_url === 'string' && ghUser.avatar_url.startsWith('https://')
        ? ghUser.avatar_url
        : null,
  };
}

async function exchangeGoogleProfile(
  runtime: ResolvedOAuthProviderRuntime,
  code: string,
  callbackUrl: string,
  codeVerifier: string,
): Promise<OAuthProviderProfile> {
  const body = new URLSearchParams({
    client_id: runtime.clientId,
    client_secret: runtime.clientSecret,
    code,
    redirect_uri: callbackUrl,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  });

  if (!tokenRes.ok) {
    throw new Error(`Google token HTTP ${tokenRes.status}`);
  }
  const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenData.access_token) {
    throw new Error(tokenData.error || 'Google 未返回 access_token');
  }

  const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  });
  if (!userRes.ok) {
    throw new Error(`Google userinfo HTTP ${userRes.status}`);
  }
  const gUser = (await userRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    given_name?: string;
    picture?: string;
  };

  if (!gUser.sub) {
    throw new Error('Google 用户信息缺少 sub');
  }

  const providerEmail =
    typeof gUser.email === 'string' && gUser.email.trim()
      ? gUser.email.trim().toLowerCase()
      : null;
  const emailVerified = gUser.email_verified === true;
  const displayName =
    (typeof gUser.name === 'string' && gUser.name.trim()) ||
    (typeof gUser.given_name === 'string' && gUser.given_name.trim()) ||
    (providerEmail ? providerEmail.split('@')[0] : '') ||
    'Google 用户';

  return {
    providerUserId: String(gUser.sub),
    providerEmail,
    emailVerified,
    providerUsername: null,
    displayName: displayName.slice(0, 60),
    providerAvatarUrl:
      typeof gUser.picture === 'string' && gUser.picture.startsWith('https://')
        ? gUser.picture
        : null,
  };
}

function finalizeUserOAuthLogin(db: DatabaseSync, c: Context, user: UserRecord): void {
  const anonId = getAnonId(c);
  touchUserLastLogin(db, user.id);
  migrateAnonAssetsToUserAtomic(db, anonId, user.id);
  issueUserSessionCookie(db, c, user.id);
}

export async function handleOAuthCallback(
  db: DatabaseSync,
  c: Context,
  provider: OAuthProviderId,
): Promise<string> {
  // 回调第一时间清零 state Cookie，杜绝重放
  const cookies = parseCookieHeader(c.req.header('cookie'));
  const rawStateCookie = cookies[OAUTH_STATE_COOKIE_NAME];
  clearOAuthStateCookie(c);

  const statePayload = verifyOAuthState(rawStateCookie);
  const isLinkMode = statePayload?.mode === 'link';
  const errorRedirectBase = isLinkMode ? statePayload.redirect : '/';
  const errorQueryKey = isLinkMode ? 'oauth_error' : 'auth_error';

  const providerError = c.req.query('error');
  if (providerError) {
    return appendQueryParam(errorRedirectBase, errorQueryKey, 'oauth_denied');
  }

  const queryState = c.req.query('state') ?? '';
  const code = (c.req.query('code') ?? '').trim();

  if (!statePayload || statePayload.provider !== provider || !code || queryState !== statePayload.nonce) {
    return appendQueryParam(errorRedirectBase, errorQueryKey, 'oauth_state_invalid');
  }

  const runtime = resolveProviderRuntime(db, provider);
  if (!runtime.effectiveEnabled) {
    return appendQueryParam(errorRedirectBase, errorQueryKey, 'oauth_disabled');
  }

  const callbackUrl = resolveCallbackUrl(db, c, provider);
  let profile: OAuthProviderProfile;
  try {
    if (provider === 'github') {
      profile = await exchangeGithubProfile(runtime, code, callbackUrl);
    } else {
      if (!statePayload.codeVerifier) {
        return appendQueryParam(errorRedirectBase, errorQueryKey, 'oauth_state_invalid');
      }
      profile = await exchangeGoogleProfile(
        runtime,
        code,
        callbackUrl,
        statePayload.codeVerifier,
      );
    }
  } catch (err) {
    console.warn(
      `[oauth] ${provider} 授权回调换取令牌/资料失败:`,
      err instanceof Error ? err.message : String(err),
    );
    return appendQueryParam(errorRedirectBase, errorQueryKey, 'oauth_exchange_failed');
  }

  // ==================== 绑定模式（mode=link） ====================
  if (statePayload.mode === 'link') {
    const currentUser = getCurrentUser(c);
    if (!currentUser || !statePayload.userId || currentUser.id !== statePayload.userId) {
      return appendQueryParam(statePayload.redirect, 'oauth_error', 'auth_required');
    }

    const existingBinding = getOAuthAccountByProviderUser(db, provider, profile.providerUserId);
    if (existingBinding && existingBinding.userId !== currentUser.id) {
      return appendQueryParam(statePayload.redirect, 'oauth_error', 'oauth_already_linked');
    }

    const userExistingProvider = getOAuthAccountByUserAndProvider(db, currentUser.id, provider);
    if (userExistingProvider && userExistingProvider.providerUserId !== profile.providerUserId) {
      return appendQueryParam(statePayload.redirect, 'oauth_error', 'provider_already_bound');
    }

    upsertOAuthAccount(db, {
      userId: currentUser.id,
      provider,
      providerUserId: profile.providerUserId,
      providerEmail: profile.providerEmail,
      providerUsername: profile.providerUsername,
      providerAvatarUrl: profile.providerAvatarUrl,
    });

    createAuditLog(db, {
      actorType: 'user',
      actorId: currentUser.id,
      action: 'user.oauth_link',
      targetType: 'oauth',
      targetId: provider,
      detail: {
        provider,
        providerUsername: profile.providerUsername,
        providerEmail: profile.providerEmail,
      },
      ipHash: hashIp(getClientIp(c)),
    });

    return appendQueryParam(statePayload.redirect, 'oauth_linked', provider);
  }

  // ==================== 登录模式（mode=login） ====================
  // 1. 已有绑定记录：直接登录
  const existingBinding = getOAuthAccountByProviderUser(db, provider, profile.providerUserId);
  if (existingBinding) {
    const boundUser = getUserById(db, existingBinding.userId);
    if (!boundUser) {
      return appendQueryParam('/', 'auth_error', 'oauth_exchange_failed');
    }
    if (boundUser.status === 'banned') {
      return appendQueryParam('/', 'auth_error', 'user_banned');
    }
    upsertOAuthAccount(db, {
      userId: boundUser.id,
      provider,
      providerUserId: profile.providerUserId,
      providerEmail: profile.providerEmail,
      providerUsername: profile.providerUsername,
      providerAvatarUrl: profile.providerAvatarUrl,
    });
    finalizeUserOAuthLogin(db, c, boundUser);
    return statePayload.redirect;
  }

  // 2. 检查同邮箱已有账号：严格仅当双方邮箱均已验证才允许自动关联
  if (profile.providerEmail) {
    const sameEmailUser = getUserByEmail(db, profile.providerEmail);
    if (sameEmailUser) {
      if (sameEmailUser.status === 'banned') {
        return appendQueryParam('/', 'auth_error', 'user_banned');
      }
      if (!sameEmailUser.emailVerified || !profile.emailVerified) {
        return appendQueryParam('/', 'auth_error', 'email_conflict_unverified');
      }
      const existingProviderOnUser = getOAuthAccountByUserAndProvider(
        db,
        sameEmailUser.id,
        provider,
      );
      if (existingProviderOnUser) {
        return appendQueryParam('/', 'auth_error', 'provider_already_bound');
      }
      upsertOAuthAccount(db, {
        userId: sameEmailUser.id,
        provider,
        providerUserId: profile.providerUserId,
        providerEmail: profile.providerEmail,
        providerUsername: profile.providerUsername,
        providerAvatarUrl: profile.providerAvatarUrl,
      });
      finalizeUserOAuthLogin(db, c, sameEmailUser);
      return statePayload.redirect;
    }
  }

  // 3. 新用户注册路径：受 allowUserRegistration 站点开关控制
  if (!siteConfigService.getConfig(db).allowUserRegistration) {
    return appendQueryParam('/', 'auth_error', 'registration_disabled');
  }

  const candidateUsername =
    profile.providerUsername &&
    isValidUsernameFormat(profile.providerUsername) &&
    !getUserByUsername(db, profile.providerUsername)
      ? profile.providerUsername.toLowerCase()
      : null;

  const createdUser = withTransaction(db, () => {
    const newUser = createUser(db, {
      email: profile.providerEmail,
      emailVerified: profile.emailVerified,
      username: candidateUsername,
      displayName: profile.displayName,
      avatarUrl: profile.providerAvatarUrl,
      passwordHash: null,
      role: 'user',
      status: 'active',
    });
    upsertOAuthAccount(db, {
      userId: newUser.id,
      provider,
      providerUserId: profile.providerUserId,
      providerEmail: profile.providerEmail,
      providerUsername: profile.providerUsername,
      providerAvatarUrl: profile.providerAvatarUrl,
    });
    return newUser;
  });

  finalizeUserOAuthLogin(db, c, createdUser);
  return statePayload.redirect;
}
