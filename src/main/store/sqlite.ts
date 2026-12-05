/**
 * SQLite 存储层：采样、项目、截图、摘要的统一数据库。
 * 
 * 设计原则：
 * 1. 同步 API（better-sqlite3 的强项）
 * 2. 事务保证一致性
 * 3. 预编译语句复用
 * 4. 错误明确抛出，由调用方处理
 */

import Database from 'better-sqlite3'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AiOpStats, Sample } from '../../shared/types'

// ============================================================
// 类型定义
// ============================================================

export interface EnrichedSample extends Sample {
  id?: number
  projectId: number | null
  confidence: number | null
  screenshotPath: string | null
}

export interface Project {
  id: number
  name: string
  description: string
  color: string
  createdAt: number
  updatedAt: number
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

/** AI 统计：每类操作的聚合（类型在 shared，主进程与界面共用口径）。 */
export type { AiOpStats } from '../../shared/types'

export interface AiStatsTotals {
  classify: AiOpStats
  summarize: AiOpStats
}

export interface MigrationResult {
  success: boolean
  migratedDays: number
  migratedSamples: number
  errors: Array<{ day: string; message: string }>
  durationMs: number
}

// ============================================================
// SQLite Store
// ============================================================

export class SqliteStore {
  private db: Database.Database
  
  constructor(dbPath: string) {
    // 确保目录存在
    const dir = dirname(dbPath)
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    
    this.db = new Database(dbPath)
    this.initialize()
  }
  
  /**
   * 初始化数据库：Schema + 索引 + 预编译语句
   */
  private initialize(): void {
    // WAL 模式 + 合理的同步级别
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('synchronous = NORMAL')
    this.db.pragma('foreign_keys = ON')
    
    // 创建 Schema（幂等）
    this.createSchema()
    
    // 预编译常用语句（后续任务）
    // this.prepareStatements()
  }
  
  /**
   * 创建数据库 Schema（按设计文档）
   */
  private createSchema(): void {
    this.db.exec(`
      -- ============================================================
      -- 元数据表
      -- ============================================================
      CREATE TABLE IF NOT EXISTS meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      
      -- ============================================================
      -- 项目表
      -- ============================================================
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
      
      -- ============================================================
      -- 采样表
      -- ============================================================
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
      
      -- ============================================================
      -- 截图表
      -- ============================================================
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
      
      -- ============================================================
      -- 摘要表
      -- ============================================================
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
      
      -- ============================================================
      -- AI 统计表（设计文档 5.1）
      -- ============================================================
      CREATE TABLE IF NOT EXISTS ai_stats (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        operation     TEXT    NOT NULL CHECK(operation IN ('classify', 'summarize')),
        success       INTEGER NOT NULL CHECK(success IN (0, 1)),
        latency_ms    INTEGER,
        error_message TEXT,
        created_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
      );
      
      CREATE INDEX IF NOT EXISTS idx_ai_stats_operation ON ai_stats(operation, created_at);
    `)
    
    // 初始化元数据（如果不存在）
    const version = this.db.prepare('SELECT value FROM meta WHERE key = ?').pluck().get('schema_version') as string | undefined
    
    if (!version) {
      this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('schema_version', '1')
      this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('app_version', '5.0.0')
    }
  }
  
  /**
   * 追加采样（MVP 核心方法）
   * @param day - 本地日期 YYYY-MM-DD
   * @param sample - 采样数据
   * @param projectId - 所属项目 ID（可选）
   * @param confidence - 分类置信度（可选）
   */
  appendSample(day: string, sample: Sample, projectId: number | null = null, confidence: number | null = null): number {
    const stmt = this.db.prepare(`
      INSERT INTO samples (day, t, exe, title, idle_ms, project_id, confidence)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    
    const result = stmt.run(
      day,
      sample.t,
      sample.exe,
      sample.title,
      sample.idleMs,
      projectId,
      confidence
    )
    
    return result.lastInsertRowid as number
  }
  
  /**
   * 读取某天的采样（含行 id 与项目 ID，按 t 升序）
   */
  readDaySamples(date: string): Array<Sample & { id: number; projectId: number | null }> {
    const stmt = this.db.prepare(`
      SELECT 
        id,
        day,
        t,
        exe,
        title,
        idle_ms as idleMs,
        project_id as projectId
      FROM samples
      WHERE day = ?
      ORDER BY t ASC
    `)
    
    return stmt.all(date) as Array<Sample & { id: number; projectId: number | null }>
  }
  
  /**
   * 列出所有有数据的日期（倒序）
   */
  listDays(): string[] {
    const stmt = this.db.prepare(`
      SELECT DISTINCT day
      FROM samples
      ORDER BY day DESC
    `)
    
    return stmt.pluck().all() as string[]
  }
  
  /**
   * 更新采样的项目分类
   */
  updateSampleProject(day: string, t: number, projectId: number, confidence: number): void {
    const stmt = this.db.prepare(`
      UPDATE samples
      SET project_id = ?, confidence = ?
      WHERE day = ? AND t = ?
    `)
    
    stmt.run(projectId, confidence, day, t)
  }
  
  /**
   * 创建项目
   */
  createProject(name: string, description: string, color: string = '#3b82f6'): number {
    const stmt = this.db.prepare(`
      INSERT INTO projects (name, description, color)
      VALUES (?, ?, ?)
    `)
    
    const result = stmt.run(name.trim(), description.trim(), color)
    return result.lastInsertRowid as number
  }
  
  /**
   * 列出所有项目（未删除）
   */
  listProjects(): Project[] {
    const stmt = this.db.prepare(`
      SELECT 
        id,
        name,
        description,
        color,
        created_at as createdAt,
        updated_at as updatedAt
      FROM projects
      WHERE deleted = 0
      ORDER BY created_at DESC
    `)
    
    return stmt.all() as Project[]
  }
  
  /**
   * 获取单个项目
   */
  getProject(id: number): Project | null {
    const stmt = this.db.prepare(`
      SELECT 
        id,
        name,
        description,
        color,
        created_at as createdAt,
        updated_at as updatedAt
      FROM projects
      WHERE id = ? AND deleted = 0
    `)
    
    return stmt.get(id) as Project | null
  }
  
  /**
   * 更新项目
   */
  updateProject(id: number, name: string, description: string): void {
    const stmt = this.db.prepare(`
      UPDATE projects
      SET name = ?, description = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted = 0
    `)
    
    stmt.run(name.trim(), description.trim(), id)
  }
  
  /**
   * 删除项目（软删除）
   */
  deleteProject(id: number): void {
    const stmt = this.db.prepare(`
      UPDATE projects
      SET deleted = 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `)
    
    stmt.run(id)
  }
  
  /**
   * 关联截图到采样
   */
  attachScreenshot(sampleId: number, path: string, sizeBytes: number, width?: number, height?: number): void {
    const stmt = this.db.prepare(`
      INSERT INTO screenshots (sample_id, path, size_bytes, width, height)
      VALUES (?, ?, ?, ?, ?)
    `)
    
    stmt.run(sampleId, path, sizeBytes, width || null, height || null)
  }
  
  /**
   * 获取采样的截图
   */
  getScreenshots(sampleId: number): Array<{ path: string; thumbnail: string | null }> {
    const stmt = this.db.prepare(`
      SELECT path, thumbnail
      FROM screenshots
      WHERE sample_id = ?
      ORDER BY created_at ASC
    `)
    
    return stmt.all(sampleId) as Array<{ path: string; thumbnail: string | null }>
  }
  
  /**
   * 清理指定日期之前的截图记录
   * 注意：只删除数据库记录，不删除文件（文件清理由调用方负责）
   */
  cleanupScreenshotsBefore(date: string): number {
    const stmt = this.db.prepare(`
      DELETE FROM screenshots
      WHERE sample_id IN (
        SELECT id FROM samples WHERE day < ?
      )
    `)
    
    const result = stmt.run(date)
    return result.changes
  }
  
  /**
   * 写入一条项目摘要（A→B 切换时为 A 生成）。
   */
  createSummary(summary: {
    projectId: number
    content: string
    startT: number
    endT: number
    confidence?: number | null
    model?: string | null
    latencyMs?: number | null
  }): number {
    const stmt = this.db.prepare(`
      INSERT INTO summaries (project_id, content, start_t, end_t, confidence, model, latency_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    const result = stmt.run(
      summary.projectId,
      summary.content,
      summary.startT,
      summary.endT,
      summary.confidence ?? null,
      summary.model ?? null,
      summary.latencyMs ?? null
    )
    return result.lastInsertRowid as number
  }

  /** 某项目最近一条摘要的内容（没有则 null）。 */
  latestSummary(projectId: number): string | null {
    const stmt = this.db.prepare(`
      SELECT content FROM summaries
      WHERE project_id = ?
      ORDER BY end_t DESC, id DESC
      LIMIT 1
    `)
    const row = stmt.get(projectId) as { content: string } | undefined
    return row?.content ?? null
  }

  /** 删除全部截图记录（文件由调用方负责）。 */
  clearScreenshots(): number {
    return this.db.prepare('DELETE FROM screenshots').run().changes
  }

  /** 按日期前缀删除截图记录（retention 清理用）；path 格式 "screenshots/YYYY-MM-DD/..." */
  deleteScreenshotsByDate(date: string): number {
    const pattern = `screenshots/${date}/%`
    return this.db.prepare('DELETE FROM screenshots WHERE path LIKE ?').run(pattern).changes
  }

  /** 记录一次分类/摘要调用（成功或失败与耗时，设置页「今日统计」读它）。 */
  recordAiStat(
    operation: 'classify' | 'summarize',
    success: boolean,
    latencyMs: number | null,
    errorMessage?: string | null
  ): void {
    const stmt = this.db.prepare(`
      INSERT INTO ai_stats (operation, success, latency_ms, error_message)
      VALUES (?, ?, ?, ?)
    `)
    stmt.run(operation, success ? 1 : 0, latencyMs, errorMessage ?? null)
  }

  /** 某个时间点以来的 AI 统计（设置页展示“今日”）。 */
  aiStatsSince(sinceMs: number): AiStatsTotals {
    const stmt = this.db.prepare(`
      SELECT
        operation,
        COUNT(*) as count,
        SUM(success) as success,
        SUM(latency_ms) as totalMs
      FROM ai_stats
      WHERE created_at >= ?
      GROUP BY operation
    `)
    const rows = stmt.all(sinceMs) as Array<{
      operation: 'classify' | 'summarize'
      count: number
      success: number | null
      totalMs: number | null
    }>
    const toStats = (operation: 'classify' | 'summarize'): AiOpStats => {
      const row = rows.find((item) => item.operation === operation)
      const success = row?.success ?? 0
      return {
        count: row?.count ?? 0,
        success,
        fail: (row?.count ?? 0) - success,
        totalMs: row?.totalMs ?? 0,
        avgMs: success > 0 ? Math.round((row?.totalMs ?? 0) / success) : null
      }
    }
    return { classify: toStats('classify'), summarize: toStats('summarize') }
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    this.db.close()
  }
}
