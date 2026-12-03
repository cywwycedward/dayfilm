# Dayfilm AI 项目功能设计文档

**版本：** v1.0  
**日期：** 2026-11-30  
**作者：** claude-opus-5-5 (AI Agent)  
**状态：** 待审核  

---

## 文档目录

1. [概述](#1-概述)
2. [需求分析](#2-需求分析)
3. [技术选型](#3-技术选型)
4. [架构设计](#4-架构设计)
5. [数据模型](#5-数据模型)
6. [核心流程](#6-核心流程)
7. [接口设计](#7-接口设计)
8. [UI/UX 设计](#8-uiux-设计)
9. [测试计划](#9-测试计划)
10. [风险评估](#10-风险评估)
11. [实施路线图](#11-实施路线图)
12. [附录](#12-附录)

---

## 1. 概述

### 1.1 功能定位

为 Dayfilm 增加 **AI 驱动的项目上下文管理**功能，通过：

1. **周期性截图**：记录活跃窗口的视觉状态；
2. **实时分类**：用本地多模态模型将采样归类到用户定义的项目；
3. **智能摘要**：在项目切换时，生成"上次在做什么"的一句话提示；
4. **常驻显示**：在 HUD 上实时显示当前项目与思路摘要。

**核心价值：** 帮助用户在频繁切换任务时快速恢复上下文，减少认知负担。

### 1.2 设计原则

1. **隐私第一**：截图 + AI 推理全程本地，不出本机；
2. **渐进交付**：三阶段落地，每阶段可独立使用；
3. **依赖成熟库**：截图、AI 推理、SQLite 操作优先用成熟三方库；
4. **性能可控**：明确资源占用边界（磁盘、显存、延迟），提供降级策略；
5. **用户可审计**：数据透明（SQLite + 文件夹），用户能查看/删除/导出。

### 1.3 阶段目标

| 阶段 | 时间 | 目标 | 交付物 |
| --- | --- | --- | --- |
| **阶段 1（MVP）** | 4 周 | 证明核心链路可行：截图 → 分类 → 摘要 → HUD | 能跑的原型 + 已知问题清单 |
| **阶段 2（优化）** | 2 周 | 解决性能、存储、体验问题 | 可日常使用的版本 + 性能报告 |
| **阶段 3（智能化）** | 长期 | 分类更准、摘要更细、支持学习 | 用户纠正 + 离线微调 + 细粒度摘要 |

---

## 2. 需求分析

### 2.1 功能需求

| ID | 需求 | 优先级 | 阶段 |
| --- | --- | --- | --- |
| FR-01 | 用户能在设置页创建/编辑/删除项目（名称 + 一句话描述） | P0 | MVP |
| FR-02 | 采样时周期性截取活跃窗口，间隔可配（2/5/10 秒） | P0 | MVP |
| FR-03 | 每条采样实时调用本地模型，分类到某个项目 | P0 | MVP |
| FR-04 | 项目切换时，根据最近 N 分钟截图生成一句话摘要 | P0 | MVP |
| FR-05 | HUD 显示"当前项目 + 思路摘要" | P0 | MVP |
| FR-06 | 设置页配置 Ollama 接口（地址 + 模型 + 测试连接） | P0 | MVP |
| FR-07 | 截图压缩（原图 + 缩略图 / JPEG） | P1 | 优化 |
| FR-08 | 摘要生成失败时降级为纯规则摘要 | P1 | 优化 |
| FR-09 | 相同窗口连续采样时复用分类结果 | P1 | 优化 |
| FR-10 | 设置页显示"AI 统计"（调用次数、耗时、存储占用） | P1 | 优化 |
| FR-11 | HUD 支持右键纠正分类 | P1 | 优化 |
| FR-12 | 截图保留策略（7 天原图、30 天缩略图） | P2 | 优化 |
| FR-13 | 用户纠正 → 收集样本 → 离线微调 | P3 | 智能化 |
| FR-14 | 项目自动发现（聚类建议） | P3 | 智能化 |

### 2.2 非功能需求

| ID | 需求 | 目标 | 验收标准 |
| --- | --- | --- | --- |
| NFR-01 | **分类延迟** | ≤ 2 秒 | p95 < 2 秒（RTX 3050 6GB + Qwen2-VL-2B） |
| NFR-02 | **摘要延迟** | ≤ 15 秒 | p95 < 15 秒（10 分钟 ≈ 60 张截图） |
| NFR-03 | **存储占用** | ≤ 10 GB/月 | JPEG 90% + 缩略图 + 清理策略 |
| NFR-04 | **显存占用** | ≤ 6 GB | Qwen2-VL-2B INT4 量化 ≈ 2.5 GB |
| NFR-05 | **分类准确率** | ≥ 70%（MVP）/ ≥ 90%（阶段 3） | 实测 100 次切换 |
| NFR-06 | **数据隐私** | 100% 本地 | 无任何网络请求到云端 |
| NFR-07 | **迁移成功率** | ≥ 99% | JSONL → SQLite 失败率 < 1% |
| NFR-08 | **降级可用性** | Ollama 不可用时仍能记录 | 分类降级为"未分类"、摘要降级为纯规则 |

### 2.3 用户场景

**场景 1：开发者在写代码和查文档间切换**

1. 用户在 VS Code 里调试 `DayCache`，属于"dayfilm 开发"项目；
2. 切到 Chrome 查 SQLite FTS5 文档，AI 判定仍属"dayfilm 开发"；
3. 15 分钟后切到 Outlook 回邮件，AI 判定切换到"处理邮件"项目；
4. 此时后台生成摘要："你在调试 DayCache，刚在 VS Code 里看测试文件"；
5. HUD 更新显示："处理邮件 | 正在回复关于 dayfilm 的 Issue 讨论"；
6. 10 分钟后切回 VS Code，HUD 显示："dayfilm 开发 | 你在调试 DayCache，刚在 VS Code 里看测试文件"。

**场景 2：用户纠正分类错误**

1. 用户在看 SQLite 教程（浏览器），AI 误分类为"dayfilm 开发"；
2. 用户右键 HUD 上的"dayfilm 开发"，选"这不是 dayfilm 开发"；
3. 弹出项目列表，用户选"学习 SQLite"；
4. 系统记录纠正样本，立即重新生成摘要；
5. HUD 更新显示："学习 SQLite | 你在浏览器里看 FTS5 中文分词文档"。

**场景 3：Ollama 服务不可用**

1. 用户启动 Dayfilm，但忘记启动 Ollama；
2. 采样时分类失败，降级为"未分类"项目；
3. HUD 显示："未分类 | Code · dayfilm - Visual Studio Code"（纯规则）；
4. 设置页显示："❌ Ollama 连接失败，AI 功能已降级"；
5. 用户启动 Ollama 后点"测试连接"，恢复正常。

---

## 3. 技术选型

### 3.1 核心依赖

| 功能 | 技术选型 | 理由 | 备选方案 |
| --- | --- | --- | --- |
| **截图** | `screenshot-desktop` (npm) | 成熟、跨平台、API 简单 | `robotjs`（需 rebuild）、`node-screenshots`（Rust） |
| **SQLite** | `better-sqlite3` (npm) | 同步 API、性能好、Electron 生态成熟 | `sql.js`（WASM，整库内存）、`node:sqlite`（Node 23+） |
| **AI 推理** | Ollama REST API | 本地部署、模型管理成熟、支持多模态 | LM Studio、LocalAI、直接用 llama.cpp |
| **AI SDK** | `ai` (Vercel AI SDK) + `@ai-sdk/ollama` | 统一接口、支持流式、类型安全 | `ollama-js`（官方 SDK，功能较少）、手写 fetch |
| **图片处理** | `sharp` (npm) | 高性能、支持压缩/缩放/格式转换 | `jimp`（纯 JS，慢）、`canvas`（需 Cairo） |
| **路径操作** | Node.js 内置 `path` / `fs/promises` | 无需额外依赖 | - |
| **打包** | `electron-builder` | 现有工具链 | - |

### 3.2 多模态模型推荐

| 模型 | 参数 | 显存（INT4） | 推理速度 | 中文 | 代码 | Ollama 支持 | 推荐度 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Qwen2-VL-2B** | 2B | 2.5 GB | 5–8 秒/图 | ✅ 强 | ⚠️ 中 | `qwen2-vl:2b` | ⭐⭐⭐⭐⭐ |
| **InternVL2-2B** | 2B | 2.5 GB | 4–7 秒/图 | ✅ 强 | ⚠️ 中 | `internvl2:2b` | ⭐⭐⭐⭐⭐（如可用） |
| **MiniCPM-V 2.6** | 8B | 6 GB | 10–15 秒/图 | ✅ 强 | ✅ 强 | `minicpm-v:latest` | ⭐⭐⭐⭐（阶段 3 升级） |

**MVP 推荐：Qwen2-VL-2B-Instruct**

- 命令：`ollama pull qwen2-vl:2b`
- 粗粒度摘要够用、速度快、显存可控；
- 阿里出品，中文支持好。

### 3.3 依赖版本锁定

```json
{
  "dependencies": {
    "ai": "^3.4.33",
    "@ai-sdk/ollama": "^1.0.6",
    "better-sqlite3": "^11.7.0",
    "screenshot-desktop": "^1.15.0",
    "sharp": "^0.33.5"
  },
  "devDependencies": {
    "electron": "^33.4.11",
    "electron-builder": "^26.18.0",
    "electron-rebuild": "^3.2.9"
  }
}
```

**原生模块打包配置：**

```yaml
# electron-builder.yml 新增
files:
  - out/**
  - package.json
  - node_modules/better-sqlite3/**
  - node_modules/screenshot-desktop/**
  - node_modules/sharp/**
  - '!**/*.map'

asarUnpack:
  - node_modules/better-sqlite3/**/*.node
  - node_modules/screenshot-desktop/**/*.node
  - node_modules/sharp/**/*.node

afterPack: scripts/rebuild-native.js  # 自动 electron-rebuild
```

---

## 4. 架构设计

### 4.1 整体架构

```
┌─────────────────────────── Electron 主进程 ───────────────────────────┐
│                                                                        │
│  ┌─────────────┐    ┌──────────────┐    ┌─────────────┐              │
│  │  采集协调层  │───►│  AI 服务层   │───►│  存储层     │              │
│  │ Coordinator │    │  AI Service  │    │  SQLite     │              │
│  └─────────────┘    └──────────────┘    └─────────────┘              │
│        │                    │                   │                     │
│        ▼                    ▼                   ▼                     │
│  ┌──────────┐        ┌──────────┐        ┌──────────┐               │
│  │ capture  │        │ Ollama   │        │ better-  │               │
│  │  .ps1    │        │ REST API │        │ sqlite3  │               │
│  └──────────┘        └──────────┘        └──────────┘               │
│        │                    │                                         │
│  ┌──────────┐        ┌──────────┐                                    │
│  │screenshot│        │ Vercel   │                                    │
│  │ -desktop │        │ AI SDK   │                                    │
│  └──────────┘        └──────────┘                                    │
│                                                                        │
│  ┌────────────────────── IPC ─────────────────────────────┐          │
│  │ invoke: listProjects / classify / summarize / ...      │          │
│  │ push: onProjectChange / onSummaryUpdate / ...          │          │
│  └────────────────────────────────────────────────────────┘          │
└────────────────────────────────────────────────────────────────────────┘
                                  │
                                  ▼
┌─────────────────────────── 渲染进程 ─────────────────────────────────┐
│                                                                        │
│  ┌─────────────┐    ┌──────────────┐    ┌─────────────┐              │
│  │  主窗口     │    │     HUD      │    │  设置页     │              │
│  │  app.ts     │    │   hud.ts     │    │  Settings   │              │
│  └─────────────┘    └──────────────┘    └─────────────┘              │
│        │                    │                   │                     │
│        └────────────────────┴───────────────────┘                     │
│                             │                                         │
│                   window.dayfilm (preload)                            │
│                                                                        │
└────────────────────────────────────────────────────────────────────────┘
```

### 4.2 模块职责

#### 4.2.1 采集协调层（新增）

**位置：** `src/main/capture-coordinator/index.ts`

**职责：**

- 协调窗口信息采集（`capture.ps1`）与截图采集（`screenshot-desktop`）；
- 合并为完整的 `EnrichedSample`（原有字段 + 截图路径）；
- 推送给 AI 服务层分类；
- 写入存储层。

**接口：**

```ts
export interface EnrichedSample extends Sample {
  screenshotPath: string | null  // 截图失败时为 null
}

export interface CaptureCoordinatorConfig {
  screenshotInterval: number      // 毫秒，2000/5000/10000
  screenshotDir: string           // %APPDATA%/dayfilm/screenshots
  captureScript: string           // capture.ps1 路径
}

export class CaptureCoordinator {
  start(): void
  stop(): void
  pause(): void
  resume(): void
  onEnrichedSample(callback: (sample: EnrichedSample) => void): void
}
```

#### 4.2.2 AI 服务层（新增）

**位置：** `src/main/ai-service/index.ts`

**职责：**

- 管理 Ollama 连接（健康检查、超时、降级）；
- 项目分类（`classifySample`）；
- 摘要生成（`generateSummary`）；
- 队列管理（异步、取消、错误处理）。

**技术栈：** Vercel AI SDK + `@ai-sdk/ollama`

**接口：**

```ts
import { generateText } from 'ai'
import { ollama } from '@ai-sdk/ollama'

export interface AiServiceConfig {
  baseUrl: string          // http://localhost:11434
  model: string            // qwen2-vl:2b
  timeout: number          // 30000 ms
}

export interface ClassifyRequest {
  screenshotPath: string
  title: string
  exe: string
  projects: Array<{ id: number; name: string; description: string }>
}

export interface ClassifyResult {
  projectId: number | null
  confidence: number
  reasoning?: string
  latency: number          // 毫秒
}

export interface SummarizeRequest {
  projectId: number
  projectName: string
  projectDescription: string
  screenshotPaths: string[]  // 最近 N 张
  startTime: number
  endTime: number
}

export interface SummarizeResult {
  summary: string
  confidence: number
  latency: number
}

export class AiService {
  constructor(config: AiServiceConfig)
  
  async healthCheck(): Promise<boolean>
  async classifySample(req: ClassifyRequest): Promise<ClassifyResult>
  async generateSummary(req: SummarizeRequest): Promise<SummarizeResult>
  
  // 降级策略
  classifySampleFallback(req: ClassifyRequest): ClassifyResult
  generateSummaryFallback(req: SummarizeRequest): SummarizeResult
}
```

**关键实现（使用 Vercel AI SDK）：**

```ts
import { generateText } from 'ai'
import { ollama } from '@ai-sdk/ollama'

async classifySample(req: ClassifyRequest): Promise<ClassifyResult> {
  const startTime = Date.now()
  
  try {
    const projectList = req.projects
      .map((p, i) => `${i + 1}. ${p.name} - ${p.description}`)
      .join('\n')
    
    const { text } = await generateText({
      model: ollama(this.config.model),
      prompt: `你是任务分类助手。用户的项目列表：\n${projectList}\n\n当前窗口：\n- 进程：${req.exe}\n- 标题：${req.title}\n\n请判断属于哪个项目，只输出数字1-${req.projects.length}，不匹配输出0。`,
      maxTokens: 10,
      temperature: 0.1,
      timeout: this.config.timeout
    })
    
    const projectIndex = parseInt(text.trim()) - 1
    const projectId = projectIndex >= 0 && projectIndex < req.projects.length
      ? req.projects[projectIndex].id
      : null
    
    return {
      projectId,
      confidence: projectId !== null ? 0.8 : 0.0,
      latency: Date.now() - startTime
    }
  } catch (error) {
    console.error('[AiService] Classification failed:', error)
    return this.classifySampleFallback(req)
  }
}
```

#### 4.2.3 存储层改造

**现状：** `src/main/store/index.ts` 操作 JSONL

**改动：** 新增 `src/main/store/sqlite.ts`

**技术栈：** `better-sqlite3`

**接口：**

```ts
import Database from 'better-sqlite3'

export class SqliteStore {
  constructor(dbPath: string)
  
  // 采样
  appendSample(sample: EnrichedSample, projectId: number | null): number  // 返回 sample.id
  readDaySamples(date: string): Array<Sample & { projectId: number | null }>
  listDays(): string[]
  
  // 截图
  attachScreenshot(sampleId: number, path: string, sizeBytes: number): void
  getScreenshots(sampleId: number): Array<{ path: string; thumbnail: string }>
  cleanupScreenshotsBefore(date: string): number  // 返回删除的文件数
  
  // 项目
  createProject(name: string, description: string, color: string): number
  updateProject(id: number, fields: Partial<Project>): void
  deleteProject(id: number): void
  listProjects(): Project[]
  
  // 摘要
  saveSummary(projectId: number, content: string, startT: number, endT: number): void
  getLatestSummary(projectId: number): Summary | null
  
  // 迁移
  static migrateFromJsonl(jsonlDir: string, dbPath: string): MigrationResult
}
```

**Schema 见 [5. 数据模型](#5-数据模型)**。

#### 4.2.4 IPC 层扩展

**新增通道：**

```ts
// src/shared/ipc.ts
export const IPC = {
  // ... 现有通道
  
  // 项目
  'ai:list-projects': 'ai:list-projects',
  'ai:create-project': 'ai:create-project',
  'ai:update-project': 'ai:update-project',
  'ai:delete-project': 'ai:delete-project',
  
  // AI 状态
  'ai:get-current': 'ai:get-current',           // 当前项目 + 摘要
  'ai:correct-classification': 'ai:correct-classification',
  
  // 配置
  'ai:get-config': 'ai:get-config',
  'ai:set-config': 'ai:set-config',
  'ai:test-connection': 'ai:test-connection',
  
  // 统计
  'ai:get-stats': 'ai:get-stats',
}

export interface AiCurrentState {
  project: Project | null
  summary: string | null
  summaryLoading: boolean
  lastClassifyLatency: number
  lastSummaryLatency: number
}
```

---

## 5. 数据模型

### 5.1 SQLite Schema

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

-- ============================================================
-- 元数据表
-- ============================================================
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO meta VALUES ('schema_version', '1');
INSERT INTO meta VALUES ('app_version', '5.0.0');
INSERT INTO meta VALUES ('migrated_from_jsonl', datetime('now'));

-- ============================================================
-- 项目表
-- ============================================================
CREATE TABLE projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL UNIQUE CHECK(length(trim(name)) > 0),
  description TEXT    NOT NULL CHECK(length(trim(description)) > 0),
  color       TEXT    NOT NULL DEFAULT '#3b82f6',  -- hex 色值
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  updated_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  deleted     INTEGER NOT NULL DEFAULT 0           -- 软删除
);

CREATE INDEX idx_projects_deleted ON projects(deleted);

-- ============================================================
-- 采样表（原 days/*.jsonl）
-- ============================================================
CREATE TABLE samples (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT    NOT NULL,     -- YYYY-MM-DD
  t          INTEGER NOT NULL,     -- Unix 毫秒
  exe        TEXT    NOT NULL,
  title      TEXT    NOT NULL,     -- 已脱敏，≤512 字
  idle_ms    INTEGER NOT NULL CHECK(idle_ms >= 0),
  project_id INTEGER,              -- NULL = 未分类
  confidence REAL,                 -- 分类置信度 0.0-1.0
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX idx_samples_day_t ON samples(day, t);
CREATE INDEX idx_samples_project ON samples(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_samples_day ON samples(day);

-- ============================================================
-- 截图表
-- ============================================================
CREATE TABLE screenshots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id    INTEGER NOT NULL,
  path         TEXT    NOT NULL,     -- 相对路径：screenshots/YYYY-MM-DD/timestamp.jpg
  thumbnail    TEXT,                 -- 相对路径：screenshots-thumb/YYYY-MM-DD/timestamp.jpg
  size_bytes   INTEGER NOT NULL,
  width        INTEGER,              -- 原图宽
  height       INTEGER,              -- 原图高
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  
  FOREIGN KEY (sample_id) REFERENCES samples(id) ON DELETE CASCADE
);

CREATE INDEX idx_screenshots_sample ON screenshots(sample_id);
CREATE INDEX idx_screenshots_created ON screenshots(created_at);

-- ============================================================
-- 摘要表
-- ============================================================
CREATE TABLE summaries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL,
  content     TEXT    NOT NULL CHECK(length(trim(content)) > 0),
  start_t     INTEGER NOT NULL,     -- 这段采样流的开始时刻
  end_t       INTEGER NOT NULL,     -- 这段采样流的结束时刻
  confidence  REAL,                 -- 生成置信度
  model       TEXT,                 -- 使用的模型名
  latency_ms  INTEGER,              -- 生成耗时
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CHECK(end_t >= start_t)
);

CREATE INDEX idx_summaries_project ON summaries(project_id);
CREATE INDEX idx_summaries_time ON summaries(end_t DESC);

-- ============================================================
-- 纠正记录表（阶段 3）
-- ============================================================
CREATE TABLE corrections (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id       INTEGER NOT NULL,
  original_proj   INTEGER,          -- 原分类
  corrected_proj  INTEGER NOT NULL, -- 纠正后的分类
  screenshot_path TEXT,
  created_at      INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  
  FOREIGN KEY (sample_id) REFERENCES samples(id) ON DELETE CASCADE,
  FOREIGN KEY (original_proj) REFERENCES projects(id) ON DELETE SET NULL,
  FOREIGN KEY (corrected_proj) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX idx_corrections_created ON corrections(created_at);

-- ============================================================
-- AI 统计表（阶段 2）
-- ============================================================
CREATE TABLE ai_stats (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  operation       TEXT    NOT NULL CHECK(operation IN ('classify', 'summarize')),
  success         INTEGER NOT NULL CHECK(success IN (0, 1)),
  latency_ms      INTEGER,
  error_message   TEXT,
  created_at      INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX idx_ai_stats_operation ON ai_stats(operation, created_at);
```

### 5.2 目录结构

```
%APPDATA%\dayfilm\
  dayfilm.db                 ← SQLite 主库
  dayfilm.db-wal
  dayfilm.db-shm
  
  screenshots\               ← 原图（JPEG 90% / PNG）
    2026-11-30\
      1732982400000.jpg      ← Unix 毫秒时间戳
      1732982402000.jpg
  
  screenshots-thumb\         ← 缩略图（JPEG 80% / 720p）
    2026-11-30\
      1732982400000.jpg
  
  settings.json              ← 保持现状（或迁移到 SQLite meta）
  
  days.backup\               ← JSONL 迁移后备份
    2026-11-22.jsonl
```

### 5.3 TypeScript 类型定义

```ts
// src/shared/ai-types.ts

export interface Project {
  id: number
  name: string
  description: string
  color: string
  createdAt: number
  updatedAt: number
}

export interface EnrichedSample extends Sample {
  id?: number              // 写入后才有
  projectId: number | null
  confidence: number | null
  screenshotPath: string | null
}

export interface Summary {
  id: number
  projectId: number
  content: string
  startT: number
  endT: number
  confidence: number
  model: string
  latencyMs: number
  createdAt: number
}

export interface AiConfig {
  baseUrl: string          // http://localhost:11434
  model: string            // qwen2-vl:2b
  timeout: number          // 30000
  screenshotInterval: number  // 2000/5000/10000
  summaryHistoryMinutes: number  // 10/15/20
}

export interface AiStats {
  todayClassifyCount: number
  todaySummaryCount: number
  avgClassifyLatency: number
  avgSummaryLatency: number
  totalStorageMB: number
}
```

---

## 6. 核心流程

### 6.1 启动流程

```mermaid
graph TD
    A[App 启动] --> B{dayfilm.db 存在?}
    B -->|否| C{days/*.jsonl 存在?}
    C -->|是| D[执行 JSONL → SQLite 迁移]
    C -->|否| E[创建空 SQLite 数据库]
    D --> F{迁移成功?}
    F -->|是| G[重命名 days/ 为 days.backup/]
    F -->|否| H[回退到 JSONL 模式 + 提示用户]
    B -->|是| I[检查 schema_version]
    I --> J{版本匹配?}
    J -->|是| K[加载配置]
    J -->|否| L[执行 Schema 升级]
    L --> K
    G --> K
    E --> K
    K --> M[初始化 AiService]
    M --> N{Ollama 可用?}
    N -->|是| O[启动采集 + 分类]
    N -->|否| P[启动采集 + 降级模式]
    O --> Q[创建主窗口 + HUD]
    P --> Q
```

### 6.2 采样 + 分类流程

```mermaid
sequenceDiagram
    participant PS as capture.ps1
    participant SD as screenshot-desktop
    participant CC as CaptureCoordinator
    participant AI as AiService
    participant DB as SqliteStore
    participant HUD as HUD

    loop 每 N 秒
        PS->>CC: 窗口信息 (exe, title, idleMs)
        SD->>CC: 截图 (path)
        CC->>CC: 合并为 EnrichedSample
        
        CC->>AI: classifySample(sample, projects)
        AI->>AI: 调用 Ollama API
        AI-->>CC: projectId + confidence
        
        CC->>DB: appendSample(sample, projectId)
        DB-->>CC: sampleId
        
        CC->>DB: attachScreenshot(sampleId, path)
        
        CC->>HUD: 推送当前项目
        
        alt 项目切换
            CC->>AI: generateSummary(lastProject, screenshots)
            AI->>AI: 异步调用 Ollama
            AI-->>DB: saveSummary(summary)
            DB-->>HUD: 推送摘要
        end
    end
```

### 6.3 摘要生成流程

```mermaid
graph TD
    A[检测到项目切换] --> B[取最近 N 分钟的截图路径]
    B --> C{截图数量 > 0?}
    C -->|否| D[降级：纯规则摘要]
    C -->|是| E[调用 AiService.generateSummary]
    E --> F{Ollama 响应?}
    F -->|超时/失败| D
    F -->|成功| G[解析摘要文本]
    G --> H[写入 summaries 表]
    H --> I[推送到 HUD]
    D --> I
    I --> J[记录统计数据]
```

### 6.4 用户纠正流程（阶段 2+）

```mermaid
sequenceDiagram
    participant U as 用户
    participant HUD as HUD
    participant Main as 主进程
    participant AI as AiService
    participant DB as SqliteStore

    U->>HUD: 右键"当前项目"
    HUD->>U: 显示"这不是 X"菜单
    U->>HUD: 选择正确项目 Y
    HUD->>Main: correctClassification(sampleId, Y)
    Main->>DB: 记录到 corrections 表
    Main->>DB: 更新 samples.project_id
    Main->>AI: 重新生成摘要（用纠正后的项目）
    AI-->>Main: 新摘要
    Main->>DB: 更新 summaries 表
    Main->>HUD: 推送更新
    HUD->>U: 显示新的项目 + 摘要
```

---

## 7. 接口设计

### 7.1 Vercel AI SDK 使用示例

#### 7.1.1 分类（单张截图 + 文本）

```ts
import { generateText } from 'ai'
import { ollama } from '@ai-sdk/ollama'
import fs from 'fs/promises'

async function classifySample(
  screenshotPath: string,
  title: string,
  exe: string,
  projects: Array<{ id: number; name: string; description: string }>
): Promise<{ projectId: number | null; confidence: number }> {
  
  const projectList = projects
    .map((p, i) => `${i + 1}. ${p.name} - ${p.description}`)
    .join('\n')
  
  const imageData = await fs.readFile(screenshotPath)
  const base64Image = imageData.toString('base64')
  
  const { text } = await generateText({
    model: ollama('qwen2-vl:2b'),
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `你是任务分类助手。用户的项目列表：\n${projectList}\n\n当前窗口：\n- 进程：${exe}\n- 标题：${title}\n\n请判断属于哪个项目，只输出数字1-${projects.length}，不匹配输出0。`
          },
          {
            type: 'image',
            image: `data:image/jpeg;base64,${base64Image}`
          }
        ]
      }
    ],
    maxTokens: 10,
    temperature: 0.1
  })
  
  const index = parseInt(text.trim()) - 1
  return {
    projectId: index >= 0 && index < projects.length ? projects[index].id : null,
    confidence: 0.8
  }
}
```

#### 7.1.2 摘要生成（多张截图）

```ts
async function generateSummary(
  projectName: string,
  projectDesc: string,
  screenshotPaths: string[]
): Promise<string> {
  
  const images = await Promise.all(
    screenshotPaths.map(async (path) => {
      const data = await fs.readFile(path)
      return `data:image/jpeg;base64,${data.toString('base64')}`
    })
  )
  
  const { text } = await generateText({
    model: ollama('qwen2-vl:2b'),
    messages: [
      {
        role: 'system',
        content: '你是开发助手。用户刚离开一个项目，你需要根据截图生成一句话摘要（≤50字），格式："你在[做什么]，[进展/状态]"。'
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `项目：${projectName}\n描述：${projectDesc}\n\n最近的截图：`
          },
          ...images.slice(0, 20).map(img => ({ type: 'image' as const, image: img }))
        ]
      }
    ],
    maxTokens: 100,
    temperature: 0.3
  })
  
  return text.trim()
}
```

### 7.2 IPC Handler 实现

```ts
// src/main/ipc/ai-handlers.ts

import { ipcMain } from 'electron'
import { IPC } from '../../shared/ipc'
import type { AiService } from '../ai-service'
import type { SqliteStore } from '../store/sqlite'

export function registerAiHandlers(
  aiService: AiService,
  store: SqliteStore
) {
  
  // 列出项目
  ipcMain.handle(IPC['ai:list-projects'], async () => {
    return store.listProjects()
  })
  
  // 创建项目
  ipcMain.handle(IPC['ai:create-project'], async (_, name: string, description: string) => {
    const id = store.createProject(name, description, '#3b82f6')
    return store.getProject(id)
  })
  
  // 获取当前状态
  ipcMain.handle(IPC['ai:get-current'], async () => {
    const currentSample = store.getLatestSample()
    if (!currentSample) {
      return { project: null, summary: null, summaryLoading: false }
    }
    
    const project = currentSample.projectId
      ? store.getProject(currentSample.projectId)
      : null
    
    const summary = project
      ? store.getLatestSummary(project.id)
      : null
    
    return {
      project,
      summary: summary?.content || null,
      summaryLoading: false,  // TODO: 从队列状态读取
      lastClassifyLatency: 0,  // TODO: 从统计读取
      lastSummaryLatency: 0
    }
  })
  
  // 纠正分类
  ipcMain.handle(IPC['ai:correct-classification'], async (
    _,
    sampleId: number,
    correctProjectId: number
  ) => {
    const sample = store.getSample(sampleId)
    if (!sample) throw new Error('Sample not found')
    
    // 记录纠正
    store.recordCorrection(sampleId, sample.projectId, correctProjectId)
    
    // 更新分类
    store.updateSample(sampleId, { projectId: correctProjectId })
    
    // 重新生成摘要
    const screenshots = store.getScreenshotsForSample(sampleId, 10 * 60 * 1000)
    const project = store.getProject(correctProjectId)
    
    const summary = await aiService.generateSummary({
      projectId: correctProjectId,
      projectName: project.name,
      projectDescription: project.description,
      screenshotPaths: screenshots.map(s => s.path),
      startTime: sample.t - 10 * 60 * 1000,
      endTime: sample.t
    })
    
    store.saveSummary(correctProjectId, summary.summary, sample.t - 10 * 60 * 1000, sample.t)
    
    return { success: true }
  })
  
  // 测试 Ollama 连接
  ipcMain.handle(IPC['ai:test-connection'], async () => {
    const ok = await aiService.healthCheck()
    return {
      ok,
      message: ok ? '连接成功，模型可用' : 'Ollama 服务不可用，请检查是否已启动'
    }
  })
}
```

---

## 8. UI/UX 设计

### 8.1 HUD 改造

**现状：** 360×148 px

**改动后：** 360×200 px（增加 52px 显示项目 + 摘要）

```
┌───────────────────────────────────────────────┐
│ 实时记录中 · 15:23                     [···] │  ← 顶部状态栏（保持）
├───────────────────────────────────────────────┤
│ 📁 dayfilm 开发                               │  ← 新增：当前项目
│ 💡 你在调试 DayCache，刚看了测试失败         │  ← 新增：摘要（最多 2 行）
├───────────────────────────────────────────────┤
│ Code · dayfilm - Visual Studio Code           │  ← 当前窗口（保持）
│ 持续 23 分钟                                  │  ← 时长（保持）
├───────────────────────────────────────────────┤
│ 今日 12 个镜头 · 标准剪辑                     │  ← 统计（保持）
│ ▂▁▃▅█▆▄▂▁▁▂▃▄▃▂▁▁▂▃▅▆▅▄▃▂▁▁▂▃▄▅▆▅▄▃▂▁▁▂▃│  ← 节奏柱（保持）
└───────────────────────────────────────────────┘
```

**交互：**

- **点击项目名** → 打开主窗口，定位到该项目的镜头列表；
- **右键项目名** → 弹出"这不是 dayfilm 开发"菜单 → 选择正确项目；
- **点击摘要** → 展开完整摘要（如果超过 2 行）；
- **摘要加载中** → 显示"💭 正在生成思路提示…"。

**降级状态：**

- 未分类：显示"📂 未分类"，摘要显示纯规则（"Code · 最近编辑了 dayfilm 项目"）；
- Ollama 不可用：摘要显示"⚠️ AI 服务不可用，已降级"。

### 8.2 设置页新增"AI 与项目"

**位置：** 设置抽屉新增第 6 个分区

```
┌─────────────────────────────────────────────────┐
│ 【采集】【项目】【模型】【常驻】【系统】►【AI】 │
└─────────────────────────────────────────────────┘

════════════════════════════════════════════════════
 Ollama 配置
════════════════════════════════════════════════════

接口地址  ┌──────────────────────────────────────┐
          │ http://localhost:11434               │
          └──────────────────────────────────────┘

模型名称  ┌──────────────────────────────────────┐
          │ qwen2-vl:2b                          │
          └──────────────────────────────────────┘

超时时间  ● 30 秒  ○ 60 秒  ○ 90 秒

          [测试连接]  ✅ 连接成功，模型可用

════════════════════════════════════════════════════
 截图设置
════════════════════════════════════════════════════

截图间隔  ● 2 秒  ○ 5 秒  ○ 10 秒
          （间隔越短，存储占用越大）

摘要历史  最近 ● 10 分钟  ○ 15 分钟  ○ 20 分钟
          （历史越长，生成摘要越慢）

截图存储  已用 2.3 GB，共 1,245 张
          [清理 7 天前的原图]  [清理全部截图]

════════════════════════════════════════════════════
 项目管理
════════════════════════════════════════════════════

┌─────────────────────────────────────────────────┐
│ 1. 🔵 dayfilm 开发                              │
│    开发 Dayfilm 应用，包括写代码、调试、看文档 │
│    [编辑] [删除]                                │
│                                                 │
│ 2. 🟢 学习 SQLite                               │
│    学习 SQLite 数据库，看教程、做实验          │
│    [编辑] [删除]                                │
│                                                 │
│ 3. 🟡 处理邮件                                  │
│    回复工作邮件、整理收件箱                    │
│    [编辑] [删除]                                │
└─────────────────────────────────────────────────┘

[+ 新增项目]

════════════════════════════════════════════════════
 AI 统计（今日）
════════════════════════════════════════════════════

分类次数  142 次        平均耗时  1.2 秒
摘要次数  8 次          平均耗时  9.7 秒
失败次数  3 次（2 次超时，1 次格式错误）
```

**新增/编辑项目对话框：**

```
┌─────────────────────────────────────────────────┐
│ 新增项目                                   [×] │
├─────────────────────────────────────────────────┤
│                                                 │
│ 项目名称  ┌──────────────────────────────────┐ │
│           │ dayfilm 开发                     │ │
│           └──────────────────────────────────┘ │
│           （≤32 字）                            │
│                                                 │
│ 项目描述  ┌──────────────────────────────────┐ │
│           │ 开发 Dayfilm 应用，包括写代码、  │ │
│           │ 调试、看文档                     │ │
│           └──────────────────────────────────┘ │
│           （≤200 字，这段描述会给 AI 看）       │
│                                                 │
│ 项目颜色  ● 蓝 ○ 绿 ○ 黄 ○ 红 ○ 紫          │
│                                                 │
│           [取消]              [保存]            │
└─────────────────────────────────────────────────┘
```

### 8.3 主窗口镜头列表新增"项目"列

**现状：** 镜头列表显示时间、应用、标题、时长

**改动：** 新增"项目"列（可选列，默认显示）

```
┌────────────────────────────────────────────────────────────────┐
│ 时间    │ 项目         │ 应用 │ 标题              │ 时长       │
├────────────────────────────────────────────────────────────────┤
│ 09:23   │ 🔵 dayfilm   │ Code │ dayfilm - VS Code │ 47 分钟   │
│ 10:10   │ 🔵 dayfilm   │ Edge │ SQLite FTS5       │ 15 分钟   │
│ 10:25   │ 🟡 处理邮件  │ Mail │ Re: Issue #42     │ 8 分钟    │
│ 10:33   │ 🔵 dayfilm   │ Code │ reel/index.ts     │ 23 分钟   │
└────────────────────────────────────────────────────────────────┘
```

**右键菜单新增：**

- "改项目 →" 二级菜单（列出所有项目）；
- "查看项目摘要"（显示该段的 AI 摘要）。

---

## 9. 测试计划

### 9.1 单元测试

| 模块 | 测试用例 | 工具 |
| --- | --- | --- |
| **SqliteStore** | 插入/查询/删除采样、项目、截图、摘要 | Vitest + in-memory DB |
| **AiService** | 分类/摘要的 Prompt 格式、降级逻辑 | Vitest + Mock Ollama |
| **CaptureCoordinator** | 合并窗口信息 + 截图、处理截图失败 | Vitest + Mock |
| **迁移脚本** | JSONL → SQLite 完整性、错误恢复 | Vitest + fixture JSONL |

**覆盖率目标：** 核心模块 ≥ 80%

### 9.2 集成测试

| 场景 | 测试步骤 | 预期结果 |
| --- | --- | --- |
| **端到端：采样 → 分类 → 摘要** | 1. 启动应用<br>2. 模拟 3 个项目切换<br>3. 检查 SQLite 数据 | 采样有 `project_id`、摘要已生成 |
| **迁移：JSONL → SQLite** | 1. 准备 30 天 JSONL（150 万条）<br>2. 启动应用触发迁移<br>3. 校验数据完整性 | 迁移成功率 ≥ 99% |
| **降级：Ollama 不可用** | 1. 停止 Ollama<br>2. 启动应用<br>3. 检查分类/摘要 | 分类降级为 `null`、摘要降级为纯规则 |
| **性能：分类延迟** | 1. 100 次分类请求<br>2. 记录 p50/p95/p99 | p95 < 2 秒 |
| **性能：摘要延迟** | 1. 10 次摘要请求（60 张截图）<br>2. 记录 p50/p95 | p95 < 15 秒 |

### 9.3 用户验收测试

| 场景 | 操作 | 验收标准 |
| --- | --- | --- |
| **创建项目** | 设置页新增"学习 Rust" | 项目出现在列表、HUD 能显示 |
| **分类准确** | 在 3 个项目间切换 20 次 | 人工判定准确率 ≥ 70% |
| **摘要有用** | 切回项目时查看摘要 | 摘要能让用户回忆起"刚才在做什么" |
| **纠正分类** | HUD 右键改项目 | 分类立即更新、摘要重新生成 |
| **存储占用** | 使用 7 天 | 截图 < 10 GB、SQLite < 1 GB |
| **降级可用** | Ollama 停止后仍能记录 | 采样正常、分类为"未分类"、摘要为纯规则 |

### 9.4 性能基准测试

**测试环境：** Windows 11 / RTX 3050 6GB / 16 GB RAM / NVMe SSD

**测试数据：** 30 天 × 4.3 万条/天 ≈ 130 万条采样 + 65 万张截图（假设间隔 5 秒）

| 指标 | 目标 | 测试方法 |
| --- | --- | --- |
| **冷启动时间** | ≤ 3 秒 | 启动到主窗口可交互 |
| **迁移时间** | ≤ 5 分钟（150 万条） | 时间测量 + 进度条 |
| **分类延迟（p95）** | ≤ 2 秒 | 100 次真实推理 |
| **摘要延迟（p95）** | ≤ 15 秒 | 10 次真实推理（60 张图） |
| **SQLite 查询（单日）** | ≤ 50 ms | `SELECT * FROM samples WHERE day = ?` |
| **截图读取（60 张）** | ≤ 500 ms | `fs.readFile` × 60 |
| **显存占用** | ≤ 6 GB | Ollama 常驻 + 应用运行 |
| **磁盘占用（7 天）** | ≤ 5 GB | 截图 JPEG 90% + 缩略图 |

---

## 10. 风险评估

### 10.1 技术风险

| 风险 | 概率 | 影响 | 缓解措施 |
| --- | --- | --- | --- |
| **原生模块打包失败** | 中 | 高 | 在 3 个 Windows 环境测试（开发机 / 干净虚拟机 / 便携版）；`electron-rebuild` 自动化 |
| **SQLite 迁移数据丢失** | 低 | 高 | 迁移前备份 JSONL；失败时回退；迁移后校验总条数 |
| **Ollama 推理超时** | 高 | 中 | 设置 30 秒超时；降级为纯规则；队列管理（取消旧请求） |
| **截图存储爆炸** | 高 | 中 | 默认 5 秒间隔（非 2 秒）；JPEG 90%；7 天清理策略；设置页显示占用 |
| **分类准确率低** | 中 | 中 | Prompt 优化；阶段 3 加入用户纠正与微调；降级为"未分类"不影响使用 |
| **显存不足（<6GB）** | 低 | 高 | 启动时检查可用显存；不足时提示用户关闭其他应用或禁用 AI 功能 |
| **Vercel AI SDK 兼容性** | 低 | 中 | 锁定版本 `ai@3.4.33`；若有问题回退到 `ollama-js` 官方 SDK |

### 10.2 产品风险

| 风险 | 概率 | 影响 | 缓解措施 |
| --- | --- | --- | --- |
| **用户不理解"项目"概念** | 中 | 中 | 首次运行引导；设置页有"什么是项目"说明；预置 3 个示例项目 |
| **摘要质量差（废话）** | 高 | 中 | Prompt 优化；阶段 3 升级到 7B 模型；加 OCR 预处理 |
| **用户不愿配置 Ollama** | 中 | 中 | 提供一键安装脚本；降级为"未分类"仍可记录 |
| **隐私担忧（截图）** | 低 | 高 | 文档明确说明本地推理；设置页有"清理全部截图"按钮；开源可审计 |
| **性能影响日常使用** | 中 | 高 | 默认 5 秒间隔（非 2 秒）；后台异步推理；设置页能禁用 AI |

### 10.3 时间风险

| 里程碑 | 计划 | 风险 | 应对 |
| --- | --- | --- | --- |
| **阶段 1 MVP** | 4 周 | 原生模块打包、迁移脚本、AI 集成任一拖期 | 预留 1 周 buffer；优先保证"能跑"，降级细节体验 |
| **阶段 2 优化** | 2 周 | 性能优化、压缩策略、统计面板耗时 | 可砍掉"统计面板"推到阶段 3 |
| **阶段 3 智能化** | 长期 | 微调流程、自动发现需要大量数据与实验 | 不设硬 deadline，按社区反馈决定优先级 |

---

## 11. 实施路线图

### 11.1 阶段 1：MVP（4 周）

#### Week 1：基础设施

- [ ] **Day 1-2：** SQLite Schema 设计 + `better-sqlite3` 集成
  - 创建 `src/main/store/sqlite.ts`
  - 实现 `appendSample` / `readDaySamples` / `listProjects` 等核心方法
  - 单元测试（in-memory DB）

- [ ] **Day 3-4：** JSONL → SQLite 迁移脚本
  - 实现 `SqliteStore.migrateFromJsonl`
  - 迁移进度条（主进程 → 渲染层）
  - 失败回退逻辑
  - 集成测试（150 万条 JSONL）

- [ ] **Day 5-7：** 截图采集
  - 安装 `screenshot-desktop` + `sharp`
  - 实现 `src/main/capture-coordinator/screenshot.ts`
  - 文件命名、目录结构、错误处理
  - 单元测试（Mock 截图）

#### Week 2：AI 服务层

- [ ] **Day 8-10：** Ollama 集成（Vercel AI SDK）
  - 安装 `ai` + `@ai-sdk/ollama`
  - 实现 `src/main/ai-service/index.ts`
  - `classifySample` / `generateSummary` / `healthCheck`
  - Prompt 设计与调优
  - 单元测试（Mock Ollama）

- [ ] **Day 11-12：** 降级策略
  - 纯规则分类（按关键词匹配）
  - 纯规则摘要（"最近在 Code 里编辑了 5 个文件"）
  - 超时、错误处理、队列管理

- [ ] **Day 13-14：** 采集协调层
  - 实现 `CaptureCoordinator`
  - 合并窗口信息 + 截图
  - 调用 AI 分类
  - 写入 SQLite
  - 集成测试（端到端）

#### Week 3：UI/UX

- [ ] **Day 15-17：** 设置页"AI 与项目"
  - Ollama 配置面板（地址 / 模型 / 测试连接）
  - 项目管理（增删改查）
  - 截图设置（间隔 / 历史）
  - IPC 通道实现

- [ ] **Day 18-19：** HUD 改造
  - 增加项目 + 摘要显示区（52px）
  - 实时订阅 `onProjectChange` / `onSummaryUpdate`
  - 加载状态、降级状态
  - 右键菜单（纠正分类）

- [ ] **Day 20-21：** 主窗口镜头列表
  - 新增"项目"列
  - 右键菜单"改项目"
  - 按项目筛选

#### Week 4：测试与文档

- [ ] **Day 22-24：** 集成测试
  - 端到端场景测试（采样 → 分类 → 摘要 → HUD）
  - 迁移测试（30 天 JSONL）
  - 降级测试（Ollama 不可用）
  - 性能基准测试（分类/摘要延迟）

- [ ] **Day 25-26：** Bug 修复 + 优化
  - 根据测试结果修 Bug
  - Prompt 微调
  - 错误提示优化

- [ ] **Day 27-28：** 文档 + 交付
  - 用户文档（如何配置 Ollama、如何创建项目）
  - 已知问题清单
  - 发布 v5.0.0-alpha.1

### 11.2 阶段 2：优化（2 周）

#### Week 5：性能与存储

- [ ] **Day 29-31：** 截图压缩
  - `sharp` 实现 JPEG 90% + 缩略图 720p JPEG 80%
  - 生成摘要时优先用原图、降级用缩略图
  - 存储统计（设置页显示）

- [ ] **Day 32-33：** 清理策略
  - 7 天后删除原图、30 天后删除缩略图
  - 设置页"清理旧截图"按钮
  - 后台定时清理（每天 02:00）

- [ ] **Day 34-35：** 分类缓存与批处理
  - 相同窗口连续采样复用分类结果
  - 或每 10 秒批处理一次

#### Week 6：体验与统计

- [ ] **Day 36-37：** 摘要队列管理
  - 频繁切换时取消旧请求
  - 只保留最新的一个摘要请求
  - 加载状态显示

- [ ] **Day 38-39：** AI 统计面板
  - 记录每次分类/摘要的耗时、成功/失败
  - 设置页显示"今日统计"
  - `ai_stats` 表实现

- [ ] **Day 40-42：** 测试与发布
  - 性能回归测试
  - 存储占用验证（7 天 < 5 GB）
  - 发布 v5.0.0-beta.1

### 11.3 阶段 3：智能化（长期）

**时间：** 按社区反馈与优先级动态调整

**任务列表：**

1. **用户纠正界面**（1 周）
   - HUD 右键"这不是 X"
   - 记录到 `corrections` 表
   - 立即重新生成摘要

2. **离线微调流程**（2 周）
   - 积累 100+ 纠正样本
   - 导出为 LoRA 训练数据
   - 用 `unsloth` / `llama.cpp` 微调
   - 替换 Ollama 模型

3. **细粒度摘要**（1 周）
   - 升级到 MiniCPM-V 2.6（8B）或 InternVL2-8B
   - OCR 预处理（PaddleOCR / Tesseract）
   - Prompt 优化（few-shot / CoT）

4. **项目自动发现**（2 周）
   - 聚类算法（DBSCAN / HDBSCAN）
   - 或 Ollama 看一天截图 → 建议项目
   - 用户确认后创建

5. **多模态升级**（长期）
   - 视频理解（ffmpeg 抽帧 + VLM）
   - OCR + VLM 混合（先 OCR 提文字，VLM 看布局）
   - RAG（向量化截图、检索相似场景）

---

## 12. 附录

### 12.1 Prompt 模板库

#### 分类 Prompt（v1）

```text
你是任务分类助手。用户正在使用电脑工作，你需要根据当前窗口截图和标题，判断他在做哪个项目。

用户的项目列表：
{{#each projects}}
{{add @index 1}}. {{this.name}} - {{this.description}}
{{/each}}

当前窗口：
- 进程：{{exe}}
- 标题：{{title}}
- 截图：[已附加]

请判断用户在做哪个项目，只输出项目编号（1-{{projects.length}}），如果都不匹配输出 0。
```

#### 摘要 Prompt（v1）

```text
你是开发助手。用户刚刚离开了"{{projectName}}"项目，你需要根据他最近的操作截图，生成一句话摘要，帮他快速回忆刚才在做什么。

项目描述：{{projectDescription}}

最近 {{minutes}} 分钟的截图：[已附加 {{screenshotCount}} 张]

请生成一句话摘要（不超过 50 字），格式："你在 [做什么]，[进展/状态]"。

示例：
- 你在调试 DayCache 的 LRU 逻辑，刚看了测试文件的断言失败
- 你在 VS Code 里编辑 reel/index.ts，可能在重构镜头切分逻辑
- 你在浏览器里看 SQLite FTS5 文档，关注中文分词问题
```

### 12.2 降级规则

#### 纯规则分类（Ollama 不可用时）

```ts
function classifyFallback(
  title: string,
  exe: string,
  projects: Project[]
): number | null {
  
  const haystack = `${title} ${exe}`.toLowerCase()
  
  // 按项目名 + 描述里的关键词匹配
  for (const project of projects) {
    const keywords = [
      project.name.toLowerCase(),
      ...project.description.toLowerCase().split(/\s+/)
    ]
    
    if (keywords.some(kw => kw.length > 2 && haystack.includes(kw))) {
      return project.id
    }
  }
  
  return null  // 未分类
}
```

#### 纯规则摘要（Ollama 不可用时）

```ts
function summarizeFallback(
  projectName: string,
  samples: Array<{ exe: string; title: string }>
): string {
  
  const apps = [...new Set(samples.map(s => s.exe))]
  const files = samples
    .map(s => s.title)
    .filter(t => t.length > 0 && t !== '[已隐藏]')
    .slice(-5)
  
  if (apps.length === 1 && files.length > 0) {
    return `你在 ${apps[0]} 里编辑了 ${files.length} 个文件`
  }
  
  if (apps.length > 1) {
    return `你在 ${apps.slice(0, 3).join('、')} 之间切换`
  }
  
  return `你在 ${projectName} 项目上工作`
}
```

### 12.3 性能优化清单

| 优化项 | 目标 | 实现 |
| --- | --- | --- |
| **减少截图大小** | 500KB → 100KB | JPEG 90% + 1080p → 720p |
| **缓存分类结果** | 减少 50% Ollama 调用 | 相同窗口 5 秒内复用 |
| **批量读取截图** | 500ms → 200ms | `Promise.all` 并发读取 |
| **SQLite 索引优化** | 50ms → 10ms | 增加 `(day, t)` 联合索引 |
| **延迟加载摘要** | 启动快 2 秒 | 只在 HUD 显示时才查询 `summaries` 表 |
| **压缩 SQLite** | 1GB → 500MB | 定期 `VACUUM`；`PRAGMA page_size=4096` |

### 12.4 依赖审查清单

在实施前，对以下三方库进行审查：

| 库 | 审查项 | 通过标准 |
| --- | --- | --- |
| `screenshot-desktop` | 最后更新时间、Issue 数、维护者响应、Windows 兼容性 | 1 年内有更新、开放 Issue < 10 个、Windows 测试通过 |
| `better-sqlite3` | Electron 兼容性、性能、文档完整性 | Electron 33 测试通过、benchmark 达标、文档齐全 |
| `ai` / `@ai-sdk/ollama` | 版本稳定性、TypeScript 支持、社区活跃度 | 锁定版本、类型齐全、GitHub Stars > 5k |
| `sharp` | 原生模块打包、格式支持、性能 | JPEG/PNG/WebP 支持、打包成功、压缩速度 < 100ms |

**审查方法：**

1. 检查 npm 下载量（周下载 > 10k）；
2. 查看 GitHub Stars / Forks / 最后提交时间；
3. 阅读最近 Issues（是否有 Electron / Windows 相关问题）；
4. 在 Dayfilm 当前环境实际安装并测试核心功能；
5. 确认 License（MIT / Apache-2.0 / BSD）。

**如果审查不通过：** 评估备选方案或手写该模块（如截图可用 Rust + Neon）。

---

## 结语

本设计文档覆盖了 Dayfilm AI 项目功能的完整技术方案，包括：

1. ✅ **需求分析**：18 条功能需求 + 8 条非功能需求；
2. ✅ **技术选型**：优先使用成熟三方库（`screenshot-desktop` / `better-sqlite3` / Vercel AI SDK）；
3. ✅ **架构设计**：采集协调层 + AI 服务层 + 存储层 + IPC 层；
4. ✅ **数据模型**：完整 SQLite Schema + 迁移策略；
5. ✅ **核心流程**：启动 / 采样分类 / 摘要生成 / 用户纠正；
6. ✅ **接口设计**：Vercel AI SDK 实战示例 + IPC Handler；
7. ✅ **UI/UX**：HUD 改造 + 设置页 + 主窗口改动；
8. ✅ **测试计划**：单元 / 集成 / 验收 / 性能基准；
9. ✅ **风险评估**：技术 / 产品 / 时间风险 + 缓解措施；
10. ✅ **实施路线图**：三阶段 28 天任务清单。

**下一步：**

- [ ] 请审核本文档，确认技术选型、架构设计、实施路线图；
- [ ] 如有调整需求，请提出，我会修订文档；
- [ ] 审核通过后，我将开始阶段 1 Week 1 的实施（SQLite 集成 + 迁移脚本）。

---

**文档版本历史：**

| 版本 | 日期 | 作者 | 变更说明 |
| --- | --- | --- | --- |
| v1.0 | 2026-11-30 | Kiro | 初始版本，完整设计文档 |
