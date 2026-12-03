/**
 * 采集协调器：整合窗口采样、截图、AI分类
 * 
 * 职责：
 * - 接收来自 capture.ps1 的窗口采样
 * - 触发截图（异步，不阻塞采样）
 * - 推送到分类队列
 * - 写入 SqliteStore
 */

import type { Sample } from '../../shared/types'
import type { ScreenshotService } from '../screenshot'
import type { AiService, Project } from '../ai-service'
import type { SqliteStore } from '../store/sqlite'

export interface CaptureCoordinatorConfig {
  screenshotService: ScreenshotService
  aiService: AiService | null  // null = AI disabled
  store: SqliteStore
  getProjects: () => Project[]  // 获取当前项目列表
  classificationEnabled: boolean
}

interface PendingSample {
  day: string
  sample: Sample
  screenshotPath: string | null
  timestamp: number
}

/**
 * 采集协调器
 */
export class CaptureCoordinator {
  private config: CaptureCoordinatorConfig
  private classificationQueue: PendingSample[] = []
  private isProcessingQueue = false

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
    if (this.config.classificationEnabled && this.config.aiService) {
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
    if (!this.config.aiService) {
      return
    }

    try {
      const projects = this.config.getProjects()

      if (projects.length === 0) {
        // 没有项目，不分类
        return
      }

      const result = await this.config.aiService.classifySample({
        screenshotPath: pending.screenshotPath,
        title: pending.sample.title,
        exe: pending.sample.exe,
        projects
      })

      // 更新数据库中的 project_id
      if (result.projectId !== null) {
        this.config.store.updateSampleProject(pending.day, pending.sample.t, result.projectId, result.confidence)
      }
    } catch (error) {
      console.error('[CaptureCoordinator] Classification error:', error)
      // 分类失败不影响采样
    }
  }

  /**
   * 停止协调器
   */
  stop(): void {
    this.classificationQueue = []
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
}
