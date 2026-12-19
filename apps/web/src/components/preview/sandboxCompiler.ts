import type * as esbuild from 'esbuild-wasm';
import {
  getDefaultEntryFile,
  SANDBOX_VENDOR_PACKAGES,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import { getEsbuild } from './esbuildClient';
import { injectLoopGuard } from './loopGuard';

export { SANDBOX_VENDOR_PACKAGES };

const VENDOR_SET = new Set<string>(SANDBOX_VENDOR_PACKAGES);

export interface SandboxVirtualFile {
  path: string;
  content: string;
}

export interface SandboxCompileInput {
  frontendStack: FrontendStack;
  backendStack: BackendStack;
  entryFile: string;
  files: SandboxVirtualFile[];
  renderToken: string;
  theme?: 'dark' | 'light';
  enableInspect?: boolean;
}

export interface SandboxCompileResult {
  srcdoc: string;
  warnings: string[];
}

function normalizePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function dirname(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function joinPath(baseDir: string, relativePath: string): string {
  const parts = (baseDir ? `${baseDir}/${relativePath}` : relativePath).split('/');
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

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

const VIRTUAL_ASSET_URL_RE =
  /\/__snap_asset__\/([a-zA-Z0-9_-]+)\/([0-9a-f]{32}\.[a-z0-9]{2,6})/gi;

/**
 * 将代码/HTML/CSS 中的虚拟图片素材路径 /__snap_asset__/<id>/<sig>.<ext>
 * 重写为带宿主绝对源的签名资源端点，确保无 Cookie 的隔离 srcdoc iframe 与公开分享页都能加载真实上传原图。
 */
function rewriteVirtualAssetUrls(source: string, origin: string): string {
  if (!source.includes('/__snap_asset__/')) {
    return source;
  }
  const safeOrigin = origin && origin !== 'null' ? origin.replace(/\/+$/, '') : '';
  return source.replace(VIRTUAL_ASSET_URL_RE, `${safeOrigin}/api/public/assets/$1/$2`);
}

function sanitizeUserCss(css: string): { plainCss: string; tailwindCss: string } {
  // 剔除需要外网或本地包解析的 @import 与旧版 @tailwind 指令，防止 @tailwindcss/browser 报错
  const cleaned = css
    .replace(/@import\s+(?:url\([^)]*\)|["'][^"']+["'])[^;]*;?/gi, '')
    .replace(/@tailwind\s+(?:base|components|utilities)\s*;?/gi, '')
    .trim();

  if (!cleaned) {
    return { plainCss: '', tailwindCss: '' };
  }

  if (/@apply\b|@theme\b|@utility\b|@variant\b/.test(cleaned)) {
    return { plainCss: '', tailwindCss: cleaned };
  }
  return { plainCss: cleaned, tailwindCss: '' };
}

function buildCspContent(origin: string, allowEval: boolean): string {
  const scriptSrc = allowEval
    ? `'unsafe-inline' 'unsafe-eval' ${origin}/sandbox/`
    : `'unsafe-inline' ${origin}/sandbox/`;

  return [
    `default-src 'none'`,
    `script-src ${scriptSrc}`,
    `style-src 'unsafe-inline'`,
    `img-src * data: blob:`,
    `font-src data: ${origin}/sandbox/`,
    `connect-src 'none'`,
  ].join('; ');
}

const SKIP_HTML_LOC_TAGS = new Set([
  'html',
  'head',
  'meta',
  'link',
  'title',
  'base',
  'noscript',
  'script',
  'style',
  'template',
  'slot',
  'br',
  'wbr',
  'param',
  'source',
  'track',
  'col',
  'transition',
  'transition-group',
  'keep-alive',
  'teleport',
  'suspense',
  'component',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title']);

function countNewlines(text: string, from: number, to: number): number {
  let count = 0;
  for (let i = from; i < to; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function escapeHtmlAttrValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function findRawTextCloseEnd(source: string, tagNameLower: string, fromIndex: number): number {
  const closeRe = new RegExp(`</${tagNameLower}\\s*>`, 'gi');
  closeRe.lastIndex = fromIndex;
  const match = closeRe.exec(source);
  return match ? match.index + match[0].length : source.length;
}

/**
 * 为原生 HTML 或 Vue <template> 的可见开始标签按原始行号轻量注入 data-snap-loc="路径:行号"。
 * 使用引号感知扫描，避免误伤属性表达式（如 Vue @click="a > b"）、注释与 script/style 内容体。
 */
function injectHtmlSourceLocs(source: string, filePath: string, startLine = 1): string {
  if (!source) return source;
  const len = source.length;
  const safePath = escapeHtmlAttrValue(filePath);
  const chunks: string[] = [];
  let lastEmit = 0;
  let i = 0;
  let line = startLine;

  while (i < len) {
    const lt = source.indexOf('<', i);
    if (lt === -1) break;
    line += countNewlines(source, i, lt);
    i = lt;

    // 跳过 HTML 注释并同步维护行号
    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4);
      const next = end === -1 ? len : end + 3;
      line += countNewlines(source, i, next);
      i = next;
      continue;
    }

    const nextChar = source[i + 1];
    // 跳过 DOCTYPE / CDATA / 处理指令
    if (nextChar === '!' || nextChar === '?') {
      if (source.startsWith('<![CDATA[', i)) {
        const end = source.indexOf(']]>', i + 9);
        const next = end === -1 ? len : end + 3;
        line += countNewlines(source, i, next);
        i = next;
      } else {
        const end = source.indexOf('>', i + 2);
        const next = end === -1 ? len : end + 1;
        line += countNewlines(source, i, next);
        i = next;
      }
      continue;
    }

    // 跳过闭合标签
    if (nextChar === '/') {
      const end = source.indexOf('>', i + 2);
      const next = end === -1 ? len : end + 1;
      line += countNewlines(source, i, next);
      i = next;
      continue;
    }

    // 文本里的孤立 '<'（例如 `a < 5`）直接略过
    if (!nextChar || !/[A-Za-z]/.test(nextChar)) {
      i++;
      continue;
    }

    const tagStartLine = line;
    let nameEnd = i + 2;
    while (nameEnd < len && /[A-Za-z0-9:_-]/.test(source[nameEnd])) {
      nameEnd++;
    }
    const tagNameLower = source.slice(i + 1, nameEnd).toLowerCase();
    const afterName = source[nameEnd];
    if (afterName && !/[\s/>]/.test(afterName)) {
      i = nameEnd;
      continue;
    }

    let j = nameEnd;
    let quote: '"' | "'" | null = null;
    let tagNewlines = 0;
    let lastUnquotedNonWsIdx = -1;

    while (j < len) {
      const ch = source[j];
      if (ch === '\n') tagNewlines++;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      } else if (!/\s/.test(ch)) {
        lastUnquotedNonWsIdx = j;
      }
      j++;
    }

    if (j >= len) break;

    const tagEnd = j;
    const isSelfClosing = lastUnquotedNonWsIdx !== -1 && source[lastUnquotedNonWsIdx] === '/';
    const attrSlice = source.slice(nameEnd, tagEnd);

    if (!SKIP_HTML_LOC_TAGS.has(tagNameLower) && !/\bdata-snap-loc\s*=/i.test(attrSlice)) {
      const insertPos = isSelfClosing ? lastUnquotedNonWsIdx : tagEnd;
      chunks.push(source.slice(lastEmit, insertPos));
      chunks.push(
        isSelfClosing
          ? ` data-snap-loc="${safePath}:${tagStartLine}" `
          : ` data-snap-loc="${safePath}:${tagStartLine}"`,
      );
      lastEmit = insertPos;
    }

    line += tagNewlines;
    i = tagEnd + 1;

    if (!isSelfClosing && RAW_TEXT_TAGS.has(tagNameLower)) {
      const closeEnd = findRawTextCloseEnd(source, tagNameLower, i);
      line += countNewlines(source, i, closeEnd);
      i = closeEnd;
    }
  }

  if (lastEmit === 0) return source;
  chunks.push(source.slice(lastEmit));
  return chunks.join('');
}

function extractVueTemplateBlock(source: string): { body: string; startLine: number } | null {
  const openMatch = /<template(?:\s[^>]*)?>/i.exec(source);
  if (!openMatch || openMatch.index === undefined) return null;

  const contentStart = openMatch.index + openMatch[0].length;
  const tokenRe = /<\/?template(?:\s[^>]*)?>/gi;
  tokenRe.lastIndex = contentStart;

  let depth = 1;
  let contentEnd = -1;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(source)) !== null) {
    if (match[0].startsWith('</')) {
      depth--;
      if (depth === 0) {
        contentEnd = match.index;
        break;
      }
    } else if (!match[0].endsWith('/>')) {
      depth++;
    }
  }

  if (contentEnd === -1) return null;

  return {
    body: source.slice(contentStart, contentEnd),
    startLine: 1 + countNewlines(source, 0, contentStart),
  };
}

/**
 * 注入到隔离 iframe 内的通信桥、错误捕获与（工作台专用）视觉点选定位脚本。
 * 每帧携带随机 renderToken，宿主与沙箱双向严格校验来源与 renderToken。
 */
function buildBridgeScript(
  renderToken: string,
  hostOrigin: string,
  enableInspect: boolean,
): string {
  const safeOrigin = hostOrigin && hostOrigin !== 'null' ? hostOrigin : '*';
  const inspectBlock = enableInspect
    ? `
  var inspectEnabled = false;
  var overlayStyle = null;
  var overlayBox = null;
  var overlayLabel = null;
  var hoveredEl = null;
  var flashTimer = null;
  var isFlashing = false;

  function ensureOverlay() {
    var root = document.documentElement || document.body;
    if (!root) return false;
    if (!overlayStyle || !overlayStyle.isConnected) {
      overlayStyle = document.createElement('style');
      overlayStyle.setAttribute('data-snap-inspect-ui', '1');
      overlayStyle.textContent =
        'html[data-snap-inspect-active="1"], html[data-snap-inspect-active="1"] * { cursor: crosshair !important; }' +
        '@keyframes snapInspectPulse { 0% { box-shadow: 0 0 0 0 rgba(99,102,241,0.55); opacity: 1; } 50% { box-shadow: 0 0 0 6px rgba(99,102,241,0.18); opacity: 0.92; } 100% { box-shadow: 0 0 0 0 rgba(99,102,241,0); opacity: 1; } }';
      (document.head || root).appendChild(overlayStyle);
    }
    if (!overlayBox || !overlayBox.isConnected) {
      overlayBox = document.createElement('div');
      overlayBox.setAttribute('data-snap-inspect-ui', '1');
      overlayBox.style.cssText =
        'position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;display:none;' +
        'border:2px solid #6366f1;background:rgba(99,102,241,0.14);border-radius:4px;' +
        'transition:top 60ms ease,left 60ms ease,width 60ms ease,height 60ms ease,opacity 120ms ease;';
      root.appendChild(overlayBox);
    }
    if (!overlayLabel || !overlayLabel.isConnected) {
      overlayLabel = document.createElement('div');
      overlayLabel.setAttribute('data-snap-inspect-ui', '1');
      overlayLabel.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;display:none;' +
        'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;' +
        'font-size:11px;line-height:1.3;font-weight:500;white-space:nowrap;' +
        'max-width:min(360px,calc(100vw - 16px));overflow:hidden;text-overflow:ellipsis;' +
        'padding:2px 7px;border-radius:4px;background:#4f46e5;color:#ffffff;' +
        'box-shadow:0 4px 12px rgba(15,23,42,0.28);';
      root.appendChild(overlayLabel);
    }
    return true;
  }

  function hideOverlay() {
    if (overlayBox) {
      overlayBox.style.display = 'none';
      overlayBox.style.animation = '';
    }
    if (overlayLabel) {
      overlayLabel.style.display = 'none';
    }
  }

  function getClassString(el) {
    if (!el) return '';
    if (typeof el.className === 'string') return el.className;
    if (el.getAttribute) return el.getAttribute('class') || '';
    return '';
  }

  function getSourceLoc(el) {
    if (!el) return null;
    var own = el.getAttribute ? el.getAttribute('data-snap-loc') : null;
    if (own) return own;
    var anc = el.closest ? el.closest('[data-snap-loc]') : null;
    return anc ? anc.getAttribute('data-snap-loc') : null;
  }

  function resolveInspectTarget(raw) {
    var el = raw;
    if (!el) return null;
    if (el.nodeType !== 1) el = el.parentElement;
    if (!el || el.nodeType !== 1) return null;
    if (el.closest && el.closest('[data-snap-inspect-ui]')) return null;
    if (el === document.documentElement) return null;
    var tag = (el.tagName || '').toLowerCase();
    if (
      !el.getAttribute('data-snap-loc') &&
      (tag === 'path' || tag === 'circle' || tag === 'rect' || tag === 'line' ||
       tag === 'polyline' || tag === 'polygon' || tag === 'g' || tag === 'ellipse')
    ) {
      var locHost = el.closest ? el.closest('[data-snap-loc]') : null;
      if (locHost) return locHost;
      var svgHost = el.closest ? el.closest('svg') : null;
      if (svgHost) return svgHost;
    }
    return el;
  }

  function buildSelectorHint(el) {
    var parts = [];
    var curr = el;
    var depth = 0;
    while (curr && curr.nodeType === 1 && depth < 4) {
      var tag = (curr.tagName || 'div').toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      var id = curr.getAttribute ? curr.getAttribute('id') : '';
      if (id && /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/.test(id)) {
        parts.unshift(tag + '#' + id);
        break;
      }
      var part = tag;
      var clsStr = getClassString(curr).trim();
      if (clsStr) {
        var tokens = clsStr.split(/\\s+/).filter(function(c) {
          return /^[A-Za-z_-][A-Za-z0-9_-]{1,28}$/.test(c);
        }).slice(0, 2);
        if (tokens.length > 0) {
          part += '.' + tokens.join('.');
        }
      }
      var parent = curr.parentElement;
      if (parent) {
        var sameTagIdx = 0;
        var sameTagTotal = 0;
        var children = parent.children;
        for (var k = 0; k < children.length; k++) {
          if (children[k].tagName === curr.tagName) {
            sameTagTotal++;
            if (children[k] === curr) sameTagIdx = sameTagTotal;
          }
        }
        if (sameTagTotal > 1 && sameTagIdx > 0) {
          part += ':nth-of-type(' + sameTagIdx + ')';
        }
      }
      parts.unshift(part);
      curr = parent;
      depth++;
    }
    return parts.join(' > ').slice(0, 140);
  }

  function paintOverlay(el, pulse) {
    if (!el || !el.getBoundingClientRect) {
      hideOverlay();
      return;
    }
    if (!ensureOverlay()) return;
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      hideOverlay();
      return;
    }
    overlayBox.style.display = 'block';
    overlayBox.style.top = rect.top + 'px';
    overlayBox.style.left = rect.left + 'px';
    overlayBox.style.width = rect.width + 'px';
    overlayBox.style.height = rect.height + 'px';
    overlayBox.style.animation = pulse ? 'snapInspectPulse 450ms ease-in-out 2' : '';

    var tag = (el.tagName || 'element').toLowerCase();
    var loc = getSourceLoc(el);
    var clsFirst = getClassString(el).trim().split(/\\s+/)[0] || '';
    var labelText = '<' + tag + '>' + (loc ? (' · ' + loc) : (clsFirst ? ('.' + clsFirst.slice(0, 24)) : ''));
    overlayLabel.textContent = labelText;
    overlayLabel.style.display = 'block';

    var labelH = overlayLabel.offsetHeight || 20;
    var labelW = overlayLabel.offsetWidth || 120;
    var topPos = rect.top - labelH - 6;
    if (topPos < 6) {
      var belowPos = rect.bottom + 6;
      topPos = belowPos + labelH <= window.innerHeight - 4 ? belowPos : Math.max(6, rect.top + 6);
    }
    var leftPos = Math.max(6, Math.min(rect.left, window.innerWidth - labelW - 6));
    overlayLabel.style.top = topPos + 'px';
    overlayLabel.style.left = leftPos + 'px';
  }

  function onPointerMove(e) {
    if (!inspectEnabled) return;
    e.stopPropagation();
    var target = resolveInspectTarget(e.target);
    if (target !== hoveredEl) {
      hoveredEl = target;
    }
    if (target) {
      paintOverlay(target, false);
    } else if (!isFlashing) {
      hideOverlay();
    }
  }

  function onBlockPointer(e) {
    if (!inspectEnabled) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  function onInspectClick(e) {
    if (!inspectEnabled) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    var target = resolveInspectTarget(e.target) || hoveredEl;
    if (!target) return;
    var tagName = (target.tagName || 'div').toLowerCase();
    var sourceLoc = getSourceLoc(target);
    var rawText = (typeof target.innerText === 'string' && target.innerText) || target.textContent || '';
    var textPreview = rawText.replace(/\\s+/g, ' ').trim().slice(0, 60);
    var classPreview = getClassString(target).replace(/\\s+/g, ' ').trim().slice(0, 80);
    var selectorHint = buildSelectorHint(target);
    paintOverlay(target, true);
    post('inspect_select', {
      tagName: tagName,
      sourceLoc: sourceLoc,
      textPreview: textPreview,
      selectorHint: selectorHint,
      classPreview: classPreview,
      shiftKey: Boolean(e.shiftKey)
    });
  }

  function onInspectScrollOrResize() {
    if (inspectEnabled && hoveredEl && hoveredEl.isConnected && !isFlashing) {
      paintOverlay(hoveredEl, false);
    }
  }

  function onInspectPointerLeave() {
    if (inspectEnabled && !isFlashing) {
      hoveredEl = null;
      hideOverlay();
    }
  }

  function setInspectEnabled(next) {
    var enabled = Boolean(next);
    if (inspectEnabled === enabled) return;
    inspectEnabled = enabled;
    var docEl = document.documentElement;
    if (enabled) {
      ensureOverlay();
      if (docEl) docEl.setAttribute('data-snap-inspect-active', '1');
      window.addEventListener('pointermove', onPointerMove, true);
      window.addEventListener('pointerdown', onBlockPointer, true);
      window.addEventListener('mousedown', onBlockPointer, true);
      window.addEventListener('click', onInspectClick, true);
      window.addEventListener('scroll', onInspectScrollOrResize, true);
      window.addEventListener('resize', onInspectScrollOrResize, true);
      document.addEventListener('pointerleave', onInspectPointerLeave, true);
    } else {
      if (docEl) docEl.removeAttribute('data-snap-inspect-active');
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerdown', onBlockPointer, true);
      window.removeEventListener('mousedown', onBlockPointer, true);
      window.removeEventListener('click', onInspectClick, true);
      window.removeEventListener('scroll', onInspectScrollOrResize, true);
      window.removeEventListener('resize', onInspectScrollOrResize, true);
      document.removeEventListener('pointerleave', onInspectPointerLeave, true);
      hoveredEl = null;
      if (!isFlashing) hideOverlay();
    }
  }

  function highlightAnchor(payload) {
    if (flashTimer) {
      window.clearTimeout(flashTimer);
      flashTimer = null;
    }
    isFlashing = false;
    if (!payload || (!payload.sourceLoc && !payload.selectorHint)) {
      if (!inspectEnabled) hideOverlay();
      return;
    }
    var target = null;
    if (payload.selectorHint) {
      try {
        var bySel = document.querySelector(payload.selectorHint);
        if (bySel && (!payload.sourceLoc || getSourceLoc(bySel) === payload.sourceLoc)) {
          target = bySel;
        }
      } catch (_) {}
    }
    if (!target && payload.sourceLoc) {
      var escapedLoc = String(payload.sourceLoc).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
      try {
        target = document.querySelector('[data-snap-loc="' + escapedLoc + '"]');
      } catch (_) {}
    }
    if (!target && payload.selectorHint) {
      try {
        target = document.querySelector(payload.selectorHint);
      } catch (_) {}
    }
    if (!target) {
      if (!inspectEnabled) hideOverlay();
      return;
    }
    try {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    } catch (_) {}
    isFlashing = true;
    paintOverlay(target, true);
    flashTimer = window.setTimeout(function() {
      flashTimer = null;
      isFlashing = false;
      if (inspectEnabled && hoveredEl && hoveredEl.isConnected) {
        paintOverlay(hoveredEl, false);
      } else {
        hideOverlay();
      }
    }, 900);
  }

  window.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && inspectEnabled) {
      e.preventDefault();
      post('inspect_escape', {});
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'i' || e.key === 'I' || e.code === 'KeyI')) {
      e.preventDefault();
      post('inspect_toggle_shortcut', {});
    }
  }, true);

  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    if (TARGET_ORIGIN !== '*' && event.origin !== TARGET_ORIGIN) return;
    var d = event.data;
    if (!d || typeof d !== 'object') return;
    if (d.source !== 'snapbuild-host' || d.renderToken !== TOKEN) return;
    if (d.type === 'toggle_inspect') {
      setInspectEnabled(Boolean(d.payload && d.payload.enabled));
    } else if (d.type === 'highlight_anchor') {
      highlightAnchor(d.payload || null);
    }
  });
`
    : '';

  return `
(function() {
  var TOKEN = ${JSON.stringify(renderToken)};
  var TARGET_ORIGIN = ${JSON.stringify(safeOrigin)};
  var consoleCount = 0;

  function post(type, payload) {
    try {
      window.parent.postMessage({
        source: 'snapbuild-sandbox',
        renderToken: TOKEN,
        type: type,
        payload: payload
      }, TARGET_ORIGIN);
    } catch (_) {}
  }

  function formatError(err, fallbackMsg) {
    if (!err) return { message: fallbackMsg || '未知运行时错误', stack: '' };
    if (typeof err === 'string') return { message: err, stack: '' };
    return {
      message: String(err.message || fallbackMsg || '未知运行时错误'),
      stack: err.stack ? String(err.stack) : ''
    };
  }

  window.__SNAP_REPORT_READY__ = function() {
    post('ready', { timestamp: Date.now() });
  };

  window.__SNAP_REPORT_ERROR__ = function(err) {
    post('runtime_error', formatError(err));
  };

  window.addEventListener('error', function(event) {
    if (event.error) {
      post('runtime_error', formatError(event.error, event.message));
    } else {
      var loc = event.filename ? (' (' + event.filename + ':' + event.lineno + ':' + event.colno + ')') : '';
      post('runtime_error', {
        message: String(event.message || '脚本执行异常') + loc,
        stack: ''
      });
    }
  });

  window.addEventListener('unhandledrejection', function(event) {
    post('runtime_error', formatError(event.reason, '未处理的 Promise 异常'));
  });

  ['log', 'warn', 'error'].forEach(function(level) {
    var orig = console[level];
    if (typeof orig !== 'function') return;
    console[level] = function() {
      try {
        if (consoleCount < 120) {
          consoleCount++;
          var args = Array.prototype.slice.call(arguments, 0, 5).map(function(arg) {
            if (typeof arg === 'string') return arg.slice(0, 300);
            try { return JSON.stringify(arg).slice(0, 300); } catch (_) { return String(arg).slice(0, 300); }
          });
          post('console', { level: level, args: args, timestamp: Date.now() });
        }
      } catch (_) {}
      return orig.apply(console, arguments);
    };
  });
${inspectBlock}
})();
`.trim();
}

function buildFrontendFileMap(files: SandboxVirtualFile[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of files) {
    const normalized = normalizePath(file.path);
    if (!normalized || normalized.startsWith('backend/')) continue;
    map.set(normalized, file.content);
  }
  return map;
}

function detectFrontendRoot(
  fileMap: Map<string, string>,
  entryFile: string,
  backendStack: BackendStack,
): string {
  const normalizedEntry = normalizePath(entryFile);
  if (normalizedEntry.startsWith('frontend/')) return 'frontend/';
  if (backendStack !== 'none') {
    for (const key of fileMap.keys()) {
      if (key.startsWith('frontend/')) return 'frontend/';
    }
  }
  return '';
}

function resolveVirtualPath(
  fileMap: Map<string, string>,
  candidateBase: string,
): string | null {
  const normalized = normalizePath(candidateBase);
  if (fileMap.has(normalized)) return normalized;

  const extensions = [
    '.tsx',
    '.ts',
    '.jsx',
    '.js',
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
    if (fileMap.has(withExt)) return withExt;
  }

  return null;
}

function resolveEntryPath(
  fileMap: Map<string, string>,
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  entryFile: string,
): string | null {
  const candidates = [
    normalizePath(entryFile),
    normalizePath(getDefaultEntryFile(frontendStack, backendStack)),
  ];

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
    );
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    const hit = resolveVirtualPath(fileMap, candidate);
    if (hit) return hit;
  }

  // 兜底：返回第一个符合语言栈的前端文件
  for (const key of fileMap.keys()) {
    if (frontendStack === 'html' && key.endsWith('.html')) return key;
    if (frontendStack !== 'html' && /\.(tsx|ts|jsx|js|vue)$/i.test(key)) return key;
  }

  return null;
}

/**
 * 轻量 .vue 单文件组件切片器兜底：提取 <template> / <script> / <style>，
 * 支持 Options/Composition API 的 export default 以及常见的 <script setup> 顶层绑定暴露。
 */
function transformVueSfc(
  source: string,
  filePath: string,
  collectedCss: Map<string, string>,
  enableInspect: boolean,
): { code: string; loader: esbuild.Loader } {
  const templateBlock = extractVueTemplateBlock(source);
  const scriptMatch = /<script([^>]*)>([\s\S]*?)<\/script>/i.exec(source);
  const styleRegex = /<style[^>]*>([\s\S]*?)<\/style>/gi;

  let styleIdx = 0;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = styleRegex.exec(source)) !== null) {
    const css = styleMatch[1]?.trim();
    if (css) {
      collectedCss.set(`${filePath}#style-${styleIdx++}`, css);
    }
  }

  const rawTemplateBody = templateBlock?.body ?? '';
  const instrumentedTemplate =
    enableInspect && templateBlock
      ? injectHtmlSourceLocs(rawTemplateBody, filePath, templateBlock.startLine)
      : rawTemplateBody;
  const templateHtml = instrumentedTemplate.trim();
  if (!scriptMatch) {
    return {
      code: `export default { template: ${JSON.stringify(templateHtml)} };`,
      loader: 'js',
    };
  }

  const attrs = scriptMatch[1] ?? '';
  const scriptBody = scriptMatch[2] ?? '';
  const isTs = /\blang\s*=\s*["']ts["']/i.test(attrs) || filePath.endsWith('.ts');
  const isSetup = /\bsetup\b/i.test(attrs);
  const loader: esbuild.Loader = isTs ? 'ts' : 'js';

  if (isSetup) {
    const lines = scriptBody.split('\n');
    const importLines: string[] = [];
    const bodyLines: string[] = [];

    for (const line of lines) {
      if (/^\s*import\s+/.test(line)) {
        importLines.push(line);
      } else {
        bodyLines.push(line);
      }
    }

    const setupBody = bodyLines.join('\n');
    const bindings = new Set<string>();
    const declRegex =
      /(?:^|\n)\s*(?:const|let|var|function|async\s+function)\s+([A-Za-z_$][\w$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = declRegex.exec(setupBody)) !== null) {
      if (m[1]) bindings.add(m[1]);
    }
    const destructRegex = /(?:^|\n)\s*(?:const|let|var)\s*\{([^}]+)\}\s*=/g;
    while ((m = destructRegex.exec(setupBody)) !== null) {
      const inner = m[1] ?? '';
      for (const item of inner.split(',')) {
        const clean = item.split(':').pop()?.split('=')[0]?.trim();
        if (clean && /^[A-Za-z_$][\w$]*$/.test(clean)) {
          bindings.add(clean);
        }
      }
    }

    const returnObj = Array.from(bindings).join(', ');
    const code = [
      ...importLines,
      `export default {`,
      `  template: ${JSON.stringify(templateHtml)},`,
      `  setup() {`,
      setupBody,
      `    return { ${returnObj} };`,
      `  }`,
      `};`,
    ].join('\n');
    return { code, loader };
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
    return { code, loader };
  }

  return {
    code: `${scriptBody}\nexport default { template: ${JSON.stringify(templateHtml)} };`,
    loader,
  };
}

function compileHtmlStack(
  fileMap: Map<string, string>,
  entryPath: string,
  origin: string,
  renderToken: string,
  theme: 'dark' | 'light',
  enableInspect: boolean,
): SandboxCompileResult {
  const warnings: string[] = [];
  const rawHtml = fileMap.get(entryPath) ?? '';
  const entryDir = dirname(entryPath);
  const tailwindUrl = `${origin}/sandbox/tailwindcss-browser.js`;
  const csp = buildCspContent(origin, false);
  const bridgeScript = buildBridgeScript(renderToken, origin, enableInspect);

  // 先在原始源码上按真实行号注入定位标记，避免后续内联脚本/头标签导致行号偏移
  let html = enableInspect ? injectHtmlSourceLocs(rawHtml, entryPath, 1) : rawHtml;

  // 移除可能触发 CSP 报错的外网 CDN 脚本（如 cdn.tailwindcss.com）
  html = html.replace(
    /<script[^>]+src=["']https?:\/\/cdn\.tailwindcss\.com[^"']*["'][^>]*>\s*<\/script>/gi,
    '',
  );

  // 内联相对路径样式表 <link rel="stylesheet" href="...">
  html = html.replace(
    /<link\b([^>]*?)href=["']([^"']+)["']([^>]*?)>/gi,
    (full, before: string, href: string, after: string) => {
      const combinedAttrs = `${before} ${after}`;
      if (!/rel=["']stylesheet["']/i.test(combinedAttrs)) return full;
      if (/^(?:https?:|data:|\/\/)/i.test(href)) return full;
      const targetPath = joinPath(entryDir, href);
      const cssContent = fileMap.get(targetPath);
      if (cssContent === undefined) {
        warnings.push(`未找到本地样式文件：${href}`);
        return full;
      }
      const { plainCss, tailwindCss } = sanitizeUserCss(cssContent);
      const tags: string[] = [];
      if (plainCss) tags.push(`<style>${escapeInlineStyle(plainCss)}</style>`);
      if (tailwindCss) {
        tags.push(`<style type="text/tailwindcss">${escapeInlineStyle(tailwindCss)}</style>`);
      }
      return tags.join('\n');
    },
  );

  // 先为页面原本的无 src 内联 JS 脚本注入死循环保护（跳过 JSON/模板等非可执行类型）
  html = html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (full, attrs: string, body: string) => {
      if (/\bsrc\s*=/i.test(attrs)) return full;
      const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const scriptType = typeMatch?.[1]?.trim().toLowerCase() ?? '';
      if (
        scriptType &&
        scriptType !== 'text/javascript' &&
        scriptType !== 'application/javascript' &&
        scriptType !== 'module'
      ) {
        return full;
      }
      if (!body.trim()) return full;
      const guarded = injectLoopGuard(body);
      return `<script${attrs}>${escapeInlineScript(guarded)}</script>`;
    },
  );

  // 内联相对路径脚本 <script src="..."></script>，保留 defer 执行时机并注入死循环保护
  html = html.replace(
    /<script\b([^>]*?)src=["']([^"']+)["']([^>]*?)>\s*<\/script>/gi,
    (full, before: string, src: string, after: string) => {
      if (/^(?:https?:|data:|\/\/)/i.test(src)) return full;
      const targetPath = joinPath(entryDir, src);
      const jsContent = fileMap.get(targetPath);
      if (jsContent === undefined) {
        warnings.push(`未找到本地脚本文件：${src}`);
        return full;
      }
      const combinedAttrs = `${before} ${after}`;
      const isModule = /\btype\s*=\s*["']module["']/i.test(combinedAttrs);
      const hasDefer = /\bdefer\b/i.test(combinedAttrs);
      const guarded = injectLoopGuard(jsContent);
      const wrapped =
        hasDefer && !isModule
          ? `window.addEventListener('DOMContentLoaded', function() {\n${guarded}\n});`
          : guarded;
      return `<script${isModule ? ' type="module"' : ''}>${escapeInlineScript(wrapped)}</script>`;
    },
  );

  // 若用户存在未显式引用的同目录 styles.css / style.css，自动兜底注入
  const headInject = [
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    `<script>${escapeInlineScript(bridgeScript)}</script>`,
    `<script src="${tailwindUrl}"></script>`,
  ].join('\n');

  const readyScript = `<script>
(function() {
  function fireReady() { if (window.__SNAP_REPORT_READY__) window.__SNAP_REPORT_READY__(); }
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    requestAnimationFrame(fireReady);
  } else {
    window.addEventListener('DOMContentLoaded', function() { requestAnimationFrame(fireReady); });
  }
})();
</script>`;

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (tag) => `${tag}\n${headInject}`);
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(/<html[^>]*>/i, (tag) => `${tag}\n<head>\n${headInject}\n</head>`);
  } else {
    html = `<!doctype html>
<html lang="zh-CN" class="${theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${headInject}
</head>
<body>
${html}
</body>
</html>`;
  }

  if (/<\/body>/i.test(html)) {
    html = html.replace(/<\/body>/i, `${readyScript}\n</body>`);
  } else {
    html = `${html}\n${readyScript}`;
  }

  return { srcdoc: rewriteVirtualAssetUrls(html, origin), warnings };
}

function getLoaderFromPath(filePath: string): esbuild.Loader {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts')) return 'ts';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.json')) return 'json';
  return 'js';
}

function buildReactBootstrapSource(entryFilePath: string): string {
  return `
import React from 'react';
import { createRoot } from 'react-dom/client';
import * as UserModule from ${JSON.stringify(entryFilePath)};

const UserApp =
  UserModule.default ||
  UserModule.App ||
  Object.values(UserModule).find((v) => typeof v === 'function');

class SnapErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    if (typeof window.__SNAP_REPORT_ERROR__ === 'function') {
      window.__SNAP_REPORT_ERROR__(error);
    }
  }
  render() {
    if (this.state.error) {
      return React.createElement(
        'div',
        {
          style: {
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            color: '#ef4444',
            fontSize: '13px',
          },
        },
        '组件渲染发生异常，请查看右侧诊断面板。'
      );
    }
    return this.props.children;
  }
}

if (!UserApp) {
  throw new Error('未在入口文件 ${entryFilePath} 中找到默认导出的 React 组件');
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('沙箱挂载容器 #root 不存在');
}

const root = createRoot(container);
root.render(
  React.createElement(
    SnapErrorBoundary,
    null,
    React.createElement(UserApp)
  )
);

requestAnimationFrame(() => {
  if (typeof window.__SNAP_REPORT_READY__ === 'function') {
    window.__SNAP_REPORT_READY__();
  }
});
`.trim();
}

function buildVueBootstrapSource(entryFilePath: string): string {
  return `
import { createApp } from 'vue';
import * as UserModule from ${JSON.stringify(entryFilePath)};

const UserApp =
  UserModule.default ||
  UserModule.App ||
  Object.values(UserModule).find((v) => v && (typeof v === 'object' || typeof v === 'function'));

if (!UserApp) {
  throw new Error('未在入口文件 ${entryFilePath} 中找到默认导出的 Vue 组件');
}

const app = createApp(UserApp);
app.config.errorHandler = (err) => {
  if (typeof window.__SNAP_REPORT_ERROR__ === 'function') {
    window.__SNAP_REPORT_ERROR__(err);
  }
};

const container = document.getElementById('root');
if (!container) {
  throw new Error('沙箱挂载容器 #root 不存在');
}

app.mount(container);

requestAnimationFrame(() => {
  if (typeof window.__SNAP_REPORT_READY__ === 'function') {
    window.__SNAP_REPORT_READY__();
  }
});
`.trim();
}

function formatEsbuildError(err: unknown): Error {
  if (err && typeof err === 'object' && 'errors' in err) {
    const buildFailure = err as esbuild.BuildFailure;
    if (Array.isArray(buildFailure.errors) && buildFailure.errors.length > 0) {
      const first = buildFailure.errors[0];
      const loc = first.location
        ? `${first.location.file}:${first.location.line}:${first.location.column}`
        : '';
      const summary = loc ? `${first.text} (${loc})` : first.text;
      const details = buildFailure.errors
        .map((item) => {
          const itemLoc = item.location
            ? `[${item.location.file}:${item.location.line}:${item.location.column}] `
            : '';
          const linePreview = item.location?.lineText ? `\n  > ${item.location.lineText}` : '';
          return `${itemLoc}${item.text}${linePreview}`;
        })
        .join('\n\n');
      const error = new Error(summary);
      error.stack = details;
      return error;
    }
  }
  return err instanceof Error ? err : new Error(String(err));
}

export async function compileSandboxHtml(
  input: SandboxCompileInput,
): Promise<SandboxCompileResult> {
  const {
    frontendStack,
    backendStack,
    entryFile,
    files,
    renderToken,
    theme = 'dark',
    enableInspect = false,
  } = input;
  const origin = window.location.origin;
  const fileMap = buildFrontendFileMap(files);

  if (fileMap.size === 0) {
    throw new Error('当前版本没有可供预览的前端文件');
  }

  const resolvedEntry = resolveEntryPath(fileMap, frontendStack, backendStack, entryFile);
  if (!resolvedEntry) {
    throw new Error(`未找到可执行的入口文件（期望：${entryFile}）`);
  }

  if (frontendStack === 'html') {
    return compileHtmlStack(fileMap, resolvedEntry, origin, renderToken, theme, enableInspect);
  }

  const esbuildApi = await getEsbuild();
  const frontendRoot = detectFrontendRoot(fileMap, resolvedEntry, backendStack);
  const collectedCss = new Map<string, string>();
  const warnings: string[] = [];

  const virtualEntryId = frontendStack === 'vue-ts' ? 'snap-entry:main.ts' : 'snap-entry:main.tsx';
  const bootstrapCode =
    frontendStack === 'vue-ts'
      ? buildVueBootstrapSource(`./${resolvedEntry}`)
      : buildReactBootstrapSource(`./${resolvedEntry}`);

  const virtualFsPlugin: esbuild.Plugin = {
    name: 'snap-virtual-fs',
    setup(build) {
      // 1. 虚拟引导入口
      build.onResolve({ filter: /^snap-entry:/ }, (args) => ({
        path: args.path,
        namespace: 'snap-entry',
      }));

      build.onLoad({ filter: /.*/, namespace: 'snap-entry' }, () => ({
        contents: bootstrapCode,
        loader: frontendStack === 'vue-ts' ? 'ts' : 'tsx',
        resolveDir: '/',
      }));

      // 2. 路由全部模块引用：白名单包 / 相对路径 / @/ 别名 / 拒绝未知第三方包
      build.onResolve({ filter: /.*/ }, (args) => {
        const specifier = args.path;

        // 白名单离线包
        if (VENDOR_SET.has(specifier)) {
          return {
            path: specifier,
            namespace: 'snap-vendor',
          };
        }

        // 相对路径或根路径
        if (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')) {
          const baseDir =
            args.namespace === 'snap-entry' || !args.importer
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
                text: `无法在虚拟文件系统中找到模块 "${specifier}"（查找路径：${candidate}）`,
              },
            ],
          };
        }

        // @/ 别名映射当前前端根 src/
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
          return {
            errors: [
              {
                text: `无法解析别名路径 "${specifier}"（已尝试 ${primaryCandidate}）`,
              },
            ],
          };
        }

        // 未知第三方依赖：严禁发起外网请求，立即报错并列出白名单便于一键 AI 修复
        return {
          errors: [
            {
              text: `离线沙箱不支持外部依赖包 "${specifier}"。当前内置白名单仅包含：${SANDBOX_VENDOR_PACKAGES.join(', ')}。请移除该依赖或点击「交给 AI 一键修复」。`,
            },
          ],
        };
      });

      // 3. 白名单包从 window.__SNAP_VENDOR__ 同步加载
      build.onLoad({ filter: /.*/, namespace: 'snap-vendor' }, (args) => {
        if (args.path === 'clsx') {
          return {
            contents: `
const m = window.__SNAP_VENDOR__["clsx"];
const fn = (m && (m.clsx || m.default)) || m;
module.exports = fn;
module.exports.clsx = fn;
module.exports.default = fn;
`,
            loader: 'js',
          };
        }

        // React 19 生产包中 react/jsx-dev-runtime.jsxDEV 为 undefined，
        // 统一包装并桥接到 react/jsx-runtime，同时在工作台点选模式下为原生标签附加 data-snap-loc。
        if (args.path === 'react/jsx-dev-runtime') {
          return {
            contents: `
const devRt = window.__SNAP_VENDOR__["react/jsx-dev-runtime"] || {};
const prodRt = window.__SNAP_VENDOR__["react/jsx-runtime"] || {};
const rawJsxDEV = typeof devRt.jsxDEV === "function" ? devRt.jsxDEV : null;
const fallbackJsx = typeof prodRt.jsx === "function" ? prodRt.jsx : null;
const fallbackJsxs = typeof prodRt.jsxs === "function" ? prodRt.jsxs : fallbackJsx;
const Fragment = devRt.Fragment || prodRt.Fragment;
const injectLoc = ${enableInspect ? 'true' : 'false'};
function jsxDEV(type, props, key, isStaticChildren, source, self) {
  var nextProps = props;
  if (
    injectLoc &&
    typeof type === "string" &&
    source &&
    source.fileName &&
    typeof source.lineNumber === "number" &&
    (!props || props["data-snap-loc"] == null)
  ) {
    nextProps = Object.assign({}, props, {
      "data-snap-loc": source.fileName + ":" + source.lineNumber
    });
  }
  if (rawJsxDEV) {
    return rawJsxDEV(type, nextProps, key, isStaticChildren, source, self);
  }
  var fn = isStaticChildren ? fallbackJsxs : fallbackJsx;
  return fn(type, nextProps || {}, key);
}
module.exports = { Fragment: Fragment, jsxDEV: jsxDEV };
`,
            loader: 'js',
          };
        }

        return {
          contents: `module.exports = window.__SNAP_VENDOR__[${JSON.stringify(args.path)}];`,
          loader: 'js',
        };
      });

      // 4. 加载虚拟文件系统源码：CSS 收集，TS/JSX/Vue 转换并注入死循环保护
      build.onLoad({ filter: /.*/, namespace: 'snap-vfs' }, async (args) => {
        const filePath = args.path;
        const source = fileMap.get(filePath);
        if (source === undefined) {
          return {
            errors: [{ text: `虚拟文件不存在：${filePath}` }],
          };
        }

        if (filePath.toLowerCase().endsWith('.css')) {
          collectedCss.set(filePath, source);
          return {
            contents: '',
            loader: 'js',
          };
        }

        if (filePath.toLowerCase().endsWith('.json')) {
          return {
            contents: source,
            loader: 'json',
          };
        }

        let codeToTransform = source;
        let loader: esbuild.Loader = getLoaderFromPath(filePath);

        if (filePath.toLowerCase().endsWith('.vue')) {
          const sfc = transformVueSfc(source, filePath, collectedCss, enableInspect);
          codeToTransform = sfc.code;
          loader = sfc.loader;
        }

        const useJsxDev =
          enableInspect &&
          (frontendStack === 'react-ts' || frontendStack === 'react-js') &&
          (loader === 'tsx' || loader === 'jsx');

        // 先用 esbuild.transform 剥离 TS 类型与 JSX，再交给 acorn 注入循环计数器
        const transformed = await esbuildApi.transform(codeToTransform, {
          loader,
          jsx: 'automatic',
          jsxDev: useJsxDev,
          target: 'es2022',
          format: 'esm',
          sourcefile: filePath,
        });

        const guardedCode = injectLoopGuard(transformed.code);

        return {
          contents: guardedCode,
          loader: 'js',
          resolveDir: `/${dirname(filePath)}`,
        };
      });
    },
  };

  let bundledCode = '';
  try {
    const result = await esbuildApi.build({
      entryPoints: [virtualEntryId],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      jsx: 'automatic',
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      plugins: [virtualFsPlugin],
    });

    if (result.warnings.length > 0) {
      for (const w of result.warnings) {
        warnings.push(w.text);
      }
    }

    bundledCode = result.outputFiles?.[0]?.text ?? '';
  } catch (err) {
    throw formatEsbuildError(err);
  }

  // 兜底收集前端根目录下可能未显式 import 的主样式文件
  for (const fallbackCssPath of [
    `${frontendRoot}src/index.css`,
    `${frontendRoot}src/styles.css`,
    `${frontendRoot}src/App.css`,
  ]) {
    const normalizedCss = normalizePath(fallbackCssPath);
    if (fileMap.has(normalizedCss) && !collectedCss.has(normalizedCss)) {
      collectedCss.set(normalizedCss, fileMap.get(normalizedCss)!);
    }
  }

  const plainStyles: string[] = [];
  const tailwindStyles: string[] = [];
  for (const cssContent of collectedCss.values()) {
    const { plainCss, tailwindCss } = sanitizeUserCss(cssContent);
    if (plainCss) plainStyles.push(plainCss);
    if (tailwindCss) tailwindStyles.push(tailwindCss);
  }

  // 隔离 srcdoc iframe origin 为 null，必须使用宿主绝对地址加载离线静态资源与签名上传图片素材
  const vendorUrl = `${origin}/sandbox/vendor.js`;
  const tailwindUrl = `${origin}/sandbox/tailwindcss-browser.js`;
  const csp = buildCspContent(origin, frontendStack === 'vue-ts');
  const bridgeScript = buildBridgeScript(renderToken, origin, enableInspect);
  const resolvedPlainCss = rewriteVirtualAssetUrls(plainStyles.join('\n\n'), origin);
  const resolvedTailwindCss = rewriteVirtualAssetUrls(tailwindStyles.join('\n\n'), origin);
  const resolvedBundledCode = rewriteVirtualAssetUrls(bundledCode, origin);

  const srcdoc = `<!doctype html>
<html lang="zh-CN" class="${theme}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <style>
    html, body, #root { margin: 0; padding: 0; min-height: 100%; }
  </style>
  ${resolvedPlainCss ? `<style>${escapeInlineStyle(resolvedPlainCss)}</style>` : ''}
  ${
    resolvedTailwindCss
      ? `<style type="text/tailwindcss">${escapeInlineStyle(resolvedTailwindCss)}</style>`
      : ''
  }
  <script>${escapeInlineScript(bridgeScript)}</script>
  <script src="${tailwindUrl}"></script>
  <script src="${vendorUrl}"></script>
</head>
<body>
  <div id="root"></div>
  <script>${escapeInlineScript(resolvedBundledCode)}</script>
</body>
</html>`;

  return { srcdoc, warnings };
}
