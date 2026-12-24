import fs from 'node:fs';
import path from 'node:path';
import { getSharesDir, isPathInsideDir } from './paths.js';

const VALID_SHARE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{3,31}$/;

export function isValidShareSlug(slug: string): boolean {
  return VALID_SHARE_SLUG_RE.test(slug);
}

export function getShareStaticDir(slug: string): string | null {
  const clean = slug.trim().toLowerCase();
  if (!isValidShareSlug(clean)) return null;
  const root = getSharesDir();
  const dir = path.resolve(root, clean);
  if (!isPathInsideDir(dir, root)) return null;
  return dir;
}

export function hasShareStaticBundle(slug: string): boolean {
  const dir = getShareStaticDir(slug);
  if (!dir) return false;
  return fs.existsSync(path.join(dir, 'index.html'));
}

export function getShareStaticPreviewUrl(slug: string): string | null {
  const clean = slug.trim().toLowerCase();
  if (!hasShareStaticBundle(clean)) return null;
  return `/share-assets/${clean}/`;
}

export function removeShareStaticBundle(slug: string): void {
  const dir = getShareStaticDir(slug);
  if (!dir) return;
  try {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // 忽略短暂句柄占用
  }
}

export function cleanupOrphanShareStaticBundles(activeSlugs: ReadonlySet<string>): number {
  const root = getSharesDir();
  let removed = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (ent.name.startsWith('.tmp-')) {
      try {
        fs.rmSync(path.join(root, ent.name), { recursive: true, force: true });
      } catch {
        // ignore
      }
      continue;
    }
    if (!activeSlugs.has(ent.name.toLowerCase())) {
      try {
        fs.rmSync(path.join(root, ent.name), { recursive: true, force: true });
        removed += 1;
      } catch {
        // ignore
      }
    }
  }
  return removed;
}
