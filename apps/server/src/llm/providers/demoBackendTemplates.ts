import {
  getBackendStackOption,
  getFrontendStackOption,
  type BackendStack,
  type FrontendStack,
} from '@snapbuild/shared';
import type { DemoAppState } from './demoState.js';

export interface GeneratedDemoFile {
  path: string;
  content: string;
}

export function generateFrontendApiClient(
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  state: DemoAppState,
): GeneratedDemoFile | null {
  if (backendStack === 'none' || frontendStack === 'html') {
    return null;
  }

  const isTs = frontendStack === 'react-ts' || frontendStack === 'vue-ts';
  const ext = isTs ? 'ts' : 'js';
  const backendPort = backendStack === 'python-fastapi' ? 8000 : backendStack === 'go-gin' ? 8080 : 4000;

  const content = isTs
    ? `/**
 * 全栈接口客户端：本地启动后端时直连 API，
 * 在 SnapBuild 浏览器离线沙箱中自动降级为内存状态操作，保证预览 100% 可交互。
 */
export interface RemoteRecord {
  id: string;
  title: string;
  category: string;
  status: string;
  metric: number;
  updatedAt: string;
}

export const API_BASE_URL = 'http://127.0.0.1:${backendPort}/api';
export const BACKEND_STACK = '${backendStack}';

export async function fetchRecordsWithFallback(fallback: RemoteRecord[]): Promise<{
  mode: 'live' | 'offline-mock';
  records: RemoteRecord[];
}> {
  try {
    const res = await fetch(\`\${API_BASE_URL}/records\`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = (await res.json()) as { items?: RemoteRecord[] };
    if (Array.isArray(data.items) && data.items.length > 0) {
      return { mode: 'live', records: data.items };
    }
  } catch {
    // 浏览器离线沙箱无后端进程时静默回退至本地内存数据
  }
  return { mode: 'offline-mock', records: fallback };
}

export async function createRecordWithFallback(
  payload: Omit<RemoteRecord, 'id' | 'updatedAt'>,
): Promise<RemoteRecord> {
  const localItem: RemoteRecord = {
    ...payload,
    id: 'rec-' + Math.random().toString(36).slice(2, 8),
    updatedAt: '刚刚',
  };
  try {
    const res = await fetch(\`\${API_BASE_URL}/records\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1200),
    });
    if (res.ok) {
      const data = (await res.json()) as { item?: RemoteRecord };
      if (data.item) return data.item;
    }
  } catch {
    // 离线降级返回本地创建结果
  }
  return localItem;
}

export const APP_SERVICE_NAME = ${JSON.stringify(state.title)};
`
    : `/**
 * 全栈接口客户端：本地启动后端时直连 API，
 * 在浏览器离线沙箱中自动降级为内存数据，确保交互完整可用。
 */
export const API_BASE_URL = 'http://127.0.0.1:${backendPort}/api';
export const BACKEND_STACK = '${backendStack}';
export const APP_SERVICE_NAME = ${JSON.stringify(state.title)};

export async function fetchRecordsWithFallback(fallback) {
  try {
    const res = await fetch(\`\${API_BASE_URL}/records\`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (Array.isArray(data.items) && data.items.length > 0) {
      return { mode: 'live', records: data.items };
    }
  } catch {
    // 离线沙箱自动使用本地内存状态
  }
  return { mode: 'offline-mock', records: fallback };
}

export async function createRecordWithFallback(payload) {
  const localItem = {
    ...payload,
    id: 'rec-' + Math.random().toString(36).slice(2, 8),
    updatedAt: '刚刚',
  };
  try {
    const res = await fetch(\`\${API_BASE_URL}/records\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1200),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.item) return data.item;
    }
  } catch {
    // 离线回退
  }
  return localItem;
}
`;

  return {
    path: `frontend/src/lib/apiClient.${ext}`,
    content,
  };
}

export function generateBackendFiles(
  frontendStack: FrontendStack,
  backendStack: BackendStack,
  state: DemoAppState,
): GeneratedDemoFile[] {
  if (backendStack === 'none') {
    return [];
  }

  const feLabel = getFrontendStackOption(frontendStack).label;
  const beLabel = getBackendStackOption(backendStack).label;
  const safeTitle = state.title.replace(/"/g, '\\"');

  if (backendStack === 'node-ts') {
    return [
      {
        path: 'backend/src/index.ts',
        content: `import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';

export interface RecordItem {
  id: string;
  title: string;
  category: string;
  status: 'active' | 'pending' | 'done';
  metric: number;
  updatedAt: string;
}

const app = new Hono();

app.use('/api/*', cors());

const store: RecordItem[] = [
  {
    id: 'rec-1001',
    title: '${safeTitle} 核心服务节点',
    category: '核心业务',
    status: 'active',
    metric: 98.6,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'rec-1002',
    title: '自动化同步与告警规则',
    category: '运维保障',
    status: 'pending',
    metric: 84.2,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'rec-1003',
    title: '季度性能基准回归报告',
    category: '数据分析',
    status: 'done',
    metric: 100,
    updatedAt: new Date().toISOString(),
  },
];

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    service: '${safeTitle}',
    runtime: 'node-ts-hono',
    count: store.length,
  });
});

app.get('/api/records', (c) => {
  const keyword = (c.req.query('q') ?? '').trim().toLowerCase();
  const status = c.req.query('status');
  const items = store.filter((item) => {
    if (status && status !== 'all' && item.status !== status) return false;
    if (keyword && !item.title.toLowerCase().includes(keyword)) return false;
    return true;
  });
  return c.json({ items, total: items.length });
});

app.post('/api/records', async (c) => {
  const body = (await c.req.json()) as Partial<RecordItem>;
  if (!body.title || typeof body.title !== 'string') {
    return c.json({ error: 'title 字段必填' }, 400);
  }
  const item: RecordItem = {
    id: 'rec-' + Math.random().toString(36).slice(2, 8),
    title: body.title.trim(),
    category: body.category?.trim() || '默认分类',
    status: body.status ?? 'active',
    metric: typeof body.metric === 'number' ? body.metric : 90,
    updatedAt: new Date().toISOString(),
  };
  store.unshift(item);
  return c.json({ item }, 201);
});

app.delete('/api/records/:id', (c) => {
  const id = c.req.param('id');
  const idx = store.findIndex((item) => item.id === id);
  if (idx === -1) {
    return c.json({ error: '记录不存在' }, 404);
  }
  store.splice(idx, 1);
  return c.json({ ok: true });
});

const port = Number(process.env.PORT ?? 4000);
console.log(\`[backend] Hono API running at http://127.0.0.1:\${port}\`);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
`,
      },
      {
        path: 'backend/package.json',
        content: JSON.stringify(
          {
            name: 'snapbuild-generated-backend',
            version: '1.0.0',
            private: true,
            type: 'module',
            scripts: {
              dev: 'tsx watch src/index.ts',
              start: 'tsx src/index.ts',
            },
            dependencies: {
              '@hono/node-server': '^1.14.4',
              hono: '^4.7.10',
            },
            devDependencies: {
              tsx: '^4.19.2',
              typescript: '^5.8.0',
            },
          },
          null,
          2,
        ),
      },
      {
        path: 'README.md',
        content: `# ${state.title}

本项目由 **SnapBuild** 生成，采用前后端分离目录结构：

- 前端（\`frontend/\`）：${feLabel}
- 后端（\`backend/\`）：${beLabel}

## 本地启动后端

\`\`\`bash
cd backend
npm install
npm run dev
\`\`\`

默认监听 \`http://127.0.0.1:4000\`，提供 \`GET /api/health\`、\`GET /api/records\`、\`POST /api/records\`、\`DELETE /api/records/:id\` 接口。

> 在 SnapBuild 浏览器离线沙箱中，前端会自动降级为内置内存状态，确保无需运行后端即可完成全部交互体验。
`,
      },
    ];
  }

  if (backendStack === 'python-fastapi') {
    return [
      {
        path: 'backend/main.py',
        content: `from datetime import datetime, timezone
from typing import List, Literal, Optional
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

app = FastAPI(title="${safeTitle} API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class RecordCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    category: str = Field(default="核心业务", max_length=60)
    status: Literal["active", "pending", "done"] = "active"
    metric: float = Field(default=92.0, ge=0, le=100)


class RecordItem(RecordCreate):
    id: str
    updatedAt: str


STORE: List[RecordItem] = [
    RecordItem(
        id="rec-1001",
        title="${safeTitle} 核心数据管道",
        category="核心业务",
        status="active",
        metric=98.4,
        updatedAt=datetime.now(timezone.utc).isoformat(),
    ),
    RecordItem(
        id="rec-1002",
        title="实时告警阈值评估任务",
        category="运维保障",
        status="pending",
        metric=86.0,
        updatedAt=datetime.now(timezone.utc).isoformat(),
    ),
    RecordItem(
        id="rec-1003",
        title="月度吞吐量基准归档",
        category="数据分析",
        status="done",
        metric=100.0,
        updatedAt=datetime.now(timezone.utc).isoformat(),
    ),
]


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "service": "${safeTitle}",
        "runtime": "python-fastapi",
        "count": len(STORE),
    }


@app.get("/api/records")
def list_records(q: Optional[str] = None, status: Optional[str] = None):
    keyword = (q or "").strip().lower()
    items = [
        item
        for item in STORE
        if (not status or status == "all" or item.status == status)
        and (not keyword or keyword in item.title.lower())
    ]
    return {"items": items, "total": len(items)}


@app.post("/api/records", status_code=201)
def create_record(payload: RecordCreate):
    item = RecordItem(
        id=f"rec-{uuid4().hex[:6]}",
        updatedAt=datetime.now(timezone.utc).isoformat(),
        **payload.model_dump(),
    )
    STORE.insert(0, item)
    return {"item": item}


@app.delete("/api/records/{record_id}")
def delete_record(record_id: str):
    for index, item in enumerate(STORE):
        if item.id == record_id:
            STORE.pop(index)
            return {"ok": True}
    raise HTTPException(status_code=404, detail="记录不存在")
`,
      },
      {
        path: 'backend/requirements.txt',
        content: `fastapi>=0.115.0
uvicorn[standard]>=0.32.0
pydantic>=2.9.0
`,
      },
      {
        path: 'README.md',
        content: `# ${state.title}

本项目由 **SnapBuild** 生成，采用前后端分离目录结构：

- 前端（\`frontend/\`）：${feLabel}
- 后端（\`backend/\`）：${beLabel}

## 本地启动 FastAPI 后端

\`\`\`bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --host 127.0.0.1 --port 8000
\`\`\`

接口文档可访问 \`http://127.0.0.1:8000/docs\`。前端在浏览器沙箱中内置离线降级数据层，无需启动后端即可正常预览交互。
`,
      },
    ];
  }

  // go-gin
  return [
    {
      path: 'backend/main.go',
      content: `package main

import (
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

type RecordItem struct {
	ID        string  \`json:"id"\`
	Title     string  \`json:"title"\`
	Category  string  \`json:"category"\`
	Status    string  \`json:"status"\`
	Metric    float64 \`json:"metric"\`
	UpdatedAt string  \`json:"updatedAt"\`
}

type CreateRecordInput struct {
	Title    string  \`json:"title" binding:"required"\`
	Category string  \`json:"category"\`
	Status   string  \`json:"status"\`
	Metric   float64 \`json:"metric"\`
}

var (
	mu    sync.RWMutex
	store = []RecordItem{
		{
			ID:        "rec-1001",
			Title:     "${safeTitle} 高并发接入网关",
			Category:  "核心业务",
			Status:    "active",
			Metric:    99.2,
			UpdatedAt: time.Now().Format(time.RFC3339),
		},
		{
			ID:        "rec-1002",
			Title:     "分布式限流策略灰度验证",
			Category:  "运维保障",
			Status:    "pending",
			Metric:    87.5,
			UpdatedAt: time.Now().Format(time.RFC3339),
		},
		{
			ID:        "rec-1003",
			Title:     "核心链路压测基线验收",
			Category:  "数据分析",
			Status:    "done",
			Metric:    100.0,
			UpdatedAt: time.Now().Format(time.RFC3339),
		},
	}
)

func corsMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Writer.Header().Set("Access-Control-Allow-Origin", "*")
		c.Writer.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		c.Writer.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

func main() {
	r := gin.Default()
	r.Use(corsMiddleware())

	api := r.Group("/api")
	{
		api.GET("/health", func(c *gin.Context) {
			mu.RLock()
			count := len(store)
			mu.RUnlock()
			c.JSON(http.StatusOK, gin.H{
				"ok":      true,
				"service": "${safeTitle}",
				"runtime": "go-gin",
				"count":   count,
			})
		})

		api.GET("/records", func(c *gin.Context) {
			keyword := strings.ToLower(strings.TrimSpace(c.Query("q")))
			status := c.Query("status")

			mu.RLock()
			items := make([]RecordItem, 0, len(store))
			for _, item := range store {
				if status != "" && status != "all" && item.Status != status {
					continue
				}
				if keyword != "" && !strings.Contains(strings.ToLower(item.Title), keyword) {
					continue
				}
				items = append(items, item)
			}
			mu.RUnlock()

			c.JSON(http.StatusOK, gin.H{"items": items, "total": len(items)})
		})

		api.POST("/records", func(c *gin.Context) {
			var input CreateRecordInput
			if err := c.ShouldBindJSON(&input); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "title 字段必填"})
				return
			}
			if input.Category == "" {
				input.Category = "默认分类"
			}
			if input.Status == "" {
				input.Status = "active"
			}
			if input.Metric == 0 {
				input.Metric = 90
			}
			item := RecordItem{
				ID:        "rec-" + time.Now().Format("150405"),
				Title:     strings.TrimSpace(input.Title),
				Category:  input.Category,
				Status:    input.Status,
				Metric:    input.Metric,
				UpdatedAt: time.Now().Format(time.RFC3339),
			}
			mu.Lock()
			store = append([]RecordItem{item}, store...)
			mu.Unlock()
			c.JSON(http.StatusCreated, gin.H{"item": item})
		})

		api.DELETE("/records/:id", func(c *gin.Context) {
			id := c.Param("id")
			mu.Lock()
			defer mu.Unlock()
			for i, item := range store {
				if item.ID == id {
					store = append(store[:i], store[i+1:]...)
					c.JSON(http.StatusOK, gin.H{"ok": true})
					return
				}
			}
			c.JSON(http.StatusNotFound, gin.H{"error": "记录不存在"})
		})
	}

	_ = r.Run("127.0.0.1:8080")
}
`,
    },
    {
      path: 'backend/go.mod',
      content: `module snapbuild-backend

go 1.22

require github.com/gin-gonic/gin v1.10.0
`,
    },
    {
      path: 'README.md',
      content: `# ${state.title}

本项目由 **SnapBuild** 生成，采用前后端分离目录结构：

- 前端（\`frontend/\`）：${feLabel}
- 后端（\`backend/\`）：${beLabel}

## 本地启动 Go Gin 后端

\`\`\`bash
cd backend
go mod tidy
go run main.go
\`\`\`

默认监听 \`http://127.0.0.1:8080\`。前端在 SnapBuild 预览沙箱中具备本地内存数据降级能力，可直接体验完整交互。
`,
    },
  ];
}
