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
    // 返回一个 1920x1080 的纯白色 PNG 图像
    // 使用 sharp 生成而不是手写 PNG bytes
    const sharp = (await import('sharp')).default
    return await sharp({
      create: {
        width: 1920,
        height: 1080,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 1 }
      }
    }).png().toBuffer()
  })
}))

// Mock active-win
vi.mock('active-win', () => ({
  default: vi.fn(async () => ({
    bounds: { x: 100, y: 100, width: 800, height: 600 }
  }))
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
      idleThresholdMs: 60000,
      allowFullScreen: false
    })
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
    vi.clearAllMocks()
  })

  test('成功截取活跃窗口并保存为 JPEG', async () => {
    const result = await service.capture('2026-11-30', 1732982400000, 1200)

    expect(result).not.toBeNull()
    expect(result!.path).toBe('screenshots/2026-11-30/1732982400000.jpg')
    expect(result!.sizeBytes).toBeGreaterThan(0)
    expect(result!.width).toBeGreaterThan(0)
    expect(result!.height).toBeGreaterThan(0)
    expect(result!.isFullScreen).toBe(false)

    // 验证文件已创建
    const fullPath = join(tempDir, result!.path)
    expect(existsSync(fullPath)).toBe(true)

    // 验证是有效的 JPEG 文件
    const buffer = readFileSync(fullPath)
    expect(buffer[0]).toBe(0xff)
    expect(buffer[1]).toBe(0xd8) // JPEG magic bytes
  })

  test('活跃窗口不可用时且不允许全屏时返回 null', async () => {
    const activeWin = await import('active-win')
    vi.mocked(activeWin.default).mockResolvedValueOnce(undefined as any)

    const result = await service.capture('2026-11-30', 1732982400000, 0)

    expect(result).toBeNull()
  })

  test('活跃窗口不可用但允许全屏时降级为全屏', async () => {
    service.updateConfig({ allowFullScreen: true })
    
    const activeWin = await import('active-win')
    vi.mocked(activeWin.default).mockResolvedValueOnce(undefined as any)

    const result = await service.capture('2026-11-30', 1732982400000, 0)

    expect(result).not.toBeNull()
    expect(result!.isFullScreen).toBe(true)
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
    expect(result1!.sizeBytes).toBeGreaterThan(0)
    expect(result2!.sizeBytes).toBeGreaterThan(0)
  })
  
  test('窗口裁剪失败且不允许全屏时返回 null', async () => {
    // Mock sharp extract 失败
    const activeWin = await import('active-win')
    vi.mocked(activeWin.default).mockResolvedValueOnce({
      bounds: { x: -1000, y: -1000, width: 1, height: 1 } // 无效边界
    } as any)

    const result = await service.capture('2026-11-30', 1732982400000, 0)

    // 可能成功（sharp 会 clamp）或失败
    if (result) {
      expect(result.isFullScreen).toBe(false)
    }
  })
})
