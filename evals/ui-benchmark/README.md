# SnapBuild 12-Scenario UI Visual & Interactive Benchmark

面向 SnapBuild 离线沙箱与端到端生成质量的 12 场景跨品类可视化回归测试套件。套件零额外 npm 依赖，直接调用本机无头 Chrome/Edge（CDP）在桌面端（`1440x900`）与移动端（`390x844`）双视口下，使用与生产一致的 `sandbox="allow-scripts"` null-origin iframe 及严格 CSP 策略执行真机渲染与交互验收。

## 覆盖的 12 个跨品类场景

| # | 用例 ID | 主题 / 栈 | 核心验收点 |
|---|---|---|---|
| 1 | `b2b-saas-dashboard-dark` | Dark / React TS | Sidebar + KPI + Recharts + `@tanstack/react-table` + Tabs / Dialog 交互 |
| 2 | `chinese-enterprise-erp-light` | Light / React TS | 分片离线 CJK `Noto Sans SC` + Select / Sheet / Badge + `tabular-nums` |
| 3 | `luxury-editorial-magazine-serif` | Dark / React TS | `Playfair Display` + `Noto Serif SC` 中英混排 + `/placeholder.svg` 画廊 |
| 4 | `ai-product-landing-bento` | Dark / React TS | Hero + Bento Grid + Switch 年月切换 + Accordion FAQ 展开 |
| 5 | `ecommerce-detail-cart-drawer` | Light / React TS | 商品详情画廊 + Sheet/Drawer 购物车抽屉 + Sonner Toast |
| 6 | `fintech-wealth-portfolio` | Dark / React TS | 金融终端高对比度 + Recharts + Progress + Tooltip |
| 7 | `kanban-command-workspace` | Dark / React TS | Linear 风格看板 + Command 命令面板 + DropdownMenu + Avatar |
| 8 | `interactive-form-wizard` | Light / React TS | Input / Textarea / Checkbox / Slider / Select / Label + `zod` 校验 |
| 9 | `chinese-saas-landing-cjk` | Dark / React TS | 纯中文落地页 `Noto Sans SC` 真实分片加载，零横向溢出 |
| 10 | `mobile-first-social-feed` | Dark / React TS | 移动端 `390x844` 零横向溢出 + 触控目标尺寸 + ScrollArea |
| 11 | `data-analytics-bi-light` | Light / React TS | 亮色 BI 报表 + Tabs 切换 + Recharts + Skeleton 加载态 |
| 12 | `html-standalone-portfolio` | Dark / HTML | 非 React 栈离线字体 + `/placeholder.svg` + Tailwind v4 零报错渲染 |

## 8 项加权评分门禁（满分 100）

1. `runtime` (15%)：零未捕获异常与 `runtime_error`。
2. `security_csp_orb` (15%)：零 CSP 违规与 Chromium ORB 拦截。
3. `render_visibility` (10%)：非空白根节点（`rootHeight >= 300`，文本有效）。
4. `responsive_overflow` (15%)：桌面与移动双视口零横向溢出（`horizontalOverflowPx <= 2`）。
5. `media_integrity` (10%)：所有图片 `complete && naturalWidth > 0`。
6. `webfonts` (15%)：离线 Latin WOFF2 字体加载，且中文场景命中 `Noto Sans SC` / `Noto Serif SC` 分片加载。
7. `interactions` (10%)：通过真实 CDP 点击验证 Dialog / Select / Tabs / Accordion / Switch 等 Radix 交互状态变化。
8. `theme_contrast` (10%)：暗色场景不出现白底泄漏，前景色与背景色满足可读对比度。

## 运行方式

```bash
# 1. 先确保离线沙箱底座已构建
npm run build:sandbox

# 2. 零 LLM 成本回归验收（自动起临时静态服务 + 真机无头 Chrome 跑完 12 场景 × 双视口）
npm run eval:benchmark

# 3. 真实 Vite 工作区引擎端到端评测（指向运行中的 SnapBuild 服务）
npm run eval:vite -- --base-url http://127.0.0.1:3001 --cases b2b-saas-dashboard-dark,ai-product-landing-bento

# 4. 指向已运行的隔离生产服务（如 http://127.0.0.1:3199）并输出报告与截图
node evals/ui-benchmark/run-benchmark.mjs --base-url http://127.0.0.1:3199 --out-dir ./tmp/bench --screenshots --strict

# 5. 端到端真实 LLM 生成模式（需提供运行服务与登录态）
node evals/ui-benchmark/run-benchmark.mjs --mode live --base-url http://127.0.0.1:3001 --email admin@example.com --password <pwd> --cases b2b-saas-dashboard-dark,chinese-enterprise-erp-light
```
