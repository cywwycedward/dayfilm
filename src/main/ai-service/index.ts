/**
 * AI 服务层：项目分类与摘要生成
 * 
 * 使用本地 Ollama 提供的 OpenAI 兼容 API
 * 只允许 loopback 地址，确保隐私安全
 */

import OpenAI from 'openai'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface AiServiceConfig {
  baseUrl: string          // http://127.0.0.1:11434/v1
  model: string            // qwen2-vl:2b
  timeout: number          // 30000 ms
  screenshotBaseDir: string // %APPDATA%/dayfilm
}

export interface Project {
  id: number
  name: string
  description: string
}

export interface ClassifyRequest {
  screenshotPath: string | null
  title: string
  exe: string
  projects: Project[]
}

export interface ClassifyResult {
  projectId: number | null
  confidence: number
  reasoning?: string
  latencyMs: number
  usedImage: boolean       // 是否使用了图像
}

export interface SummarizeRequest {
  projectId: number
  projectName: string
  projectDescription: string
  screenshotPaths: string[]  // 最近 N 张
  titles: string[]           // 对应窗口标题
  startTime: number
  endTime: number
}

export interface SummarizeResult {
  summary: string
  confidence: number
  latencyMs: number
  usedImages: boolean      // 是否使用了图像
  /** 降级原因（'fallback:*'）；模型路径成功时为 undefined */
  reasoning?: string
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

/**
 * 检查 URL 是否为 loopback 地址
 */
function isLoopback(urlString: string): boolean {
  try {
    const url = new URL(urlString)
    return LOOPBACK_HOSTS.includes(url.hostname)
  } catch {
    return false
  }
}

/**
 * 读取图片并转换为 base64
 */
function readImageAsBase64(baseDir: string, relativePath: string): string | null {
  try {
    const fullPath = join(baseDir, relativePath)
    const buffer = readFileSync(fullPath)
    return buffer.toString('base64')
  } catch (error) {
    console.error('[AiService] Failed to read image:', error instanceof Error ? error.message : error)
    return null
  }
}

/**
 * AI 服务
 */
export class AiService {
  private client: OpenAI | null = null
  private config: AiServiceConfig

  constructor(config: AiServiceConfig) {
    this.config = config
    this.validateConfig()
  }

  /**
   * 验证配置（只允许 loopback）
   */
  private validateConfig(): void {
    if (!this.config.baseUrl) {
      throw new Error('AI service baseUrl is required')
    }

    if (!isLoopback(this.config.baseUrl)) {
      throw new Error(`AI service baseUrl must be loopback (localhost/127.0.0.1), got: ${this.config.baseUrl}`)
    }

    this.client = new OpenAI({
      baseURL: this.config.baseUrl,
      apiKey: 'ollama', // Ollama 不需要真实 API key
      timeout: this.config.timeout
    })
  }

  /**
   * 健康检查
   */
  async healthCheck(): Promise<boolean> {
    if (!this.client) return false

    try {
      await this.client.models.list()
      return true
    } catch {
      return false
    }
  }

  /** 可用模型名列表；不可达时返回 null（供测试连接探针用）。 */
  async listModels(): Promise<string[] | null> {
    if (!this.client) return null
    try {
      const response = await this.client.models.list()
      return response.data.map((model) => model.id)
    } catch {
      return null
    }
  }

  /**
   * 分类采样到项目
   */
  async classifySample(req: ClassifyRequest): Promise<ClassifyResult> {
    const startTime = Date.now()

    if (!this.client) {
      return this.classifySampleFallback(req)
    }

    if (req.projects.length === 0) {
      return {
        projectId: null,
        confidence: 0,
        latencyMs: Date.now() - startTime,
        usedImage: false
      }
    }

    try {
      const projectList = req.projects
        .map((p, i) => `${i + 1}. ${p.name} - ${p.description}`)
        .join('\n')

      const textPrompt = `你是任务分类助手。用户的项目列表：
${projectList}

当前窗口：
- 进程：${req.exe}
- 标题：${req.title}

请判断当前窗口属于哪个项目，只输出数字1-${req.projects.length}，如果不匹配任何项目输出0。`

      // 尝试使用图像
      let usedImage = false
      const contentParts: Array<OpenAI.ChatCompletionContentPart> = [
        { type: 'text', text: textPrompt }
      ]

      if (req.screenshotPath) {
        const imageBase64 = readImageAsBase64(this.config.screenshotBaseDir, req.screenshotPath)
        if (imageBase64) {
          contentParts.push({
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${imageBase64}` }
          })
          usedImage = true
        }
      }

      const response = await this.client.chat.completions.create({
        model: this.config.model,
        messages: [{ role: 'user', content: contentParts }],
        max_tokens: 10,
        temperature: 0.1
      })

      const text = response.choices[0]?.message?.content?.trim() || '0'
      const projectIndex = parseInt(text) - 1

      const projectId = projectIndex >= 0 && projectIndex < req.projects.length
        ? req.projects[projectIndex].id
        : null

      return {
        projectId,
        confidence: projectId !== null ? 0.8 : 0.0,
        latencyMs: Date.now() - startTime,
        usedImage
      }
    } catch (error) {
      console.error('[AiService] Classification failed:', error instanceof Error ? error.message : error)
      return this.classifySampleFallback(req)
    }
  }

  /**
   * 分类降级策略（关键词匹配）
   */
  classifySampleFallback(req: ClassifyRequest): ClassifyResult {
    const startTime = Date.now()

    // 简单的关键词匹配
    for (const project of req.projects) {
      const keywords = project.name.toLowerCase().split(/\s+/)
      const text = `${req.exe} ${req.title}`.toLowerCase()

      if (keywords.some(kw => text.includes(kw))) {
        return {
          projectId: project.id,
          confidence: 0.5,
          reasoning: 'fallback:keyword',
          latencyMs: Date.now() - startTime,
          usedImage: false
        }
      }
    }

    return {
      projectId: null,
      confidence: 0.0,
      reasoning: 'fallback:no-match',
      latencyMs: Date.now() - startTime,
      usedImage: false
    }
  }

  /**
   * 生成项目摘要
   */
  async generateSummary(req: SummarizeRequest): Promise<SummarizeResult> {
    const startTime = Date.now()

    if (!this.client) {
      return this.generateSummaryFallback(req)
    }

    try {
      const duration = Math.floor((req.endTime - req.startTime) / 60000)
      const titleSummary = req.titles.slice(0, 5).join(', ')

      const textPrompt = `你是项目摘要助手。用户在“${req.projectName}”项目中工作了${duration}分钟。

窗口标题样本：
${titleSummary}

请用一句话（不超过50个中文字符）总结用户在做什么。只输出摘要，不要解释。`

      // 尝试使用图像（最多前 5 张）
      let usedImages = false
      const contentParts: Array<OpenAI.ChatCompletionContentPart> = [
        { type: 'text', text: textPrompt }
      ]

      const imagesToUse = req.screenshotPaths.slice(0, 5)
      for (const screenshotPath of imagesToUse) {
        const imageBase64 = readImageAsBase64(this.config.screenshotBaseDir, screenshotPath)
        if (imageBase64) {
          contentParts.push({
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${imageBase64}` }
          })
          usedImages = true
        }
      }

      const response = await this.client.chat.completions.create({
        model: this.config.model,
        messages: [{ role: 'user', content: contentParts }],
        max_tokens: 100,
        temperature: 0.3
      })

      const summary = response.choices[0]?.message?.content?.trim() || ''
      
      // 截断到 50 字符
      const truncated = summary.length > 50 ? summary.substring(0, 50) : summary

      return {
        summary: truncated,
        confidence: 0.8,
        latencyMs: Date.now() - startTime,
        usedImages
      }
    } catch (error) {
      console.error('[AiService] Summarization failed:', error instanceof Error ? error.message : error)
      return this.generateSummaryFallback(req)
    }
  }

  /**
   * 摘要降级策略（确定性摘要）
   */
  generateSummaryFallback(req: SummarizeRequest): SummarizeResult {
    const startTime = Date.now()
    const duration = Math.floor((req.endTime - req.startTime) / 60000)
    const summary = `在 ${req.projectName} 中工作了 ${duration} 分钟`

    return {
      summary,
      confidence: 0.3,
      latencyMs: Date.now() - startTime,
      usedImages: false,
      reasoning: 'fallback:deterministic'
    }
  }

  /**
   * 更新配置
   */
  updateConfig(config: Partial<AiServiceConfig>): void {
    this.config = { ...this.config, ...config }
    this.validateConfig()
  }
}
