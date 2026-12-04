import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { SqliteStore } from '../../../src/main/store/sqlite'
import { createCoordinator } from '../../../src/main/coordinator/factory'
import type { Sample } from '../../../src/shared/types'

// 与 tests/main/coordinator.test.ts 相同的 mock 口径：原生模块与网络请求全用假实现。
// fetch mock 的请求/响应形态与真实 Ollama 实测一致：
// - systemone: answers.project.{choice, confidence}
// - chat: choices[0].message.content（thinking 模型的空 content 由客户端回退原生 /api/chat）
vi.mock('screenshot-desktop', () => ({
  default: vi.fn(async () => {
    const sharp = (await import('sharp')).default
    return await sharp({
      create: {
        width: 640,
        height: 360,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 1 }
      }
    }).png().toBuffer()
  })
}))

vi.mock('active-win', () => ({
  // 窗口 800×600 超出 640×360 的模拟屏幕：客户端会夹紧裁剪，仍是真实路径
  default: vi.fn(async () => ({ bounds: { x: 10, y: 10, width: 800, height: 600 } }))
}))

vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
    const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
    const body = options?.body ? (JSON.parse(options.body as string) as Record<string, unknown>) : {}

    // DecisionClient: /v1/systemone（真实响应形态）
    if (urlStr.includes('/v1/systemone')) {
      const state = JSON.parse(String(body.state)) as { exe: string }
      const choice = state.exe === 'Explorer' ? '2' : '1' // 项目 2 不存在时按名称/ID 兜底
      const criteria = (body.questions as { project: { criteria: Record<string, string> } }).project.criteria
      // 真实模型返回 criteria 键；Explorer 用不存在的键模拟“未命中”
      const picked = criteria[choice] ? choice : '9'
      return {
        ok: true,
        status: 200,
        json: async () => ({
          answers: { project: { type: 'choice', choice: picked, confidence: picked === '9' ? 0.1 : 0.95 } }
        })
      } as Response
    }

    // SummaryClient: /v1/chat/completions（真实响应形态，content 直接可读）
    if (urlStr.includes('/v1/chat/completions')) {
      const prompt = String(
        (body.messages as Array<{ content: Array<{ text?: string }> | string }>)[0]?.content
      )
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: `总结：${prompt.slice(0, 30)}` } }]
        })
      } as Response
    }

    // SummaryClient 原生回退：/api/chat
    if (urlStr.includes('/api/chat')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ message: { content: 'native summary' } })
      } as Response
    }

    throw new Error(`Unmocked fetch: ${urlStr}`)
  })
)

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
    // 与 main/index.ts 同一工厂接线的真实组件链（只有原生模块与两个 Ollama 接口是 mock）
    const coordinator = createCoordinator({
      userData: tempDir,
      localAi: {
        enabled: true,
        classify: {
          baseUrl: 'http://127.0.0.1:11434',
          model: 'd1-omni:600m',
          timeoutMs: 60_000,
          minConfidence: 0.5
        },
        summarize: {
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'qwen3-vl:2b',
          timeoutMs: 120_000,
          summaryWindowMin: 15
        }
      },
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

    // 分类回写 project_id + 截图关联 + 切换后摘要落库（LiveState 的口径）。
    // 截图管线（sharp 建图→裁剪→JPEG→写盘→DB 关联）与分类/摘要在同一事件循环里
    // 并发跑，62 个测试 worker 并行时 CPU 争用可能超过 vi.waitFor 默认的 1s 预算：
    // 显式给 10s，断言本身不变（仍要求截图确实关联上）。
    await vi.waitFor(
      () => {
        const stored = store.readDaySamples(day)
        expect(stored).toHaveLength(4)
        expect(stored[0].projectId).toBe(1)
        expect(store.getScreenshots(stored[0].id)).not.toHaveLength(0)
        expect(store.latestSummary(1)).not.toBeNull()
      },
      { timeout: 10_000, interval: 100 }
    )
    coordinator.stop()
  })

  it('双模型配置缺一不接线（返回 null）', () => {
    const noSummary = createCoordinator({
      userData: tempDir,
      localAi: {
        enabled: true,
        classify: {
          baseUrl: 'http://127.0.0.1:11434',
          model: 'd1-omni:600m',
          timeoutMs: 60_000,
          minConfidence: 0.5
        },
        summarize: {
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: '',
          timeoutMs: 120_000,
          summaryWindowMin: 15
        }
      },
      store
    })
    expect(noSummary).toBeNull()
  })

  it('非 loopback 基址在客户端构造时被拒（抛错，由 main 捕获停用）', () => {
    expect(() =>
      createCoordinator({
        userData: tempDir,
        localAi: {
          enabled: true,
          classify: {
            baseUrl: 'https://evil.example.com',
            model: 'd1-omni:600m',
            timeoutMs: 60_000,
            minConfidence: 0.5
          },
          summarize: {
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'qwen3-vl:2b',
            timeoutMs: 120_000,
            summaryWindowMin: 15
          }
        },
        store
      })
    ).toThrow(/loopback/)
  })
})
