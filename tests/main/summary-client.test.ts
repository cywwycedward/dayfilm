/**
 * SummaryClient 测试：/v1 优先、空 content 回退原生 /api/chat、确定性降级。
 * 契约与真实 Ollama 实测一致（qwen3-vl:2b 是 thinking 模型，小 max_tokens 下
 * /v1 的 content 为空、回答在 reasoning 里；原生接口 think:false 时 content 直接可读）。
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { SummaryClient, probeSummary } from '../../src/main/summary-client'

let tempDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'dayfilm-summary-test-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(tempDir, { recursive: true, force: true })
})

interface CapturedCall {
  url: string
  body: Record<string, unknown>
}

function stubFetch(responses: Array<(call: CapturedCall) => { status?: number; json: unknown } | Error>): CapturedCall[] {
  const calls: CapturedCall[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
      const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url
      const body = options?.body ? (JSON.parse(options.body as string) as Record<string, unknown>) : {}
      const call = { url: urlStr, body }
      calls.push(call)
      const response = responses[Math.min(calls.length - 1, responses.length - 1)](call)
      if (response instanceof Error) throw response
      return {
        ok: (response.status ?? 200) < 400,
        status: response.status ?? 200,
        json: async () => response.json
      } as Response
    })
  )
  return calls
}

const REQUEST = {
  projectId: 1,
  projectName: '写代码',
  projectDescription: '编辑器、终端',
  screenshotPaths: [],
  titles: ['app.ts', 'main.ts', 'style.css']
}

/** 生成真实图片文件：640×360 的彩色 PNG（发送前会被缩到 ≤512px）。 */
async function writeRealImage(path: string, hue: number): Promise<void> {
  const buffer = await sharp({
    create: { width: 640, height: 360, channels: 3, background: { r: 40 + hue, g: 80, b: 120 } }
  })
    .png()
    .toBuffer()
  writeFileSync(path, buffer)
}

/** 从请求体里取出第 index 张 image_url 的 base64 并解码尺寸。 */
async function sentImageMeta(body: Record<string, unknown>, index: number): Promise<{ width: number; height: number; format: string }> {
  const message = (body.messages as Array<{ content: Array<{ type: string; image_url?: { url: string } }> }>)[0]
  const url = message.content.filter((part) => part.type === 'image_url')[index].image_url!.url
  const base64 = url.replace(/^data:image\/jpeg;base64,/, '')
  const meta = await sharp(Buffer.from(base64, 'base64')).metadata()
  return { width: meta.width ?? 0, height: meta.height ?? 0, format: meta.format ?? '' }
}

describe('SummaryClient.summarize', () => {
  test('/v1 返回 content 直接使用，keep_alive -1 常驻', async () => {
    const calls = stubFetch([
      () => ({ json: { choices: [{ message: { content: '在编辑器里写 TypeScript 代码' } }] } })
    ])
    const client = new SummaryClient({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3-vl:2b',
      timeout: 30_000,
      screenshotBaseDir: tempDir
    })
    const result = await client.summarize(REQUEST)
    expect(result.summary).toBe('在编辑器里写 TypeScript 代码')
    expect(result.confidence).toBe(0.8)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://127.0.0.1:11434/v1/chat/completions')
    expect(calls[0].body.keep_alive).toBe(-1)
    expect((calls[0].body.messages as unknown[]).length).toBe(1)
  })

  test('/v1 空 content（thinking 模型）回退原生 /api/chat（think:false）', async () => {
    const calls = stubFetch([
      () => ({ json: { choices: [{ message: { content: '' } }] } }), // thinking 全在 reasoning
      () => ({ json: { message: { content: '原生接口摘要' } } })
    ])
    const client = new SummaryClient({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3-vl:2b',
      timeout: 30_000,
      screenshotBaseDir: tempDir
    })
    const result = await client.summarize(REQUEST)
    expect(result.summary).toBe('原生接口摘要')
    expect(calls).toHaveLength(2)
    expect(calls[1].url).toBe('http://127.0.0.1:11434/api/chat')
    expect(calls[1].body.think).toBe(false)
    expect(calls[1].body.stream).toBe(false)
  })

  test('带截图时动态上限（4096 context 下约 5 张）且每张缩到 ≤512px JPEG', async () => {
    for (let index = 0; index < 10; index += 1) {
      await writeRealImage(join(tempDir, `shot-${index}.png`), index * 20)
    }
    const calls = stubFetch([() => ({ json: { choices: [{ message: { content: '有图摘要' } }] } })])
    const client = new SummaryClient({
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3-vl:2b',
      timeout: 30_000,
      screenshotBaseDir: tempDir
    })
    const result = await client.summarize({
      ...REQUEST,
      screenshotPaths: Array.from({ length: 10 }, (_, i) => `shot-${i}.png`)
    })
    expect(result.summary).toBe('有图摘要')
    expect(result.usedImages).toBe(true)
    expect(calls[0].url).toBe('http://127.0.0.1:11434/v1/chat/completions')
    const content = (calls[0].body.messages as Array<{ content: Array<{ type: string }> }>)[0].content
    // 动态上限：(4096 - 1500) / 500 = 5，不是硬编码 8
    expect(content.filter((part) => part.type === 'image_url')).toHaveLength(5)
    // 真实缩放：640×360 → 512×288 的 JPEG
    const meta = await sentImageMeta(calls[0].body, 0)
    expect(meta.format).toBe('jpeg')
    expect(meta.width).toBeLessThanOrEqual(512)
    expect(meta.height).toBeLessThanOrEqual(512)
    expect(meta.width).toBe(512)
  })

  test('单张图损坏时跳过，其余照常发送', async () => {
    await writeRealImage(join(tempDir, 'good-0.png'), 10)
    await writeRealImage(join(tempDir, 'good-1.png'), 60)
    await writeRealImage(join(tempDir, 'good-2.png'), 110)
    writeFileSync(join(tempDir, 'bad.png'), Buffer.from([1, 2, 3, 4])) // 不是合法图片
    const calls = stubFetch([() => ({ json: { choices: [{ message: { content: '三张图的摘要' } }] } })])
    const client = new SummaryClient({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3-vl:2b',
      timeout: 30_000,
      screenshotBaseDir: tempDir
    })
    const result = await client.summarize({
      ...REQUEST,
      screenshotPaths: ['good-0.png', 'bad.png', 'good-1.png', 'good-2.png']
    })
    expect(result.usedImages).toBe(true)
    const content = (calls[0].body.messages as Array<{ content: Array<{ type: string }> }>)[0].content
    expect(content.filter((part) => part.type === 'image_url')).toHaveLength(3)
  })

  test('窗口内截图数不超过上限时全用（不抽样）', async () => {
    for (let index = 0; index < 3; index += 1) {
      await writeRealImage(join(tempDir, `few-${index}.png`), index * 30)
    }
    const calls = stubFetch([() => ({ json: { choices: [{ message: { content: '三张全用' } }] } })])
    const client = new SummaryClient({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3-vl:2b',
      timeout: 30_000,
      screenshotBaseDir: tempDir
    })
    await client.summarize({
      ...REQUEST,
      screenshotPaths: ['few-0.png', 'few-1.png', 'few-2.png']
    })
    const content = (calls[0].body.messages as Array<{ content: Array<{ type: string }> }>)[0].content
    expect(content.filter((part) => part.type === 'image_url')).toHaveLength(3)
  })

  test('两个接口都失败时确定性降级', async () => {
    stubFetch([() => new Error('ECONNREFUSED'), () => new Error('ECONNREFUSED')])
    const client = new SummaryClient({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3-vl:2b',
      timeout: 5_000,
      screenshotBaseDir: tempDir
    })
    const result = await client.summarize(REQUEST)
    expect(result.reasoning).toBe('fallback: deterministic')
    expect(result.summary).toContain('写代码')
  })

  test('非 loopback 基址构造即拒绝', () => {
    expect(
      () =>
        new SummaryClient({
          baseUrl: 'https://evil.example.com/v1',
          model: 'x',
          timeout: 5_000,
          screenshotBaseDir: tempDir
        })
    ).toThrow(/loopback/)
  })
})

describe('probeSummary', () => {
  test('/v1 返回文本即算正常', async () => {
    stubFetch([() => ({ json: { choices: [{ message: { content: 'OK' } }] } })])
    const result = await probeSummary({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3-vl:2b', timeoutMs: 10_000 })
    expect(result.ok).toBe(true)
    expect(result.detail).toContain('OK')
  })

  test('/v1 空 content 回退原生接口', async () => {
    stubFetch([
      () => ({ json: { choices: [{ message: { content: '' } }] } }),
      () => ({ json: { message: { content: 'OK native' } } })
    ])
    const result = await probeSummary({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3-vl:2b', timeoutMs: 10_000 })
    expect(result.ok).toBe(true)
    expect(result.detail).toContain('OK native')
  })

  test('非 loopback 直接拒绝', async () => {
    const result = await probeSummary({ baseUrl: 'https://evil.example.com', model: 'x', timeoutMs: 10_000 })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('本机')
  })
})
