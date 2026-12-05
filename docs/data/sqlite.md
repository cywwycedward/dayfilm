# SQLite 数据存储

**版本**: v5.0（MVP）  
**路径**: `<userData>/dayfilm.db`  
**模式**: WAL、外键开启  
**代码**: `src/main/store/sqlite.ts`（真实 DDL 以代码为准，本文件与其同步）

## 概述

Dayfilm v5 引入 SQLite，专门存储项目、AI 分类、截图与摘要。与现有 JSONL 采样存储并行（双存储），迁移与回退策略见 [ADR 0006](../agents/adr/0006-sqlite-storage.md) 与 `src/main/store/migration.ts`。

> 运行时状态：协调器已接线（`localAi.enabled` 时生效），`samples.project_id`、`screenshots`、`summaries` 由采集链路写入；摘要写入见 `createSummary`。

## 数据库结构（实际 DDL）

### meta

```sql
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

初始写入 `schema_version = 1`、`app_version = 5.0.0`。

### projects

```sql
CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL UNIQUE CHECK(length(trim(name)) > 0),
  description TEXT    NOT NULL CHECK(length(trim(description)) > 0),
  color       TEXT    NOT NULL DEFAULT '#3b82f6',
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  updated_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  deleted     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_projects_deleted ON projects(deleted);
```

- 名称唯一；`deleted` 为软删标记，`listProjects()` 只返回 `deleted = 0`。
- `color` 用于镜头列表「项目」列的颜色点。

### samples

```sql
CREATE TABLE IF NOT EXISTS samples (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT    NOT NULL,
  t          INTEGER NOT NULL,
  exe        TEXT    NOT NULL,
  title      TEXT    NOT NULL,
  idle_ms    INTEGER NOT NULL CHECK(idle_ms >= 0),
  project_id INTEGER,
  confidence REAL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_samples_day_t ON samples(day, t);
CREATE INDEX IF NOT EXISTS idx_samples_project ON samples(project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_samples_day ON samples(day);
```

- `(day, t)` 唯一，迁移幂等靠它。
- 删除项目时关联采样 `project_id` 置 NULL。

### screenshots

```sql
CREATE TABLE IF NOT EXISTS screenshots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id    INTEGER NOT NULL,
  path         TEXT    NOT NULL,
  thumbnail    TEXT,
  size_bytes   INTEGER NOT NULL,
  width        INTEGER,
  height       INTEGER,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  FOREIGN KEY (sample_id) REFERENCES samples(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_screenshots_sample ON screenshots(sample_id);
CREATE INDEX IF NOT EXISTS idx_screenshots_created ON screenshots(created_at);
```

截图文件本身在 `<userData>/screenshots/YYYY-MM-DD/<t>.jpg`（JPEG，质量 90），表里只存路径与尺寸。

### summaries

```sql
CREATE TABLE IF NOT EXISTS summaries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL,
  content     TEXT    NOT NULL CHECK(length(trim(content)) > 0),
  start_t     INTEGER NOT NULL,
  end_t       INTEGER NOT NULL,
  confidence  REAL,
  model       TEXT,
  latency_ms  INTEGER,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CHECK(end_t >= start_t)
);
CREATE INDEX IF NOT EXISTS idx_summaries_project ON summaries(project_id);
CREATE INDEX IF NOT EXISTS idx_summaries_time ON summaries(end_t DESC);
```

> 摘要写入已实现：`CaptureCoordinator` 在 A→B 项目切换时调用 `AiService.generateSummary` 并 `createSummary` 落库；HUD 经 `latestSummary(projectId)` 显示最近一条。回看窗口来自设置 `localAi.summaryWindowMin`（10/15/20 分钟）。

### ai_stats

```sql
CREATE TABLE IF NOT EXISTS ai_stats (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  operation     TEXT    NOT NULL CHECK(operation IN ('classify', 'summarize')),
  success       INTEGER NOT NULL CHECK(success IN (0, 1)),
  latency_ms    INTEGER,
  error_message TEXT,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
);
CREATE INDEX IF NOT EXISTS idx_ai_stats_operation ON ai_stats(operation, created_at);
```

协调器在每次分类/摘要调用后写入（成功/失败与耗时；关键词/确定性降级记为失败并带 `reasoning` 标记）。设置面板「今日 AI 统计」经 `dayfilm:ai-stats` 读本地零点起的聚合。

### 不存在的表

- `ai_stats`：设计文档提到的统计表未实现。

## 已实现 API（SqliteStore）

| 方法 | 说明 |
| --- | --- |
| `appendSample(day, sample, projectId?, confidence?)` | 追加采样，返回行 ID |
| `readDaySamples(date)` | 按日读取 `Array<Sample & { projectId }>` |
| `listDays()` | 有数据的日期（倒序） |
| `updateSampleProject(day, t, projectId, confidence)` | 异步分类后回写 `project_id` |
| `createProject(name, description, color?)` | 新建项目，返回 ID |
| `listProjects()` | 未删除项目（含 `color`、时间戳） |
| `getProject(id)` | 单查 |
| `updateProject(id, name, description)` | 改名与描述 |
| `deleteProject(id)` | 软删 |
| `attachScreenshot(sampleId, path, sizeBytes, width?, height?)` | 关联截图 |
| `getScreenshots(sampleId)` | 截图路径与缩略图 |
| `createSummary({ projectId, content, startT, endT, ... })` | 写入一条项目摘要（A→B 切换时生成） |
| `latestSummary(projectId)` | 该项目最近一条摘要内容，无则 `null` |
| `recordAiStat(operation, success, latencyMs, error?)` | 记录一次分类/摘要调用 |
| `aiStatsSince(sinceMs)` | 时间点以来的分类/摘要聚合（`AiStatsTotals`） |
| `clearScreenshots()` | 删除全部截图记录 |
| `cleanupScreenshotsBefore(date)` | 删除早于某日的截图记录 |
| `close()` | 关闭连接 |

## 迁移（JSONL → SQLite）

`src/main/store/migration.ts` 的 `migrate(userDataDir)`：

- 触发条件：`dayfilm.db` 不存在且 `days/*.jsonl` 存在。
- 逐日读取：跳过坏行，`(day, t)` 重复跳过；批量事务写入。
- 成功后原 JSONL 目录重命名为 `days.backup`（数据保留，可回退）。
- 返回 `MigrationResult`：`success`、`migratedDays`、`migratedSamples`、`errors`、`durationMs`；失败时 JSONL 模式继续可用。
- 幂等：重复启动不重复插入。

## 一致性与安全

- WAL + 外键开启；`appendSample` 为单条 INSERT。
- 双写（JSONL + SQLite）不保证强一致：SQLite 失败时 JSONL 已落盘，AI 字段丢失即降级。
- 全部 prepared statements，无字符串拼接（防 SQL 注入）。
- 敏感数据：不存密码/token；截图只存路径，二进制在截图目录。
