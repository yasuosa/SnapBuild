import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { normalizePersonalOwnerId, resolveSkillRecordBySlug } from '../db/repositories.js';
import { buildMinimalChildEnv } from '../security/minimalEnv.js';
import { siteConfigService } from '../services/siteConfigService.js';
import { resolveSkillBundleDir } from '../services/skillService.js';
import { validateSkillBundleFilePath } from '../services/zipImport.js';
import { isPathInsideDir } from '../utils/paths.js';

const MAX_SCRIPT_ARGS = 16;
const MAX_ARG_LENGTH = 512;
const MAX_STDIN_BYTES = 64 * 1024;
const SCRIPT_TIMEOUT_MS = 20_000;
const KILL_GRACE_MS = 2_000;
const MAX_OUTPUT_BYTES = 24 * 1024;

let cachedPythonCmd: { cmd: string; prefixArgs: string[] } | null | undefined;

function detectPythonExecutable(): { cmd: string; prefixArgs: string[] } | null {
  if (cachedPythonCmd !== undefined) {
    return cachedPythonCmd;
  }

  const candidates =
    process.platform === 'win32'
      ? [
          { cmd: 'python', prefixArgs: [] },
          { cmd: 'py', prefixArgs: ['-3'] },
        ]
      : [
          { cmd: 'python3', prefixArgs: [] },
          { cmd: 'python', prefixArgs: [] },
        ];

  for (const candidate of candidates) {
    try {
      const probe = spawnSync(candidate.cmd, [...candidate.prefixArgs, '--version'], {
        shell: false,
        windowsHide: true,
        timeout: 3000,
        stdio: 'ignore',
        env: buildMinimalChildEnv(),
      });
      if (probe.status === 0) {
        cachedPythonCmd = candidate;
        return cachedPythonCmd;
      }
    } catch {
      // 继续尝试下一个候选解释器
    }
  }

  cachedPythonCmd = null;
  return null;
}

export interface ResolvedSkillScript {
  slug: string;
  skillName: string;
  ownerId: string | null;
  scriptPath: string;
  skillAbsDir: string;
  scriptAbsPath: string;
  extension: '.mjs' | '.js' | '.py';
}

export interface SkillScriptAccessOptions {
  maxChars?: number;
  ownerId?: string | null;
  allowUserSkillScripts?: boolean;
}

export function resolveRunnableSkillScript(
  db: DatabaseSync,
  rawSlug: string,
  rawScript: string,
  ownerId?: string | null,
  allowUserSkillScripts?: boolean,
): ResolvedSkillScript {
  const slug = rawSlug.trim().toLowerCase();
  if (!slug) {
    throw new Error('缺少必填参数 slug');
  }

  const siteCfg = siteConfigService.getConfig(db);
  const effectiveOwnerId = siteCfg.allowUserCustomSkills
    ? normalizePersonalOwnerId(ownerId)
    : null;
  const skill = resolveSkillRecordBySlug(db, slug, effectiveOwnerId, true);
  if (!skill || !skill.enabled) {
    throw new Error(`技能 "${slug}" 不存在或已被停用`);
  }

  if (skill.ownerId) {
    const scriptsAllowed =
      allowUserSkillScripts !== undefined
        ? allowUserSkillScripts
        : siteCfg.allowUserSkillScripts;
    if (!scriptsAllowed) {
      throw new Error(
        '个人技能脚本执行默认已关闭，请联系管理员在后台开启 allowUserSkillScripts 或将其上架为全局技能',
      );
    }
  }

  const validated = validateSkillBundleFilePath(rawScript);
  if (validated.kind !== 'script') {
    throw new Error(`目标文件 ${validated.path} 不是 scripts/ 目录下的可执行脚本`);
  }

  const declared = (skill.files ?? []).find(
    (f) => f.kind === 'script' && f.path === validated.path,
  );
  if (!declared) {
    const available = (skill.files ?? [])
      .filter((f) => f.kind === 'script')
      .map((f) => f.path);
    throw new Error(
      `技能 "${slug}" 的脚本清单中不包含 "${validated.path}"${
        available.length > 0 ? `（可用脚本：${available.join(', ')}）` : '（该技能不包含可执行脚本）'
      }`,
    );
  }

  const skillDir = resolveSkillBundleDir(skill);
  if (!skillDir || !fs.existsSync(skillDir)) {
    throw new Error(`技能 "${slug}" 磁盘目录不存在`);
  }

  const absScript = path.resolve(skillDir, validated.path);
  if (!isPathInsideDir(absScript, skillDir) || !fs.existsSync(absScript)) {
    throw new Error(`脚本文件不存在：${validated.path}`);
  }

  const realSkillDir = fs.realpathSync(skillDir);
  const realScriptPath = fs.realpathSync(absScript);
  if (!isPathInsideDir(realScriptPath, realSkillDir)) {
    throw new Error('禁止执行符号链接越界脚本');
  }

  const ext = path.extname(realScriptPath).toLowerCase();
  if (ext !== '.mjs' && ext !== '.js' && ext !== '.py') {
    throw new Error(`不支持的脚本扩展名：${ext}`);
  }

  return {
    slug: skill.slug,
    skillName: skill.name,
    ownerId: skill.ownerId ?? null,
    scriptPath: validated.path,
    skillAbsDir: realSkillDir,
    scriptAbsPath: realScriptPath,
    extension: ext,
  };
}

export function validateSkillScriptArgs(rawArgs?: unknown): string[] {
  if (rawArgs === undefined || rawArgs === null) {
    return [];
  }
  if (!Array.isArray(rawArgs)) {
    throw new Error('args 参数必须是字符串数组');
  }
  if (rawArgs.length > MAX_SCRIPT_ARGS) {
    throw new Error(`脚本参数数量不能超过 ${MAX_SCRIPT_ARGS} 项`);
  }
  const cleanArgs: string[] = [];
  for (const item of rawArgs) {
    const str = typeof item === 'string' ? item : String(item);
    if (str.length > MAX_ARG_LENGTH) {
      throw new Error(`单个脚本参数长度不能超过 ${MAX_ARG_LENGTH} 字符`);
    }
    if (str.includes('\0')) {
      throw new Error('脚本参数不能包含空字节');
    }
    cleanArgs.push(str);
  }
  return cleanArgs;
}

export function readScriptCodePreview(
  db: DatabaseSync,
  slug: string,
  script: string,
  maxCharsOrOptions: number | SkillScriptAccessOptions = 1600,
  ownerId?: string | null,
  allowUserSkillScripts?: boolean,
): { resolved: ResolvedSkillScript; codePreview: string } {
  const opts: SkillScriptAccessOptions =
    typeof maxCharsOrOptions === 'object' && maxCharsOrOptions !== null
      ? maxCharsOrOptions
      : {
          maxChars: maxCharsOrOptions,
          ownerId,
          allowUserSkillScripts,
        };
  const maxChars = opts.maxChars ?? 1600;
  const resolved = resolveRunnableSkillScript(
    db,
    slug,
    script,
    opts.ownerId,
    opts.allowUserSkillScripts,
  );
  const raw = fs.readFileSync(resolved.scriptAbsPath, 'utf8');
  const codePreview =
    raw.length > maxChars ? `${raw.slice(0, maxChars)}\n// ...（已截断预览，全文共 ${raw.length} 字符）` : raw;
  return { resolved, codePreview };
}

export interface RunSkillScriptResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  output: string;
  truncated: boolean;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
}

export async function runSkillScript(params: {
  db: DatabaseSync;
  slug: string;
  script: string;
  args?: unknown;
  input?: string;
  signal?: AbortSignal;
  ownerId?: string | null;
  allowUserSkillScripts?: boolean;
}): Promise<RunSkillScriptResult> {
  const startedAt = Date.now();
  const resolved = resolveRunnableSkillScript(
    params.db,
    params.slug,
    params.script,
    params.ownerId,
    params.allowUserSkillScripts,
  );
  const cleanArgs = validateSkillScriptArgs(params.args);

  let stdinData: string | undefined;
  if (params.input !== undefined && params.input !== null) {
    stdinData = typeof params.input === 'string' ? params.input : String(params.input);
    const stdinBytes = Buffer.byteLength(stdinData, 'utf8');
    if (stdinBytes > MAX_STDIN_BYTES) {
      throw new Error(`脚本标准输入大小为 ${Math.ceil(stdinBytes / 1024)}KB，超过 64KB 上限`);
    }
  }

  let command: string;
  let spawnArgs: string[];
  if (resolved.extension === '.py') {
    const py = detectPythonExecutable();
    if (!py) {
      throw new Error('本机未检测到可用的 Python 解释器（已探测 python / py -3 / python3）');
    }
    command = py.cmd;
    spawnArgs = [...py.prefixArgs, resolved.scriptAbsPath, ...cleanArgs];
  } else {
    command = process.execPath;
    spawnArgs = [resolved.scriptAbsPath, ...cleanArgs];
  }

  if (params.signal?.aborted) {
    return {
      ok: false,
      exitCode: null,
      stdout: '',
      stderr: '',
      output: '脚本执行已中止',
      truncated: false,
      timedOut: false,
      aborted: true,
      durationMs: Date.now() - startedAt,
    };
  }

  return new Promise<RunSkillScriptResult>((resolve) => {
    const child = spawn(command, spawnArgs, {
      cwd: resolved.skillAbsDir,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildMinimalChildEnv({
        SNAPBUILD_SKILL_SLUG: resolved.slug,
      }),
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let capturedBytes = 0;
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // 忽略已退出进程
      }
      forceKillTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 忽略已退出进程
        }
      }, KILL_GRACE_MS);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, SCRIPT_TIMEOUT_MS);

    const onAbort = () => {
      aborted = true;
      killChild();
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    const appendChunk = (target: Buffer[], chunk: Buffer) => {
      if (capturedBytes >= MAX_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      const remaining = MAX_OUTPUT_BYTES - capturedBytes;
      if (chunk.byteLength > remaining) {
        target.push(chunk.subarray(0, remaining));
        capturedBytes = MAX_OUTPUT_BYTES;
        truncated = true;
      } else {
        target.push(chunk);
        capturedBytes += chunk.byteLength;
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => appendChunk(stdoutChunks, chunk));
    child.stderr?.on('data', (chunk: Buffer) => appendChunk(stderrChunks, chunk));

    child.stdin?.on('error', () => {
      // 忽略脚本提前退出导致的 EPIPE
    });
    if (stdinData !== undefined) {
      child.stdin?.write(stdinData, 'utf8');
    }
    child.stdin?.end();

    const finish = (exitCode: number | null, spawnErr?: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeoutTimer);
      if (forceKillTimer !== undefined) {
        clearTimeout(forceKillTimer);
      }
      params.signal?.removeEventListener('abort', onAbort);

      const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      const durationMs = Date.now() - startedAt;

      const parts: string[] = [];
      if (spawnErr) {
        parts.push(`进程启动失败：${spawnErr.message}`);
      }
      if (timedOut) {
        parts.push(`脚本执行超时（${SCRIPT_TIMEOUT_MS / 1000}秒），已强制终止。`);
      } else if (aborted) {
        parts.push('脚本执行已被外部中止。');
      }
      if (stdout) {
        parts.push(stdout);
      }
      if (stderr) {
        parts.push(`[stderr]\n${stderr}`);
      }
      if (truncated) {
        parts.push('...[输出超过 24KB 上限，已自动截断]...');
      }

      const ok = !spawnErr && !timedOut && !aborted && exitCode === 0;
      const output = parts.join('\n') || (ok ? '（脚本执行成功，无输出）' : `脚本退出码：${exitCode}`);

      resolve({
        ok,
        exitCode,
        stdout,
        stderr,
        output,
        truncated,
        timedOut,
        aborted,
        durationMs,
      });
    };

    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code));
  });
}
