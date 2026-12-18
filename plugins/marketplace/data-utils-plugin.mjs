/**
 * SnapBuild 市场示范第三方工具代码插件（运行在独立隔离 Node 子进程中）
 * 导出标准结构：
 * - kind: 'tool'
 * - tools: Array<{ name, description, readOnly?, parameters, execute(args, config) }>
 */

const SAMPLE_NAMES = [
  '林知夏',
  '陈明远',
  '周予安',
  '许嘉禾',
  '沈清辞',
  '陆景行',
  '宋晚晴',
  '江逾白',
];

const SAMPLE_STATUS = ['进行中', '已完成', '待评审', '已归档'];
const SAMPLE_CATEGORIES = ['核心增长', '企业安全', '研发效能', '数据平台'];

export default {
  kind: 'tool',
  tools: [
    {
      name: 'generate_mock_dataset',
      description: '按指定领域与条数快速生成逼真的中文业务演示数据集（JSON 数组）',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          domain: {
            type: 'string',
            description: '业务领域，如 saas / tasks / orders / users',
          },
          count: {
            type: 'number',
            description: '生成条数（1~20，默认 6）',
          },
        },
        required: ['domain'],
      },
      async execute(args) {
        const domain = String(args?.domain || 'saas').trim().toLowerCase();
        const rawCount = Number(args?.count ?? 6);
        const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(20, Math.round(rawCount))) : 6;

        const records = Array.from({ length: count }, (_, idx) => {
          const id = `${domain.slice(0, 3).toUpperCase()}-${String(101 + idx)}`;
          return {
            id,
            title: `${domain === 'orders' ? '企业订阅订单' : domain === 'tasks' ? '迭代需求任务' : '业务核心指标'} #${idx + 1}`,
            owner: SAMPLE_NAMES[idx % SAMPLE_NAMES.length],
            category: SAMPLE_CATEGORIES[idx % SAMPLE_CATEGORIES.length],
            status: SAMPLE_STATUS[idx % SAMPLE_STATUS.length],
            amount: 1200 + idx * 860,
            progress: Math.min(100, 25 + idx * 14),
            updatedAt: `2026-12-${String(10 + (idx % 8)).padStart(2, '0')}`,
          };
        });

        return {
          ok: true,
          summary: `已生成 ${records.length} 条 ${domain} 中文演示数据`,
          output: JSON.stringify(records, null, 2),
        };
      },
    },
    {
      name: 'validate_json_schema',
      description: '校验给定 JSON 字符串语法合法性并输出顶层键与记录数摘要',
      readOnly: true,
      parameters: {
        type: 'object',
        properties: {
          jsonText: {
            type: 'string',
            description: '待校验的 JSON 字符串',
          },
        },
        required: ['jsonText'],
      },
      async execute(args) {
        const raw = String(args?.jsonText ?? '');
        try {
          const parsed = JSON.parse(raw);
          const isArray = Array.isArray(parsed);
          const summary = isArray
            ? `JSON 校验通过：数组类型，共 ${parsed.length} 条元素`
            : typeof parsed === 'object' && parsed !== null
              ? `JSON 校验通过：对象类型，顶层键 [${Object.keys(parsed).slice(0, 10).join(', ')}]`
              : `JSON 校验通过：基础类型 ${typeof parsed}`;
          return {
            ok: true,
            summary,
            output: JSON.stringify({ valid: true, isArray, summary }),
          };
        } catch (err) {
          return {
            ok: false,
            summary: `JSON 语法无效：${err instanceof Error ? err.message : String(err)}`,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      },
    },
  ],
};
