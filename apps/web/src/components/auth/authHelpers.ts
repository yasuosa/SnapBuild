import type { ClaimedAssetsSummary } from '@snapbuild/shared';

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{2,31}$/;

/**
 * 仅放行以单个 `/` 开头且不包含反斜杠或换行符的站内路径，防止开放重定向
 */
export function sanitizeRedirectPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return null;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
  if (/[\r\n]/.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, window.location.origin);
    if (resolved.origin !== window.location.origin) return null;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
}

const AUTH_ERROR_MAP: Record<string, string> = {
  oauth_cancelled: '已取消第三方账号授权',
  oauth_denied: '已取消第三方账号授权',
  access_denied: '已取消第三方账号授权',
  oauth_not_configured: '管理员尚未配置该第三方登录凭据',
  oauth_disabled: '管理员尚未启用或配置该第三方登录渠道',
  provider_disabled: '该第三方登录渠道尚未启用',
  oauth_state_invalid: '授权校验状态已过期或无效，请重新发起',
  invalid_state: '授权校验状态已过期或无效，请重新发起',
  oauth_token_failed: '第三方授权令牌交换失败，请稍后重试',
  oauth_exchange_failed: '第三方授权令牌交换失败，请稍后重试',
  oauth_profile_failed: '未能获取第三方账号资料，请稍后重试',
  oauth_email_missing: '第三方账号未返回可用邮箱，请在对应平台开放邮箱权限或改用邮箱注册',
  oauth_already_linked: '该第三方账号已绑定其他 SnapBuild 账号，请先解除原绑定',
  already_bound: '该第三方账号已绑定其他 SnapBuild 账号，请先解除原绑定',
  account_already_linked: '该第三方账号已绑定其他 SnapBuild 账号，请先解除原绑定',
  provider_already_bound: '当前账号已绑定同平台其他账号，请先解除原有绑定后再更换',
  provider_already_linked: '当前账号已绑定同平台其他账号，请先解除原有绑定后再更换',
  oauth_link_requires_login: '请先登录账号后再执行第三方绑定操作',
  auth_required: '登录状态已失效，请重新登录',
  registration_disabled: '管理员已暂停新用户注册，暂时无法创建新账号',
  user_banned: '当前账号已被管理员停用，无法继续登录',
  email_conflict: '该邮箱已注册，请使用原方式登录后前往个人中心绑定',
  email_conflict_unverified: '该邮箱对应的账号或第三方邮箱尚未完成验证，无法自动合并，请先使用邮箱密码登录后前往个人中心手动绑定',
};

export function mapAuthErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  const trimmed = code.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (AUTH_ERROR_MAP[lower]) {
    return AUTH_ERROR_MAP[lower];
  }
  // 后端若直接传递可读中文错误信息则直接透出
  if (/[\u4e00-\u9fa5]/.test(trimmed)) {
    return trimmed;
  }
  return `授权流程未完成（${trimmed}），请稍后重试`;
}

export function formatClaimedAssetsSummary(claimed?: ClaimedAssetsSummary | null): string | null {
  if (!claimed) return null;
  const parts: string[] = [];
  if (claimed.sessions > 0) parts.push(`${claimed.sessions} 个会话`);
  if (claimed.shares > 0) parts.push(`${claimed.shares} 个分享`);
  if (claimed.attachments > 0) parts.push(`${claimed.attachments} 个附件`);
  if (parts.length === 0) return null;
  return `已自动认领本机历史数据：${parts.join('、')}`;
}

export function getUserInitials(displayName?: string | null, email?: string | null): string {
  const source = (displayName || email || 'U').trim();
  if (!source) return 'U';
  // 中文名取首字，英文/拼音取前 1-2 个词首字母
  if (/[\u4e00-\u9fa5]/.test(source[0])) {
    return source[0];
  }
  const words = source.split(/[\s._-]+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

const AVATAR_GRADIENTS = [
  'from-zinc-700 to-zinc-900',
  'from-blue-600 to-indigo-700',
  'from-emerald-600 to-teal-700',
  'from-violet-600 to-purple-700',
  'from-amber-600 to-orange-700',
  'from-sky-600 to-cyan-700',
  'from-rose-600 to-pink-700',
];

export function getAvatarGradient(seed?: string | null): string {
  const str = seed || 'snapbuild';
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
}

export function formatDateTime(timestamp: number | null | undefined): string {
  if (!timestamp) return '—';
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatProviderName(provider: 'github' | 'google'): string {
  return provider === 'github' ? 'GitHub' : 'Google';
}
