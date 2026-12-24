import path from 'node:path';
import { isPathInsideDir } from '../../utils/paths.js';

const MAX_COMMAND_LENGTH = 2000;
export const DEFAULT_EXEC_TIMEOUT_MS = 45_000;
export const MAX_EXEC_TIMEOUT_MS = 120_000;
export const MAX_EXEC_OUTPUT_CHARS = 24_000;

const BLOCKED_COMMAND_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/(?:\s|$|\*)/i, reason: '禁止删除根目录' },
  { re: /\b(?:shutdown|reboot|halt|poweroff|mkfs|fdisk|diskpart|format\s+[a-z]:)\b/i, reason: '禁止执行系统级破坏命令' },
  { re: /\b(?:sudo|su|passwd|useradd|usermod|chown\s+-R\s+\/)\b/i, reason: '禁止提权或修改系统用户' },
  { re: /(?:^|[\s"'`])(?:\/etc\/(?:shadow|passwd)|~\/\.ssh|\.secret\.key|snapbuild\.db)(?:[\s"'`]|$)/i, reason: '禁止访问宿主机敏感凭据与数据库文件' },
  { re: /\b(?:printenv|export\s+-p)\b|\benv\s*(?:$|\||;)/i, reason: '禁止直接转储宿主机环境变量' },
  { re: /\b(?:reg\s+add|reg\s+delete|schtasks|sc\s+create|net\s+user)\b/i, reason: '禁止修改宿主机注册表与系统服务' },
];

const SENSITIVE_ENV_KEY_RE =
  /(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|COOKIE|AUTH|SMTP|OAUTH|SNAPBUILD_|AWS_|AZURE_|GCP_|GOOGLE_|OPENAI_|ANTHROPIC_|GEMINI_|DEEPSEEK_|GITHUB_)/i;

/**
 * 校验工作区沙箱内待执行的 Shell 命令，拦截越权访问宿主机与破坏性系统操作。
 */
export function validateSandboxCommand(rawCommand: string): { ok: true; command: string } | { ok: false; reason: string } {
  const command = rawCommand.trim();
  if (!command) {
    return { ok: false, reason: '命令不能为空' };
  }
  if (command.length > MAX_COMMAND_LENGTH) {
    return { ok: false, reason: `命令长度超过 ${MAX_COMMAND_LENGTH} 字符限制` };
  }
  if (command.includes('\0')) {
    return { ok: false, reason: '命令包含非法空字节' };
  }
  for (const rule of BLOCKED_COMMAND_PATTERNS) {
    if (rule.re.test(command)) {
      return { ok: false, reason: rule.reason };
    }
  }
  return { ok: true, command };
}

/**
 * 解析并校验命令执行子目录，严格限制在当前会话工作区根目录之内。
 */
export function resolveSafeWorkspaceCwd(workDir: string, cwdSubdir?: string): string {
  const root = path.resolve(workDir);
  if (!cwdSubdir || !cwdSubdir.trim() || cwdSubdir.trim() === '.' || cwdSubdir.trim() === '/') {
    return root;
  }
  const clean = cwdSubdir.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(root, clean);
  if (!isPathInsideDir(resolved, root)) {
    throw new Error(`执行目录越界：${cwdSubdir}`);
  }
  return resolved;
}

/**
 * 构造隔离后的子进程环境变量：剥离宿主机全部密钥、API Key 与 SnapBuild 内部变量，
 * 仅保留必要 PATH、语言编码、代理（如有）与指定沙箱参数。
 */
export function buildSafeSandboxEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {};
  const allowExact = new Set([
    'PATH',
    'Path',
    'PATHEXT',
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'SYSTEMROOT',
    'SystemRoot',
    'COMSPEC',
    'ComSpec',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'TERM',
    'NO_COLOR',
    'FORCE_COLOR',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy',
    'NODE_EXTRA_CA_CERTS',
    'GOPATH',
    'GOCACHE',
    'GOMODCACHE',
    'PYTHONUTF8',
  ]);

  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (SENSITIVE_ENV_KEY_RE.test(k)) continue;
    if (allowExact.has(k)) {
      safe[k] = v;
    }
  }

  safe.CI = 'true';
  safe.NODE_ENV = 'development';
  safe.PYTHONUTF8 = '1';
  safe.npm_config_update_notifier = 'false';
  safe.npm_config_audit = 'false';
  safe.npm_config_fund = 'false';

  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      safe[k] = v;
    }
  }
  return safe;
}

export function truncateExecOutput(text: string, maxChars = MAX_EXEC_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.45);
  const tail = maxChars - head - 80;
  return `${text.slice(0, head)}\n... [输出已截断，共 ${text.length} 字符] ...\n${text.slice(text.length - tail)}`;
}
