import { AppError } from '../utils/httpError.js';

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
export const EMAIL_CODE_RE = /^\d{6}$/;

export const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'root',
  'system',
  'support',
  'staff',
  'moderator',
  'mod',
  'snapbuild',
  'api',
  'auth',
  'login',
  'logout',
  'register',
  'signup',
  'signin',
  'profile',
  'settings',
  'account',
  'user',
  'users',
  'share',
  'shares',
  'public',
  'static',
  'assets',
  'avatars',
  'health',
  'oauth',
  'me',
  'null',
  'undefined',
  'anonymous',
  'guest',
  'security',
  'help',
  'about',
  'pricing',
  'docs',
  'blog',
  'status',
]);

export function normalizeAndValidateEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw new AppError(400, 'INVALID_EMAIL', '邮箱格式不正确，请输入有效的电子邮箱地址');
  }
  return email;
}

export function isValidUsernameFormat(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  return USERNAME_RE.test(normalized) && !RESERVED_USERNAMES.has(normalized);
}

export function normalizeAndValidateUsername(raw: string): string {
  const username = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    throw new AppError(
      400,
      'INVALID_USERNAME',
      '用户名长度需为 3~32 位，以字母或数字开头，仅允许小写字母、数字、下划线和连字符',
    );
  }
  if (RESERVED_USERNAMES.has(username)) {
    throw new AppError(400, 'USERNAME_RESERVED', `用户名「${username}」为系统保留词，请更换其他用户名`);
  }
  return username;
}

export function normalizeDisplayName(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').trim();
  const value = cleaned || fallback.trim() || '用户';
  if (value.length > 60) {
    throw new AppError(400, 'INVALID_DISPLAY_NAME', '昵称长度不能超过 60 个字符');
  }
  return value;
}

export function normalizeBio(raw: string): string {
  const cleaned = raw.trim();
  if (cleaned.length > 300) {
    throw new AppError(400, 'INVALID_BIO', '个人简介不能超过 300 个字符');
  }
  return cleaned;
}
