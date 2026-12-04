# SQLite 数据存储

**版本**: v5.0  
**路径**: `<userData>/dayfilm.db`  
**模式**: WAL (Write-Ahead Logging)

## 概述

Dayfilm v5 引入 SQLite 数据库，专门存储 AI 分类相关数据。与现有 JSONL 存储并行运行，提供结构化查询能力。

## 数据库结构

### projects 表

存储用户定义的项目。

```sql
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  createdAt INTEGER NOT NULL
);
```

**字段说明**:
- `id`: 自增主键
- `name`: 项目名称，最大 32 字符，用户可见
- `description`: 项目描述，最大 200 字符，可选
- `createdAt`: 创建时间，Unix 毫秒时间戳

**索引**: 主键 (id)

**约束**:
- name NOT NULL
- createdAt NOT NULL

### samples 表

存储采样与 AI 分类结果的关联。

```sql
CREATE TABLE IF NOT EXISTS samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  t INTEGER NOT NULL,
  exe TEXT NOT NULL,
  title TEXT NOT NULL,
  idleMs INTEGER NOT NULL,
  projectId INTEGER,
  confidence REAL,
  summary TEXT,
  FOREIGN KEY (projectId) REFERENCES projects(id)
);

CREATE INDEX IF NOT EXISTS idx_samples_day ON samples(day);
```

**字段说明**:
- `id`: 自增主键（sampleId）
- `day`: 日期，格式 `YYYY-MM-DD`
- `t`: 采样时间戳，Unix 毫秒
- `exe`: 进程名
- `title`: 窗口标题
- `idleMs`: 空闲毫秒数
- `projectId`: 关联的项目 ID，外键到 projects.id，可为 NULL
- `confidence`: AI 分类置信度，0-1，可为 NULL
- `summary`: AI 生成的场景摘要，可为 NULL

**索引**: 
- 主键 (id)
- `idx_samples_day` (day) — 加速按日期查询

**外键约束**:
- `projectId` → `projects(id)` (无级联删除，允许孤立引用)

### screenshots 表

存储截图文件路径与采样的关联。

```sql
CREATE TABLE IF NOT EXISTS screenshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sampleId INTEGER NOT NULL,
  path TEXT NOT NULL,
  capturedAt INTEGER NOT NULL,
  FOREIGN KEY (sampleId) REFERENCES samples(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_screenshots_sample ON screenshots(sampleId);
```

**字段说明**:
- `id`: 自增主键
- `sampleId`: 关联的采样 ID，外键到 samples.id
- `path`: 截图文件完整路径
- `capturedAt`: 截图时间戳，Unix 毫秒

**索引**:
- 主键 (id)
- `idx_screenshots_sample` (sampleId) — 加速按采样查询

**外键约束**:
- `sampleId` → `samples(id)` ON DELETE CASCADE（删除 sample 时级联删除截图记录）

## 数据流

### 写入流程

1. **创建项目**
   ```typescript
   const projectId = await sqliteStore.createProject('项目名', '描述')
   ```

2. **追加采样**
   ```typescript
   const sampleId = sqliteStore.appendSample(day, sample, projectId, confidence)
   ```

3. **附加截图**
   ```typescript
   sqliteStore.attachScreenshot(sampleId, day, screenshotPath)
   ```

4. **更新分类结果**（异步）
   ```typescript
   sqliteStore.updateSample(sampleId, { projectId, confidence, summary })
   ```

### 读取流程

1. **列出项目**
   ```typescript
   const projects = await sqliteStore.listProjects()
   ```

2. **读取某日采样**
   ```typescript
   const samples = sqliteStore.readDaySamples(day)
   // 返回 Array<Sample & { projectId: number | null }>
   ```

3. **获取截图**
   ```typescript
   const screenshots = sqliteStore.getScreenshots(sampleId)
   // 返回 string[] (路径列表)
   ```

## 事务与一致性

### 写入保证

- **原子性**: 每次 `appendSample` 是单个 SQL INSERT，原子执行
- **隔离级别**: SQLite 默认 SERIALIZABLE
- **WAL 模式**: 写入不阻塞读取，提升并发性能

### 错误处理

- **主键冲突**: 不会发生（AUTOINCREMENT 保证唯一）
- **外键违规**: projectId 不存在时允许（孤立引用），但应避免
- **磁盘满**: 抛出异常，调用方负责降级处理

### 双写一致性

Sample 同时写入 JSONL 和 SQLite，但不保证强一致性：

- **正常情况**: JSONL 和 SQLite 都成功
- **JSONL 失败**: 整体失败，SQLite 不写入
- **SQLite 失败**: JSONL 已写入，projectId 丢失（降级）

**设计权衡**: 优先保证核心采样（JSONL），AI 数据可丢失。

## 查询模式

### 按日期查询采样

```sql
SELECT * FROM samples WHERE day = ?
```

**性能**: O(log N) + O(M)，M 为该日采样数，索引加速

### 按项目查询采样

```sql
SELECT * FROM samples WHERE projectId = ?
```

**性能**: O(N) 全表扫描（未索引），适合小数据集

**优化建议**: 如果按项目查询频繁，可添加索引：
```sql
CREATE INDEX idx_samples_project ON samples(projectId)
```

### 获取项目统计

```sql
SELECT 
  p.name,
  COUNT(s.id) AS sampleCount,
  MIN(s.day) AS firstDay,
  MAX(s.day) AS lastDay
FROM projects p
LEFT JOIN samples s ON s.projectId = p.id
GROUP BY p.id
```

## 维护操作

### 数据库备份

```bash
# 在线备份（WAL 模式安全）
cp dayfilm.db dayfilm-backup.db
cp dayfilm.db-wal dayfilm-backup.db-wal
cp dayfilm.db-shm dayfilm-backup.db-shm
```

### 清理孤立截图

```sql
-- 查找孤立的截图记录（sampleId 不存在）
SELECT sc.id, sc.path
FROM screenshots sc
LEFT JOIN samples s ON s.id = sc.sampleId
WHERE s.id IS NULL;

-- 删除孤立记录
DELETE FROM screenshots
WHERE sampleId NOT IN (SELECT id FROM samples);
```

### 删除项目后的清理

项目删除后，相关 samples 的 `projectId` 变为孤立引用：

```sql
-- 查找孤立引用
SELECT COUNT(*) FROM samples WHERE projectId NOT IN (SELECT id FROM projects);

-- 可选：清空孤立引用
UPDATE samples SET projectId = NULL WHERE projectId NOT IN (SELECT id FROM projects);
```

**注意**: 当前实现不自动清理，保留历史数据。

### 数据库大小估算

**每日增长** (5 万条采样):
- samples: 50,000 × 80 字节 ≈ 4 MB
- screenshots: 假设 10% 采样有截图，5,000 × 50 字节 ≈ 250 KB
- 合计: 约 4.3 MB/天

**30 天**: 约 130 MB

**对比 JSONL**: 30 天 × 5 万条 ≈ 107 MB（无 AI 字段），SQLite 增长约 20%。

## 性能基准

### 写入性能

- 单次 `appendSample`: 0.1-0.5 ms
- 批量插入 5 万条: 约 120 ms
- WAL checkpoint: 自动，对写入无影响

### 读取性能

- 读取单日 5 万条: 约 50 ms
- 通过主键查询单条: <0.1 ms
- 全表扫描（30 天 150 万条）: 约 200 ms

### 对比 JSONL

| 操作 | JSONL | SQLite | 备注 |
|------|-------|--------|------|
| 单日写入 | 1760 ms | 120 ms | SQLite 更快 |
| 单日读取 | 55 ms | 50 ms | 相当 |
| 结构化查询 | 不支持 | 支持 | SQLite 优势 |

## 迁移与版本

### Schema 版本管理

当前版本: **v1**

未来 schema 变更应：
1. 在 SqliteStore 构造函数检查 `PRAGMA user_version`
2. 执行增量 ALTER TABLE 语句
3. 更新 `user_version`

示例：
```typescript
const version = db.prepare('PRAGMA user_version').pluck().get()
if (version < 2) {
  db.exec('ALTER TABLE samples ADD COLUMN newField TEXT')
  db.exec('PRAGMA user_version = 2')
}
```

### 从 JSONL 迁移（未来）

如果 v6 决定合并存储：
1. 读取所有 JSONL 文件
2. 批量插入到 SQLite
3. 迁移 marks 和 notes
4. 验证数据完整性
5. 切换 DayCache 到 SQLite
6. 删除 JSONL 文件

**时间成本**: 30 天数据约 5 分钟，全量历史可能数小时。

## 故障排查

### 数据库损坏

症状: `SQLITE_CORRUPT` 错误

**恢复步骤**:
1. 尝试 `PRAGMA integrity_check`
2. 使用 `.recover` 命令导出数据
3. 重建数据库：删除 `.db` 文件，重启应用

### 锁定问题

症状: `SQLITE_BUSY` 错误

**原因**: 通常是外部工具（如 SQLite GUI）打开了数据库

**解决**: 关闭外部工具，或增加 `busyTimeout`

### WAL 文件过大

症状: `dayfilm.db-wal` 文件数百 MB

**原因**: Checkpoint 未执行

**解决**:
```typescript
db.pragma('wal_checkpoint(TRUNCATE)')
```

## 安全考虑

### SQL 注入

SqliteStore 使用 prepared statements，防止 SQL 注入：

```typescript
// 安全
db.prepare('SELECT * FROM samples WHERE day = ?').all(day)

// 不安全（已避免）
db.prepare(`SELECT * FROM samples WHERE day = '${day}'`).all()
```

### 文件权限

数据库文件权限应设为：
- Windows: 当前用户可读写
- macOS/Linux: `chmod 600 dayfilm.db`

### 敏感数据

- **不存储**: 密码、Token（存储在 settings.json）
- **存储**: 项目名、窗口标题（已经在 JSONL 中）
- **截图路径**: 仅存路径，不存二进制数据

## 参考资料

- [SQLite WAL 模式](https://www.sqlite.org/wal.html)
- [better-sqlite3 文档](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md)
- [ADR 0006: 双存储架构](../architecture/adr-0006-ai-dual-storage.md)
