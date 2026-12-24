---
slug: fullstack-api-contract
name: 全栈前后端契约与接口联调规范
description: 统一 frontend/ 与 backend/ 目录结构、类型契约、真实 Vite /api 代理联调与后端健康检查规范
triggerHint: 当用户选择了 Node TS / FastAPI / Go Gin 任意后端栈时按需加载
stacks: [node-ts, python-fastapi, go-gin]
tags: [全栈, API 契约, 后端联调]
defaultEnabled: true
---
# 全栈前后端契约与联调规范

1. **标准目录划分**：
   - 前端工程放在 `frontend/`，后端工程放在 `backend/`，根目录提供 `README.md` 说明前后端本地启动方式：
     - Node TS：`backend/src/index.ts`、`backend/package.json`（监听 `process.env.PORT`）
     - Python FastAPI：`backend/main.py`、`backend/requirements.txt`（支持 `uvicorn main:app`）
     - Go Gin：`backend/main.go`、`backend/go.mod`（监听 `PORT` 环境变量）
2. **前后端接口严格对齐**：
   - 后端必须提供 `GET /api/health` 健康检查路由、完整参数校验、清晰错误码与结构化 JSON 响应。
   - 前端封装 `frontend/src/api/client.ts` 直接调用相对路径 `/api/...`（真实工作区沙箱的 Vite `server.proxy['/api']` 自动转发到后端服务并完整透传 Cookie、Authorization、SSE 与 WebSocket）。
3. **端到端联调验证**：
   - 完成后先通过 `verify_build` 校验前后端编译与语法，再调用 `inspect_preview` 验证页面与 `/api/*` 实际联调零 404/500 报错。
