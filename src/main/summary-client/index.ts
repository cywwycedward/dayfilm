/**
 * Summary Client：摘要生成，视觉模型（qwen3-vl:2b）两套接口兜底。
 *
 * 实测（Ollama 0.40 + qwen3-vl:2b，thinking 模型）：
 * - /v1/chat/completions 接受 image_url data URL，但小 max_tokens 下 content 为空
 *   （回答全在 message.reasoning 里）；大 max_tokens 下 content 正常。
 * - 原生 /api/chat 支持 images（raw base64）与 think:false，content 直接可读。
 *
 * 策略：优先 /v1/chat/completions（任务书口径，max_tokens 给足 thinking 余量）；
 * content 为空时回退原生 /api/chat（think:false）；都拿不到就确定性降级。
 * keep_alive: -1 常驻 GPU（与决策模型一起占约 2.7GB，6GB 显存内）。
 *
 * v5.2 新增：使用模型元数据（models.ts）计算图片预算，支持换模型时自动调整。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { getModelMetadata, calculateImageBudget } from '../models'

export interface SummaryClientConfig {
  baseUrl: string // 例如 http://127.0.0.1:11434/v1（无 /v1 后缀也会归一）
  model: string // qwen3-vl:2b
  timeout: number // 毫秒
  screenshotBaseDir: string // %APPDATA%/dayfilm
}

export interface SummaryRequest {
  projectId: number
  projectName: string
  projectDescription: string
  screenshotPaths: string[] // 相对路径；最多取 8 张
  titles: string[] // 对应采样标题
}

export interface SummaryResult {
  summary: string
  confidence: number
  reasoning?: string
  latencyMs: number
  usedImages: boolean
}

/**
 * 保守的 context 预算（token）：qwen3-vl:2b 默认 4096，留给文本、回答、图片元数据。
 * 单张 512px 图约 300-400 token，保守取 500，预留 1500 token 给文本 + 回答，
 * 则图片预算 = (4096 - 1500) / 500 ≈ 5.2，取 5 作为默认上限。
 * 实际窗口内截图超过这个数时，均匀采样。
 */
const CONSERVATIVE_CONTEXT_BUDGET = 4096
const TEXT_AND_RESPONSE_TOKENS = 1500
const TOKENS_PER_IMAGE_512PX = 500
const MAX_IMAGE_DIMENSION = 512
/** JPEG 质量：80–85 折中视觉 token 与清晰度（任务书口径）。 */
const JPEG_QUALITY = 82
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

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

/** baseUrl 归一：去尾部斜杠；缺 /v1 时补上（OpenAI 兼容端点需要）。 */
function openAiUrl(baseUrl: string, path: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  const withV1 = base.endsWith('/v1') ? base : `${base}/v1`
  return `${withV1}${path}`
}

/** 原生端点：去 /v1 后缀后拼 /api/chat。 */
function nativeChatUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  return `${base.endsWith('/v1') ? base.slice(0, -3) : base}/api/chat`
}

function readImageAsBase64(baseDir: string, relativePath: string): string | null {
  try {
    return readFileSync(join(baseDir, relativePath)).toString('base64')
  } catch {
    return null
  }
}

/**
 * 计算动态图片上限：基于模型元数据和图片 token 估算。
 * 旧版硬编码 4096 context，现按模型名查元数据计算。
 * 回退值：qwen3-vl:2b = 5，qwen3-vl:8b = 60。
 */
function computeMaxImages(modelName: string): number {
  const metadata = getModelMetadata(modelName)
  if (!metadata) {
    // 回退旧版硬编码值
    return Math.floor((CONSERVATIVE_CONTEXT_BUDGET - TEXT_AND_RESPONSE_TOKENS) / TOKENS_PER_IMAGE_512PX)
  }
  return calculateImageBudget(metadata, TEXT_AND_RESPONSE_TOKENS)
}

/**
 * 均匀采样：当截图数超过上限时，按 stride 均匀选取。
 */
function uniformSample<T>(items: T[], maxCount: number): T[] {
  if (items.length <= maxCount) return items
  const stride = items.length / maxCount
  const result: T[] = []
  for (let i = 0; i < maxCount; i++) {
    result.push(items[Math.floor(i * stride)])
  }
  return result
}

/**
 * 真实异步缩放：最长边 512px（fit inside，不放大）、JPEG 质量 82。
 * 只在内存中缩放，原图文件不动。解码/缩放失败返回 null（调用方跳过该张，不放弃整个摘要）。
 */
async function resizeImage(base64: string): Promise<string | null> {
  try {
    const buffer = Buffer.from(base64, 'base64')
    const resized = await sharp(buffer)
      .resize(MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: JPEG_QUALITY })
      .toBuffer()
    return resized.toString('base64')
  } catch (error) {
    console.warn('[SummaryClient] Image resize failed, skipping:', error instanceof Error ? error.message : error)
    return null
  }
}

export class SummaryClient {
  private config: SummaryClientConfig

  constructor(config: SummaryClientConfig) {
    if (config.baseUrl.length > 0 && !isLoopbackUrl(config.baseUrl)) {
      throw new Error(`SummaryClient baseUrl must be loopback, got: ${config.baseUrl}`)
    }
    this.config = config
  }

  /** 生成项目摘要；失败降级为确定性摘要（reasoning: 'fallback: …'）。 */
  async summarize(req: SummaryRequest): Promise<SummaryResult> {
    const startTime = Date.now()
    const prompt = `你是任务摘要助手。用户在项目"${req.projectName}"（${req.projectDescription}）中工作了一段时间。\n\n窗口标题：\n${req.titles.slice(0, 5).join('\n')}\n\n请用一句话（不超过 50 字）总结用户在做什么。只输出摘要，不要解释。`

    // 动态计算图片上限：基于模型元数据（qwen3-vl:2b=5, :8b=60）
    const maxImages = computeMaxImages(this.config.model)
    const selectedPaths = uniformSample(req.screenshotPaths, maxImages)

    // 逐张读取并缩放（await 完成后再拼请求体）；单张失败只跳过这一张
    const images: string[] = []
    for (const path of selectedPaths) {
      const base64 = readImageAsBase64(this.config.screenshotBaseDir, path)
      if (!base64) continue
      const resized = await resizeImage(base64)
      if (resized) images.push(resized)
    }
    if (req.screenshotPaths.length > 0) {
      console.log(
        `[SummaryClient] images: ${images.length}/${selectedPaths.length} selected of ${req.screenshotPaths.length} in window (budget ${maxImages})`
      )
    }

    // 优先 OpenAI 兼容端点（任务书口径）
    try {
      const contentParts: Array<{ type: 'text' | 'image_url'; text?: string; image_url?: { url: string } }> = [
        { type: 'text', text: prompt }
      ]
      for (const base64 of images) {
        contentParts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64}` } })
      }
      const response = await postJson(
        openAiUrl(this.config.baseUrl, '/chat/completions'),
        {
          model: this.config.model,
          messages: [{ role: 'user', content: contentParts }],
          max_tokens: 800, // thinking 模型需要余量，正文随后才出现
          temperature: 0.3,
          keep_alive: -1
        },
        this.config.timeout
      )
      if (response.ok) {
        const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
        const content = data.choices?.[0]?.message?.content?.trim() ?? ''
        if (content.length > 0) {
          return {
            summary: content.slice(0, 50),
            confidence: 0.8,
            latencyMs: Date.now() - startTime,
            usedImages: images.length > 0
          }
        }
        // content 为空（thinking 模型把回答放进了 reasoning）：回退原生接口
      } else {
        throw new Error(`Chat API error: ${response.status} ${response.statusText}`)
      }
    } catch (error) {
      console.warn('[SummaryClient] /v1/chat/completions failed, falling back to native:', error instanceof Error ? error.message : error)
    }

    // 原生 /api/chat：images 传 raw base64，think:false 让正文直接落 content
    try {
      const response = await postJson(
        nativeChatUrl(this.config.baseUrl),
        {
          model: this.config.model,
          messages: [{ role: 'user', content: prompt, images }],
          stream: false,
          keep_alive: -1,
          think: false
        },
        this.config.timeout
      )
      if (!response.ok) throw new Error(`Native chat error: ${response.status} ${response.statusText}`)
      const data = (await response.json()) as { message?: { content?: string } }
      const content = data.message?.content?.trim() ?? ''
      if (content.length > 0) {
        return {
          summary: content.slice(0, 50),
          confidence: 0.8,
          latencyMs: Date.now() - startTime,
          usedImages: images.length > 0
        }
      }
      throw new Error('Native chat returned empty content')
    } catch (error) {
      console.warn('[SummaryClient] Native /api/chat failed:', error instanceof Error ? error.message : error)
    }

    return deterministicFallback(req, startTime)
  }

  /** 预热：最小 text-only chat 请求，keep_alive -1 让模型常驻。 */
  async prewarm(): Promise<boolean> {
    try {
      const response = await postJson(
        openAiUrl(this.config.baseUrl, '/chat/completions'),
        {
          model: this.config.model,
          messages: [{ role: 'user', content: 'Ready?' }],
          max_tokens: 8,
          keep_alive: -1
        },
        Math.min(this.config.timeout, 60_000)
      )
      return response.ok
    } catch (error) {
      console.warn('[SummaryClient] Prewarm failed:', error instanceof Error ? error.message : error)
      return false
    }
  }
}

/** 确定性降级：标题数量 × 采样周期估算时长，不虚构内容。 */
function deterministicFallback(req: SummaryRequest, startTime: number): SummaryResult {
  const minutes = Math.max(1, Math.round((req.titles.length * 5) / 60))
  return {
    summary: `在 ${req.projectName} 中工作了约 ${minutes} 分钟`,
    confidence: 0,
    reasoning: 'fallback: deterministic',
    latencyMs: Date.now() - startTime,
    usedImages: false
  }
}

/** 设置页“测试摘要”：最小 chat 请求并检查返回文本（thinking 模型自动回退原生接口）。 */
export async function probeSummary(config: {
  baseUrl: string
  model: string
  timeoutMs: number
}): Promise<{ ok: boolean; detail: string }> {
  if (config.baseUrl.length > 0 && !isLoopbackUrl(config.baseUrl)) {
    return { ok: false, detail: `地址必须指向本机（localhost/127.0.0.1/[::1]）：${config.baseUrl}` }
  }
  const timeout = Math.min(120_000, Math.max(5_000, config.timeoutMs))
  const start = Date.now()
  try {
    const response = await postJson(
      openAiUrl(config.baseUrl, '/chat/completions'),
      {
        model: config.model,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        max_tokens: 64,
        keep_alive: '0s'
      },
      timeout
    )
    if (response.ok) {
      const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
      const content = data.choices?.[0]?.message?.content?.trim() ?? ''
      if (content.length > 0) {
        return { ok: true, detail: `摘要接口正常（${Date.now() - start} ms，回复：${content.slice(0, 40)}）` }
      }
    } else {
      throw new Error(`接口返回 ${response.status}`)
    }
  } catch (error) {
    console.warn('[SummaryClient] probe /v1 failed, trying native:', error instanceof Error ? error.message : error)
  }
  // thinking 模型经 /v1 的 content 可能为空：回退原生接口（think:false）
  try {
    const response = await postJson(
      nativeChatUrl(config.baseUrl),
      {
        model: config.model,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        stream: false,
        keep_alive: '0s',
        think: false
      },
      timeout
    )
    if (!response.ok) throw new Error(`原生接口返回 ${response.status}`)
    const data = (await response.json()) as { message?: { content?: string } }
    const content = data.message?.content?.trim() ?? ''
    if (content.length > 0) {
      return { ok: true, detail: `摘要接口正常（${Date.now() - start} ms，回复：${content.slice(0, 40)}）` }
    }
    return { ok: false, detail: '接口连通但返回文本为空' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, detail: `无法连接 ${config.baseUrl}：${message}` }
  }
}
