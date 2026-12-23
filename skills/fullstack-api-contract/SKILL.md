---
slug: fullstack-api-contract
name: 全栈前后端契约与离线降级规范
description: 统一 frontend/ 与 backend/ 目录结构、接口类型对齐及零 CSP 报错的离线沙箱降级层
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
3. **沙箱零 CSP 报错离线降级（铁律）**：
   - 预览沙箱的 CSP 为 `connect-src 'none'`，**严禁**在未检测沙箱环境前直接执行 `fetch('http://127.0.0.1:8000/...')` 或 `fetch('http://localhost:...')`（即便包在 `try/catch` 中也会在控制台刷出 CSP 违规报错）。
   - `frontend/src/api/client.ts` 必须在任何 `fetch` 调用之前先判定离线沙箱标记：
     ```ts
     const IS_OFFLINE_SANDBOX =
       typeof window !== 'undefined' &&
       (window.location.origin === 'null' ||
         window.location.protocol === 'about:' ||
         Boolean((window as unknown as Record<string, unknown>).__SNAP_SANDBOX__));
     ```
   - 当 `IS_OFFLINE_SANDBOX` 为 `true` 时，**直接走内存级异步模拟存储**（带逼真中文初始数据集、完整增删改查与状态持久化），完全不触发网络请求；仅在本地独立运行时才向真实后端 `API_BASE` 发起 `fetch`，并在网络异常时优雅降级。
