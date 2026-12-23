import * as esbuild from 'esbuild';
import {
  SANDBOX_SECONDARY_PACKAGES,
  SANDBOX_VENDOR_PACKAGES,
  getDefaultEntryFile,
  parseNpmPackageSpecifier,
  resolveBuiltinUiKitImport,
  transformVueSfc,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import { resolveDynamicPackage } from './dynamicPackageService.js';

const VENDOR_SET = new Set<string>([...SANDBOX_VENDOR_PACKAGES, ...SANDBOX_SECONDARY_PACKAGES]);

const IGNORED_EXTENSIONS = new Set([
  '.py',
  '.go',
  '.mod',
  '.md',
  '.txt',
  '.toml',
  '.yaml',
  '.yml',
]);

export type VerifyQualityMode = 'agent' | 'warn_only' | 'off';

export interface TechAuthenticitySpec {
  label: string;
  requiredSignals: RegExp[];
  guidance: string;
}

export interface VerifyBuildInput {
  files: Map<string, string> | Array<{ path: string; content: string }>;
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile?: string | null;
  qualityMode?: VerifyQualityMode;
  /** 已在本次预检前经 Prettier 自动格式化过的文件路径集合，避免合法不可拆长行引发无意义重写 */
  autoFormattedPaths?: ReadonlySet<string>;
  /** 站点是否已配置 AI 生图或图库检索服务 */
  hasMediaServiceConfigured?: boolean;
  /** 本轮目标品类是否强依赖真实摄影图 */
  expectsRealPhotography?: boolean;
  /** 是否允许本轮因缺少真实摄影图触发一次阻塞（调用方按 run 最多允许 1 次，防止上游故障死循环） */
  allowMediaMissingBlock?: boolean;
  /** 专业引擎/技术真实性闸门（防 3D/地图/图谱/物理/音频被静态图或 CSS 假实现敷衍） */
  techAuthenticitySpec?: TechAuthenticitySpec | null;
  /** 是否允许本轮因技术真实性不达标触发一次阻塞（按 run 最多允许 1 次） */
  allowTechAuthenticityBlock?: boolean;
  /** 是否允许动态按需安装并打包浏览器端 npm 依赖（默认 true） */
  allowDynamicPackages?: boolean;
}

export interface VerifyBuildResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  entryFile: string;
  durationMs: number;
  resolvedDynamicPackages?: string[];
}

const NEUTRAL_UI_SYMBOLS = new Set([
  '✓',
  '✔',
  '✕',
  '✖',
  '✗',
  '⚠',
  '⚡',
  '★',
  '☆',
  '♥',
  '❤',
  '•',
  '·',
  '→',
  '←',
  '↑',
  '↓',
  '▲',
  '▼',
  '▶',
  '◀',
  '●',
  '○',
  '■',
  '□',
  '◆',
  '◇',
  '©',
  '®',
  '™',
  'ℹ',
  '⚙',
  '✦',
  '✧',
  '✳',
  '✴',
]);

const SANDBOX_ORIGIN_GUARD_RE =
  /(?:location\.origin\s*===?\s*['"]null['"]|location\.protocol\s*===?\s*['"]about:['"]|__SNAP_SANDBOX__|window\.origin\s*===?\s*['"]null['"])/i;

const LOOPBACK_URL_RE = /(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0)(?::\d+)?\b/i;
const NETWORK_CALL_RE = /\b(?:fetch|EventSource|WebSocket)\s*\(/;
const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const TEXT_STROKE_RE = /(?:-webkit-text-stroke|WebkitTextStroke|(?<![a-zA-Z-])text-stroke)\s*[:=]/i;
const STUB_PLACEHOLDER_RE =
  /(?:敬请期待|即将上线|功能开发中|暂未开放|\bComing\s+Soon\b|\bUnder\s+Construction\b|\b(?:TODO|FIXME)\s*[:：])/i;
const EMPTY_ONCLICK_RE = /\bonClick\s*=\s*\{\s*\(\s*\)\s*=>\s*\{\s*\}\s*\}/;
const LARGE_SVG_CLASS_RE =
  /\b(?:w-full|h-full|aspect-(?:\[[^\]]+\]|\w+)|[wh]-(?:48|52|56|60|64|72|80|96|\[(?:1[89]\d|[2-9]\d{2}|\d{4})px\]))\b/;

function isLargeInlineSvgTag(attrs: string): boolean {
  if (LARGE_SVG_CLASS_RE.test(attrs)) {
    return true;
  }
  const vbMatch = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(attrs);
  if (vbMatch) {
    const vbW = Number(vbMatch[1]);
    const vbH = Number(vbMatch[2]);
    if ((Number.isFinite(vbW) && vbW >= 180) || (Number.isFinite(vbH) && vbH >= 180)) {
      return true;
    }
  }
  const wMatch = /\bwidth\s*=\s*(?:["'](\d+)(?:px)?["']|\{\s*(\d+)\s*\})/i.exec(attrs);
  const hMatch = /\bheight\s*=\s*(?:["'](\d+)(?:px)?["']|\{\s*(\d+)\s*\})/i.exec(attrs);
  const w = Number(wMatch?.[1] ?? wMatch?.[2] ?? 0);
  const h = Number(hMatch?.[1] ?? hMatch?.[2] ?? 0);
  return w >= 180 || h >= 180;
}

function countSvgScenePrimitives(svgBody: string): number {
  const withoutDefs = svgBody
    .replace(/<(?:defs|pattern|clipPath|mask)\b[\s\S]*?<\/(?:defs|pattern|clipPath|mask)>/gi, ' ');
  const directMatches = withoutDefs.match(
    /<(?:rect|circle|ellipse|polygon|polyline|path|line)\b/gi,
  );
  let count = directMatches ? directMatches.length : 0;
  // 捕获用 Array.from(...).map(...) 批量生成点阵/火柴人几何图元的写法
  if (/\.map\s*\(/.test(withoutDefs) && /<(?:circle|rect|ellipse|polygon|line|path)\b/i.test(withoutDefs)) {
    count += 8;
  }
  return count;
}

export interface StaticQualityCheckOptions {
  autoFormattedPaths?: ReadonlySet<string>;
  hasMediaServiceConfigured?: boolean;
  expectsRealPhotography?: boolean;
  allowMediaMissingBlock?: boolean;
  techAuthenticitySpec?: TechAuthenticitySpec | null;
  allowTechAuthenticityBlock?: boolean;
}

function stripBlobLiteralsForLineMetrics(source: string): string {
  return source
    .replace(/data:[a-z0-9.+-]+\/[a-z0-9.+-]+[^"'`\s)]*/gi, 'data:BLOB')
    .replace(/\bd\s*=\s*(?:"[^"\r\n]{40,}"|'[^'\r\n]{40,}'|\{`[^`\r\n]{40,}`\})/g, 'd="SVG_PATH"')
    .replace(/\bpoints\s*=\s*(?:"[^"\r\n]{40,}"|'[^'\r\n]{40,}')/g, 'points="SVG_POINTS"');
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, '$1 ');
}

function extractPictorialEmojis(text: string): string[] {
  const matches = text.match(/\p{Extended_Pictographic}/gu);
  if (!matches) return [];
  return matches.filter((ch) => !NEUTRAL_UI_SYMBOLS.has(ch));
}

function hasCodeCompressionSignal(cleaned: string, filePath: string): boolean {
  const lines = cleaned.split(/\r?\n/);
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.css')) {
    return lines.some((line) => (line.match(/\{[^}]+\}/g)?.length ?? 0) >= 4);
  }
  for (const line of lines) {
    if (line.length < 180) continue;
    if (
      /;\s*(?:const|let|var|return|function|export|import|if|for|while|switch)\b/.test(line) ||
      /(?:<\/[A-Za-z][^>]*>\s*<[A-Za-z][^>]*>){2,}/.test(line) ||
      (line.length > 360 && /<[A-Za-z][^>]*>.*<\/[A-Za-z][^>]*>/.test(line))
    ) {
      return true;
    }
  }
  return false;
}

export interface MinifiedFileDetection {
  isMinified: boolean;
  isWholeFileDense: boolean;
  byteLen: number;
  lineCount: number;
  avgChars: number;
  offendingLines: Array<{ lineNo: number; length: number }>;
}

/**
 * 判断代码/样式文件是否被压缩为超长密排单行（与 Prettier 自动格式化器共享同一判定标准）。
 */
export function detectMinifiedCodeFile(filePath: string, content: string): MinifiedFileDetection {
  const lower = filePath.toLowerCase();
  const isCodeFile = /\.(?:tsx|ts|jsx|js|mjs|vue|html)$/i.test(lower);
  const isCssFile = lower.endsWith('.css');
  if ((!isCodeFile && !isCssFile) || /\.min\.(?:js|css)$/i.test(lower)) {
    return {
      isMinified: false,
      isWholeFileDense: false,
      byteLen: 0,
      lineCount: 0,
      avgChars: 0,
      offendingLines: [],
    };
  }

  const cleaned = stripBlobLiteralsForLineMetrics(content);
  const byteLen = Buffer.byteLength(cleaned, 'utf8');
  if (byteLen <= 2000) {
    return {
      isMinified: false,
      isWholeFileDense: false,
      byteLen,
      lineCount: 0,
      avgChars: 0,
      offendingLines: [],
    };
  }

  const rawLines = cleaned.split(/\r?\n/);
  const nonEmptyEntries: Array<{ lineNo: number; line: string }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] ?? '';
    if (line.trim().length > 0) {
      nonEmptyEntries.push({ lineNo: i + 1, line });
    }
  }
  const lineCount = Math.max(1, nonEmptyEntries.length);
  const avgChars = Math.round(cleaned.length / lineCount);
  const compressedLongLines = nonEmptyEntries.filter(
    ({ line }) =>
      line.length > 900 &&
      (/(?:;\s*(?:const|let|var|return|function|export|import|if|for)\b|(?:<\/[A-Za-z][^>]*>\s*<[A-Za-z][^>]*>){3,})/.test(
        line,
      ) ||
        (isCssFile && (line.match(/\{[^}]+\}/g)?.length ?? 0) >= 4)),
  );
  const isWholeFileDense = avgChars > 180 && hasCodeCompressionSignal(cleaned, filePath);
  const isMinified =
    isWholeFileDense ||
    compressedLongLines.length >= 2 ||
    (compressedLongLines.length >= 1 && lineCount <= 35);

  const offendingEntries = (
    compressedLongLines.length > 0
      ? compressedLongLines
      : [...nonEmptyEntries]
          .filter((e) => e.line.length >= 240)
          .sort((a, b) => b.line.length - a.line.length)
  ).slice(0, 5);

  return {
    isMinified,
    isWholeFileDense,
    byteLen,
    lineCount,
    avgChars,
    offendingLines: offendingEntries.map((e) => ({ lineNo: e.lineNo, length: e.line.length })),
  };
}

/**
 * 零磁盘、确定性静态质量门禁（<5ms），捕获单行压缩源码、未做沙箱判断的本地 fetch、
 * Emoji 充当大图/头像、Recharts 无高度塌陷以及过度框套框/缺少根背景问题。
 */
export function runStaticQualityChecks(
  fileMap: Map<string, string>,
  resolvedEntry: string,
  backendStack: BackendStack,
  qualityMode: VerifyQualityMode = 'warn_only',
  optionsOrAutoFormatted?: ReadonlySet<string> | StaticQualityCheckOptions,
): {
  qualityErrors: string[];
  qualityWarnings: string[];
} {
  if (qualityMode === 'off') {
    return { qualityErrors: [], qualityWarnings: [] };
  }

  const options: StaticQualityCheckOptions =
    optionsOrAutoFormatted && 'has' in optionsOrAutoFormatted
      ? { autoFormattedPaths: optionsOrAutoFormatted }
      : (optionsOrAutoFormatted ?? {});
  const autoFormattedPaths = options.autoFormattedPaths;

  const qualityErrors: string[] = [];
  const qualityWarnings: string[] = [];
  const pushBlockingOrWarn = (msg: string, blockInAgent: boolean) => {
    if (qualityMode === 'agent' && blockInAgent) {
      qualityErrors.push(msg);
    } else {
      qualityWarnings.push(msg);
    }
  };

  // 用于 emoji-as-media、真实媒体资产与中文排版跨文件聚合
  const distinctPictorialEmojis = new Set<string>();
  const largeDisplayEmojiHits: string[] = [];
  const mediaFieldEmojiHits: string[] = [];
  const svgSceneHits: string[] = [];
  const cjkStrokeHits: string[] = [];
  const stubIncompleteHits: string[] = [];
  let workspaceHasCjk = false;
  let workspaceHasSnapAsset = false;

  for (const content of fileMap.values()) {
    if (!workspaceHasCjk && CJK_CHAR_RE.test(content)) {
      workspaceHasCjk = true;
    }
    if (!workspaceHasSnapAsset && content.includes('/__snap_asset__/')) {
      workspaceHasSnapAsset = true;
    }
  }

  // 用于硬边框密度 & 根背景检测
  let totalBoxBorders = 0;
  let totalContainers = 0;
  let hasAnyExplicitBackground = false;

  for (const [filePath, content] of fileMap.entries()) {
    const lower = filePath.toLowerCase();
    const isCodeFile = /\.(?:tsx|ts|jsx|js|mjs|vue|html)$/i.test(lower);
    const isCssFile = lower.endsWith('.css');
    const isMarkupFile = /\.(?:tsx|jsx|vue|html)$/i.test(lower);

    // 1. 单行压缩 / 畸形密排文件守卫（避免误伤正常多行 Tailwind 长行，并精确报告违规行号）
    const minifiedCheck = detectMinifiedCodeFile(filePath, content);
    if (minifiedCheck.isMinified) {
      const lineLocHint =
        minifiedCheck.offendingLines.length > 0
          ? `；超长行：${minifiedCheck.offendingLines.map((e) => `L${e.lineNo}(${e.length}字符)`).join('、')}`
          : '';
      const fixAction =
        !minifiedCheck.isWholeFileDense && minifiedCheck.offendingLines.length > 0
          ? '请仅使用 `replace_lines` 或 `patch_file` 对上述超长行拆行，无需重写整个文件。'
          : '请重新格式化为清晰的多行缩进代码，并按职责拆分独立组件或数据模块。';
      const alreadyAutoFormatted = Boolean(autoFormattedPaths?.has(filePath));
      pushBlockingOrWarn(
        `[QUALITY:MINIFIED] ${filePath} 疑似被压缩成超长单行（${minifiedCheck.byteLen} 字节 / ${minifiedCheck.lineCount} 行，均行 ${minifiedCheck.avgChars} 字符${lineLocHint}）。${fixAction}`,
        !alreadyAutoFormatted,
      );
    }

    // 2. 全栈离线沙箱 CSP 违规 fetch 守卫
    if (isCodeFile) {
      const uncommented = stripJsComments(content);
      if (
        LOOPBACK_URL_RE.test(uncommented) &&
        NETWORK_CALL_RE.test(uncommented) &&
        !SANDBOX_ORIGIN_GUARD_RE.test(uncommented)
      ) {
        const lines = content.split(/\r?\n/);
        const hitLineIdx = lines.findIndex(
          (l) => LOOPBACK_URL_RE.test(l) || NETWORK_CALL_RE.test(l),
        );
        const lineHint = hitLineIdx >= 0 ? `:${hitLineIdx + 1}` : '';
        pushBlockingOrWarn(
          `[QUALITY:CSP_FETCH] ${filePath}${lineHint} 直接向 localhost/127.0.0.1 发起网络请求但缺少离线沙箱检测，将在预览沙箱触发 CSP connect-src 'none' 报错。请在调用 fetch 前先判断 const IS_OFFLINE_SANDBOX = typeof window !== 'undefined' && (window.location.origin === 'null' || window.location.protocol === 'about:' || Boolean((window as unknown as Record<string, unknown>).__SNAP_SANDBOX__)); 并在沙箱内直接返回内存 Mock 数据。`,
          backendStack !== 'none',
        );
      }
    }

    // 3. Emoji 充当大图/产品图/头像守卫
    if (isCodeFile) {
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        const emojis = extractPictorialEmojis(line);
        if (emojis.length === 0) continue;
        for (const e of emojis) {
          distinctPictorialEmojis.add(e);
        }

        const prevLine = i > 0 ? (lines[i - 1] ?? '') : '';
        const largeTextRe = /\btext-(?:[3-9]xl|\[(?:3[2-9]|[4-9]\d|\d{3})px\])\b/;
        if (
          largeTextRe.test(line) ||
          (largeTextRe.test(prevLine) && /^\s*(?:<span[^>]*>)?\p{Extended_Pictographic}/u.test(line))
        ) {
          if (largeDisplayEmojiHits.length < 4) {
            largeDisplayEmojiHits.push(`${filePath}:${i + 1}(${emojis[0]})`);
          }
        }

        if (
          /\b(?:image|img|photo|avatar|cover|thumbnail|thumb|poster|banner|picture|emojiIcon)\s*[:=]\s*['"`][^'"`\n]*\p{Extended_Pictographic}/iu.test(
            line,
          )
        ) {
          if (mediaFieldEmojiHits.length < 6) {
            mediaFieldEmojiHits.push(`${filePath}:${i + 1}(${emojis[0]})`);
          }
        }
      }
    }

    // 4. Recharts ResponsiveContainer 无明确父高度塌陷守卫
    if (isCodeFile && /\bResponsiveContainer\b/.test(content)) {
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        const rcIdx = line.indexOf('<ResponsiveContainer');
        if (rcIdx === -1) continue;

        // 读取可能跨行的 <ResponsiveContainer ...> 开始标签
        let tagSlice = line.slice(rcIdx);
        for (let k = 1; k <= 3 && !tagSlice.includes('>') && i + k < lines.length; k++) {
          tagSlice += ' ' + (lines[i + k] ?? '');
        }
        const closeAngle = tagSlice.indexOf('>');
        const openTag = closeAngle !== -1 ? tagSlice.slice(0, closeAngle + 1) : tagSlice;

        const hasNumericHeightProp =
          /\bheight\s*=\s*(?:\{\s*\d+(?:\.\d+)?\s*\}|["']\d+(?:px)?["'])/.test(openTag);
        if (hasNumericHeightProp) continue;

        // 检查直接父容器（向上回溯至最近一层非自闭合外层容器，避免被祖父级 min-h-screen 误判放行）
        let parentContext = '';
        for (let back = 1; back <= 4 && i - back >= 0; back++) {
          const prev = lines[i - back] ?? '';
          parentContext = `${prev}\n${parentContext}`;
          if (/<(?:div|section|article|main|aside|figure|card)\b/i.test(prev)) {
            break;
          }
        }
        const hasExplicitParentHeight =
          /(?<![-\w])(?:h-(?:\d+(?:\.\d+)?|\[[^\]]+\]|screen|dvh|svh)|min-h-(?:\d+|\[[^\]]+\])|aspect-(?:\w+|\[[^\]]+\]))(?![-\w])/.test(
            parentContext,
          ) || /\bheight\s*:\s*(?:\d+|['"]\d+(?:\.\d+)?(?:px|rem|em|vh)['"])/.test(parentContext);

        if (!hasExplicitParentHeight) {
          qualityWarnings.push(
            `[QUALITY:RECHARTS_HEIGHT] ${filePath}:${i + 1} 使用 <ResponsiveContainer> 但未检测到明确高度，预览时图表高度可能塌陷为 0。请为直接父容器设置固定高度（如 className="h-72 w-full min-w-0"）或传入数值高度（如 height={280}）。`,
          );
        }
      }
    }

    // 5a. 根背景存在性检测（扫描入口与所有 CSS）
    if (filePath === resolvedEntry || isCssFile) {
      if (
        /\bbg-(?:background|card|surface|canvas|zinc|slate|gray|neutral|stone|white|black|amber|orange|rose|emerald|teal|indigo|violet|blue|sky|cyan|red|yellow|lime|green|purple|pink|fuchsia|gradient|\[)/i.test(
          content,
        ) ||
        /\bbackground(?:-color)?\s*:/i.test(content)
      ) {
        hasAnyExplicitBackground = true;
      }
    }

    // 5b. 过度盒状硬边框密度提示（仅统计完整盒边框 token，排除单边 border-b/t/l/r 与颜色 token）
    if (isMarkupFile) {
      const containerMatches = content.match(/<(?:div|section|article|aside|li|main|header|footer)\b/gi);
      totalContainers += containerMatches ? containerMatches.length : 0;

      for (const m of content.matchAll(/\b(?:className|class)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g)) {
        const cls = m[1] ?? m[2] ?? m[3] ?? '';
        const tokens = cls.split(/\s+/);
        for (const rawTok of tokens) {
          const baseTok = rawTok.includes(':') ? rawTok.slice(rawTok.lastIndexOf(':') + 1) : rawTok;
          if (baseTok === 'border' || baseTok === 'border-2' || baseTok === 'border-4') {
            totalBoxBorders += 1;
          }
        }
      }
    }

    // 6. 大尺寸手绘内联 <svg> 场景/插画假写真门禁（排除 d3 图表与 <=5 图元的极简品牌标/波浪线）
    if (isMarkupFile && content.includes('<svg') && !/\bfrom\s+['"]d3['"]/.test(content)) {
      const svgRe = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi;
      let svgMatch: RegExpExecArray | null;
      while ((svgMatch = svgRe.exec(content)) !== null) {
        const attrs = svgMatch[1] ?? '';
        const body = svgMatch[2] ?? '';
        if (!isLargeInlineSvgTag(attrs)) continue;
        const primCount = countSvgScenePrimitives(body);
        if (primCount >= 6) {
          if (svgSceneHits.length < 4) {
            svgSceneHits.push(`${filePath}(${primCount}个图元)`);
          }
          break;
        }
      }
    }

    // 7. 中文大标题 -webkit-text-stroke 描边门禁（会导致中文笔画黏连发糊）
    if ((isCodeFile || isCssFile) && workspaceHasCjk && TEXT_STROKE_RE.test(content)) {
      if (cjkStrokeHits.length < 4) {
        cjkStrokeHits.push(filePath);
      }
    }

    // 8. 半成品占位符（敬请期待/TODO/空 onClick）门禁
    if (isMarkupFile) {
      const uncommented = stripJsComments(content);
      const stubMatch = STUB_PLACEHOLDER_RE.exec(uncommented);
      if (stubMatch && stubIncompleteHits.length < 4) {
        stubIncompleteHits.push(`${filePath}(发现占位文案「${stubMatch[0]}」)`);
      } else if (EMPTY_ONCLICK_RE.test(uncommented) && stubIncompleteHits.length < 4) {
        stubIncompleteHits.push(`${filePath}(存在空实现 onClick={() => {}})`);
      }
    }
  }

  if (svgSceneHits.length > 0) {
    pushBlockingOrWarn(
      `[QUALITY:SVG_SCENE_ART] 检测到在 ${svgSceneHits.join('、')} 中手绘大尺寸内联 <svg> 场景/插画充当主视觉或配图，极易呈现廉价简笔画质感。严禁手绘 SVG 冒充照片或海报：请改用 generate_image / search_stock_image 生成真实摄影图（/__snap_asset__/...）或已预生成的真实图片并配合 object-cover 渲染，小图标统一用 lucide-react。`,
      true,
    );
  }

  if (cjkStrokeHits.length > 0) {
    pushBlockingOrWarn(
      `[QUALITY:CJK_TYPOGRAPHY] 检测到在中文页面 ${cjkStrokeHits.join('、')} 中使用了 -webkit-text-stroke / text-stroke 文字描边，会导致中文笔画黏连发糊。请移除文字描边属性，改用高对比纯色填充、字重与 tracking-tight text-balance 建立视觉层级。`,
      true,
    );
  }

  if (stubIncompleteHits.length > 0) {
    pushBlockingOrWarn(
      `[QUALITY:STUB_INCOMPLETE] 检测到半成品占位实现：${stubIncompleteHits.join('、')}。请补齐真实可用的功能逻辑、丰满数据与状态反馈，彻底消除空按钮与「敬请期待/TODO」占位符。`,
      true,
    );
  }

  if (
    options.hasMediaServiceConfigured &&
    options.expectsRealPhotography &&
    options.allowMediaMissingBlock &&
    !workspaceHasSnapAsset
  ) {
    pushBlockingOrWarn(
      `[QUALITY:MEDIA_MISSING] 当前站点已配置真实生图/图库服务且本品类属于强视觉摄影场景，但工作区尚未使用任何真实图片（/__snap_asset__/...）。请立即在同一轮并行调用 2~3 次 generate_image（或 search_stock_image）生成高质量摄影图并写入 Hero 与核心展示卡片的 <img src="..." className="object-cover" />，完成后重新调用 verify_build。`,
      true,
    );
  }

  if (options.techAuthenticitySpec && options.allowTechAuthenticityBlock) {
    const combinedCode = Array.from(fileMap.entries())
      .filter(([p]) => /\.(?:tsx|ts|jsx|js|mjs|vue|html)$/i.test(p))
      .map(([, c]) => stripJsComments(c))
      .join('\n');
    const hasAuthenticTechSignal = options.techAuthenticitySpec.requiredSignals.some((re) =>
      re.test(combinedCode),
    );
    if (!hasAuthenticTechSignal) {
      pushBlockingOrWarn(
        `[QUALITY:TECH_AUTHENTICITY] 当前需求属于「${options.techAuthenticitySpec.label}」专业技术场景，但工作区源码未检测到对应的真实图形/引擎实现（严禁用平面 <img> 套 CSS 旋转、静态方块或手绘简笔画敷衍）。${options.techAuthenticitySpec.guidance}`,
        true,
      );
    }
  }

  if (
    largeDisplayEmojiHits.length >= 1 ||
    mediaFieldEmojiHits.length >= 3 ||
    distinctPictorialEmojis.size >= 6
  ) {
    const samples = Array.from(distinctPictorialEmojis).slice(0, 6).join(' ');
    const locs = [...largeDisplayEmojiHits, ...mediaFieldEmojiHits].slice(0, 4).join('、');
    qualityWarnings.push(
      `[QUALITY:EMOJI_MEDIA] 检测到使用裸 Emoji（${samples}）充当视觉展示或配图${locs ? `（${locs}）` : ''}。建议改用真实摄影图片（generate_image / /__snap_asset__/...）、/placeholder.svg 或 lucide-react 图标以提升专业质感。`,
    );
  }

  if (resolvedEntry && !hasAnyExplicitBackground) {
    qualityWarnings.push(
      `[QUALITY:ROOT_BG] 入口文件 ${resolvedEntry} 及样式表未检测到显式页面底色，建议为根容器补充明确背景（如 bg-background 或主题底色）防止默认白底穿帮。`,
    );
  }

  if (totalBoxBorders >= 18 && totalContainers > 0 && totalBoxBorders / totalContainers > 0.35) {
    qualityWarnings.push(
      `[QUALITY:BORDER_DENSITY] 页面包含较多全盒状硬边框（${totalBoxBorders} 处边框 / ${totalContainers} 个容器），建议改用背景表面阶梯、留白与柔和阴影表达层次，减少框套框线框感。`,
    );
  }

  return { qualityErrors, qualityWarnings };
}

function normalizePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function dirname(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function joinPath(baseDir: string, relativePath: string): string {
  const cleanRel = relativePath.split(/[?#]/)[0] ?? '';
  const parts = (baseDir ? `${baseDir}/${cleanRel}` : cleanRel).split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function shouldIgnoreForFrontendBuild(normalizedPath: string): boolean {
  if (!normalizedPath || normalizedPath.startsWith('backend/')) {
    return true;
  }
  const lower = normalizedPath.toLowerCase();
  const baseName = lower.slice(lower.lastIndexOf('/') + 1);
  if (baseName === '.env.example') {
    return true;
  }
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx > 0) {
    const ext = baseName.slice(dotIdx);
    if (IGNORED_EXTENSIONS.has(ext)) {
      return true;
    }
  }
  return false;
}

function buildFrontendFileMap(
  inputFiles: Map<string, string> | Array<{ path: string; content: string }>,
): Map<string, string> {
  const map = new Map<string, string>();
  const entries =
    inputFiles instanceof Map
      ? Array.from(inputFiles.entries())
      : inputFiles.map((f) => [f.path, f.content] as const);

  for (const [rawPath, content] of entries) {
    const normalized = normalizePath(rawPath);
    if (shouldIgnoreForFrontendBuild(normalized)) {
      continue;
    }
    map.set(normalized, content);
  }
  return map;
}

function detectFrontendRoot(
  fileMap: Map<string, string>,
  entryFile: string,
  backendStack: BackendStack,
): string {
  const normalizedEntry = normalizePath(entryFile);
  if (normalizedEntry.startsWith('frontend/')) {
    return 'frontend/';
  }
  if (backendStack !== 'none') {
    for (const key of fileMap.keys()) {
      if (key.startsWith('frontend/')) {
        return 'frontend/';
      }
    }
  }
  return '';
}

function resolveVirtualPath(fileMap: Map<string, string>, candidateBase: string): string | null {
  const normalized = normalizePath(candidateBase);
  if (fileMap.has(normalized)) {
    return normalized;
  }

  const extensions = [
    '.tsx',
    '.ts',
    '.jsx',
    '.js',
    '.mjs',
    '.vue',
    '.css',
    '.json',
    '/index.tsx',
    '/index.ts',
    '/index.jsx',
    '/index.js',
    '/index.vue',
  ];

  for (const ext of extensions) {
    const withExt = `${normalized}${ext}`;
    if (fileMap.has(withExt)) {
      return withExt;
    }
  }
  return null;
}

function resolveEntryPath(
  fileMap: Map<string, string>,
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  requestedEntry?: string | null,
): string | null {
  const candidates: string[] = [];
  if (requestedEntry && requestedEntry.trim()) {
    candidates.push(normalizePath(requestedEntry));
  }
  candidates.push(normalizePath(getDefaultEntryFile(frontendStack, backendStack)));

  if (frontendStack === 'html') {
    candidates.push('index.html', 'frontend/index.html');
  } else if (frontendStack === 'vue-ts') {
    candidates.push(
      'src/App.ts',
      'frontend/src/App.ts',
      'src/App.vue',
      'frontend/src/App.vue',
      'src/main.ts',
      'frontend/src/main.ts',
    );
  } else {
    candidates.push(
      'src/App.tsx',
      'frontend/src/App.tsx',
      'src/App.jsx',
      'frontend/src/App.jsx',
      'src/main.tsx',
      'frontend/src/main.tsx',
      'src/main.jsx',
      'frontend/src/main.jsx',
    );
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    const hit = resolveVirtualPath(fileMap, candidate);
    if (hit) {
      return hit;
    }
  }

  for (const key of fileMap.keys()) {
    if (frontendStack === 'html' && key.toLowerCase().endsWith('.html')) {
      return key;
    }
    if (frontendStack !== 'html' && /\.(tsx|ts|jsx|js|mjs|vue)$/i.test(key)) {
      return key;
    }
  }

  return null;
}

function getLoaderFromPath(filePath: string): esbuild.Loader {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts')) return 'ts';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.json')) return 'json';
  return 'js';
}

function formatEsbuildMessage(msg: esbuild.Message): string {
  const loc = msg.location
    ? `[${msg.location.file}:${msg.location.line}:${msg.location.column}] `
    : '';
  const preview = msg.location?.lineText ? ` | ${msg.location.lineText.trim().slice(0, 120)}` : '';
  return `${loc}${msg.text}${preview}`;
}

async function verifyHtmlStack(
  fileMap: Map<string, string>,
  entryPath: string,
  backendStack: BackendStack,
  qualityMode: VerifyQualityMode,
  qualityOptions: StaticQualityCheckOptions,
  startTime: number,
): Promise<VerifyBuildResult> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const rawHtml = fileMap.get(entryPath) ?? '';
  if (!rawHtml.trim()) {
    errors.push(`入口 HTML 文件 ${entryPath} 内容为空`);
  }

  const entryDir = dirname(entryPath);

  // 1. 校验相对路径 <link rel="stylesheet" href="...">
  const linkRegex = /<link\b([^>]*?)href=["']([^"']+)["']([^>]*?)>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(rawHtml)) !== null) {
    const attrs = `${linkMatch[1] ?? ''} ${linkMatch[3] ?? ''}`;
    const href = (linkMatch[2] ?? '').trim();
    if (!/rel=["']stylesheet["']/i.test(attrs)) continue;
    if (!href || /^(?:https?:|data:|\/\/|#)/i.test(href)) continue;
    const targetPath = joinPath(entryDir, href);
    if (!fileMap.has(targetPath)) {
      errors.push(`${entryPath} 引用的样式文件不存在：${href}（期望路径：${targetPath}）`);
    }
  }

  // 2. 校验相对路径 <script src="...">
  const scriptSrcRegex = /<script\b([^>]*?)src=["']([^"']+)["']([^>]*?)>/gi;
  let scriptSrcMatch: RegExpExecArray | null;
  while ((scriptSrcMatch = scriptSrcRegex.exec(rawHtml)) !== null) {
    const src = (scriptSrcMatch[2] ?? '').trim();
    if (!src || /^(?:https?:|data:|\/\/)/i.test(src)) continue;
    const targetPath = joinPath(entryDir, src);
    if (!fileMap.has(targetPath)) {
      errors.push(`${entryPath} 引用的脚本文件不存在：${src}（期望路径：${targetPath}）`);
    }
  }

  // 3. 对入口 HTML 内的可执行内联 <script> 做语法预检
  const inlineScriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let inlineIdx = 0;
  let inlineMatch: RegExpExecArray | null;
  while ((inlineMatch = inlineScriptRegex.exec(rawHtml)) !== null) {
    const attrs = inlineMatch[1] ?? '';
    const body = inlineMatch[2] ?? '';
    if (/\bsrc\s*=/i.test(attrs) || !body.trim()) continue;
    const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const scriptType = typeMatch?.[1]?.trim().toLowerCase() ?? '';
    if (
      scriptType &&
      scriptType !== 'text/javascript' &&
      scriptType !== 'application/javascript' &&
      scriptType !== 'module'
    ) {
      continue;
    }
    inlineIdx += 1;
    try {
      const res = await esbuild.transform(body, {
        loader: 'js',
        target: 'es2022',
        sourcefile: `${entryPath}#inline-script-${inlineIdx}.js`,
      });
      for (const w of res.warnings) {
        warnings.push(formatEsbuildMessage(w));
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'errors' in err) {
        const failure = err as esbuild.TransformFailure;
        for (const e of failure.errors) {
          errors.push(formatEsbuildMessage(e));
        }
      } else {
        errors.push(`${entryPath} 内联脚本语法错误：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // 4. 对所有前端 .js / .mjs 文件执行 esbuild.transform 语法检查
  for (const [filePath, content] of fileMap.entries()) {
    if (!/\.(?:js|mjs)$/i.test(filePath)) {
      continue;
    }
    try {
      const res = await esbuild.transform(content, {
        loader: 'js',
        target: 'es2022',
        sourcefile: filePath,
      });
      for (const w of res.warnings) {
        warnings.push(formatEsbuildMessage(w));
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'errors' in err) {
        const failure = err as esbuild.TransformFailure;
        for (const e of failure.errors) {
          errors.push(formatEsbuildMessage(e));
        }
      } else {
        errors.push(`${filePath} 语法错误：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const { qualityErrors, qualityWarnings } = runStaticQualityChecks(
    fileMap,
    entryPath,
    backendStack,
    qualityMode,
    qualityOptions,
  );
  errors.push(...qualityErrors);
  warnings.push(...qualityWarnings);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    entryFile: entryPath,
    durationMs: Date.now() - startTime,
  };
}

/**
 * 服务端零磁盘写入 esbuild 预检：对齐离线沙箱白名单与模块解析规则，提前拦截语法/导入错误。
 */
export async function verifyBuild(input: VerifyBuildInput): Promise<VerifyBuildResult> {
  const startTime = Date.now();
  const fileMap = buildFrontendFileMap(input.files);

  if (fileMap.size === 0) {
    return {
      ok: false,
      errors: ['工作区中没有任何可供前端编译预览的文件'],
      warnings: [],
      entryFile: '',
      durationMs: Date.now() - startTime,
    };
  }

  const resolvedEntry = resolveEntryPath(
    fileMap,
    input.frontendStack,
    input.backendStack,
    input.entryFile,
  );

  if (!resolvedEntry) {
    const expected = input.entryFile || getDefaultEntryFile(input.frontendStack, input.backendStack);
    return {
      ok: false,
      errors: [`未找到可执行的前端入口文件（期望：${expected}）`],
      warnings: [],
      entryFile: '',
      durationMs: Date.now() - startTime,
    };
  }

  const qualityMode: VerifyQualityMode = input.qualityMode ?? 'warn_only';
  const qualityOptions: StaticQualityCheckOptions = {
    autoFormattedPaths: input.autoFormattedPaths,
    hasMediaServiceConfigured: input.hasMediaServiceConfigured,
    expectsRealPhotography: input.expectsRealPhotography,
    allowMediaMissingBlock: input.allowMediaMissingBlock,
    techAuthenticitySpec: input.techAuthenticitySpec,
    allowTechAuthenticityBlock: input.allowTechAuthenticityBlock,
  };
  const allowDynamicPackages = input.allowDynamicPackages !== false;
  const resolvedDynamicPackages = new Set<string>();

  if (input.frontendStack === 'html') {
    return verifyHtmlStack(
      fileMap,
      resolvedEntry,
      input.backendStack,
      qualityMode,
      qualityOptions,
      startTime,
    );
  }

  const frontendRoot = detectFrontendRoot(fileMap, resolvedEntry, input.backendStack);
  const isReactStack = input.frontendStack === 'react-ts' || input.frontendStack === 'react-js';
  const warnings: string[] = [];
  const virtualEntryId =
    input.frontendStack === 'vue-ts' ? 'snap-verify:entry.ts' : 'snap-verify:entry.tsx';

  // 通过动态对象拷贝读取导出，避免仅写 default 导出时 esbuild 发出静态属性缺失噪声告警
  const bootstrapSource =
    input.frontendStack === 'vue-ts'
      ? `import { createApp } from 'vue';
import * as UserModule from ${JSON.stringify(`./${resolvedEntry}`)};
const mod = Object.assign({}, UserModule) as Record<string, unknown>;
const App = mod['default'] || mod['App'] || Object.values(mod)[0];
if (App) createApp(App as never);`
      : `import React from 'react';
import { createRoot } from 'react-dom/client';
import * as UserModule from ${JSON.stringify(`./${resolvedEntry}`)};
const mod = Object.assign({}, UserModule) as Record<string, unknown>;
const App = mod['default'] || mod['App'] || Object.values(mod)[0];
if (App && typeof document !== 'undefined') {
  createRoot(document.createElement('div')).render(React.createElement(App as never));
}`;

  const virtualFsPlugin: esbuild.Plugin = {
    name: 'snap-server-verify-vfs',
    setup(build) {
      build.onResolve({ filter: /^snap-verify:/ }, (args) => ({
        path: args.path,
        namespace: 'snap-verify-entry',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-verify-entry' }, () => ({
        contents: bootstrapSource,
        loader: input.frontendStack === 'vue-ts' ? 'ts' : 'tsx',
        resolveDir: '/',
      }));

      build.onResolve({ filter: /.*/ }, async (args) => {
        const specifier = args.path;

        if (VENDOR_SET.has(specifier)) {
          return {
            path: specifier,
            namespace: 'snap-vendor',
          };
        }

        if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
          const baseDir =
            args.namespace === 'snap-verify-entry' || !args.importer
              ? ''
              : dirname(normalizePath(args.importer));
          const candidate = specifier.startsWith('/')
            ? normalizePath(specifier)
            : joinPath(baseDir, specifier);
          const resolved = resolveVirtualPath(fileMap, candidate);
          if (resolved) {
            return {
              path: resolved,
              namespace: 'snap-vfs',
            };
          }
          return {
            errors: [
              {
                text: `无法在虚拟工作区中找到模块 "${specifier}"（查找路径：${candidate}）`,
              },
            ],
          };
        }

        if (specifier.startsWith('@/')) {
          const subPath = specifier.slice(2);
          const primaryCandidate = `${frontendRoot}src/${subPath}`;
          const resolved =
            resolveVirtualPath(fileMap, primaryCandidate) ??
            resolveVirtualPath(fileMap, `src/${subPath}`) ??
            resolveVirtualPath(fileMap, `${frontendRoot}${subPath}`);
          if (resolved) {
            return {
              path: resolved,
              namespace: 'snap-vfs',
            };
          }
          if (isReactStack) {
            const builtinUiKitKey = resolveBuiltinUiKitImport(specifier);
            if (builtinUiKitKey) {
              return {
                path: builtinUiKitKey,
                namespace: 'snap-ui-kit',
              };
            }
          }
          return {
            errors: [
              {
                text: `无法解析别名路径 "${specifier}"（已尝试 ${primaryCandidate}）`,
              },
            ],
          };
        }

        if (!allowDynamicPackages) {
          return {
            errors: [
              {
                text: `离线沙箱不支持外部依赖包 "${specifier}"。允许的白名单依赖仅包含：${SANDBOX_VENDOR_PACKAGES.join(', ')}`,
              },
            ],
          };
        }

        const checked = parseNpmPackageSpecifier(specifier);
        if (!checked.ok) {
          return {
            errors: [
              {
                text: `沙箱拒绝外部依赖 "${specifier}"：${checked.reason}`,
              },
            ],
          };
        }

        try {
          // 预检阶段即完成按需安装与打包缓存，确保坏包立刻暴露且预览首屏毫秒级命中缓存
          await resolveDynamicPackage(specifier);
          resolvedDynamicPackages.add(specifier);
          return {
            path: specifier,
            namespace: 'snap-dyn',
          };
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          return {
            errors: [
              {
                text: `动态依赖 "${specifier}" 安装或浏览器打包失败：${reason}。请确认包名与子路径存在且支持浏览器环境，或改用内置/纯前端兼容库。`,
              },
            ],
          };
        }
      });

      // 使用 CommonJS stub 兼容默认导出与任意具名导入，避免白名单依赖误报导出错误
      build.onLoad({ filter: /.*/, namespace: 'snap-vendor' }, (args) => ({
        contents: `module.exports = globalThis.__SNAP_VENDOR__?.[${JSON.stringify(args.path)}] ?? {};`,
        loader: 'js',
      }));

      // 内置 shadcn/ui 组件虚拟桩，与前端沙箱 window.__SNAP_UI__ 严格对齐
      build.onLoad({ filter: /.*/, namespace: 'snap-ui-kit' }, (args) => ({
        contents: `module.exports = globalThis.__SNAP_UI__?.[${JSON.stringify(args.path)}] ?? {};`,
        loader: 'js',
      }));

      // 按需动态 npm 依赖虚拟桩，与前端沙箱 window.__SNAP_DYN__ 严格对齐
      build.onLoad({ filter: /.*/, namespace: 'snap-dyn' }, (args) => ({
        contents: `module.exports = globalThis.__SNAP_DYN__?.[${JSON.stringify(args.path)}] ?? {};`,
        loader: 'js',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-vfs' }, (args) => {
        const filePath = args.path;
        const source = fileMap.get(filePath);
        if (source === undefined) {
          return {
            errors: [{ text: `虚拟文件不存在：${filePath}` }],
          };
        }

        const lower = filePath.toLowerCase();
        if (lower.endsWith('.css')) {
          return { contents: '', loader: 'js' };
        }
        if (lower.endsWith('.json')) {
          return { contents: source, loader: 'json' };
        }

        if (lower.endsWith('.vue')) {
          const sfc = transformVueSfc(source, filePath);
          return {
            contents: sfc.code,
            loader: sfc.loader,
            resolveDir: `/${dirname(filePath)}`,
          };
        }

        return {
          contents: source,
          loader: getLoaderFromPath(filePath),
          resolveDir: `/${dirname(filePath)}`,
        };
      });
    },
  };

  try {
    const result = await esbuild.build({
      entryPoints: [virtualEntryId],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      jsx: 'automatic',
      logLevel: 'silent',
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      plugins: [virtualFsPlugin],
    });

    for (const w of result.warnings) {
      warnings.push(formatEsbuildMessage(w));
    }

    const { qualityErrors, qualityWarnings } = runStaticQualityChecks(
      fileMap,
      resolvedEntry,
      input.backendStack,
      qualityMode,
      qualityOptions,
    );
    warnings.push(...qualityWarnings);

    const dynamicList = Array.from(resolvedDynamicPackages).sort();

    if (qualityErrors.length > 0) {
      return {
        ok: false,
        errors: qualityErrors,
        warnings,
        entryFile: resolvedEntry,
        durationMs: Date.now() - startTime,
        ...(dynamicList.length > 0 ? { resolvedDynamicPackages: dynamicList } : {}),
      };
    }

    return {
      ok: true,
      errors: [],
      warnings,
      entryFile: resolvedEntry,
      durationMs: Date.now() - startTime,
      ...(dynamicList.length > 0 ? { resolvedDynamicPackages: dynamicList } : {}),
    };
  } catch (err) {
    const errors: string[] = [];
    if (err && typeof err === 'object' && 'errors' in err) {
      const failure = err as esbuild.BuildFailure;
      for (const item of failure.errors) {
        errors.push(formatEsbuildMessage(item));
      }
      for (const w of failure.warnings ?? []) {
        warnings.push(formatEsbuildMessage(w));
      }
    } else {
      errors.push(err instanceof Error ? err.message : String(err));
    }

    return {
      ok: false,
      errors: errors.length > 0 ? errors : ['esbuild 编译预检失败'],
      warnings,
      entryFile: resolvedEntry,
      durationMs: Date.now() - startTime,
    };
  }
}

export async function stopVerifyBuildService(): Promise<void> {
  try {
    await esbuild.stop();
  } catch {
    // 兼容未启动子进程或重复停止的场景
  }
}
