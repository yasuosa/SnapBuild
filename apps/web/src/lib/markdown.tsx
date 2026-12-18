import React from 'react';

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 防御性剔除模型回复中可能残余的 <snap_artifact> 原始标记，仅保留对话说明文本。
 */
export function stripArtifactTags(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/<snap_artifact[\s\S]*?<\/snap_artifact>/gi, '');
  // 流式尚未闭合的尾部标记同样隐藏，避免界面闪现原始 XML
  const openIndex = text.search(/<snap_artifact\b/i);
  if (openIndex !== -1) {
    text = text.slice(0, openIndex);
  }
  return text.trim();
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // 匹配行内代码、加粗、安全链接
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${idx++}`}
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--text-primary)] border border-[var(--border-subtle)]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold text-[var(--text-primary)]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (match[2] && match[3]) {
      const label = match[2];
      const href = match[3];
      if (isSafeHttpUrl(href)) {
        nodes.push(
          <a
            key={`${keyPrefix}-a-${idx++}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent-focus)] underline underline-offset-2 hover:opacity-80"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

interface MarkdownTextProps {
  content: string;
  className?: string;
}

/**
 * 严格转义的安全轻量 Markdown 渲染器：所有内容均通过 React 文本节点输出，不解析原始 HTML。
 */
export function MarkdownText({ content, className }: MarkdownTextProps) {
  const cleaned = stripArtifactTags(content);
  if (!cleaned) return null;

  const blocks: React.ReactNode[] = [];
  const lines = cleaned.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let blockIndex = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 跳过连续空行
    if (!line.trim()) {
      i++;
      continue;
    }

    // 代码块 ```
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={`pre-${blockIndex++}`}
          className="my-2 overflow-x-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-relaxed text-[var(--text-primary)]"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // 标题 # / ## / ###
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const headingClass =
        level === 1
          ? 'text-[15px] font-semibold text-[var(--text-primary)] mt-2 mb-1'
          : 'text-[13.5px] font-semibold text-[var(--text-primary)] mt-2 mb-1';
      blocks.push(
        <div key={`h-${blockIndex++}`} className={headingClass}>
          {renderInline(text, `h-${blockIndex}`)}
        </div>,
      );
      i++;
      continue;
    }

    // 无序列表 - / *
    if (/^[-*]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${blockIndex++}`} className="my-1.5 space-y-1 pl-4 list-disc text-[var(--text-secondary)]">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item, `ul-${blockIndex}-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // 有序列表 1.
    if (/^\d+\.\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${blockIndex++}`} className="my-1.5 space-y-1 pl-4 list-decimal text-[var(--text-secondary)]">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item, `ol-${blockIndex}-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // 普通段落
    const paragraphLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,3})\s+/.test(lines[i].trim()) &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paragraphLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`p-${blockIndex++}`} className="leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap break-words">
        {renderInline(paragraphLines.join('\n'), `p-${blockIndex}`)}
      </p>,
    );
  }

  return <div className={className ? `space-y-1.5 ${className}` : 'space-y-1.5'}>{blocks}</div>;
}
