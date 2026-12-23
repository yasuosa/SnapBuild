import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyStyleDirectionOverride,
  buildSeedIndexCssFromStyleDirection,
  buildStyleDirectionQuestionItem,
  buildStyleDirectionsRequest,
  formatStyleDirectionBriefForExecution,
  parseStyleDirections,
  pickContrastForeground,
  resolveSelectedStyleDirection,
} from '../src/services/generation/styleDirections.ts';

const SAMPLE_STYLE_RESPONSE = `\`\`\`snap-style-directions
{
  "options": [
    {
      "id": "style-a",
      "name": "暖调编辑部",
      "tagline": "米白纸感与衬线叙事，突出手工烘焙质感",
      "recommended": true,
      "themeMode": "light",
      "layoutVariant": "editorial_split",
      "surfaceStyle": "soft_shadow",
      "tokens": {
        "background": "#faf6f0",
        "foreground": "#1f1915",
        "card": "#ffffff",
        "primary": "#c25934",
        "primaryForeground": "#ffffff",
        "muted": "#efe8df",
        "mutedForeground": "#6b5f55",
        "border": "#e3d9cc",
        "radius": "0.5rem"
      },
      "typography": { "display": "serif", "body": "sans" },
      "preview": {
        "brandName": "山隅烘焙",
        "navItems": ["当季豆单", "烘焙日志", "冲煮指南"],
        "badge": "2026 春季微批次",
        "headline": "把高海拔产区风味带回日常餐桌",
        "subheadline": "小批量直火浅中烘焙，48 小时内新鲜直发。",
        "ctaPrimary": "探索当季豆单",
        "metrics": [{ "label": "产区直采", "value": "14+" }],
        "cards": [
          { "title": "耶加雪菲 · 沃卡", "subtitle": "柑橘 / 白桃", "tag": "浅烘" },
          { "title": "云南保山 · 蜜处理", "subtitle": "焦糖 / 杏仁", "tag": "中烘" }
        ]
      },
      "motionPrimitives": ["marquee", "blur-fade"]
    },
    {
      "id": "style-b",
      "name": "暗房烘焙工坊",
      "tagline": "深炭底色与铜金微光，强调沉浸氛围",
      "themeMode": "dark",
      "layoutVariant": "dark_bento",
      "surfaceStyle": "glass_glow",
      "tokens": {
        "background": "#0b0a09",
        "foreground": "#f5f2ed",
        "card": "#161412",
        "primary": "#d97706",
        "primaryForeground": "#09090b",
        "muted": "#1f1c19",
        "mutedForeground": "#a8a29e",
        "border": "#2a2521",
        "radius": "0.75rem"
      },
      "typography": { "display": "display", "body": "sans" },
      "preview": {
        "brandName": "黑炉咖啡",
        "navItems": ["风味图谱", "烘焙曲线", "会员订阅"],
        "badge": "限量直火批次",
        "headline": "每一克烘焙曲线都有迹可循",
        "subheadline": "暗调实验室风格与风味雷达实时对照。",
        "ctaPrimary": "预约品鉴",
        "cards": [
          { "title": "瑰夏微批次", "subtitle": "花香 / 佛手柑", "tag": "限量" },
          { "title": "意式拼配", "subtitle": "黑巧 / 烤榛果", "tag": "深烘" }
        ]
      }
    },
    {
      "id": "style-c",
      "name": "粗野潮酷豆仓",
      "tagline": "纯黑硬边与明快撞色，强视觉记忆点",
      "themeMode": "light",
      "layoutVariant": "neo_brutalist",
      "surfaceStyle": "hard_brutal",
      "tokens": {
        "background": "#fffdf7",
        "foreground": "#111111",
        "card": "#ffffff",
        "primary": "#ffe500",
        "primaryForeground": "#111111",
        "muted": "#f3efe2",
        "mutedForeground": "#44403c",
        "border": "#111111",
        "radius": "0px"
      },
      "typography": { "display": "display", "body": "mono" },
      "preview": {
        "brandName": "RAW BEANS",
        "navItems": ["BEANS", "BREW", "DROP"],
        "badge": "NO.04 DROP",
        "headline": "鲜烘直达，不玩虚的",
        "subheadline": "硬朗海报质感与极速下单体验。",
        "ctaPrimary": "抢先入手",
        "cards": [
          { "title": "SOE 拼配", "subtitle": "高醇厚浓缩基底", "tag": "HOT" },
          { "title": "手冲挂耳", "subtitle": "随时开冲", "tag": "NEW" }
        ]
      }
    }
  ]
}
\`\`\``;

test('parseStyleDirections parses 3 distinct cards cleanly and returns null on malformed output', () => {
  const req = buildStyleDirectionsRequest({
    userPrompt: '做一个独立精品咖啡烘焙品牌旗舰店',
    frontendStack: 'react-ts',
    backendStack: 'none',
  });
  assert.match(req.systemPrompt, /snap-style-directions/);
  assert.match(req.messages[0].content, /精品咖啡烘焙/);

  const cards = parseStyleDirections(SAMPLE_STYLE_RESPONSE);
  assert.ok(cards);
  assert.equal(cards.length, 3);
  assert.equal(cards.filter((c) => c.recommended).length, 1);
  assert.equal(cards[0].id, 'style-a');
  assert.equal(cards[1].themeMode, 'dark');
  assert.equal(cards[2].surfaceStyle, 'hard_brutal');

  assert.equal(parseStyleDirections('just plain text with no json'), null);
});

test('applyStyleDirectionOverride & resolveSelectedStyleDirection handle theme flip, accent color tweak, skip, and CSS seeding', () => {
  const cards = parseStyleDirections(SAMPLE_STYLE_RESPONSE)!;
  const qItem = buildStyleDirectionQuestionItem(cards);
  assert.equal(qItem.options.length, 3);

  // 1. 用户选中方案 A，并实时把浅色切换成暗色、主色改为钴蓝 #2563eb，附补充要求
  const resolved = resolveSelectedStyleDirection(cards, {
    status: 'answered',
    answers: [
      {
        questionId: 'style_direction',
        selectedLabels: ['暖调编辑部'],
        customText: JSON.stringify({
          optionId: 'style-a',
          themeMode: 'dark',
          primaryColor: '#2563eb',
          note: '首屏留白更大气一些',
        }),
      },
    ],
  });
  assert.equal(resolved.wasSkipped, false);
  assert.equal(resolved.wasCustomized, true);
  assert.equal(resolved.selectedCard.themeMode, 'dark');
  assert.equal(resolved.selectedCard.tokens.primary, '#2563eb');
  assert.equal(resolved.selectedCard.tokens.primaryForeground, '#ffffff');
  assert.equal(resolved.selectedCard.tokens.background, '#09090b');
  assert.match(resolved.userNote ?? '', /首屏留白更大气/);

  // 高亮度主色自动推导深色前景色（WCAG 对比度保护）
  assert.equal(pickContrastForeground('#ffe500'), '#09090b');
  assert.equal(pickContrastForeground('#1e3a8a'), '#ffffff');

  // 2. 跳过时自动采用推荐方案 A（未自定义）
  const skipped = resolveSelectedStyleDirection(cards, { status: 'skipped' });
  assert.equal(skipped.wasSkipped, true);
  assert.equal(skipped.selectedCard.id, 'style-a');
  assert.equal(skipped.selectedCard.themeMode, 'light');

  // 3. 预置 CSS 与执行简报均严格携带选定令牌
  const seededCss = buildSeedIndexCssFromStyleDirection(resolved.selectedCard);
  assert.match(seededCss, /--primary:\s*#2563eb/);
  assert.match(seededCss, /--background:\s*#09090b/);
  assert.match(seededCss, /color-scheme:\s*dark/);

  const brief = formatStyleDirectionBriefForExecution({
    card: resolved.selectedCard,
    userNote: resolved.userNote,
    wasCustomized: resolved.wasCustomized,
    wasSkipped: resolved.wasSkipped,
    seededCssPath: 'src/index.css',
  });
  assert.match(brief, /#2563eb/);
  assert.match(brief, /src\/index\.css/);
  assert.match(brief, /首屏留白更大气/);

  // 直接调用 applyStyleDirectionOverride 验证浅色覆盖
  const lightFlipped = applyStyleDirectionOverride(cards[1], {
    themeMode: 'light',
    primaryColor: '#059669',
  });
  assert.equal(lightFlipped.wasCustomized, true);
  assert.equal(lightFlipped.card.themeMode, 'light');
  assert.equal(lightFlipped.card.tokens.primary, '#059669');
});
