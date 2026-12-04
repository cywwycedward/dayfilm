/**
 * SqliteStore 单元测试
 * 使用内存数据库进行测试，确保快速且无副作用
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { SqliteStore } from '../../src/main/store/sqlite'
import type { Sample } from '../../src/shared/types'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('SqliteStore', () => {
  let store: SqliteStore
  let tempDir: string

  beforeEach(() => {
    // 每个测试使用独立的临时目录
    tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-test-'))
    store = new SqliteStore(join(tempDir, 'test.db'))
  })

  afterEach(() => {
    store.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  describe('Schema 初始化', () => {
    test('创建所有必需的表', () => {
      const tables = store['db']
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .pluck()
        .all() as string[]

      expect(tables).toContain('meta')
      expect(tables).toContain('samples')
      expect(tables).toContain('projects')
      expect(tables).toContain('screenshots')
      expect(tables).toContain('summaries')
      expect(tables).toContain('ai_stats')
    })

    test('初始化元数据', () => {
      const version = store['db']
        .prepare('SELECT value FROM meta WHERE key = ?')
        .pluck()
        .get('schema_version') as string

      expect(version).toBe('1')
    })

    test('启用 WAL 模式', () => {
      const mode = store['db'].pragma('journal_mode', { simple: true }) as string
      expect(mode).toBe('wal')
    })
  })

  describe('采样操作', () => {
    const mockSample: Sample = {
      t: 1732982400000,
      exe: 'Code',
      title: 'dayfilm - Visual Studio Code',
      idleMs: 1200
    }

    test('追加采样', () => {
      const id = store.appendSample('2026-11-30', mockSample)
      expect(id).toBeGreaterThan(0)
    })

    test('追加采样时关联项目', () => {
      const projectId = store.createProject('Test Project', 'A test project')
      store.appendSample('2026-11-30', mockSample, projectId, 0.9)

      const samples = store.readDaySamples('2026-11-30')
      expect(samples).toHaveLength(1)
      expect(samples[0].projectId).toBe(projectId)
    })

    test('读取某天的采样', () => {
      store.appendSample('2026-11-30', mockSample)
      store.appendSample('2026-11-30', { ...mockSample, t: mockSample.t + 2000 })

      const samples = store.readDaySamples('2026-11-30')
      expect(samples).toHaveLength(2)
      expect(samples[0].t).toBeLessThan(samples[1].t) // 按时间升序
    })

    test('不同日期的采样独立', () => {
      store.appendSample('2026-11-30', mockSample)
      store.appendSample('2026-12-01', mockSample)

      const day1 = store.readDaySamples('2026-11-30')
      const day2 = store.readDaySamples('2026-12-01')

      expect(day1).toHaveLength(1)
      expect(day2).toHaveLength(1)
    })

    test('列出所有日期（倒序）', () => {
      store.appendSample('2026-11-28', mockSample)
      store.appendSample('2026-11-30', mockSample)
      store.appendSample('2026-11-29', mockSample)

      const days = store.listDays()
      expect(days).toEqual(['2026-11-30', '2026-11-29', '2026-11-28'])
    })

    test('同一天同一时刻的采样唯一', () => {
      store.appendSample('2026-11-30', mockSample)

      // 尝试插入相同 day + t
      expect(() => {
        store.appendSample('2026-11-30', mockSample)
      }).toThrow()
    })
  })

  describe('项目操作', () => {
    test('创建项目', () => {
      const id = store.createProject('dayfilm 开发', '开发 Dayfilm 应用')
      expect(id).toBeGreaterThan(0)
    })

    test('项目名唯一', () => {
      store.createProject('dayfilm 开发', '描述 1')

      expect(() => {
        store.createProject('dayfilm 开发', '描述 2')
      }).toThrow()
    })

    test('列出所有项目', () => {
      const id1 = store.createProject('项目 A', '描述 A', '#ff0000')
      const id2 = store.createProject('项目 B', '描述 B', '#00ff00')

      const projects = store.listProjects()
      expect(projects).toHaveLength(2)
      
      // 按创建时间倒序，所以 id2 应该在前
      const ids = projects.map(p => p.id)
      expect(ids).toContain(id1)
      expect(ids).toContain(id2)
      
      // 验证颜色
      const projectA = projects.find(p => p.name === '项目 A')
      expect(projectA?.color).toBe('#ff0000')
    })

    test('项目名和描述不能为空', () => {
      expect(() => store.createProject('  ', '描述')).toThrow()
      expect(() => store.createProject('名称', '  ')).toThrow()
    })
  })

  describe('截图操作', () => {
    test('关联截图到采样', () => {
      const mockSample: Sample = {
        t: 1732982400000,
        exe: 'Code',
        title: 'test',
        idleMs: 0
      }

      const sampleId = store.appendSample('2026-11-30', mockSample)
      store.attachScreenshot(sampleId, 'screenshots/2026-11-30/1732982400000.jpg', 102400, 1920, 1080)

      // 验证截图已插入
      const screenshots = store.getScreenshots(sampleId)
      expect(screenshots).toHaveLength(1)
      expect(screenshots[0].path).toBe('screenshots/2026-11-30/1732982400000.jpg')
    })

    test('获取采样的所有截图', () => {
      const mockSample: Sample = {
        t: 1732982400000,
        exe: 'Code',
        title: 'test',
        idleMs: 0
      }

      const sampleId = store.appendSample('2026-11-30', mockSample)
      store.attachScreenshot(sampleId, 'screenshots/1.jpg', 100)
      store.attachScreenshot(sampleId, 'screenshots/2.jpg', 200)

      const screenshots = store.getScreenshots(sampleId)
      expect(screenshots).toHaveLength(2)
    })

    test('采样删除时级联删除截图', () => {
      const mockSample: Sample = {
        t: 1732982400000,
        exe: 'Code',
        title: 'test',
        idleMs: 0
      }

      const sampleId = store.appendSample('2026-11-30', mockSample)
      store.attachScreenshot(sampleId, 'screenshots/test.jpg', 100)

      // 删除采样
      store['db'].prepare('DELETE FROM samples WHERE id = ?').run(sampleId)

      // 验证截图已被级联删除
      const count = store['db']
        .prepare('SELECT COUNT(*) FROM screenshots')
        .pluck()
        .get() as number

      expect(count).toBe(0)
    })
    
    test('清理指定日期之前的截图', () => {
      const sample1: Sample = { t: 1, exe: 'A', title: 'a', idleMs: 0 }
      const sample2: Sample = { t: 2, exe: 'B', title: 'b', idleMs: 0 }
      const sample3: Sample = { t: 3, exe: 'C', title: 'c', idleMs: 0 }

      const id1 = store.appendSample('2026-11-28', sample1)
      const id2 = store.appendSample('2026-11-29', sample2)
      const id3 = store.appendSample('2026-11-30', sample3)

      store.attachScreenshot(id1, 'screenshots/1.jpg', 100)
      store.attachScreenshot(id2, 'screenshots/2.jpg', 100)
      store.attachScreenshot(id3, 'screenshots/3.jpg', 100)

      // 清理 2026-11-30 之前的截图
      const deleted = store.cleanupScreenshotsBefore('2026-11-30')
      expect(deleted).toBe(2)

      // 验证只剩下 2026-11-30 的截图
      const remaining = store.getScreenshots(id3)
      expect(remaining).toHaveLength(1)
    })
  })

  describe('外键约束', () => {
    test('项目删除时采样的 project_id 设为 NULL', () => {
      const projectId = store.createProject('Test', 'Test')
      const mockSample: Sample = {
        t: 1732982400000,
        exe: 'Code',
        title: 'test',
        idleMs: 0
      }

      const sampleId = store.appendSample('2026-11-30', mockSample, projectId)

      // 删除项目
      store['db'].prepare('DELETE FROM projects WHERE id = ?').run(projectId)

      // 验证采样的 project_id 变为 NULL
      const sample = store['db']
        .prepare('SELECT project_id FROM samples WHERE id = ?')
        .get(sampleId) as { project_id: number | null }

      expect(sample.project_id).toBeNull()
    })
  })

  describe('AI 统计', () => {
    test('记录并聚合 classify / summarize 的成功、失败与耗时', () => {
      store.recordAiStat('classify', true, 120)
      store.recordAiStat('classify', true, 80)
      store.recordAiStat('classify', false, null, 'timeout')
      store.recordAiStat('summarize', true, 500)
      store.recordAiStat('summarize', false, null, 'fallback:deterministic')

      const stats = store.aiStatsSince(0)
      expect(stats.classify).toEqual({ count: 3, success: 2, fail: 1, totalMs: 200, avgMs: 100 })
      expect(stats.summarize).toEqual({ count: 2, success: 1, fail: 1, totalMs: 500, avgMs: 500 })
    })

    test('since 只统计之后的时间点；没有记录时归零', () => {
      const now = Date.now()
      store.recordAiStat('classify', true, 10)
      const empty = store.aiStatsSince(now + 1)
      expect(empty.classify).toEqual({ count: 0, success: 0, fail: 0, totalMs: 0, avgMs: null })
      expect(empty.summarize).toEqual({ count: 0, success: 0, fail: 0, totalMs: 0, avgMs: null })
      expect(store.aiStatsSince(0).classify.count).toBe(1)
    })
  })
})
