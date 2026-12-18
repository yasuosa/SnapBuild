import * as acorn from 'acorn';

const MAX_LOOP_ITERATIONS = 100_000;

interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

interface Insertion {
  pos: number;
  kind: 'open' | 'close';
  depth: number;
  order: number;
  text: string;
}

const LOOP_TYPES = new Set([
  'WhileStatement',
  'ForStatement',
  'DoWhileStatement',
  'ForInStatement',
  'ForOfStatement',
]);

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AstNode).type === 'string' &&
    typeof (value as AstNode).start === 'number' &&
    typeof (value as AstNode).end === 'number'
  );
}

function parseWithFallback(code: string): { ast: AstNode; sourceType: 'module' | 'script' } {
  try {
    const ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowHashBang: true,
    }) as unknown as AstNode;
    return { ast, sourceType: 'module' };
  } catch {
    const ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowHashBang: true,
    }) as unknown as AstNode;
    return { ast, sourceType: 'script' };
  }
}

/**
 * 对已剥离 TS/JSX 的纯 JS 代码进行 AST 分析，为所有循环体注入独立局部计数器。
 * 兼容 ES 模块与传统 HTML 脚本；若遇到超出解析范围的语法则安全回退返回原代码。
 */
export function injectLoopGuard(jsCode: string): string {
  if (!jsCode.trim()) return jsCode;

  try {
    const { ast, sourceType } = parseWithFallback(jsCode);

    const insertions: Insertion[] = [];
    let loopCounter = 0;
    let orderCounter = 0;

    const walk = (node: AstNode, ancestors: AstNode[], depth: number) => {
      if (LOOP_TYPES.has(node.type)) {
        const body = node.body;
        if (isAstNode(body)) {
          const counterName = `__snapLoop${loopCounter++}`;
          const guardStmt = `if (++${counterName} > ${MAX_LOOP_ITERATIONS}) { throw new Error('检测到疑似死循环，已中止预览执行'); }`;

          // 若循环挂在 LabeledStatement 下（如 outer: for (...)），必须连同标签整体包入块，
          // 否则 continue/break label 会因标签不再直接指向循环而变成语法错误。
          let wrapTarget = node;
          let wrapDepth = depth;
          for (let i = ancestors.length - 1; i >= 0; i--) {
            const parent = ancestors[i];
            if (parent.type === 'LabeledStatement' && parent.body === wrapTarget) {
              wrapTarget = parent;
              wrapDepth = i;
            } else {
              break;
            }
          }

          insertions.push({
            pos: wrapTarget.start,
            kind: 'open',
            depth: wrapDepth,
            order: orderCounter++,
            text: `{ let ${counterName} = 0; `,
          });
          insertions.push({
            pos: wrapTarget.end,
            kind: 'close',
            depth: wrapDepth,
            order: orderCounter++,
            text: ' }',
          });

          if (body.type === 'BlockStatement') {
            insertions.push({
              pos: body.start + 1,
              kind: 'open',
              depth: depth + 1,
              order: orderCounter++,
              text: ` ${guardStmt} `,
            });
          } else {
            insertions.push({
              pos: body.start,
              kind: 'open',
              depth: depth + 1,
              order: orderCounter++,
              text: `{ ${guardStmt} `,
            });
            insertions.push({
              pos: body.end,
              kind: 'close',
              depth: depth + 1,
              order: orderCounter++,
              text: ' }',
            });
          }
        }
      }

      const nextAncestors = [...ancestors, node];
      for (const key of Object.keys(node)) {
        if (key === 'type' || key === 'start' || key === 'end') continue;
        const child = node[key];
        if (Array.isArray(child)) {
          for (const item of child) {
            if (isAstNode(item)) {
              walk(item, nextAncestors, depth + 1);
            }
          }
        } else if (isAstNode(child)) {
          walk(child, nextAncestors, depth + 1);
        }
      }
    };

    walk(ast, [], 0);

    if (insertions.length === 0) {
      return jsCode;
    }

    // 同一位置排序规则：先关闭前序节点再打开后续节点；同为打开时外层优先，同为关闭时内层优先
    insertions.sort((a, b) => {
      if (a.pos !== b.pos) return a.pos - b.pos;
      if (a.kind !== b.kind) return a.kind === 'close' ? -1 : 1;
      if (a.depth !== b.depth) {
        return a.kind === 'open' ? a.depth - b.depth : b.depth - a.depth;
      }
      return a.order - b.order;
    });

    const parts: string[] = [];
    let cursor = 0;
    for (const ins of insertions) {
      if (ins.pos > cursor) {
        parts.push(jsCode.slice(cursor, ins.pos));
        cursor = ins.pos;
      }
      parts.push(ins.text);
    }
    if (cursor < jsCode.length) {
      parts.push(jsCode.slice(cursor));
    }

    const transformed = parts.join('');

    // 二次快速语法校验，确保注入后 100% 合法；否则安全回退原代码
    acorn.parse(transformed, {
      ecmaVersion: 'latest',
      sourceType,
      allowHashBang: true,
    });

    return transformed;
  } catch {
    return jsCode;
  }
}
