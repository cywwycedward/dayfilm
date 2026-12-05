/**
 * JSONL → SQLite 迁移
 * 
 * 职责：
 * 1. 检测迁移条件：dayfilm.db 不存在 且 days/*.jsonl 存在
 * 2. 迁移前备份 JSONL 文件
 * 3. 逐日读取 JSONL，批量写入 SQLite
 * 4. 失败时保留原 JSONL，可回退
 * 5. 迁移幂等（已迁移不重复）
 */

import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { Sample } from '../../shared/types'
import { SqliteStore } from './sqlite'

export interface MigrationResult {
  success: boolean
  migratedDays: number
  migratedSamples: number
  skippedLines: number
  errors: Array<{ day: string; line: number; message: string }>
  durationMs: number
  backupPath?: string
}

const DAY_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.jsonl$/

function isSample(value: unknown): value is Sample {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.t === 'number' &&
    Number.isFinite(record.t) &&
    typeof record.exe === 'string' &&
    typeof record.title === 'string' &&
    typeof record.idleMs === 'number' &&
    Number.isFinite(record.idleMs)
  )
}

/**
 * 检测是否需要迁移
 * @param userDataDir - %APPDATA%\dayfilm 路径
 */
export function needsMigration(userDataDir: string): boolean {
  const dbPath = join(userDataDir, 'dayfilm.db')
  const daysDir = join(userDataDir, 'days')
  
  // 已有 SQLite 数据库 → 不需要迁移
  if (existsSync(dbPath)) return false
  
  // 没有 days 目录 → 不需要迁移
  if (!existsSync(daysDir)) return false
  
  // 检查是否有 JSONL 文件
  try {
    const files = readdirSync(daysDir)
    return files.some(name => DAY_FILE_PATTERN.test(name))
  } catch {
    return false
  }
}

/**
 * 执行迁移
 * @param userDataDir - %APPDATA%\dayfilm 路径
 */
export function migrate(userDataDir: string): MigrationResult {
  const startTime = Date.now()
  const result: MigrationResult = {
    success: false,
    migratedDays: 0,
    migratedSamples: 0,
    skippedLines: 0,
    errors: [],
    durationMs: 0
  }
  
  const daysDir = join(userDataDir, 'days')
  const dbPath = join(userDataDir, 'dayfilm.db')
  
  try {
    // 1. 获取所有 JSONL 文件
    const files = readdirSync(daysDir)
      .map(name => {
        const match = DAY_FILE_PATTERN.exec(name)
        return match ? { name, day: match[1] } : null
      })
      .filter((f): f is { name: string; day: string } => f !== null)
      .sort((a, b) => a.day.localeCompare(b.day)) // 按日期升序
    
    if (files.length === 0) {
      result.success = true
      result.durationMs = Date.now() - startTime
      return result
    }
    
    // 2. 创建 SQLite 数据库
    const store = new SqliteStore(dbPath)
    
    try {
      // 3. 逐日迁移
      for (const { name, day } of files) {
        try {
          const filePath = join(daysDir, name)
          const text = readFileSync(filePath, 'utf8')
          const lines = text.split('\n')
          
          let lineNum = 0
          const samples: Sample[] = []
          
          for (const line of lines) {
            lineNum++
            const trimmed = line.trim()
            if (trimmed.length === 0) continue
            
            try {
              const value = JSON.parse(trimmed)
              if (isSample(value)) {
                samples.push(value)
              } else {
                result.skippedLines++
                result.errors.push({
                  day,
                  line: lineNum,
                  message: 'Invalid sample schema'
                })
              }
            } catch (parseError) {
              result.skippedLines++
              result.errors.push({
                day,
                line: lineNum,
                message: parseError instanceof Error ? parseError.message : 'JSON parse error'
              })
            }
          }
          
          // 批量插入该天的采样（使用事务）
          if (samples.length > 0) {
            const insertMany = store['db'].transaction((daySamples: Sample[]) => {
              for (const sample of daySamples) {
                try {
                  store.appendSample(day, sample)
                } catch (err) {
                  // 跳过重复的 (day, t)
                  if (err instanceof Error && err.message.includes('UNIQUE constraint')) {
                    result.skippedLines++
                  } else {
                    throw err
                  }
                }
              }
            })
            
            insertMany(samples)
            result.migratedSamples += samples.length
          }
          
          result.migratedDays++
        } catch (dayError) {
          result.errors.push({
            day,
            line: 0,
            message: dayError instanceof Error ? dayError.message : 'Failed to migrate day'
          })
        }
      }
      
      // 4. 迁移成功 → 备份 JSONL
      const backupDir = join(userDataDir, 'days.backup')
      if (!existsSync(backupDir)) {
        renameSync(daysDir, backupDir)
        result.backupPath = backupDir
      } else {
        // 备份目录已存在，使用时间戳
        const timestampedBackup = join(userDataDir, `days.backup.${Date.now()}`)
        renameSync(daysDir, timestampedBackup)
        result.backupPath = timestampedBackup
      }
      
      result.success = true
    } finally {
      store.close()
    }
  } catch (error) {
    result.errors.push({
      day: '',
      line: 0,
      message: error instanceof Error ? error.message : 'Migration failed'
    })
  }
  
  result.durationMs = Date.now() - startTime
  return result
}

/**
 * 迁移报告格式化（供日志输出）
 */
export function formatMigrationResult(result: MigrationResult): string {
  const lines = [
    '=== JSONL → SQLite 迁移报告 ===',
    `状态: ${result.success ? '✅ 成功' : '❌ 失败'}`,
    `迁移天数: ${result.migratedDays}`,
    `迁移采样数: ${result.migratedSamples}`,
    `跳过行数: ${result.skippedLines}`,
    `耗时: ${result.durationMs}ms`
  ]
  
  if (result.backupPath) {
    lines.push(`备份位置: ${result.backupPath}`)
  }
  
  if (result.errors.length > 0) {
    lines.push(`错误数: ${result.errors.length}`)
    // 只显示前 10 个错误
    const displayErrors = result.errors.slice(0, 10)
    for (const err of displayErrors) {
      if (err.day) {
        lines.push(`  - ${err.day}:${err.line} ${err.message}`)
      } else {
        lines.push(`  - ${err.message}`)
      }
    }
    if (result.errors.length > 10) {
      lines.push(`  ... 还有 ${result.errors.length - 10} 个错误`)
    }
  }
  
  return lines.join('\n')
}
