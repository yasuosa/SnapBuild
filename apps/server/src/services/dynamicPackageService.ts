import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import {
  SANDBOX_SECONDARY_PACKAGES,
  SANDBOX_VENDOR_PACKAGES,
  parseNpmPackageSpecifier,
  type DynamicPackageEntry,
  type ParsedNpmSpecifier,
  type ResolvePackagesResponse,
  type SandboxSecondaryPackage,
} from '@snapbuild/shared';
import { getPkgCacheDir, resolveProjectRoot } from '../utils/paths.js';

const BUNDLE_CACHE_VERSION = 'v1';
const DEFAULT_PRIMARY_REGISTRY = 'https://registry.npmmirror.com';
const FALLBACK_PUBLIC_REGISTRY = 'https://registry.npmjs.org';
const INSTALL_TIMEOUT_MS = 45_000;
const MAX_CONCURRENT_INSTALLS = 3;
const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
const BUNDLE_KEY_RE = /^[a-f0-9]{16,40}$/;

const VENDOR_SET = new Set<string>(SANDBOX_VENDOR_PACKAGES);
const SECONDARY_SET = new Set<string>(SANDBOX_SECONDARY_PACKAGES);

interface StoredBundleMeta {
  version: string;
  specifier: string;
  packageName: string;
  resolvedVersion: string;
  bundleKey: string;
  hasCss: boolean;
  isCssOnly: boolean;
  externalSecondaryDeps: SandboxSecondaryPackage[];
  createdAt: number;
}

interface StoredSpecifierRef {
  version: string;
  specifier: string;
  packageName: string;
  resolvedVersion: string;
  bundleKey: string;
}

const resolvedMemoryCache = new Map<string, DynamicPackageEntry>();
const inFlightSpecifiers = new Map<string, Promise<DynamicPackageEntry>>();
const packageInstallLocks = new Map<string, Promise<string>>();
const knownPackageVersions = new Map<string, string>();

let activeInstalls = 0;
const installWaitQueue: Array<() => void> = [];

function getCacheSubdirs(): {
  root: string;
  bundlesDir: string;
  refsDir: string;
  storeDir: string;
  npmCacheDir: string;
} {
  const root = getPkgCacheDir();
  const bundlesDir = path.join(root, 'bundles');
  const refsDir = path.join(root, 'refs');
  const storeDir = path.join(root, 'store');
  const npmCacheDir = path.join(root, 'npm-cache');
  fs.mkdirSync(bundlesDir, { recursive: true });
  fs.mkdirSync(refsDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });
  fs.mkdirSync(npmCacheDir, { recursive: true });
  return { root, bundlesDir, refsDir, storeDir, npmCacheDir };
}

function sha256Hex(input: string, len = 24): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, len);
}

function toSafePackageDirName(packageName: string): string {
  return packageName.replace(/^@/, '_at_').replace(/\//g, '__');
}

function getPackageJsonPath(baseDir: string, packageName: string): string {
  return path.join(baseDir, 'node_modules', ...packageName.split('/'), 'package.json');
}

function readInstalledPackageVersion(baseDir: string, packageName: string): string | null {
  const pkgJsonPath = getPackageJsonPath(baseDir, packageName);
  if (!fs.existsSync(pkgJsonPath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(pkgJsonPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
    return '0.0.0';
  } catch {
    return null;
  }
}

function writeFileAtomic(targetPath: string, content: string | Buffer): void {
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, targetPath);
}

function toDynamicPackageEntry(meta: StoredBundleMeta, cached: boolean): DynamicPackageEntry {
  return {
    specifier: meta.specifier,
    packageName: meta.packageName,
    resolvedVersion: meta.resolvedVersion,
    bundleKey: meta.bundleKey,
    jsUrl: `/api/public/pkg/${meta.bundleKey}/bundle.js`,
    cssUrl: meta.hasCss ? `/api/public/pkg/${meta.bundleKey}/bundle.css` : null,
    isCssOnly: meta.isCssOnly,
    externalSecondaryDeps: meta.externalSecondaryDeps,
    cached,
  };
}

function readCachedBundleFromDisk(specifier: string): DynamicPackageEntry | null {
  const { bundlesDir, refsDir } = getCacheSubdirs();
  const specHash = sha256Hex(`${BUNDLE_CACHE_VERSION}|${specifier}`, 24);
  const refPath = path.join(refsDir, `${specHash}.json`);
  if (!fs.existsSync(refPath)) {
    return null;
  }

  try {
    const ref = JSON.parse(fs.readFileSync(refPath, 'utf8')) as StoredSpecifierRef;
    if (
      !ref ||
      ref.version !== BUNDLE_CACHE_VERSION ||
      ref.specifier !== specifier ||
      !BUNDLE_KEY_RE.test(ref.bundleKey)
    ) {
      return null;
    }
    const metaPath = path.join(bundlesDir, `${ref.bundleKey}.meta.json`);
    const jsPath = path.join(bundlesDir, `${ref.bundleKey}.js`);
    if (!fs.existsSync(metaPath) || !fs.existsSync(jsPath)) {
      return null;
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as StoredBundleMeta;
    if (!meta || meta.version !== BUNDLE_CACHE_VERSION || meta.specifier !== specifier) {
      return null;
    }
    if (meta.hasCss && !fs.existsSync(path.join(bundlesDir, `${ref.bundleKey}.css`))) {
      return null;
    }
    knownPackageVersions.set(meta.packageName, meta.resolvedVersion);
    return toDynamicPackageEntry(meta, true);
  } catch {
    return null;
  }
}

async function acquireInstallSlot(): Promise<() => void> {
  if (activeInstalls < MAX_CONCURRENT_INSTALLS) {
    activeInstalls += 1;
    return () => {
      activeInstalls = Math.max(0, activeInstalls - 1);
      const next = installWaitQueue.shift();
      if (next) next();
    };
  }
  await new Promise<void>((resolve) => {
    installWaitQueue.push(() => {
      activeInstalls += 1;
      resolve();
    });
  });
  return () => {
    activeInstalls = Math.max(0, activeInstalls - 1);
    const next = installWaitQueue.shift();
    if (next) next();
  };
}

function findNpmCliScript(): string | null {
  const execDir = path.dirname(process.execPath);
  const candidates = [
    path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

function getConfiguredRegistries(): string[] {
  const custom = process.env.SNAPBUILD_NPM_REGISTRY?.trim();
  const primary =
    custom && /^https?:\/\/[a-zA-Z0-9._:/-]+$/.test(custom)
      ? custom.replace(/\/+$/, '')
      : DEFAULT_PRIMARY_REGISTRY;
  if (primary === FALLBACK_PUBLIC_REGISTRY) {
    return [primary];
  }
  return [primary, FALLBACK_PUBLIC_REGISTRY];
}

async function runNpmInstallInDir(
  cwd: string,
  packageName: string,
  registry: string,
  npmCacheDir: string,
): Promise<void> {
  const npmArgs = [
    'install',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts',
    '--legacy-peer-deps',
    '--prefer-offline',
    `--registry=${registry}`,
    packageName,
  ];
  const npmCli = findNpmCliScript();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    npm_config_cache: npmCacheDir,
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_ignore_scripts: 'true',
  };

  await new Promise<void>((resolve, reject) => {
    // 优先通过当前 node 直接执行 npm-cli.js，避免 Windows 上 shell: true 的参数拼接与弹窗问题
    const child = npmCli
      ? spawn(process.execPath, [npmCli, ...npmArgs], {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
      : spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', npmArgs, {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          shell: process.platform === 'win32',
        });

    let stderr = '';
    let stdout = '';
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`安装 ${packageName} 超时（${Math.round(INSTALL_TIMEOUT_MS / 1000)}s）`));
    }, INSTALL_TIMEOUT_MS);

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString('utf8');
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 2000) stdout += chunk.toString('utf8');
    });

    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        const detail = (stderr || stdout).trim().split(/\r?\n/).slice(-4).join(' | ');
        reject(
          new Error(
            `npm install ${packageName} 失败（exit=${code ?? 'null'}，registry=${registry}）：${detail || '未知错误'}`,
          ),
        );
      }
    });
  });
}

async function ensurePackageAvailable(
  packageName: string,
): Promise<{ resolveDir: string; version: string }> {
  // 零网络快路径：若主工程 node_modules 已安装该包（如 three/examples/jsm/...），直接复用（~50ms）
  const projectRoot = resolveProjectRoot();
  const workspaceVersion = readInstalledPackageVersion(projectRoot, packageName);
  if (workspaceVersion) {
    knownPackageVersions.set(packageName, workspaceVersion);
    return { resolveDir: projectRoot, version: workspaceVersion };
  }

  const { storeDir, npmCacheDir } = getCacheSubdirs();
  const pkgWorkspaceDir = path.join(storeDir, toSafePackageDirName(packageName));
  const cachedVersion = readInstalledPackageVersion(pkgWorkspaceDir, packageName);
  if (cachedVersion) {
    knownPackageVersions.set(packageName, cachedVersion);
    return { resolveDir: pkgWorkspaceDir, version: cachedVersion };
  }

  // 同包并发安装单飞合并，避免多个请求同时向同一目录执行 npm install
  const existingLock = packageInstallLocks.get(packageName);
  if (existingLock) {
    const version = await existingLock;
    return { resolveDir: pkgWorkspaceDir, version };
  }

  const installTask = (async () => {
    const release = await acquireInstallSlot();
    try {
      const recheck = readInstalledPackageVersion(pkgWorkspaceDir, packageName);
      if (recheck) {
        knownPackageVersions.set(packageName, recheck);
        return recheck;
      }

      fs.mkdirSync(pkgWorkspaceDir, { recursive: true });
      const manifestPath = path.join(pkgWorkspaceDir, 'package.json');
      if (!fs.existsSync(manifestPath)) {
        fs.writeFileSync(
          manifestPath,
          JSON.stringify({ name: 'snapbuild-pkg-slot', private: true, version: '1.0.0' }, null, 2),
          'utf8',
        );
      }

      const registries = getConfiguredRegistries();
      let lastErr: Error | null = null;
      for (const registry of registries) {
        try {
          await runNpmInstallInDir(pkgWorkspaceDir, packageName, registry, npmCacheDir);
          const installedVer = readInstalledPackageVersion(pkgWorkspaceDir, packageName);
          if (!installedVer) {
            throw new Error(`安装后未在 node_modules 中找到 ${packageName}/package.json`);
          }
          knownPackageVersions.set(packageName, installedVer);
          return installedVer;
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
        }
      }
      throw lastErr ?? new Error(`无法从 npm 镜像安装依赖包 ${packageName}`);
    } finally {
      release();
    }
  })();

  packageInstallLocks.set(packageName, installTask);
  try {
    const version = await installTask;
    return { resolveDir: pkgWorkspaceDir, version };
  } finally {
    packageInstallLocks.delete(packageName);
  }
}

const DATAURL_ASSET_LOADERS: Record<string, esbuild.Loader> = {
  '.woff': 'dataurl',
  '.woff2': 'dataurl',
  '.ttf': 'dataurl',
  '.eot': 'dataurl',
  '.otf': 'dataurl',
  '.svg': 'dataurl',
  '.png': 'dataurl',
  '.jpg': 'dataurl',
  '.jpeg': 'dataurl',
  '.gif': 'dataurl',
  '.webp': 'dataurl',
  '.wasm': 'dataurl',
};

function createSingletonBridgePlugin(usedSecondaryDeps: Set<SandboxSecondaryPackage>): esbuild.Plugin {
  return {
    name: 'snap-dyn-singleton-bridge',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (VENDOR_SET.has(args.path)) {
          return { path: args.path, namespace: 'snap-vendor-bridge' };
        }
        if (SECONDARY_SET.has(args.path)) {
          usedSecondaryDeps.add(args.path as SandboxSecondaryPackage);
          return { path: args.path, namespace: 'snap-ext-bridge' };
        }
        return null;
      });

      build.onLoad({ filter: /.*/, namespace: 'snap-vendor-bridge' }, (args) => {
        if (args.path === 'clsx') {
          return {
            contents: `const m = window.__SNAP_VENDOR__["clsx"]; const fn = (m && (m.clsx || m.default)) || m; module.exports = fn; module.exports.clsx = fn; module.exports.default = fn;`,
            loader: 'js',
          };
        }
        if (args.path === 'react/jsx-dev-runtime') {
          return {
            contents: `const devRt = window.__SNAP_VENDOR__["react/jsx-dev-runtime"] || {}; const prodRt = window.__SNAP_VENDOR__["react/jsx-runtime"] || {}; const fn = typeof devRt.jsxDEV === "function" ? devRt.jsxDEV : prodRt.jsx; module.exports = { Fragment: devRt.Fragment || prodRt.Fragment, jsxDEV: fn };`,
            loader: 'js',
          };
        }
        return {
          contents: `module.exports = window.__SNAP_VENDOR__[${JSON.stringify(args.path)}];`,
          loader: 'js',
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'snap-ext-bridge' }, (args) => ({
        contents: `module.exports = (window.__SNAP_EXT__ && window.__SNAP_EXT__[${JSON.stringify(args.path)}]) || {};`,
        loader: 'js',
      }));
    },
  };
}

function buildSpecifierResolutionCandidates(parsed: ParsedNpmSpecifier): string[] {
  if (!parsed.subpath || /\.(?:js|mjs|cjs|css|json)$/i.test(parsed.specifier)) {
    return [parsed.specifier];
  }
  // 兼容类似 three/examples/jsm/controls/OrbitControls 省略 .js 后缀的写法
  return [
    parsed.specifier,
    `${parsed.specifier}.js`,
    `${parsed.specifier}.mjs`,
    `${parsed.specifier}/index.js`,
  ];
}

function formatEsbuildFailure(err: unknown): string {
  if (err && typeof err === 'object' && 'errors' in err) {
    const failure = err as esbuild.BuildFailure;
    if (Array.isArray(failure.errors) && failure.errors.length > 0) {
      return failure.errors
        .slice(0, 3)
        .map((e) => e.text)
        .join('；');
    }
  }
  return err instanceof Error ? err.message : String(err);
}

async function bundleCssOnlySpecifier(
  parsed: ParsedNpmSpecifier,
  resolveDir: string,
): Promise<{ jsCode: string; cssCode: string; externalSecondaryDeps: SandboxSecondaryPackage[] }> {
  const result = await esbuild.build({
    stdin: {
      contents: `@import ${JSON.stringify(parsed.specifier)};`,
      resolveDir,
      loader: 'css',
    },
    bundle: true,
    write: false,
    minify: true,
    platform: 'browser',
    target: ['es2022'],
    loader: DATAURL_ASSET_LOADERS,
    outfile: 'bundle.css',
    logLevel: 'silent',
  });

  const cssFile = result.outputFiles?.find((f) => f.path.endsWith('.css'));
  const cssCode = cssFile?.text ?? '';
  if (Buffer.byteLength(cssCode, 'utf8') > MAX_BUNDLE_BYTES) {
    throw new Error(`样式包 "${parsed.specifier}" 体积超过 8MB 上限`);
  }

  const jsCode = `window.__SNAP_DYN__=window.__SNAP_DYN__||{};window.__SNAP_DYN__[${JSON.stringify(parsed.specifier)}]={__esModule:true,default:{}};`;
  return { jsCode, cssCode, externalSecondaryDeps: [] };
}

async function bundleJsOrJsonSpecifier(
  parsed: ParsedNpmSpecifier,
  resolveDir: string,
): Promise<{
  jsCode: string;
  cssCode: string | null;
  externalSecondaryDeps: SandboxSecondaryPackage[];
}> {
  const candidates = buildSpecifierResolutionCandidates(parsed);
  let lastError: unknown = null;

  for (const importTarget of candidates) {
    const usedSecondaryDeps = new Set<SandboxSecondaryPackage>();
    const entrySource = `
import * as __mod from ${JSON.stringify(importTarget)};
const __keys = Object.keys(__mod);
const __hasDefault = Object.prototype.hasOwnProperty.call(__mod, 'default');
const __def = __hasDefault ? __mod.default : undefined;
let __exported;
if (__hasDefault && __keys.length === 1) {
  if ((typeof __def === 'object' && __def !== null && !Array.isArray(__def)) || typeof __def === 'function') {
    __exported = Object.assign({ __esModule: true, default: __def }, __def);
  } else {
    __exported = { __esModule: true, default: __def };
  }
} else if (__hasDefault) {
  if (typeof __def === 'object' && __def !== null && !Array.isArray(__def)) {
    __exported = Object.assign({ __esModule: true }, __def, __mod);
  } else {
    __exported = Object.assign({ __esModule: true }, __mod);
  }
} else {
  __exported = Object.assign({ __esModule: true, default: __mod }, __mod);
}
window.__SNAP_DYN__ = window.__SNAP_DYN__ || {};
window.__SNAP_DYN__[${JSON.stringify(parsed.specifier)}] = __exported;
`;

    try {
      const result = await esbuild.build({
        stdin: {
          contents: entrySource,
          resolveDir,
          loader: 'js',
        },
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        target: ['es2022'],
        minify: true,
        define: {
          'process.env.NODE_ENV': '"production"',
          global: 'globalThis',
        },
        loader: DATAURL_ASSET_LOADERS,
        plugins: [createSingletonBridgePlugin(usedSecondaryDeps)],
        outfile: 'bundle.js',
        logLevel: 'silent',
      });

      const jsFile = result.outputFiles?.find((f) => f.path.endsWith('.js'));
      const cssFile = result.outputFiles?.find((f) => f.path.endsWith('.css'));
      const jsCode = jsFile?.text ?? '';
      const cssCode = cssFile && cssFile.text.trim().length > 0 ? cssFile.text : null;

      const totalBytes =
        Buffer.byteLength(jsCode, 'utf8') + (cssCode ? Buffer.byteLength(cssCode, 'utf8') : 0);
      if (totalBytes > MAX_BUNDLE_BYTES) {
        throw new Error(
          `动态依赖 "${parsed.specifier}" 打包后体积（${(totalBytes / 1024 / 1024).toFixed(1)}MB）超出 8MB 上限`,
        );
      }

      return {
        jsCode,
        cssCode,
        externalSecondaryDeps: Array.from(usedSecondaryDeps).sort(),
      };
    } catch (err) {
      lastError = err;
      const msg = formatEsbuildFailure(err);
      // 仅在路径未命中时继续尝试补全 .js/.mjs 扩展名，其他错误直接中止
      if (!/Could not resolve/i.test(msg)) {
        break;
      }
    }
  }

  throw new Error(
    `打包浏览器依赖 "${parsed.specifier}" 失败：${formatEsbuildFailure(lastError)}`,
  );
}

/**
 * 解析并按需安装打包单个浏览器端 npm 依赖（支持子路径、CSS 与 JSON），持久化落盘至 data/pkg-cache/。
 */
export async function resolveDynamicPackage(rawSpecifier: string): Promise<DynamicPackageEntry> {
  const checked = parseNpmPackageSpecifier(rawSpecifier);
  if (!checked.ok) {
    throw new Error(checked.reason);
  }
  const parsed = checked.parsed;

  const memHit = resolvedMemoryCache.get(parsed.specifier);
  if (memHit) {
    return { ...memHit, cached: true };
  }

  const diskHit = readCachedBundleFromDisk(parsed.specifier);
  if (diskHit) {
    resolvedMemoryCache.set(parsed.specifier, diskHit);
    return diskHit;
  }

  const existingFlight = inFlightSpecifiers.get(parsed.specifier);
  if (existingFlight) {
    return existingFlight;
  }

  const task = (async () => {
    const { resolveDir, version } = await ensurePackageAvailable(parsed.packageName);
    const bundled = parsed.isCssOnly
      ? await bundleCssOnlySpecifier(parsed, resolveDir)
      : await bundleJsOrJsonSpecifier(parsed, resolveDir);

    const bundleKey = sha256Hex(`${BUNDLE_CACHE_VERSION}|${parsed.specifier}|${version}`, 24);
    const { bundlesDir, refsDir } = getCacheSubdirs();

    writeFileAtomic(path.join(bundlesDir, `${bundleKey}.js`), bundled.jsCode);
    if (bundled.cssCode !== null) {
      writeFileAtomic(path.join(bundlesDir, `${bundleKey}.css`), bundled.cssCode);
    }

    const meta: StoredBundleMeta = {
      version: BUNDLE_CACHE_VERSION,
      specifier: parsed.specifier,
      packageName: parsed.packageName,
      resolvedVersion: version,
      bundleKey,
      hasCss: bundled.cssCode !== null,
      isCssOnly: parsed.isCssOnly,
      externalSecondaryDeps: bundled.externalSecondaryDeps,
      createdAt: Date.now(),
    };
    writeFileAtomic(path.join(bundlesDir, `${bundleKey}.meta.json`), JSON.stringify(meta));

    const specHash = sha256Hex(`${BUNDLE_CACHE_VERSION}|${parsed.specifier}`, 24);
    const ref: StoredSpecifierRef = {
      version: BUNDLE_CACHE_VERSION,
      specifier: parsed.specifier,
      packageName: parsed.packageName,
      resolvedVersion: version,
      bundleKey,
    };
    writeFileAtomic(path.join(refsDir, `${specHash}.json`), JSON.stringify(ref));

    const entry = toDynamicPackageEntry(meta, false);
    resolvedMemoryCache.set(parsed.specifier, { ...entry, cached: true });
    return entry;
  })();

  inFlightSpecifiers.set(parsed.specifier, task);
  try {
    return await task;
  } finally {
    inFlightSpecifiers.delete(parsed.specifier);
  }
}

/**
 * 批量并发解析动态 npm 依赖，返回每个成功条目与单条失败明细（永不因单个坏包导致整批崩溃）。
 */
export async function resolveDynamicPackages(
  specifiers: string[],
): Promise<ResolvePackagesResponse> {
  const unique = Array.from(new Set(specifiers.map((s) => s.trim()).filter(Boolean))).slice(0, 15);
  const packages: Record<string, DynamicPackageEntry> = {};
  const errors: Record<string, string> = {};

  await Promise.all(
    unique.map(async (spec) => {
      try {
        const entry = await resolveDynamicPackage(spec);
        packages[spec] = entry;
      } catch (err) {
        errors[spec] = err instanceof Error ? err.message : String(err);
      }
    }),
  );

  return Object.keys(errors).length > 0 ? { packages, errors } : { packages };
}

/**
 * 读取已缓存的动态包浏览器产物（bundle.js 或 bundle.css），供公开静态路由与 Render Critic 本地服务直出。
 */
export function readDynamicPackageBundle(
  bundleKey: string,
  kind: 'js' | 'css',
): { content: Buffer; contentType: string; etag: string } | null {
  if (!BUNDLE_KEY_RE.test(bundleKey)) {
    return null;
  }
  const { bundlesDir } = getCacheSubdirs();
  const filePath = path.join(bundlesDir, `${bundleKey}.${kind}`);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const content = fs.readFileSync(filePath);
    const etag = `"pkg-${bundleKey}-${kind}-${stat.size.toString(16)}"`;
    return {
      content,
      contentType:
        kind === 'css'
          ? 'text/css; charset=utf-8'
          : 'application/javascript; charset=utf-8',
      etag,
    };
  } catch {
    return null;
  }
}

/**
 * 查询动态包在本地缓存或主工程中的实际版本，用于 ZIP / GitHub 导出自动生成准确 package.json 依赖版本。
 */
export function getCachedPackageVersion(packageName: string): string | null {
  const mem = knownPackageVersions.get(packageName);
  if (mem) return mem;

  const projectVer = readInstalledPackageVersion(resolveProjectRoot(), packageName);
  if (projectVer) {
    knownPackageVersions.set(packageName, projectVer);
    return projectVer;
  }

  try {
    const { storeDir } = getCacheSubdirs();
    const pkgWorkspaceDir = path.join(storeDir, toSafePackageDirName(packageName));
    const storeVer = readInstalledPackageVersion(pkgWorkspaceDir, packageName);
    if (storeVer) {
      knownPackageVersions.set(packageName, storeVer);
      return storeVer;
    }
  } catch {
    // 忽略目录未初始化异常
  }
  return null;
}
