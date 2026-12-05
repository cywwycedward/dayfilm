/**
 * 采集协调器：整合窗口采样、截图、AI分类
 * 
 * 职责：
 * - 接收来自 capture.ps1 的窗口采样
 * - 触发截图（异步，不阻塞采样）
 * - 推送到分类队列
 * - 写入 SqliteStore
 * 
 * v5.1: 使用 DecisionClient（分类）+ SummaryClient（摘要）双客户端架构。
 */

import type { Sample } from '../../shared/types'
import type { ScreenshotService } from '../screenshot'
import type { DecisionClient, Project } from '../decision-client'
import type { SummaryClient } from '../summary-client'
import type { SqliteStore } from '../store/sqlite'

export interface CaptureCoordinatorConfig {
  screenshotService: ScreenshotService
  decisionClient: DecisionClient | null  // null = 分类不可用（降级为规则）
  summaryClient: SummaryClient | null    // null = 摘要不可用（确定性降级）
  store: SqliteStore
  getProjects: () => Project[]  // 获取当前项目列表
  classificationEnabled: boolean
  /** 摘要回看窗口（毫秒），来自设置 localAi.summarize.summaryWindowMin */
  summaryWindowMs: number
  /** 分类置信度低于此值时不落 project_id（来自设置 localAi.classify.minConfidence） */
  minConfidence: number
}

interface PendingSample {
  day: string
  sample: Sample
  screenshotPath: string | null
  timestamp: number
}

/** 某天当前连续的项目段：A→B 切换时为 A 生成摘要。 */
interface ProjectSegment {
  projectId: number
  /** 本段第一条采样的时间戳 */
  startedAt: number
}

/** 段短于 1 分钟不值得总结。 */
const SUMMARY_MIN_SEGMENT_MS = 60_000

/**
 * 采集协调器
 */
export class CaptureCoordinator {
  private config: CaptureCoordinatorConfig
  private classificationQueue: PendingSample[] = []
  private isProcessingQueue = false
  /** 每天的当前项目段；值为 null 表示“不在任何项目里” */
  private segmentByDay = new Map<string, ProjectSegment | null>()
  /** 同窗口复用上次结果（5 分钟内），避免积压时丢弃采样导致 HUD 项目名间歇性空白。 */
  private lastClassifiedProject = new Map<string, { projectId: number; timestamp: number }>()
  /** 正在生成摘要（HUD 显示加载态用） */
  private summaryInProgress = false

  constructor(config: CaptureCoordinatorConfig) {
    this.config = config
  }

  /**
   * 处理新采样
   * 
   * 流程：
   * 1. 立即存储采样（不等待截图或分类）
   * 2. 异步触发截图
   * 3. 如果启用分类，推入队列异步处理
   */
  async handleSample(day: string, sample: Sample): Promise<number> {
    // 1. 立即存储采样，获取 sample_id
    const sampleId = this.config.store.appendSample(day, sample)

    // 2. 异步触发截图（不等待）
    this.captureScreenshotAsync(day, sample, sampleId).catch(err => {
      console.error('[CaptureCoordinator] Screenshot failed:', err)
    })

    // 3. 如果启用分类，推入队列
    if (this.config.classificationEnabled && this.config.decisionClient) {
      this.classificationQueue.push({
        day,
        sample,
        screenshotPath: null, // 截图稍后关联
        timestamp: Date.now()
      })

      // 触发队列处理（非阻塞）
      this.processQueueAsync().catch(err => {
        console.error('[CaptureCoordinator] Queue processing failed:', err)
      })
    }

    return sampleId
  }

  /**
   * 异步截图
   */
  private async captureScreenshotAsync(
    day: string,
    sample: Sample,
    sampleId: number
  ): Promise<void> {
    try {
      const result = await this.config.screenshotService.capture(day, sample.t, sample.idleMs)

      if (result) {
        // 关联截图到采样
        this.config.store.attachScreenshot(sampleId, result.path, result.sizeBytes, result.width, result.height)

        // 更新队列中对应采样的截图路径（用于分类）
        const pending = this.classificationQueue.find(p => p.day === day && p.sample.t === sample.t)
        if (pending) {
          pending.screenshotPath = result.path
        }
      }
    } catch (error) {
      // 截图失败不影响采样
      console.error('[CaptureCoordinator] Screenshot error:', error)
    }
  }

  /**
   * 异步处理分类队列
   * 
   * 策略：
   * - 单飞：同时只处理一个分类请求
   * - 去重：相同窗口复用结果
   * - 超时：积压超过阈值时丢弃旧请求
   */
  private async processQueueAsync(): Promise<void> {
    // 单飞：如果已在处理，跳过
    if (this.isProcessingQueue) {
      return
    }

    this.isProcessingQueue = true

    try {
      while (this.classificationQueue.length > 0) {
        const pending = this.classificationQueue.shift()!

        // 超时检查：积压超过 60 秒的直接丢弃
        if (Date.now() - pending.timestamp > 60000) {
          console.warn('[CaptureCoordinator] Skipping stale classification request')
          continue
        }

        // 去重：检查队列中是否有相同窗口
        const duplicate = this.classificationQueue.find(
          p => p.sample.exe === pending.sample.exe && p.sample.title === pending.sample.title
        )

        if (duplicate) {
          // 有相同窗口在队列中，跳过当前请求
          continue
        }

        // 执行分类
        await this.classifySample(pending)
      }
    } finally {
      this.isProcessingQueue = false
    }
  }

  /**
   * 分类单个采样
   */
  private async classifySample(pending: PendingSample): Promise<void> {
    if (!this.config.decisionClient) {
      return
    }

    try {
      const projects = this.config.getProjects()

      if (projects.length === 0) {
        // 没有项目，不分类
        return
      }

      const result = await this.config.decisionClient.classify({
        title: pending.sample.title,
        exe: pending.sample.exe,
        projects,
        screenshotPath: pending.screenshotPath
      })

      // 置信度低于阈值时不落项目（模型答了但拿不准）
      const accepted =
        result.projectId !== null && result.confidence >= this.config.minConfidence
      let projectId = accepted ? result.projectId : null

      // 新增：同窗口复用上次结果（5 分钟内），避免积压时丢弃导致 HUD 项目名间歇性空白
      if (projectId === null) {
        const key = `${pending.sample.exe}::${pending.sample.title}`
        const prev = this.lastClassifiedProject.get(key)
        if (prev && Date.now() - prev.timestamp < 300_000) {
          projectId = prev.projectId
        }
      }

      // 更新数据库中的 project_id
      if (projectId !== null) {
        this.config.store.updateSampleProject(pending.day, pending.sample.t, projectId, result.confidence)
        
        // 更新缓存
        const key = `${pending.sample.exe}::${pending.sample.title}`
        this.lastClassifiedProject.set(key, { projectId, timestamp: Date.now() })
      }

      // 项目切换：A→B（B 可以是 null）时为 A 生成摘要
      this.onProjectClassified(pending.day, pending.sample.t, projectId)

      // 统计：模型路径成功（含“不匹配任何项目”的 null），关键词降级算失败
      this.config.store.recordAiStat(
        'classify',
        !result.reasoning?.startsWith('fallback:'),
        result.latencyMs,
        result.reasoning ?? null
      )
    } catch (error) {
      console.error('[CaptureCoordinator] Classification error:', error)
      this.config.store.recordAiStat('classify', false, null, error instanceof Error ? error.message : String(error))
      // 分类失败不影响采样
    }
  }

  /**
   * 维护项目段状态；检测到切换时为旧项目异步生成摘要。
   * 分类失败不会走到这里（分类失败就保持上一段，不误报切换）。
   */
  private onProjectClassified(day: string, sampleT: number, projectId: number | null): void {
    const previous = this.segmentByDay.get(day)
    if (previous && previous.projectId !== projectId) {
      // A→B 切换：为 A 生成摘要（异步，不阻塞分类队列）
      void this.summarizeProject(day, previous, sampleT).catch((error) => {
        console.error('[CaptureCoordinator] Summary generation error:', error)
      })
    }
    if (projectId === null) {
      this.segmentByDay.set(day, null)
      return
    }
    if (previous && previous.projectId === projectId) return // 同项目延续，段起点不变
    this.segmentByDay.set(day, { projectId, startedAt: sampleT })
  }

  /** 为刚结束的项目段生成摘要：取最近 summaryWindowMs 的截图与标题，写入 summaries 表。 */
  private async summarizeProject(day: string, segment: ProjectSegment, switchT: number): Promise<void> {
    if (!this.config.summaryClient) return
    if (switchT - segment.startedAt < SUMMARY_MIN_SEGMENT_MS) return
    const from = Math.max(segment.startedAt, switchT - this.config.summaryWindowMs)
    const daySamples = this.config.store.readDaySamples(day)
    const windowSamples = daySamples.filter((sample) => sample.t >= from && sample.t <= switchT)
    if (windowSamples.length === 0) return

    // 取窗口内所有截图（不再固定 8 张），SummaryClient 会根据 context 预算动态采样
    const screenshotPaths: string[] = []
    const titles: string[] = []
    for (const sample of windowSamples) {
      const shot = this.config.store.getScreenshots(sample.id ?? -1)[0]
      if (shot) screenshotPaths.push(shot.path)
      titles.push(sample.title)
    }

    const project = this.config.getProjects().find((item) => item.id === segment.projectId)
    if (!project) return

    this.summaryInProgress = true
    try {
      const summary = await this.config.summaryClient.summarize({
        projectId: segment.projectId,
        projectName: project.name,
        projectDescription: project.description,
        screenshotPaths,
        titles
      })

      // 统计：模型路径成功，确定性降级算失败（reasoning 标记）
      this.config.store.recordAiStat(
        'summarize',
        !summary.reasoning?.startsWith('fallback:'),
        summary.latencyMs,
        summary.reasoning ?? null
      )

      // 降级摘要（"在 X 中工作了 N 分钟"）也落库：内容是确定性的，不虚构
      const model = summary.usedImages ? 'local-vision' : 'local-text'
      this.config.store.createSummary({
        projectId: segment.projectId,
        content: summary.summary,
        startT: segment.startedAt,
        endT: switchT,
        confidence: summary.confidence,
        model,
        latencyMs: summary.latencyMs
      })
    } catch (error) {
      console.error('[CaptureCoordinator] Summary generation failed:', error)
      this.config.store.recordAiStat('summarize', false, null, error instanceof Error ? error.message : String(error))
    } finally {
      this.summaryInProgress = false
    }
  }

  /**
   * 停止协调器
   */
  stop(): void {
    this.classificationQueue = []
  }

  /**
   * 预热两个模型（keep_alive -1 常驻）：启动/启用时调用，失败只记日志不阻塞。
   * d1-omni 冷加载约 28s、qwen3-vl 约 3s，预热后实际请求都是热的。
   */
  async prewarm(): Promise<void> {
    const results = await Promise.allSettled([
      this.config.decisionClient?.prewarm() ?? Promise.resolve(false),
      this.config.summaryClient?.prewarm() ?? Promise.resolve(false)
    ])
    const [decisionOk, summaryOk] = results.map((r) => (r.status === 'fulfilled' ? r.value : false))
    if (!decisionOk || !summaryOk) {
      console.warn(
        `[CaptureCoordinator] Prewarm incomplete: decision=${decisionOk ? 'ok' : 'failed'}, summary=${summaryOk ? 'ok' : 'failed'}`
      )
    }
  }

  /**
   * 获取队列状态（用于监控）
   */
  getQueueStatus(): { queueLength: number; isProcessing: boolean } {
    return {
      queueLength: this.classificationQueue.length,
      isProcessing: this.isProcessingQueue
    }
  }

  /**
   * 正在生成摘要（HUD 显示加载态用）
   */
  isSummarizing(): boolean {
    return this.summaryInProgress
  }
}
