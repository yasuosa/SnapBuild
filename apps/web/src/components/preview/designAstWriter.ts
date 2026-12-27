import { twMerge } from 'tailwind-merge';

export interface ParsedSourceLoc {
  filePath: string;
  line: number; // 1-indexed
  column: number | null; // 1-indexed (optional)
}

export interface AstWriteResult {
  ok: boolean;
  content: string;
  reason?: string;
}

/**
 * 解析 data-snap-loc（支持 `path:line:col` 与历史 `path:line` 两种格式）。
 */
export function parseSourceLoc(raw: string | null | undefined): ParsedSourceLoc | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(trimmed);
  if (!match) return null;
  const filePath = match[1].replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  const line = Number(match[2]);
  const column = match[3] ? Number(match[3]) : null;
  if (!filePath || !Number.isFinite(line) || line < 1) return null;
  return {
    filePath,
    line,
    column: column && Number.isFinite(column) && column >= 1 ? column : null,
  };
}

function getLineStartOffsets(source: string): number[] {
  const offsets = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      offsets.push(i + 1);
    }
  }
  return offsets;
}

interface OpeningTagSpan {
  tagName: string;
  start: number; // index of '<'
  nameEnd: number; // index right after tag name
  end: number; // index of closing '>'
  isSelfClosing: boolean;
}

/**
 * 从源码中的 `<` 位置安全扫描完整的 JSX/HTML 开始标签（引号与 `{...}` 表达式嵌套感知，
 * 不会把属性里的箭头函数 `() => ...` 或比较符 `a > b` 误判为标签结束）。
 */
function scanOpeningTagFrom(source: string, ltIndex: number): OpeningTagSpan | null {
  if (source[ltIndex] !== '<') return null;
  const next = source[ltIndex + 1];
  if (!next || !/[A-Za-z_]/.test(next)) return null;

  let nameEnd = ltIndex + 2;
  while (nameEnd < source.length && /[A-Za-z0-9_.:$-]/.test(source[nameEnd])) {
    nameEnd++;
  }
  const tagName = source.slice(ltIndex + 1, nameEnd);
  const afterName = source[nameEnd];
  if (afterName && !/[\s/>]/.test(afterName)) return null;

  let i = nameEnd;
  let braceDepth = 0;
  let quote: '"' | "'" | '`' | null = null;
  let lastUnquotedNonWs = -1;

  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      i++;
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

    if (braceDepth === 0) {
      if (ch === '>') {
        const isSelfClosing = lastUnquotedNonWs !== -1 && source[lastUnquotedNonWs] === '/';
        return {
          tagName,
          start: ltIndex,
          nameEnd,
          end: i,
          isSelfClosing,
        };
      }
      if (!/\s/.test(ch)) {
        lastUnquotedNonWs = i;
      }
    }
    i++;
  }

  return null;
}

/**
 * 在 `(line, column)` 定位目标 JSX/HTML 开始标签：
 * - 若有 `column`，支持同行多个元素的精准消歧（选取距离 `(line, column)` 最近的匹配开始标签）；
 * - 若 `tagNameHint` 存在，优先匹配同名标签（忽略大小写以兼容 HTML 与 JSX）。
 */
function findOpeningTagAtLoc(
  source: string,
  line: number,
  column: number | null,
  tagNameHint?: string,
): OpeningTagSpan | null {
  const lineStarts = getLineStartOffsets(source);
  if (line < 1 || line > lineStarts.length) return null;

  const lineStart = lineStarts[line - 1];
  const lineEnd = line < lineStarts.length ? lineStarts[line] : source.length;
  const candidates: OpeningTagSpan[] = [];

  for (let i = lineStart; i < lineEnd; i++) {
    if (source[i] === '<') {
      const span = scanOpeningTagFrom(source, i);
      if (span) {
        candidates.push(span);
        i = Math.max(i, Math.min(span.end, lineEnd - 1));
      }
    }
  }

  if (candidates.length === 0) {
    // 兼容部分 JSX 编译器将行号报在标签起始前/后 1 行的情况
    for (const delta of [-1, 1]) {
      const altLine = line + delta;
      if (altLine < 1 || altLine > lineStarts.length) continue;
      const altStart = lineStarts[altLine - 1];
      const altEnd = altLine < lineStarts.length ? lineStarts[altLine] : source.length;
      for (let i = altStart; i < altEnd; i++) {
        if (source[i] === '<') {
          const span = scanOpeningTagFrom(source, i);
          if (span) {
            candidates.push(span);
            break;
          }
        }
      }
      if (candidates.length > 0) break;
    }
  }

  if (candidates.length === 0) return null;

  // 当列号精确命中目标标签起始位置（误差 <= 1，典型如 Babel AST 标注的 <Card> / <Button> 组件）时直接返回，
  // 避免同行嵌套 <div><Card> 时因 DOM 实际渲染标签为 div 而误滤掉组件节点。
  if (column !== null) {
    const exactOffset = lineStart + Math.max(0, column - 1);
    const exactHit = candidates.find((c) => Math.abs(c.start - exactOffset) <= 1);
    if (exactHit) {
      return exactHit;
    }
  }

  const normalizedHint = tagNameHint?.trim().toLowerCase();
  const filtered =
    normalizedHint && candidates.some((c) => c.tagName.toLowerCase() === normalizedHint)
      ? candidates.filter((c) => c.tagName.toLowerCase() === normalizedHint)
      : candidates;

  if (column === null || filtered.length === 1) {
    return filtered[0];
  }

  const targetOffset = lineStart + Math.max(0, column - 1);
  let best = filtered[0];
  let bestDist = Math.abs(best.start - targetOffset);
  for (let i = 1; i < filtered.length; i++) {
    const dist = Math.abs(filtered[i].start - targetOffset);
    if (dist < bestDist) {
      best = filtered[i];
      bestDist = dist;
    }
  }
  return best;
}

/**
 * 在 JSX/HTML 源码指定 `(line, column)` 元素上使用 `tailwind-merge` 语义合并更新 `className`（或 HTML `class`）。
 * 支持：
 * - `className="..."` / `className='...'` / `class="..."`
 * - `className={'...'}` / `className={`...`}`（无插值静态模板）
 * - `className={cn('...', ...)}`（更新首个静态字面量参数）
 * - 元素无 `className` 时自动安全插入
 */
export function updateElementClassNameInSource(
  source: string,
  loc: ParsedSourceLoc,
  classesToMerge: string[],
  options: { tagNameHint?: string; isHtmlFile?: boolean } = {},
): AstWriteResult {
  const cleanTokens = classesToMerge
    .map((c) => c.trim())
    .filter(Boolean);
  if (cleanTokens.length === 0) {
    return { ok: true, content: source };
  }

  const tag = findOpeningTagAtLoc(source, loc.line, loc.column, options.tagNameHint);
  if (!tag) {
    return {
      ok: false,
      content: source,
      reason: `未能在第 ${loc.line} 行定位到对应的源码元素标签`,
    };
  }

  const attrName = options.isHtmlFile ? 'class' : 'className';
  const attrSlice = source.slice(tag.nameEnd, tag.end);

  // 1. 静态字符串属性：className="..." 或 class="..."
  const staticAttrRe = new RegExp(`\\b(${attrName}|class)\\s*=\\s*(["'])([\\s\\S]*?)\\2`);
  const staticMatch = staticAttrRe.exec(attrSlice);
  if (staticMatch && staticMatch.index !== undefined) {
    const matchedAttrName = staticMatch[1];
    const quote = staticMatch[2];
    const existingClasses = staticMatch[3];
    const merged = twMerge(existingClasses, ...cleanTokens);
    const absStart = tag.nameEnd + staticMatch.index;
    const absEnd = absStart + staticMatch[0].length;
    const replacement = `${matchedAttrName}=${quote}${merged}${quote}`;
    return {
      ok: true,
      content: source.slice(0, absStart) + replacement + source.slice(absEnd),
    };
  }

  // 2. JSX 单引号/双引号/无插值反引号表达式：className={"..."} / className={`...`}
  const exprStringRe = /\bclassName\s*=\s*\{\s*(["'`])((?:(?!\$\{)[\s\S])*?)\1\s*\}/;
  const exprMatch = exprStringRe.exec(attrSlice);
  if (exprMatch && exprMatch.index !== undefined) {
    const quote = exprMatch[1];
    const existingClasses = exprMatch[2];
    const merged = twMerge(existingClasses, ...cleanTokens);
    const absStart = tag.nameEnd + exprMatch.index;
    const absEnd = absStart + exprMatch[0].length;
    const replacement = `className={${quote}${merged}${quote}}`;
    return {
      ok: true,
      content: source.slice(0, absStart) + replacement + source.slice(absEnd),
    };
  }

  // 3. cn('...', ...) 辅助调用：合并首个静态字符串参数，保留后续条件表达式
  const cnCallRe = /\bclassName\s*=\s*\{\s*cn\(\s*(["'])([\s\S]*?)\1/;
  const cnMatch = cnCallRe.exec(attrSlice);
  if (cnMatch && cnMatch.index !== undefined) {
    const quote = cnMatch[1];
    const existingClasses = cnMatch[2];
    const merged = twMerge(existingClasses, ...cleanTokens);
    const absStart = tag.nameEnd + cnMatch.index;
    const absEnd = absStart + cnMatch[0].length;
    const replacement = `className={cn(${quote}${merged}${quote}`;
    return {
      ok: true,
      content: source.slice(0, absStart) + replacement + source.slice(absEnd),
    };
  }

  // 4. 存在复杂动态 className={...} 但无法静态解析时，避免破坏表达式，安全包裹 cn(...)
  if (/\bclassName\s*=\s*\{/.test(attrSlice)) {
    return {
      ok: false,
      content: source,
      reason: '该元素使用复杂动态 className 表达式，请使用「转 AI 改码」进行修改',
    };
  }

  // 5. 元素原本没有 className/class，安全插入
  const insertPos = tag.isSelfClosing ? source.lastIndexOf('/', tag.end) : tag.end;
  const merged = twMerge(...cleanTokens);
  const insertion = tag.isSelfClosing
    ? ` ${attrName}="${merged}" `
    : ` ${attrName}="${merged}"`;
  return {
    ok: true,
    content: source.slice(0, insertPos) + insertion + source.slice(insertPos),
  };
}

/**
 * 将画布原地双击修改的直接文本写回源码节点（仅替换纯文本子节点，拒绝覆写含 `{expr}` 动态插值的节点）。
 */
export function updateElementDirectTextInSource(
  source: string,
  loc: ParsedSourceLoc,
  newText: string,
  options: { tagNameHint?: string } = {},
): AstWriteResult {
  const tag = findOpeningTagAtLoc(source, loc.line, loc.column, options.tagNameHint);
  if (!tag) {
    return {
      ok: false,
      content: source,
      reason: `未能在第 ${loc.line} 行定位到对应的源码标签`,
    };
  }
  if (tag.isSelfClosing) {
    return {
      ok: false,
      content: source,
      reason: '自闭合标签不包含可编辑文本子节点',
    };
  }

  const closeTagRe = new RegExp(`</${tag.tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*>`, 'i');
  const afterOpen = source.slice(tag.end + 1);
  const closeMatch = closeTagRe.exec(afterOpen);
  if (!closeMatch || closeMatch.index === undefined) {
    return {
      ok: false,
      content: source,
      reason: `未找到 <${tag.tagName}> 对应的闭合标签`,
    };
  }

  const innerRaw = afterOpen.slice(0, closeMatch.index);
  if (innerRaw.includes('<') || innerRaw.includes('{') || innerRaw.includes('}')) {
    return {
      ok: false,
      content: source,
      reason: '该节点包含子组件或动态 JSX 表达式，暂不支持原地纯文本写回，请转 AI 改码',
    };
  }

  // 保留原有的首尾换行缩进格式
  const leadingWs = /^(\s*)/.exec(innerRaw)?.[1] ?? '';
  const trailingWs = /(\s*)$/.exec(innerRaw)?.[1] ?? '';
  const safeText = newText.replace(/[{}<>]/g, '');
  const innerStart = tag.end + 1;
  const innerEnd = innerStart + closeMatch.index;

  return {
    ok: true,
    content:
      source.slice(0, innerStart) + leadingWs + safeText + trailingWs + source.slice(innerEnd),
  };
}

/**
 * 更新或补齐样式表中的 `:root` / `.dark` 语义 CSS 变量（Theme Studio 实时写回 `src/index.css`）。
 */
export function updateCssThemeTokensInSource(
  cssSource: string,
  selector: ':root' | '.dark',
  tokens: Record<string, string>,
): string {
  const entries = Object.entries(tokens).filter(
    ([k, v]) => k.startsWith('--') && typeof v === 'string' && v.trim().length > 0,
  );
  if (entries.length === 0) return cssSource;

  const escapedSel = selector === ':root' ? ':root' : '\\.dark';
  const blockRe = new RegExp(`(${escapedSel}\\s*\\{)([\\s\\S]*?)(\\})`, 'm');
  const match = blockRe.exec(cssSource);

  if (!match || match.index === undefined) {
    const newLines = entries.map(([k, v]) => `  ${k}: ${v.trim()};`).join('\n');
    const block = `${selector} {\n${newLines}\n}\n`;
    const trimmed = cssSource.trimEnd();
    return trimmed ? `${trimmed}\n\n${block}` : block;
  }

  let body = match[2];
  for (const [key, value] of entries) {
    const cleanVal = value.trim();
    const propRe = new RegExp(`(${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*)([^;\\n}]+)(;?)`);
    if (propRe.test(body)) {
      body = body.replace(propRe, `$1${cleanVal};`);
    } else {
      const prefix = body.endsWith('\n') ? '' : '\n';
      body = `${body}${prefix}  ${key}: ${cleanVal};\n`;
    }
  }

  return (
    cssSource.slice(0, match.index) +
    match[1] +
    body +
    match[3] +
    cssSource.slice(match.index + match[0].length)
  );
}
