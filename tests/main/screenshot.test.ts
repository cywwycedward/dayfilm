/**
 * 截图服务测试
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ScreenshotService } from '../../src/main/screenshot'

// Mock screenshot-desktop
vi.mock('screenshot-desktop', () => ({
  default: vi.fn(async () => {
    // 返回一个 1x1 的 PNG 图像 buffer（最小有效 PNG）
    return Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
      0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
      0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
      0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
      0x42, 0x60, 0x82
    ])
  })
}))

describe('ScreenshotService', () => {
  let tempDir: string
  let service: ScreenshotService

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-screenshot-test-'))
    service = new ScreenshotService({
      baseDir: tempDir,
      quality: 90,
      skipIdle: true,
      idleThresholdMs: 60000
    })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  test('成功截图并保存为 JPEG', async () => {
    const result = await service.capture('2026-11-30', 1732982400000, 1200)

    expect(result).not.toBeNull()
    expect(result!.path).toBe('screenshots/2026-11-30/1732982400000.jpg')
    expect(result!.sizeBytes).toBeGreaterThan(0)
    expect(result!.width).toBeGreaterThan(0)
    expect(result!.height).toBeGreaterThan(0)

    // 验证文件已创建
    const fullPath = join(tempDir, result!.path)
    expect(existsSync(fullPath)).toBe(true)

    // 验证是有效的 JPEG 文件
    const buffer = readFileSync(fullPath)
    expect(buffer[0]).toBe(0xff)
    expect(buffer[1]).toBe(0xd8) // JPEG magic bytes
  })

  test('自动创建日期子目录', async () => {
    const result = await service.capture('2026-12-01', 1733011200000, 0)

    expect(result).not.toBeNull()
    
    const dayDir = join(tempDir, 'screenshots', '2026-12-01')
    expect(existsSync(dayDir)).toBe(true)
  })

  test('跳过空闲超过阈值的截图', async () => {
    // 空闲 60 秒，应该跳过
    const result = await service.capture('2026-11-30', 1732982400000, 60000)

    expect(result).toBeNull()
  })

  test('不跳过空闲未超过阈值的截图', async () => {
    // 空闲 59 秒，不应跳过
    const result = await service.capture('2026-11-30', 1732982400000, 59000)

    expect(result).not.toBeNull()
  })

  test('配置 skipIdle=false 时不跳过空闲截图', async () => {
    service.updateConfig({ skipIdle: false })

    const result = await service.capture('2026-11-30', 1732982400000, 120000)

    expect(result).not.toBeNull()
  })

  test('自定义空闲阈值', async () => {
    service.updateConfig({ idleThresholdMs: 30000 })

    // 空闲 40 秒，超过新阈值，应跳过
    const result1 = await service.capture('2026-11-30', 1732982400000, 40000)
    expect(result1).toBeNull()

    // 空闲 20 秒，未超过新阈值，不应跳过
    const result2 = await service.capture('2026-11-30', 1732982401000, 20000)
    expect(result2).not.toBeNull()
  })

  test('同一天多次截图', async () => {
    const result1 = await service.capture('2026-11-30', 1732982400000, 0)
    const result2 = await service.capture('2026-11-30', 1732982405000, 0)

    expect(result1).not.toBeNull()
    expect(result2).not.toBeNull()
    expect(result1!.path).not.toBe(result2!.path)

    // 两个文件都应该存在
    expect(existsSync(join(tempDir, result1!.path))).toBe(true)
    expect(existsSync(join(tempDir, result2!.path))).toBe(true)
  })

  test('截图失败时返回 null', async () => {
    // 模拟截图库抛出错误
    const screenshot = await import('screenshot-desktop')
    vi.mocked(screenshot.default).mockRejectedValueOnce(new Error('Screenshot failed'))

    const result = await service.capture('2026-11-30', 1732982400000, 0)

    expect(result).toBeNull()
  })

  test('不同质量设置', async () => {
    service.updateConfig({ quality: 50 })
    const result1 = await service.capture('2026-11-30', 1732982400000, 0)

    service.updateConfig({ quality: 95 })
    const result2 = await service.capture('2026-11-30', 1732982405000, 0)

    expect(result1).not.toBeNull()
    expect(result2).not.toBeNull()

    // 低质量文件应该更小（但这取决于图像内容，mock 数据可能不明显）
    // 至少验证两者都生成了
    expect(result1!.sizeBytes).toBeGreaterThan(0)
    expect(result2!.sizeBytes).toBeGreaterThan(0)
  })
})
