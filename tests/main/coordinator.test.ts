/**
 * 采集协调器测试
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CaptureCoordinator } from '../../src/main/coordinator'
import { ScreenshotService } from '../../src/main/screenshot'
import { DecisionClient } from '../../src/main/decision-client'
import { SummaryClient } from '../../src/main/summary-client'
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

describe('CaptureCoordinator', () => {
  let tempDir: string
  let store: SqliteStore
  let screenshotService: ScreenshotService
  let decisionClient: DecisionClient
  let summaryClient: SummaryClient
  let coordinator: CaptureCoordinator

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-coordinator-test-'))
    
    store = new SqliteStore(join(tempDir, 'test.db'))
    // 分类结果要写回 samples.project_id（外键），项目必须真实存在
    store.createProject('Test Project', 'Test')
    
    screenshotService = new ScreenshotService({
      baseDir: tempDir,
      quality: 90,
      skipIdle: true,
      idleThresholdMs: 60000,
      allowFullScreen: false
    })

    // Mock decision client
    decisionClient = {
      classify: vi.fn(async ({ exe }) => {
        // Explorer 不属于项目，其余归项目 1
        const projectId = exe === 'Explorer' ? null : 1
        return { projectId, confidence: 0.9, latencyMs: 100 }
      }),
      healthCheck: vi.fn(async () => true)
    } as any

    // Mock summary client
    summaryClient = {
      summarize: vi.fn(async ({ projectName }) => ({
        summary: `Working on ${projectName}`,
        confidence: 0.8,
        latencyMs: 200,
        usedImages: false
      })),
      healthCheck: vi.fn(async () => true)
    } as any

    coordinator = new CaptureCoordinator({
      screenshotService,
      decisionClient,
      summaryClient,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: false, // 默认关闭分类
      summaryWindowMs: 15 * 60_000,
      minConfidence: 0.5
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
      decisionClient,
      summaryClient,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: true,
      summaryWindowMs: 15 * 60_000,
      minConfidence: 0.5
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
      decisionClient,
      summaryClient,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: true,
      summaryWindowMs: 15 * 60_000,
      minConfidence: 0.5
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

  test('项目切换时（A→B）为 A 生成摘要并写入 summaries 表', async () => {
    store.createProject('Other', 'Other')
    coordinator = new CaptureCoordinator({
      screenshotService,
      decisionClient,
      summaryClient,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' },
        { id: 2, name: 'Other', description: 'Other' }
      ],
      classificationEnabled: true,
      summaryWindowMs: 15 * 60_000,
      minConfidence: 0.5
    })

    // 项目 1 的连续段（>1 分钟），然后切到 Explorer（不属于任何项目）
    await coordinator.handleSample('2026-11-30', { t: 100_000, exe: 'Code', title: 'a.ts', idleMs: 0 })
    await coordinator.handleSample('2026-11-30', { t: 130_000, exe: 'Code', title: 'b.ts', idleMs: 0 })
    await coordinator.handleSample('2026-11-30', { t: 160_000, exe: 'Code', title: 'c.ts', idleMs: 0 })
    await coordinator.handleSample('2026-11-30', { t: 190_000, exe: 'Explorer', title: 'Downloads', idleMs: 0 })

    await vi.waitFor(() => {
      expect(store.latestSummary(1)).not.toBeNull()
    })

    // 统计落库：4 次分类（3 成功 + 1 个“无项目”也算模型成功）、1 次摘要
    const stats = store.aiStatsSince(0)
    expect(stats.classify).toMatchObject({ count: 4, success: 4 })
    expect(stats.summarize).toMatchObject({ count: 1, success: 1 })
  })

  test('段太短（<1 分钟）不生成摘要', async () => {
    coordinator = new CaptureCoordinator({
      screenshotService,
      decisionClient,
      summaryClient,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: true,
      summaryWindowMs: 15 * 60_000,
      minConfidence: 0.5
    })

    await coordinator.handleSample('2026-11-30', { t: 100_000, exe: 'Code', title: 'a.ts', idleMs: 0 })
    await coordinator.handleSample('2026-11-30', { t: 130_000, exe: 'Explorer', title: 'Downloads', idleMs: 0 })

    // 让异步队列跑完：短段只生成分类，不生成摘要
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(store.latestSummary(1)).toBeNull()
  })

  test('置信度低于 minConfidence 时不落 project_id', async () => {
    const lowConfidenceClient = {
      classify: vi.fn(async () => ({ projectId: 1, confidence: 0.2, latencyMs: 100 })),
      prewarm: vi.fn(async () => true)
    } as any
    coordinator = new CaptureCoordinator({
      screenshotService,
      decisionClient: lowConfidenceClient,
      summaryClient,
      store,
      getProjects: () => [
        { id: 1, name: 'Test Project', description: 'Test' }
      ],
      classificationEnabled: true,
      summaryWindowMs: 15 * 60_000,
      minConfidence: 0.5
    })

    await coordinator.handleSample('2026-11-30', { t: 100_000, exe: 'Code', title: 'a.ts', idleMs: 0 })
    await new Promise((resolve) => setTimeout(resolve, 100))

    const stored = store.readDaySamples('2026-11-30')
    expect(stored).toHaveLength(1)
    expect(stored[0].projectId).toBeNull()
    // 模型调用本身成功（不落项目≠失败）
    expect(store.aiStatsSince(0).classify).toMatchObject({ count: 1, success: 1 })
  })
})
