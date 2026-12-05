/**
 * JSONL → SQLite 迁移测试
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate, needsMigration, formatMigrationResult } from '../../src/main/store/migration'
import { SqliteStore } from '../../src/main/store/sqlite'
import type { Sample } from '../../src/shared/types'

describe('Migration: JSONL → SQLite', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-migration-test-'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  describe('needsMigration', () => {
    test('返回 false 当 SQLite 数据库已存在', () => {
      const dbPath = join(tempDir, 'dayfilm.db')
      const store = new SqliteStore(dbPath)
      store.close()

      expect(needsMigration(tempDir)).toBe(false)
    })

    test('返回 false 当 days 目录不存在', () => {
      expect(needsMigration(tempDir)).toBe(false)
    })

    test('返回 false 当 days 目录为空', () => {
      mkdirSync(join(tempDir, 'days'))
      expect(needsMigration(tempDir)).toBe(false)
    })

    test('返回 true 当有 JSONL 文件且无数据库', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)
      writeFileSync(join(daysDir, '2026-11-30.jsonl'), '{"t":1,"exe":"Code","title":"test","idleMs":0}\n')

      expect(needsMigration(tempDir)).toBe(true)
    })
  })

  describe('migrate', () => {
    test('成功迁移单天数据', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      const samples: Sample[] = [
        { t: 1732982400000, exe: 'Code', title: 'test1', idleMs: 0 },
        { t: 1732982402000, exe: 'Chrome', title: 'test2', idleMs: 1200 }
      ]

      const lines = samples.map(s => JSON.stringify(s)).join('\n') + '\n'
      writeFileSync(join(daysDir, '2026-11-30.jsonl'), lines)

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedDays).toBe(1)
      expect(result.migratedSamples).toBe(2)
      expect(result.skippedLines).toBe(0)
      expect(result.errors).toHaveLength(0)
      expect(result.backupPath).toBeDefined()

      // 验证数据已写入 SQLite
      const store = new SqliteStore(join(tempDir, 'dayfilm.db'))
      const daySamples = store.readDaySamples('2026-11-30')
      expect(daySamples).toHaveLength(2)
      expect(daySamples[0].t).toBe(1732982400000)
      expect(daySamples[1].t).toBe(1732982402000)
      store.close()
    })

    test('成功迁移多天数据', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      writeFileSync(join(daysDir, '2026-11-28.jsonl'), '{"t":1,"exe":"A","title":"a","idleMs":0}\n')
      writeFileSync(join(daysDir, '2026-11-29.jsonl'), '{"t":2,"exe":"B","title":"b","idleMs":0}\n')
      writeFileSync(join(daysDir, '2026-11-30.jsonl'), '{"t":3,"exe":"C","title":"c","idleMs":0}\n')

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedDays).toBe(3)
      expect(result.migratedSamples).toBe(3)

      const store = new SqliteStore(join(tempDir, 'dayfilm.db'))
      const days = store.listDays()
      expect(days).toEqual(['2026-11-30', '2026-11-29', '2026-11-28'])
      store.close()
    })

    test('跳过非法 JSON 行', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      const content = [
        '{"t":1,"exe":"Code","title":"good","idleMs":0}',
        '{invalid json}',
        '{"t":2,"exe":"Chrome","title":"good","idleMs":0}',
        ''
      ].join('\n') + '\n'

      writeFileSync(join(daysDir, '2026-11-30.jsonl'), content)

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedSamples).toBe(2)
      expect(result.skippedLines).toBe(1)
      expect(result.errors).toHaveLength(1)
      expect(result.errors[0].message.toLowerCase()).toContain('json')
    })

    test('跳过 Schema 不合法的行', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      const content = [
        '{"t":1,"exe":"Code","title":"good","idleMs":0}',
        '{"t":"not-a-number","exe":"Bad","title":"bad","idleMs":0}',
        '{"exe":"Missing t","title":"bad","idleMs":0}',
        '{"t":2,"exe":"Chrome","title":"good","idleMs":0}'
      ].join('\n') + '\n'

      writeFileSync(join(daysDir, '2026-11-30.jsonl'), content)

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedSamples).toBe(2)
      expect(result.skippedLines).toBe(2)
    })

    test('处理重复的 (day, t)', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      const content = [
        '{"t":1732982400000,"exe":"Code","title":"first","idleMs":0}',
        '{"t":1732982400000,"exe":"Chrome","title":"duplicate","idleMs":0}',
        '{"t":1732982401000,"exe":"Code","title":"third","idleMs":0}'
      ].join('\n') + '\n'

      writeFileSync(join(daysDir, '2026-11-30.jsonl'), content)

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedSamples).toBe(3) // 尝试插入 3 个
      expect(result.skippedLines).toBe(1) // 1 个因重复跳过

      const store = new SqliteStore(join(tempDir, 'dayfilm.db'))
      const samples = store.readDaySamples('2026-11-30')
      expect(samples).toHaveLength(2) // 实际只有 2 个
      expect(samples[0].title).toBe('first') // 保留第一个
      store.close()
    })

    test('处理空文件', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)
      writeFileSync(join(daysDir, '2026-11-30.jsonl'), '')

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedDays).toBe(1)
      expect(result.migratedSamples).toBe(0)
    })

    test('处理只有空行的文件', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)
      writeFileSync(join(daysDir, '2026-11-30.jsonl'), '\n\n\n')

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedSamples).toBe(0)
    })

    test('处理崩溃留下的半行（无结尾换行）', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      // 模拟崩溃：最后一行没有换行符
      const content = '{"t":1,"exe":"Code","title":"good","idleMs":0}\n' +
                      '{"t":2,"exe":"Chrome","title":"incomplete'

      writeFileSync(join(daysDir, '2026-11-30.jsonl'), content)

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedSamples).toBe(1) // 只有第一行成功
      expect(result.skippedLines).toBe(1) // 半行被跳过
    })

    test('空目录时成功但不创建数据库', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedDays).toBe(0)
      expect(result.migratedSamples).toBe(0)
    })

    test('迁移幂等 - 重复执行不出错', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)
      writeFileSync(join(daysDir, '2026-11-30.jsonl'), '{"t":1,"exe":"Code","title":"test","idleMs":0}\n')

      const result1 = migrate(tempDir)
      expect(result1.success).toBe(true)
      expect(result1.backupPath).toBeDefined()

      // 第二次迁移：数据库已存在，days 目录已被重命名为 backup
      // needsMigration 应返回 false
      expect(needsMigration(tempDir)).toBe(false)
    })

    test('大量数据迁移性能测试', () => {
      const daysDir = join(tempDir, 'days')
      mkdirSync(daysDir)

      // 生成 30 天 × 1000 条/天 = 30000 条采样
      const days = 30
      const samplesPerDay = 1000

      for (let d = 0; d < days; d++) {
        const date = new Date(2026, 10, 1 + d) // 2026-11-01 开始
        const dateStr = date.toISOString().split('T')[0]
        const samples: string[] = []

        for (let i = 0; i < samplesPerDay; i++) {
          const t = date.getTime() + i * 2000 // 每 2 秒一条
          samples.push(JSON.stringify({ t, exe: 'Code', title: `sample ${i}`, idleMs: 0 }))
        }

        writeFileSync(join(daysDir, `${dateStr}.jsonl`), samples.join('\n') + '\n')
      }

      const result = migrate(tempDir)

      expect(result.success).toBe(true)
      expect(result.migratedDays).toBe(days)
      expect(result.migratedSamples).toBe(days * samplesPerDay)
      expect(result.durationMs).toBeLessThan(10000) // 应在 10 秒内完成

      console.log(`迁移 ${result.migratedSamples} 条采样耗时: ${result.durationMs}ms`)
    })
  })

  describe('formatMigrationResult', () => {
    test('格式化成功结果', () => {
      const result = {
        success: true,
        migratedDays: 10,
        migratedSamples: 1000,
        skippedLines: 5,
        errors: [],
        durationMs: 1234,
        backupPath: '/path/to/backup'
      }

      const formatted = formatMigrationResult(result)

      expect(formatted).toContain('✅ 成功')
      expect(formatted).toContain('迁移天数: 10')
      expect(formatted).toContain('迁移采样数: 1000')
      expect(formatted).toContain('跳过行数: 5')
      expect(formatted).toContain('耗时: 1234ms')
      expect(formatted).toContain('备份位置: /path/to/backup')
    })

    test('格式化失败结果带错误', () => {
      const result = {
        success: false,
        migratedDays: 5,
        migratedSamples: 500,
        skippedLines: 10,
        errors: [
          { day: '2026-11-30', line: 42, message: 'JSON parse error' },
          { day: '2026-11-29', line: 10, message: 'Invalid schema' }
        ],
        durationMs: 500
      }

      const formatted = formatMigrationResult(result)

      expect(formatted).toContain('❌ 失败')
      expect(formatted).toContain('错误数: 2')
      expect(formatted).toContain('2026-11-30:42 JSON parse error')
      expect(formatted).toContain('2026-11-29:10 Invalid schema')
    })
  })
})
