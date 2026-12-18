const MINIMAL_ENV_ALLOWLIST = new Set([
  'PATH',
  'LANG',
  'LC_ALL',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'TEMP',
  'TMP',
  'WINDIR',
  'HOME',
  'USERPROFILE',
]);

const BLOCKED_CHILD_ENV_KEYS = new Set([
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'PYTHONHOME',
  'UV_PYTHON',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'PATH',
  'COMSPEC',
  'PATHEXT',
  'BASH_ENV',
  'ENV',
  'IFS',
  'PROMPT_COMMAND',
  'ELECTRON_RUN_AS_NODE',
]);

/**
 * 判断环境变量名是否属于可能引发解释器、动态库或 Shell 注入的危险键（大小写不敏感）。
 */
export function isBlockedChildEnvKey(key: string): boolean {
  return BLOCKED_CHILD_ENV_KEYS.has(key.trim().toUpperCase());
}

/**
 * 构造受控子进程的最小白名单环境变量，绝不透传宿主 process.env 全量、API Key 或密钥路径，
 * 并阻止 extra 注入或覆盖危险执行环境变量。
 */
export function buildMinimalChildEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') {
      continue;
    }
    const upper = key.toUpperCase();
    if (!MINIMAL_ENV_ALLOWLIST.has(upper)) {
      continue;
    }
    if (value.startsWith('()')) {
      continue;
    }
    // Windows 下 process.env 可能存在 Path 与 PATH 大小写差异，统一保留标准大写键避免重复
    const normalizedKey = upper === 'PATH' ? 'PATH' : key;
    env[normalizedKey] = value;
  }

  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (
        typeof value === 'string' &&
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
        !isBlockedChildEnvKey(key) &&
        !value.includes('\0')
      ) {
        env[key] = value;
      }
    }
  }

  return env;
}
