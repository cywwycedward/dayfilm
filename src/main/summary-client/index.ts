/**
 * Summary Client: 调用 Ollama Chat API (/v1/chat/completions)
 * 
 * 用于生成项目摘要，使用视觉模型（如 qwen3-vl:2b）支持多模态输入。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface SummaryClientConfig {
  baseUrl: string          // http://127.0.0.1:11434/v1
  model: string            // qwen3-vl:2b
  timeout: number          // 30000 ms
  screenshotBaseDir: string // %APPDATA%/dayfilm
  keepAliveSec: number     // -1 = 常驻，0 = 用完即卸载
}

export interface SummaryRequest {
  projectId: number
  projectName: string
  projectDescription: string
  screenshotPaths: string[]  // 最近 N 张截图（相对路径）
  titles: string[]           // 对应采样的标题
}

export interface SummaryResult {
  summary: string
  confidence: number
  reasoning?: string
  latencyMs: number
  usedImages: boolean
}

export class SummaryClient {
  private config: SummaryClientConfig

  constructor(config: SummaryClientConfig) {
    this.config = config
  }

  /**
   * 生成项目摘要（使用 Vision Chat 模型）
   */
  async summarize(req: SummaryRequest): Promise<SummaryResult> {
    const startTime = Date.now()

    if (req.titles.length === 0) {
      return {
        summary: `在 ${req.projectName} 中工作`,
        confidence: 0,
        reasoning: 'fallback: no samples',
        latencyMs: Date.now() - startTime,
        usedImages: false
      }
    }

    try {
      const textPrompt = `你是任务摘要助手。用户在项目"${req.projectName}"（${req.projectDescription}）中工作了一段时间。

窗口标题：
${req.titles.slice(0, 5).join('\n')}

请用一句话（不超过 50 字）总结用户在做什么。只输出摘要，不要解释。`

      const contentParts: Array<{ type: 'text' | 'image_url'; text?: string; image_url?: { url: string } }> = [
        { type: 'text', text: textPrompt }
      ]

      // 添加截图（最多 5 张）
      let usedImages = false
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

      const keepAlive = this.config.keepAliveSec === -1 ? -1 : `${this.config.keepAliveSec}s`

      const requestBody = {
        model: this.config.model,
        messages: [{ role: 'user', content: contentParts }],
        max_tokens: 100,
        temperature: 0.3,
        options: {
          keep_alive: keepAlive
        }
      }

      const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(this.config.timeout)
      })

      if (!response.ok) {
        throw new Error(`Chat API error: ${response.status} ${response.statusText}`)
      }

      const data = await response.json() as {
        choices?: Array<{ message?: { content?: string } }>
      }

      const summary = data.choices?.[0]?.message?.content?.trim() || ''
      const latencyMs = Date.now() - startTime

      // 截断到 50 字符
      const truncated = summary.length > 50 ? summary.substring(0, 50) : summary

      return {
        summary: truncated || `在 ${req.projectName} 中工作`,
        confidence: truncated ? 0.8 : 0,
        reasoning: truncated ? undefined : 'fallback: empty response',
        latencyMs,
        usedImages
      }
    } catch (error) {
      const latencyMs = Date.now() - startTime
      console.error('[SummaryClient] Summary generation error:', error instanceof Error ? error.message : error)

      // 降级：基于标题的确定性摘要
      const duration = Math.round(req.titles.length * 10 / 60) // 假设 10 秒一个采样
      return {
        summary: `在 ${req.projectName} 中工作了 ${duration} 分钟`,
        confidence: 0,
        reasoning: `fallback: ${error instanceof Error ? error.message : 'unknown error'}`,
        latencyMs,
        usedImages: false
      }
    }
  }

  /**
   * 健康检查：发送简单的 chat 请求
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.model,
          messages: [{ role: 'user', content: 'Test connection' }],
          max_tokens: 10,
          options: { keep_alive: '0s' }
        }),
        signal: AbortSignal.timeout(5000)
      })

      return response.ok
    } catch {
      return false
    }
  }
}

function readImageAsBase64(baseDir: string, relativePath: string): string | null {
  try {
    const fullPath = join(baseDir, relativePath)
    const buffer = readFileSync(fullPath)
    return buffer.toString('base64')
  } catch {
    return null
  }
}
