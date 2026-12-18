---
slug: fullstack-api-contract
name: 全栈前后端契约与离线降级规范
description: 统一 frontend/ 与 backend/ 目录结构、接口类型对齐及前端离线模拟降级层
triggerHint: 当用户选择了 Node TS / FastAPI / Go Gin 任意后端栈时调用
stacks: [node-ts, python-fastapi, go-gin]
tags: [全栈, API 契约, 离线降级]
defaultEnabled: true
---
# 全栈前后端契约与离线降级规范

1. **严格目录划分**：
   - 所有前端源码统一放在 `frontend/` 目录（入口为 `frontend/src/App.tsx`、`frontend/src/App.jsx`、`frontend/src/App.ts` 或 `frontend/index.html`）。
   - 所有后端源码统一放在 `backend/` 目录，并附带可直接安装的依赖清单与根目录 `README.md` 启动说明：
     - Node TS：`backend/src/index.ts`、`backend/package.json`
     - Python FastAPI：`backend/main.py`、`backend/requirements.txt`
     - Go Gin：`backend/main.go`、`backend/go.mod`
2. **前后端接口 100% 对齐**：
   - 后端实现完整的 REST CRUD 接口（含请求参数校验、统一 JSON 返回结构与 CORS 配置）。
   - 前端单独抽出 `frontend/src/api/client.ts`（或 `.js`），接口方法签名、字段命名与后端路由保持 1:1 严格一致。
3. **沙箱 100% 离线可交互降级**：
   - 因为隔离沙箱禁止对外发起真实 `fetch` 请求，`frontend/src/api/client.ts` 必须内置内存级异步模拟实现（带逼真初始数据集、完整增删改查状态变更与轻量模拟延迟），确保用户在右侧预览窗即可零配置体验全部业务交互，同时导出的后端代码开箱即用。
