/**
 * DecisionClient 测试：请求/响应契约与真实 Ollama systemone 实测一致
 * （criteria 键 → answers.project.choice；错误降级 reasoning）。
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DecisionClient, probeDecision } from '../../src/main/decision-client'

let tempDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-decision-test-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(tempDir, { recursive: true, force: true })
})

function fetchMock(handler: (url: string, body: Record<string, unknown>) => unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
      const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
      const body = options?.body ? (JSON.parse(options.body as string) as Record<string, unknown>) : {}
      const result = handler(urlStr, body)
      if (result instanceof Error) throw result
      return {
        ok: true,
        status: 200,
        json: async () => result
      } as Response
    })
  )
}

describe('DecisionClient.classify', () => {
  test('按 criteria 键解析 choice 并映射回项目 ID', async () => {
    const captured: { body: Record<string, unknown> } = { body: {} }
    fetchMock((url, body) => {
      expect(url).toBe('http://127.0.0.1:11434/v1/systemone')
      captured.body = body
      return { answers: { project: { type: 'choice', choice: '7', confidence: 0.96 } } }
    })
    const client = new DecisionClient({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'd1-omni:600m',
      timeout: 30_000,
      screenshotBaseDir: tempDir
    })
    const result = await client.classify({
      exe: 'Code',
      title: 'app.ts',
      projects: [
        { id: 7, name: '写代码', description: '编辑器、终端' },
        { id: 3, name: '购物', description: '电商' }
      ]
    })
    expect(result.projectId).toBe(7)
    expect(result.confidence).toBe(0.96)
    // 请求契约：questions 形式 + criteria 键为项目 ID + keep_alive 常驻
    const questions = captured.body.questions as { project: { type: string; criteria: Record<string, string> } }
    expect(questions.project.type).toBe('choice')
    expect(questions.project.criteria).toEqual({ '7': '写代码 - 编辑器、终端', '3': '购物 - 电商' })
    expect(captured.body.keep_alive).toBe(-1)
    expect(captured.body.model).toBe('d1-omni:600m')
  })

  test('带截图时 images 传 raw base64；截图缺失时纯文本', async () => {
    writeFileSync(join(tempDir, 'shot.jpg'), Buffer.from([1, 2, 3]))
    const captured: { images?: unknown } = {}
    fetchMock((_url, body) => {
      captured.images = body.images
      return { answers: { project: { choice: '1', confidence: 0.9 } } }
    })
    const client = new DecisionClient({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'd1-omni:600m',
      timeout: 30_000,
      screenshotBaseDir: tempDir
    })
    const withImage = await client.classify({
      exe: 'Code',
      title: 't',
      projects: [{ id: 1, name: 'A', description: 'a' }],
      screenshotPath: 'shot.jpg'
    })
    expect(withImage.usedImage).toBe(true)
    expect(captured.images).toEqual([Buffer.from([1, 2, 3]).toString('base64')])

    const withoutImage = await client.classify({
      exe: 'Code',
      title: 't',
      projects: [{ id: 1, name: 'A', description: 'a' }],
      screenshotPath: 'missing.jpg'
    })
    expect(withoutImage.usedImage).toBe(false)
    expect(captured.images).toBeUndefined()
  })

  test('网络失败降级为 fallback reasoning，projectId 为 null', async () => {
    fetchMock(() => {
      throw new Error('ECONNREFUSED')
    })
    const client = new DecisionClient({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'd1-omni:600m',
      timeout: 5_000,
      screenshotBaseDir: tempDir
    })
    const result = await client.classify({
      exe: 'Code',
      title: 't',
      projects: [{ id: 1, name: 'A', description: 'a' }]
    })
    expect(result.projectId).toBeNull()
    expect(result.reasoning).toMatch(/^fallback: /)
  })

  test('非 loopback 基址构造即拒绝', () => {
    expect(
      () =>
        new DecisionClient({
          baseUrl: 'https://api.openai.com',
          model: 'x',
          timeout: 5_000,
          screenshotBaseDir: tempDir
        })
    ).toThrow(/loopback/)
  })
})

describe('probeDecision', () => {
  test('检查 answers 存在即算连接正常', async () => {
    fetchMock(() => ({ answers: { ping: { choice: 'A', confidence: 1 } } }))
    const result = await probeDecision({ baseUrl: 'http://127.0.0.1:11434', model: 'd1-omni:600m', timeoutMs: 10_000 })
    expect(result.ok).toBe(true)
    expect(result.detail).toContain('answers')
  })

  test('非 loopback 直接拒绝', async () => {
    const result = await probeDecision({ baseUrl: 'https://evil.example.com', model: 'x', timeoutMs: 10_000 })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('本机')
  })
})
