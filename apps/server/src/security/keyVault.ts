import crypto from 'node:crypto';
import fs from 'node:fs';
import { getSecretKeyPath } from '../utils/paths.js';

const AES_ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const CIPHER_PREFIX = 'v1';

let cachedKey: Buffer | null = null;

function getOrCreateMasterKey(): Buffer {
  if (cachedKey) {
    return cachedKey;
  }

  const keyPath = getSecretKeyPath();
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath);
    if (raw.length === KEY_LENGTH) {
      cachedKey = raw;
      return cachedKey;
    }
    const asText = raw.toString('utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(asText)) {
      cachedKey = Buffer.from(asText, 'hex');
      return cachedKey;
    }
  }

  const freshKey = crypto.randomBytes(KEY_LENGTH);
  fs.writeFileSync(keyPath, freshKey, { mode: 0o600 });
  try {
    fs.chmodSync(keyPath, 0o600);
  } catch {
    // Windows 文件系统不支持 POSIX 0600 权限位，忽略即可
  }
  cachedKey = freshKey;
  return cachedKey;
}

/**
 * 基于本地主密钥派生独立用途子密钥（HMAC-SHA256），用于分享解锁 Cookie 签名等场景。
 */
export function deriveSubKey(purpose: string): Buffer {
  const masterKey = getOrCreateMasterKey();
  return crypto.createHmac('sha256', masterKey).update(purpose, 'utf8').digest();
}

export function encryptSecrets(secrets: Record<string, string>): string {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(secrets)) {
    if (typeof value === 'string' && value.length > 0) {
      cleaned[key] = value;
    }
  }
  if (Object.keys(cleaned).length === 0) {
    return '';
  }

  const masterKey = getOrCreateMasterKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(AES_ALGORITHM, masterKey, iv);
  const plaintext = Buffer.from(JSON.stringify(cleaned), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${CIPHER_PREFIX}:${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
}

export function decryptSecrets(payload: string | null | undefined): Record<string, string> {
  if (!payload || !payload.trim()) {
    return {};
  }

  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    console.warn('[keyVault] 密文格式无效，已回退为空密钥集合');
    return {};
  }

  try {
    const masterKey = getOrCreateMasterKey();
    const iv = Buffer.from(parts[1], 'base64');
    const authTag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv(AES_ALGORITHM, masterKey, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as Record<string, unknown>;
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.length > 0) {
        result[k] = v;
      }
    }
    return result;
  } catch (err) {
    console.warn('[keyVault] 解密本地密钥失败（可能是密钥文件已更换）:', err instanceof Error ? err.message : err);
    return {};
  }
}

export function maskSecret(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= 4) {
    return '****';
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 1)}****${trimmed.slice(-2)}`;
  }
  if (trimmed.startsWith('sk-')) {
    return `sk-****${trimmed.slice(-4)}`;
  }
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
}
