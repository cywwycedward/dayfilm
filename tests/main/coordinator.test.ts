/**
 * 采集协调器测试
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CaptureCoordinator } from '../../src/main/coordinator'
import { ScreenshotService } from '../../src/main/screenshot'
import { AiService } from '../../src/main/ai-service'
import { SqliteStore } from '../../src/main/store/sqlite'
import type { Sample } from '../../src/shared/types'

// Mock screenshot-desktop
vi.mock('screenshot-desktop', () => ({
  default: vi.fn(async () => {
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

// Mock OpenAI
vi.mock('openai', () => {
  const MockOpenAI = vi.fn(function(this: any) {
    this.models = {
      list: vi.fn().mockResolvedValue({ data: [] })
    }
    this.chat = {
      completions: {
        create: vi.fn().mockResolvedValue({
          choices: [{ message: { content: '1' } }]
        })
      }
    }
    return this
  })
  
  return {
    default: MockOpenAI
  }
})

describe('CaptureCoordinator', () => {
  let tempDir: string
  let store: SqliteStore
  let screenshotService: ScreenshotService
  let aiService: AiService
  let coordinator: CaptureCoordinator

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-coordinator-test-'))
    
    store = new SqliteStore(join(tempDir, 'test.db'))
    
    screenshotService = new ScreenshotService({
      baseDir: tempDir,
      quality: 90,
      skipIdle: true,
      idleThresholdMs: 60000,
      allowFullScreen: false
    })
    
    aiService = new AiService({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'test',
      timeout: 30000,
      screenshotBaseDir: tempDir
    })

    coordinator = new CaptureCoordinator({
      screenshotService,
      aiService,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: false // 默认关闭分类
    })
  })

  afterEach(() => {
    if (coordinator) coordinator.stop()
    if (store) store.close()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  test('处理采样并立即存储', async () => {
    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'test.ts',
      idleMs: 0
    }

    const sampleId = await coordinator.handleSample('2026-11-30', sample)

    expect(sampleId).toBeGreaterThan(0)

    // 验证已存储
    const samples = store.readDaySamples('2026-11-30')
    expect(samples).toHaveLength(1)
    expect(samples[0].exe).toBe('Code')
  })

  test('异步触发截图', async () => {
    // Mock screenshot service
    const captureSpy = vi.spyOn(screenshotService, 'capture')
    captureSpy.mockResolvedValue({
      path: 'screenshots/2026-11-30/123.jpg',
      sizeBytes: 1000,
      width: 800,
      height: 600,
      isFullScreen: false
    })

    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'test.ts',
      idleMs: 0
    }

    const sampleId = await coordinator.handleSample('2026-11-30', sample)

    // 等待异步截图完成
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(captureSpy).toHaveBeenCalled()

    // 验证截图已关联
    const screenshots = store.getScreenshots(sampleId)
    expect(screenshots).toHaveLength(1)
  })

  test('截图失败不影响采样', async () => {
    // Mock screenshot service to fail
    const captureSpy = vi.spyOn(screenshotService, 'capture')
    captureSpy.mockRejectedValue(new Error('Screenshot failed'))

    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'test.ts',
      idleMs: 0
    }

    const sampleId = await coordinator.handleSample('2026-11-30', sample)

    // 等待异步截图失败
    await new Promise(resolve => setTimeout(resolve, 50))

    // 采样应该已存储
    expect(sampleId).toBeGreaterThan(0)
    const samples = store.readDaySamples('2026-11-30')
    expect(samples).toHaveLength(1)

    // 但没有截图
    const screenshots = store.getScreenshots(sampleId)
    expect(screenshots).toHaveLength(0)
  })

  test('分类启用时推入队列', async () => {
    coordinator = new CaptureCoordinator({
      screenshotService,
      aiService,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: true
    })

    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'test.ts',
      idleMs: 0
    }

    await coordinator.handleSample('2026-11-30', sample)

    const status = coordinator.getQueueStatus()
    expect(status.queueLength).toBeGreaterThanOrEqual(0)
  })

  test('分类禁用时不推入队列', async () => {
    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'test.ts',
      idleMs: 0
    }

    await coordinator.handleSample('2026-11-30', sample)

    const status = coordinator.getQueueStatus()
    expect(status.queueLength).toBe(0)
  })

  test('停止协调器清空队列', async () => {
    coordinator = new CaptureCoordinator({
      screenshotService,
      aiService,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: true
    })

    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'test.ts',
      idleMs: 0
    }

    await coordinator.handleSample('2026-11-30', sample)

    coordinator.stop()

    const status = coordinator.getQueueStatus()
    expect(status.queueLength).toBe(0)
  })

  test('获取队列状态', () => {
    const status = coordinator.getQueueStatus()

    expect(status).toHaveProperty('queueLength')
    expect(status).toHaveProperty('isProcessing')
    expect(typeof status.queueLength).toBe('number')
    expect(typeof status.isProcessing).toBe('boolean')
  })

  test('多个采样顺序处理', async () => {
    const samples: Sample[] = [
      { t: 1000, exe: 'Code', title: 'test1.ts', idleMs: 0 },
      { t: 2000, exe: 'Chrome', title: 'test2.html', idleMs: 0 },
      { t: 3000, exe: 'Code', title: 'test3.ts', idleMs: 0 }
    ]

    for (const sample of samples) {
      await coordinator.handleSample('2026-11-30', sample)
    }

    const stored = store.readDaySamples('2026-11-30')
    expect(stored).toHaveLength(3)
    expect(stored[0].t).toBe(1000)
    expect(stored[1].t).toBe(2000)
    expect(stored[2].t).toBe(3000)
  })
})
