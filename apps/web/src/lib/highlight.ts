import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import javascript from 'highlight.js/lib/languages/javascript';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';
import go from 'highlight.js/lib/languages/go';
import markdown from 'highlight.js/lib/languages/markdown';
import yaml from 'highlight.js/lib/languages/yaml';
import ini from 'highlight.js/lib/languages/ini';
import bash from 'highlight.js/lib/languages/bash';
import plaintext from 'highlight.js/lib/languages/plaintext';

hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('json', json);
hljs.registerLanguage('python', python);
hljs.registerLanguage('go', go);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('toml', ini);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('plaintext', plaintext);

const LANG_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  typescript: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  javascript: 'javascript',
  html: 'xml',
  vue: 'xml',
  xml: 'xml',
  css: 'css',
  json: 'json',
  python: 'python',
  py: 'python',
  go: 'go',
  md: 'markdown',
  markdown: 'markdown',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  sh: 'bash',
  bash: 'bash',
  plaintext: 'plaintext',
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function highlightCodeToLines(code: string, language: string): string[] {
  const normalized = LANG_MAP[language.toLowerCase()] ?? 'plaintext';
  if (!code) return [''];

  try {
    const highlighted =
      normalized === 'plaintext'
        ? escapeHtml(code)
        : hljs.highlight(code, { language: normalized, ignoreIllegals: true }).value;
    return splitHighlightedLines(highlighted);
  } catch {
    return escapeHtml(code).split('\n');
  }
}

/**
 * 按行拆分 highlight.js 输出，并自动补全跨行 <span> 标签，避免多行注释或模板字符串破坏行号布局。
 */
function splitHighlightedLines(html: string): string[] {
  const rawLines = html.split('\n');
  const openStack: string[] = [];
  const result: string[] = [];

  for (const line of rawLines) {
    const prefix = openStack.join('');
    const tagRegex = /<(\/?)span([^>]*)>/g;
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(line)) !== null) {
      if (match[1] === '/') {
        openStack.pop();
      } else {
        openStack.push(`<span${match[2]}>`);
      }
    }
    const suffix = '</span>'.repeat(openStack.length);
    result.push(`${prefix}${line}${suffix}`);
  }

  return result;
}
