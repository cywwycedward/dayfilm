/**
 * Decision Client: 调用 Ollama System One API (/v1/systemone)
 * 
 * 用于项目分类，使用决策模型（如 d1-omni:600m）快速返回 choice + confidence。
 * 不支持 chat，只支持结构化决策。
 */

export interface DecisionClientConfig {
  baseUrl: string          // http://127.0.0.1:11434/v1
  model: string            // d1-omni:600m
  timeout: number          // 30000 ms
  keepAliveSec: number     // -1 = 常驻，0 = 用完即卸载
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
}

export interface DecisionResult {
  projectId: number | null
  confidence: number
  reasoning?: string
  latencyMs: number
}

export class DecisionClient {
  private config: DecisionClientConfig

  constructor(config: DecisionClientConfig) {
    this.config = config
  }

  /**
   * 分类采样到项目（使用 System One 决策模型）
   */
  async classify(req: DecisionRequest): Promise<DecisionResult> {
    const startTime = Date.now()

    if (req.projects.length === 0) {
      return {
        projectId: null,
        confidence: 0,
        latencyMs: Date.now() - startTime
      }
    }

    try {
      const choices = req.projects.map((p) => `${p.name}: ${p.description}`)
      
      const requestBody = {
        model: this.config.model,
        question: `Current window: ${req.exe} - ${req.title}\n\nWhich project does this belong to?`,
        choices,
        keep_alive: this.config.keepAliveSec === -1 ? -1 : `${this.config.keepAliveSec}s`
      }

      const response = await fetch(`${this.config.baseUrl.replace(/\/v1$/, '')}/v1/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(this.config.timeout)
      })

      if (!response.ok) {
        throw new Error(`System One API error: ${response.status} ${response.statusText}`)
      }

      const data = await response.json() as {
        choice?: string
        confidence?: number
        reasoning?: string
      }

      const latencyMs = Date.now() - startTime

      // 解析 choice："projectName" 或索引字符串
      let projectId: number | null = null
      if (data.choice) {
        // 尝试按名称匹配
        const matchedProject = req.projects.find((p) => p.name === data.choice)
        if (matchedProject) {
          projectId = matchedProject.id
        } else {
          // 尝试按索引解析（如果模型返回 "0", "1", "2"）
          const index = parseInt(data.choice, 10)
          if (!isNaN(index) && index >= 0 && index < req.projects.length) {
            projectId = req.projects[index].id
          }
        }
      }

      return {
        projectId,
        confidence: data.confidence ?? 0,
        reasoning: data.reasoning,
        latencyMs
      }
    } catch (error) {
      const latencyMs = Date.now() - startTime
      console.error('[DecisionClient] Classification error:', error instanceof Error ? error.message : error)
      
      return {
        projectId: null,
        confidence: 0,
        reasoning: `fallback: ${error instanceof Error ? error.message : 'unknown error'}`,
        latencyMs
      }
    }
  }

  /**
   * 健康检查：发送简单的 systemone 请求
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await fetch(`${this.config.baseUrl.replace(/\/v1$/, '')}/v1/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.model,
          question: 'Test connection',
          choices: ['A', 'B'],
          keep_alive: '0s'
        }),
        signal: AbortSignal.timeout(5000)
      })

      return response.ok
    } catch {
      return false
    }
  }
}
