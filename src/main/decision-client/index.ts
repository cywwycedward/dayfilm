/**
 * Decision Client：Ollama System One 决策接口（POST /v1/systemone）
 *
 * 用于项目分类，使用决策模型（如 d1-omni:600m）。不支持 chat，
 * 请求/响应契约来自真实 API 实测（Ollama 0.40 + d1-omni:600m）：
 *
 * 请求：{ model, state, images?, keep_alive, questions: { id: { type: 'choice',
 *        instructions, criteria: { '<key>': '<描述>' } } } }
 * 响应：{ answers: { id: { type, choice, probabilities, confidence } }, usage }
 *
 * 实测：文本 0.4s（热）/ 28s（冷），带图同样可用；keep_alive: -1 常驻 GPU。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface DecisionClientConfig {
  baseUrl: string // 例如 http://127.0.0.1:11434（带 /v1 后缀也会归一）
  model: string // d1-omni:600m
  timeout: number // 毫秒
  screenshotBaseDir: string // %APPDATA%/dayfilm，读截图用
}

export interface Project {
  id: number
  name: string
  description: string
}

export interface DecisionRequest {
  title: string
  exe: string
  projects: Project[]
  /** 截图相对路径；不存在或读不到就纯文本决策 */
  screenshotPath?: string | null
}

export interface DecisionResult {
  projectId: number | null
  confidence: number
  reasoning?: string
  latencyMs: number
  usedImage: boolean
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

/** loopback 校验：设置白名单之后，客户端构造时再拒一次（任务书双重校验）。 */
export function isLoopbackUrl(value: string): boolean {
  try {
    return LOOPBACK_HOSTS.includes(new URL(value).hostname)
  } catch {
    return false
  }
}

/** fetch 的唯一出站 sink：URL 必须通过 loopback 白名单（同一函数内先校验再请求）。 */
async function postJson(url: string, body: unknown, timeoutMs: number): Promise<Response> {
  if (!isLoopbackUrl(url)) {
    throw new Error(`outbound request blocked: ${url}`)
  }
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
}

/** baseUrl 归一：去尾部斜杠与 /v1 后缀，再拼路径。 */
function apiUrl(baseUrl: string, path: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  return `${base.endsWith('/v1') ? base.slice(0, -3) : base}${path}`
}

/** systemone 端点；非法地址由 postJson 在 sink 处拦截。 */
function systemoneUrl(baseUrl: string): string {
  return apiUrl(baseUrl, '/v1/systemone')
}

function readImageAsBase64(baseDir: string, relativePath: string): string | null {
  try {
    return readFileSync(join(baseDir, relativePath)).toString('base64')
  } catch {
    return null
  }
}

export class DecisionClient {
  private config: DecisionClientConfig

  constructor(config: DecisionClientConfig) {
    if (config.baseUrl.length > 0 && !isLoopbackUrl(config.baseUrl)) {
      throw new Error(`DecisionClient baseUrl must be loopback, got: ${config.baseUrl}`)
    }
    this.config = config
  }

  /**
   * 分类采样到项目：criteria 键是项目 ID 字符串，模型返回 choice 后映射回 ID。
   * 失败降级为 reasoning: 'fallback: …'，由协调器决定是否走关键词规则。
   */
  async classify(req: DecisionRequest): Promise<DecisionResult> {
    const startTime = Date.now()

    if (req.projects.length === 0) {
      return { projectId: null, confidence: 0, latencyMs: Date.now() - startTime, usedImage: false }
    }

    const criteria: Record<string, string> = {}
    for (const project of req.projects) {
      criteria[String(project.id)] = `${project.name} - ${project.description}`
    }

    let imageBase64: string | null = null
    if (req.screenshotPath) {
      imageBase64 = readImageAsBase64(this.config.screenshotBaseDir, req.screenshotPath)
    }

    try {
      const body: Record<string, unknown> = {
        model: this.config.model,
        state: JSON.stringify({ exe: req.exe, title: req.title }),
        keep_alive: -1,
        questions: {
          project: {
            type: 'choice',
            instructions: '用户当前在做哪个项目？',
            criteria
          }
        }
      }
      // 截图：raw base64（不是 data URL），读不到就不带
      if (imageBase64) body.images = [imageBase64]

      const response = await postJson(systemoneUrl(this.config.baseUrl), body, this.config.timeout)

      if (!response.ok) {
        throw new Error(`System One API error: ${response.status} ${response.statusText}`)
      }

      const data = (await response.json()) as {
        answers?: Record<string, { choice?: string; confidence?: number }>
      }
      const answer = data.answers?.project
      const choice = answer?.choice
      const confidence = typeof answer?.confidence === 'number' ? answer.confidence : 0

      // choice 是 criteria 键（项目 ID 字符串）或项目名，两种都兜住
      let projectId: number | null = null
      if (choice) {
        const byId = req.projects.find((p) => String(p.id) === choice)
        const byName = req.projects.find((p) => p.name === choice)
        projectId = (byId ?? byName)?.id ?? null
      }

      return {
        projectId,
        confidence,
        latencyMs: Date.now() - startTime,
        usedImage: imageBase64 !== null
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[DecisionClient] Classification error:', message)
      return {
        projectId: null,
        confidence: 0,
        reasoning: `fallback: ${message}`,
        latencyMs: Date.now() - startTime,
        usedImage: false
      }
    }
  }

  /** 预热：一个最小 text-only systemone 请求，keep_alive -1 让模型常驻。 */
  async prewarm(): Promise<boolean> {
    try {
      const response = await postJson(
        systemoneUrl(this.config.baseUrl),
        {
          model: this.config.model,
          state: '{}',
          keep_alive: -1,
          questions: {
            ping: {
              type: 'choice',
              instructions: 'Ready?',
              criteria: { yes: 'yes', no: 'no' }
            }
          }
        },
        Math.min(this.config.timeout, 60_000)
      )
      return response.ok
    } catch (error) {
      console.warn('[DecisionClient] Prewarm failed:', error instanceof Error ? error.message : error)
      return false
    }
  }
}

/**
 * 设置页“测试分类”：用提交的配置（不落盘）发最小 systemone 请求并检查 answers。
 * 非 loopback 在构造时拒绝，返回可读原因。
 */
export async function probeDecision(config: {
  baseUrl: string
  model: string
  timeoutMs: number
}): Promise<{ ok: boolean; detail: string }> {
  // 双重校验第一层：与客户端构造同一口径
  if (config.baseUrl.length > 0 && !isLoopbackUrl(config.baseUrl)) {
    return { ok: false, detail: `地址必须指向本机（localhost/127.0.0.1/[::1]）：${config.baseUrl}` }
  }
  const timeout = Math.min(120_000, Math.max(5_000, config.timeoutMs))
  try {
    const start = Date.now()
    const response = await postJson(
      systemoneUrl(config.baseUrl),
      {
        model: config.model,
        state: '{}',
        keep_alive: '0s',
        questions: {
          ping: { type: 'choice', instructions: 'Connection test, answer A.', criteria: { A: 'A', B: 'B' } }
        }
      },
      timeout
    )
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return { ok: false, detail: `接口返回 ${response.status}${text ? `：${text.slice(0, 200)}` : ''}` }
    }
    const data = (await response.json()) as { answers?: Record<string, unknown> }
    const keys = Object.keys(data.answers ?? {})
    const latency = Date.now() - start
    if (keys.length === 0) return { ok: false, detail: `接口返回 200 但没有 answers（${latency} ms）` }
    return { ok: true, detail: `决策接口正常（${latency} ms，answers: ${keys.join('、')}）` }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, detail: `无法连接 ${config.baseUrl}：${message}` }
  }
}
