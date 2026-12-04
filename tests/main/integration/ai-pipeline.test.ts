import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { SqliteStore } from '../../../src/main/store/sqlite'
import { createCoordinator } from '../../../src/main/coordinator/factory'
import type { Sample } from '../../../src/shared/types'

// 与 tests/main/coordinator.test.ts 相同的 mock 口径：原生模块与 OpenAI 全用假实现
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

vi.mock('active-win', () => ({
  default: vi.fn(async () => ({ bounds: { x: 100, y: 100, width: 800, height: 600 } }))
}))

vi.mock('openai', () => {
  const MockOpenAI = vi.fn(function(this: any) {
    this.models = { list: vi.fn().mockResolvedValue({ data: [] }) }
    this.chat = {
      completions: {
        create: vi.fn(async ({ messages }: { messages: unknown }) => {
          const text = JSON.stringify(messages)
          const content = /进程：Explorer/.test(text) ? '0' : '1'
          return { choices: [{ message: { content } }] }
        })
      }
    }
    return this
  })
  return { default: MockOpenAI }
})

describe('AI Pipeline Integration', () => {
  let tempDir: string
  let store: SqliteStore

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dayfilm-ai-test-'))
    store = new SqliteStore(join(tempDir, 'test.db'))
  })

  afterEach(async () => {
    store.close()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('stores samples with projectId', async () => {
    const projectId = await store.createProject('Test Project', 'A test project')
    expect(projectId).toBeGreaterThan(0)

    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'Working on dayfilm AI features',
      idleMs: 0
    }

    const day = '2024-01-15'
    const sampleId = store.appendSample(day, sample, projectId, 0.95)
    expect(sampleId).toBeGreaterThan(0)

    const samples = store.readDaySamples(day)
    expect(samples).toHaveLength(1)
    expect(samples[0].exe).toBe('Code')
    expect(samples[0].title).toBe('Working on dayfilm AI features')
    expect(samples[0].projectId).toBe(projectId)
  })

  it('handles multiple samples for the same day', async () => {
    const day = '2024-01-15'
    const projectId = await store.createProject('Coding', 'Software development')

    const samples: Sample[] = [
      { t: Date.now(), exe: 'Code', title: 'Feature A', idleMs: 0 },
      { t: Date.now() + 10000, exe: 'Code', title: 'Feature B', idleMs: 0 },
      { t: Date.now() + 20000, exe: 'Chrome', title: 'Research', idleMs: 0 }
    ]

    for (const sample of samples) {
      store.appendSample(day, sample, projectId)
    }

    const stored = store.readDaySamples(day)
    expect(stored).toHaveLength(3)
    expect(stored.map((s: Sample) => s.exe)).toEqual(['Code', 'Code', 'Chrome'])
  })

  it('stores samples without projectId', async () => {
    const sample: Sample = {
      t: Date.now(),
      exe: 'Terminal',
      title: 'bash',
      idleMs: 0
    }

    const day = '2024-01-15'
    const id = store.appendSample(day, sample, null)
    expect(id).toBeGreaterThan(0)

    const samples = store.readDaySamples(day)
    expect(samples).toHaveLength(1)
    expect(samples[0].projectId).toBeNull()
  })

  it('retrieves projects from store', async () => {
    await store.createProject('Project A', 'First project')
    await store.createProject('Project B', 'Second project')

    const projects = await store.listProjects()
    expect(projects).toHaveLength(2)
    expect(projects[0].name).toBe('Project A')
    expect(projects[1].name).toBe('Project B')
  })

  it('handles project deletion', async () => {
    const id = await store.createProject('Temp', 'Temporary')
    await store.deleteProject(id)

    const projects = await store.listProjects()
    expect(projects).toHaveLength(0)
  })

  it('完整链路：采样→截图→分类→切换→摘要→LiveState 口径的读取', async () => {
    // 与 main/index.ts 同一工厂接线的真实组件链（只有原生模块与 Ollama 是 mock）
    const coordinator = createCoordinator({
      userData: tempDir,
      localAi: { enabled: true, baseUrl: 'http://127.0.0.1:11434/v1', classifyModel: 'mock', summaryModel: 'mock', timeoutMs: 30_000, summaryWindowMin: 15, keepAliveSec: 0 },
      store
    })
    expect(coordinator).not.toBeNull()
    if (!coordinator) return

    const day = '2024-01-15'
    await store.createProject('Coding', 'Software development')

    const samples: Sample[] = [
      { t: 100_000, exe: 'Code', title: 'Feature A', idleMs: 0 },
      { t: 130_000, exe: 'Code', title: 'Feature B', idleMs: 0 },
      { t: 160_000, exe: 'Code', title: 'Feature C', idleMs: 0 },
      { t: 190_000, exe: 'Explorer', title: 'Downloads', idleMs: 0 }
    ]
    for (const sample of samples) {
      await coordinator.handleSample(day, sample)
    }

    // 分类回写 project_id + 截图关联 + 切换后摘要落库（LiveState 的口径）
    await vi.waitFor(() => {
      const stored = store.readDaySamples(day)
      expect(stored).toHaveLength(4)
      expect(stored[0].projectId).toBe(1)
      expect(store.getScreenshots(stored[0].id)).not.toHaveLength(0)
      expect(store.latestSummary(1)).not.toBeNull()
    })
    coordinator.stop()
  })
})
