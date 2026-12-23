import prettier from 'prettier';
import type { VirtualWorkspace } from '../agent/virtualWorkspace.js';
import { detectMinifiedCodeFile } from './verifyBuild.js';

export interface AutoFormatFileRecord {
  path: string;
  beforeLines: number;
  afterLines: number;
  durationMs: number;
}

function resolvePrettierParser(filePath: string): string | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx') || lower.endsWith('.ts')) return 'typescript';
  if (lower.endsWith('.jsx') || lower.endsWith('.js') || lower.endsWith('.mjs')) return 'babel';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.html')) return 'html';
  return null;
}

function countNonEmptyLines(text: string): number {
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length > 0) count++;
  }
  return count;
}

/**
 * 扫描虚拟工作区中触发密排/单行压缩判定的代码与样式文件，直接使用 Prettier 在原有代码逻辑 100% 不变的前提下
 * 就地格式化为清晰的多行缩进代码（通常 10~30ms，零额外大模型 Token），彻底避免大模型反复整文件重写。
 * 若文件本身存在语法错误导致 Prettier 解析失败，静默保留原内容交由后续 esbuild 报错定位。
 */
export async function autoFormatDenseWorkspaceFiles(
  workspace: VirtualWorkspace,
): Promise<{
  formatted: AutoFormatFileRecord[];
  formattedPaths: Set<string>;
}> {
  const formatted: AutoFormatFileRecord[] = [];
  const formattedPaths = new Set<string>();
  const fileMap = workspace.getFileMap();

  for (const [filePath, content] of fileMap.entries()) {
    const parser = resolvePrettierParser(filePath);
    if (!parser) continue;

    const check = detectMinifiedCodeFile(filePath, content);
    if (!check.isMinified) continue;

    const start = Date.now();
    try {
      const nextContent = await prettier.format(content, {
        parser,
        printWidth: 100,
        tabWidth: 2,
        singleQuote: true,
        semi: true,
        trailingComma: 'all',
      });
      if (nextContent && nextContent !== content) {
        const beforeLines = countNonEmptyLines(content);
        const afterLines = countNonEmptyLines(nextContent);
        workspace.writeFile(filePath, nextContent);
        formattedPaths.add(filePath);
        formatted.push({
          path: filePath,
          beforeLines,
          afterLines,
          durationMs: Math.max(0, Date.now() - start),
        });
      }
    } catch {
      // 文件存在语法错误时交由后续 esbuild 编译校验返回精确语法报错，绝不覆盖源码
    }
  }

  return { formatted, formattedPaths };
}
