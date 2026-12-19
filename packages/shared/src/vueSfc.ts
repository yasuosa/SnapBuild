export interface VueTemplateBlock {
  body: string;
  startLine: number;
}

export interface TransformVueSfcOptions {
  /** 可选：采集提取出的 <style> 文本，键为 `${filePath}#style-${idx}` */
  collectedCss?: Map<string, string>;
  /** 可选：在裁剪前对原始 <template> 内部 HTML 做源码定位注入等自定义转换 */
  transformTemplate?: (templateBody: string, startLine: number) => string;
}

export interface TransformVueSfcResult {
  code: string;
  loader: 'ts' | 'js';
  styles: string[];
}

function countNewlines(source: string, from: number, to: number): number {
  let count = 0;
  for (let i = from; i < to; i++) {
    if (source.charCodeAt(i) === 10) count++;
  }
  return count;
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

/**
 * 扫描 HTML 标签结束位置 `>`，正确忽略单双引号属性值内部的 `>`（如 v-if="a > 0"）。
 */
function findHtmlTagEnd(source: string, tagStart: number): { endIdx: number; selfClosing: boolean } | null {
  let quote: '"' | "'" | null = null;
  for (let i = tagStart + 1; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      let prev = i - 1;
      while (prev > tagStart && /\s/.test(source[prev])) prev--;
      return { endIdx: i, selfClosing: source[prev] === '/' };
    }
  }
  return null;
}

/**
 * 嵌套深度感知的 <template> 块提取器：
 * 跳过 HTML 注释、外层 <script>/<style> 块、引号内 `>` 与自闭合 `<template />`，
 * 正确处理内部嵌套 `<template v-if>` / `<template #slot>`。
 */
export function extractVueTemplateBlock(source: string): VueTemplateBlock | null {
  const len = source.length;
  let i = 0;
  let depth = 0;
  let contentStart = -1;

  while (i < len) {
    if (source.startsWith('<!--', i)) {
      const commentEnd = source.indexOf('-->', i + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    if (source[i] !== '<') {
      i++;
      continue;
    }

    // 在找到顶层 <template> 之前，跳过 <script> / <style> 块以免内部字符串干扰
    if (depth === 0) {
      const rawBlockMatch = /^<(script|style)(?=[\s>/])/i.exec(source.slice(i));
      if (rawBlockMatch) {
        const tag = rawBlockMatch[1].toLowerCase();
        const closeRe = new RegExp(`<\\/${tag}\\s*>`, 'i');
        const closeMatch = closeRe.exec(source.slice(i + rawBlockMatch[0].length));
        if (closeMatch && closeMatch.index !== undefined) {
          i = i + rawBlockMatch[0].length + closeMatch.index + closeMatch[0].length;
          continue;
        }
      }
    }

    const openMatch = /^<template(?=[\s>/])/i.exec(source.slice(i));
    if (openMatch) {
      const tagInfo = findHtmlTagEnd(source, i);
      if (!tagInfo) return null;
      if (!tagInfo.selfClosing) {
        if (depth === 0) {
          contentStart = tagInfo.endIdx + 1;
        }
        depth++;
      }
      i = tagInfo.endIdx + 1;
      continue;
    }

    const closeMatch = /^<\/template(?:\s[^>]*)?>/i.exec(source.slice(i));
    if (closeMatch) {
      if (depth > 0) {
        depth--;
        if (depth === 0) {
          return {
            body: source.slice(contentStart, i),
            startLine: 1 + countNewlines(source, 0, contentStart),
          };
        }
      }
      i += closeMatch[0].length;
      continue;
    }

    i++;
  }

  return null;
}

function skipStringLiteral(src: string, start: number): number {
  const quote = src[start];
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i++;
  }
  return src.length;
}

function skipWhitespaceAndComments(src: string, start: number): number {
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (src.startsWith('//', i)) {
      const nl = src.indexOf('\n', i + 2);
      i = nl === -1 ? src.length : nl + 1;
      continue;
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}

function readIdentifier(src: string, start: number): { name: string; end: number } | null {
  if (start >= src.length || !isIdentStart(src[start])) return null;
  let i = start + 1;
  while (i < src.length && isIdentPart(src[i])) i++;
  return { name: src.slice(start, i), end: i };
}

/**
 * 跳过顶层多行/单行 static import 语句，返回语句结束偏移量。
 */
function scanStaticImportEnd(src: string, start: number): number | null {
  let i = skipWhitespaceAndComments(src, start + 6); // skip 'import'
  if (i >= src.length) return null;
  // 排除动态 import(...) 与 import.meta
  if (src[i] === '(' || src[i] === '.') return null;

  // 副作用导入：import './style.css';
  if (src[i] === "'" || src[i] === '"') {
    i = skipStringLiteral(src, i);
    const after = skipWhitespaceAndComments(src, i);
    return src[after] === ';' ? after + 1 : i;
  }

  // 带子句导入（含 import type / 跨行 import {\n a,\n b\n} from 'pkg'）
  let braceDepth = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      i = skipStringLiteral(src, i);
      continue;
    }
    if (src.startsWith('//', i)) {
      const nl = src.indexOf('\n', i + 2);
      i = nl === -1 ? src.length : nl + 1;
      continue;
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      continue;
    }
    if (braceDepth === 0 && src.startsWith('from', i)) {
      const prevOk = i === 0 || !isIdentPart(src[i - 1]);
      const nextOk = i + 4 < src.length && !isIdentPart(src[i + 4]);
      if (prevOk && nextOk) {
        const specStart = skipWhitespaceAndComments(src, i + 4);
        if (src[specStart] === "'" || src[specStart] === '"') {
          const specEnd = skipStringLiteral(src, specStart);
          const after = skipWhitespaceAndComments(src, specEnd);
          return src[after] === ';' ? after + 1 : specEnd;
        }
      }
    }
    if (braceDepth === 0 && ch === ';') {
      return i + 1;
    }
    i++;
  }
  return null;
}

/**
 * 提取顶层解构模式（`{ a, b: alias = 1, ...rest }` 或 `[x, y = 2, ...rest]`）中的绑定名。
 */
function extractDestructureBindings(
  src: string,
  openIdx: number,
  openChar: '{' | '[',
  bindings: Set<string>,
): number {
  const closeChar = openChar === '{' ? '}' : ']';
  let i = openIdx + 1;
  let depth = 1;
  let exprDepth = 0;
  let inDefault = false;
  let expectAlias = false;
  let pendingKey: string | null = null;

  const commitPending = () => {
    if (pendingKey) {
      bindings.add(pendingKey);
      pendingKey = null;
    }
  };

  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      i = skipStringLiteral(src, i);
      continue;
    }
    if (src.startsWith('//', i)) {
      const nl = src.indexOf('\n', i + 2);
      i = nl === -1 ? src.length : nl + 1;
      continue;
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }

    if (inDefault) {
      if (ch === '(' || ch === '{' || ch === '[') {
        exprDepth++;
      } else if (ch === ')' || ch === '}' || ch === ']') {
        if (exprDepth > 0) {
          exprDepth--;
        } else if (ch === closeChar && depth === 1) {
          depth = 0;
          return i + 1;
        }
      } else if (ch === ',' && exprDepth === 0 && depth === 1) {
        inDefault = false;
        expectAlias = false;
      }
      i++;
      continue;
    }

    if (ch === openChar) {
      // 嵌套解构：忽略外层键名并递归收集内部绑定
      pendingKey = null;
      expectAlias = false;
      i = extractDestructureBindings(src, i, openChar, bindings);
      continue;
    }
    if (ch === '{' || ch === '[') {
      pendingKey = null;
      expectAlias = false;
      i = extractDestructureBindings(src, i, ch, bindings);
      continue;
    }
    if (ch === closeChar) {
      commitPending();
      depth--;
      return i + 1;
    }
    if (ch === ',') {
      commitPending();
      expectAlias = false;
      i++;
      continue;
    }
    if (ch === ':' && openChar === '{') {
      pendingKey = null;
      expectAlias = true;
      i++;
      continue;
    }
    if (ch === '=') {
      commitPending();
      inDefault = true;
      exprDepth = 0;
      i++;
      continue;
    }
    if (src.startsWith('...', i)) {
      i += 3;
      continue;
    }
    if (isIdentStart(ch)) {
      const id = readIdentifier(src, i)!;
      if (openChar === '[' || expectAlias) {
        bindings.add(id.name);
        expectAlias = false;
      } else {
        pendingKey = id.name;
      }
      i = id.end;
      continue;
    }
    i++;
  }
  commitPending();
  return i;
}

/**
 * 词法级 `<script setup>` 拆分器：
 * 1. 完整提取跨行与单行顶层静态 `import` 至模块顶层；
 * 2. 严格仅在 `braceDepth === 0 && parenDepth === 0 && bracketDepth === 0` 收集顶层绑定名，
 *    绝不误收函数体、条件块或回调内的局部变量。
 */
function parseScriptSetup(scriptBody: string): {
  importStatements: string[];
  setupBody: string;
  bindings: string[];
} {
  const importStatements: string[] = [];
  const bodyChunks: string[] = [];
  const bindings = new Set<string>();

  const len = scriptBody.length;
  let i = 0;
  let chunkStart = 0;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let prevTopIdent = '';
  const templateBraceStack: number[] = [];

  const isTopLevel = () =>
    braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && templateBraceStack.length === 0;

  while (i < len) {
    const ch = scriptBody[i];

    // 字符串与注释跳过
    if (ch === "'" || ch === '"') {
      i = skipStringLiteral(scriptBody, i);
      continue;
    }
    if (ch === '`') {
      i++;
      while (i < len) {
        if (scriptBody[i] === '\\') {
          i += 2;
          continue;
        }
        if (scriptBody[i] === '$' && scriptBody[i + 1] === '{') {
          templateBraceStack.push(braceDepth);
          braceDepth++;
          i += 2;
          break;
        }
        if (scriptBody[i] === '`') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (scriptBody.startsWith('//', i)) {
      const nl = scriptBody.indexOf('\n', i + 2);
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    if (scriptBody.startsWith('/*', i)) {
      const end = scriptBody.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    // 括号/花括号深度维护（含模板字符串 ${...} 恢复）
    if (ch === '{') {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      if (
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === braceDepth
      ) {
        templateBraceStack.pop();
        // 继续扫描剩余模板字符串体
        while (i < len) {
          if (scriptBody[i] === '\\') {
            i += 2;
            continue;
          }
          if (scriptBody[i] === '$' && scriptBody[i + 1] === '{') {
            templateBraceStack.push(braceDepth);
            braceDepth++;
            i += 2;
            break;
          }
          if (scriptBody[i] === '`') {
            i++;
            break;
          }
          i++;
        }
      }
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      i++;
      continue;
    }
    if (ch === '[') {
      bracketDepth++;
      i++;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      i++;
      continue;
    }

    if (isTopLevel() && isIdentStart(ch)) {
      const prevChar = i > 0 ? scriptBody[i - 1] : '';
      const id = readIdentifier(scriptBody, i)!;
      if (prevChar === '.') {
        i = id.end;
        continue;
      }

      if (id.name === 'import') {
        const importEnd = scanStaticImportEnd(scriptBody, i);
        if (importEnd !== null) {
          bodyChunks.push(scriptBody.slice(chunkStart, i));
          importStatements.push(scriptBody.slice(i, importEnd).trim());
          chunkStart = importEnd;
          i = importEnd;
          continue;
        }
      }

      if (id.name === 'function' || id.name === 'class') {
        const nextPos = skipWhitespaceAndComments(scriptBody, id.end);
        const nameId = readIdentifier(scriptBody, nextPos);
        if (nameId) {
          bindings.add(nameId.name);
          i = nameId.end;
          continue;
        }
      }

      if (id.name === 'async') {
        const fnPos = skipWhitespaceAndComments(scriptBody, id.end);
        const fnId = readIdentifier(scriptBody, fnPos);
        if (fnId?.name === 'function') {
          const namePos = skipWhitespaceAndComments(scriptBody, fnId.end);
          const nameId = readIdentifier(scriptBody, namePos);
          if (nameId) {
            bindings.add(nameId.name);
            i = nameId.end;
            continue;
          }
        }
      }

      if (id.name === 'const' || id.name === 'let' || id.name === 'var') {
        // 避免把 TypeScript `as const` 中的 `const` 误判为下一行变量声明关键字
        if (id.name === 'const' && prevTopIdent === 'as') {
          prevTopIdent = id.name;
          i = id.end;
          continue;
        }
        const targetPos = skipWhitespaceAndComments(scriptBody, id.end);
        if (targetPos < len) {
          const tCh = scriptBody[targetPos];
          if (tCh === '{' || tCh === '[') {
            prevTopIdent = '';
            i = extractDestructureBindings(scriptBody, targetPos, tCh, bindings);
            continue;
          }
          const varId = readIdentifier(scriptBody, targetPos);
          if (varId) {
            bindings.add(varId.name);
            prevTopIdent = varId.name;
            i = varId.end;
            continue;
          }
        }
      }

      prevTopIdent = id.name;
      i = id.end;
      continue;
    }

    i++;
  }

  bodyChunks.push(scriptBody.slice(chunkStart));
  return {
    importStatements,
    setupBody: bodyChunks.join(''),
    bindings: Array.from(bindings),
  };
}

/**
 * 轻量 .vue 单文件组件统一编译器（前后端共用单一真源）：
 * 提取 <template> / <script> / <style>，兼容 Options/Composition API 的 export default
 * 与常见的 <script setup> 顶层绑定暴露（支持多行 import 且仅暴露顶层作用域声明）。
 */
export function transformVueSfc(
  source: string,
  filePath: string,
  options?: TransformVueSfcOptions,
): TransformVueSfcResult {
  const templateBlock = extractVueTemplateBlock(source);
  const scriptMatch = /<script([^>]*)>([\s\S]*?)<\/script>/i.exec(source);
  const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;

  const styles: string[] = [];
  let styleIdx = 0;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = styleRegex.exec(source)) !== null) {
    const css = styleMatch[1]?.trim();
    if (css) {
      styles.push(css);
      options?.collectedCss?.set(`${filePath}#style-${styleIdx++}`, css);
    }
  }

  const rawTemplateBody = templateBlock?.body ?? '';
  const processedTemplate =
    templateBlock && options?.transformTemplate
      ? options.transformTemplate(rawTemplateBody, templateBlock.startLine)
      : rawTemplateBody;
  const templateHtml = processedTemplate.trim();

  if (!scriptMatch) {
    return {
      code: `export default { template: ${JSON.stringify(templateHtml)} };`,
      loader: 'js',
      styles,
    };
  }

  const attrs = scriptMatch[1] ?? '';
  const scriptBody = scriptMatch[2] ?? '';
  const isTs = /\blang\s*=\s*["']ts["']/i.test(attrs) || filePath.endsWith('.ts');
  const isSetup = /\bsetup\b/i.test(attrs);
  const loader: 'ts' | 'js' = isTs ? 'ts' : 'js';

  if (isSetup) {
    const { importStatements, setupBody, bindings } = parseScriptSetup(scriptBody);
    const returnObj = bindings.join(', ');
    const code = [
      ...importStatements,
      `export default {`,
      `  template: ${JSON.stringify(templateHtml)},`,
      `  setup() {`,
      setupBody,
      `    return { ${returnObj} };`,
      `  }`,
      `};`,
    ].join('\n');
    return { code, loader, styles };
  }

  // 标准 <script>：重写 export default 以附加 template 属性
  if (/\bexport\s+default\b/.test(scriptBody)) {
    const rewritten = scriptBody.replace(/\bexport\s+default\b/, 'const __snap_sfc_raw__ =');
    const code = [
      rewritten,
      `const __snap_sfc__ = (typeof __snap_sfc_raw__ === 'object' && __snap_sfc_raw__ !== null) ? __snap_sfc_raw__ : {};`,
      templateHtml ? `__snap_sfc__.template = ${JSON.stringify(templateHtml)};` : '',
      `export default __snap_sfc__;`,
    ].join('\n');
    return { code, loader, styles };
  }

  return {
    code: `${scriptBody}\nexport default { template: ${JSON.stringify(templateHtml)} };`,
    loader,
    styles,
  };
}
