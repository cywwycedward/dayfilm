/**
 * 采集协调器工厂：main 进程与集成测试共用同一套接线逻辑。
 * 本地项目 AI 启用且两个模型都配置齐全时返回协调器；否则返回 null。
 * v5.1: 分类走 DecisionClient（/v1/systemone，d1-omni），摘要走 SummaryClient
 * （/v1/chat/completions，qwen3-vl:2b），两个模型各自配置、各自 loopback 校验。
 */
import type { LocalAiSettings } from '../../shared/settings'
import { DecisionClient } from '../decision-client'
import { SummaryClient } from '../summary-client'
import { ScreenshotService } from '../screenshot'
import type { SqliteStore } from '../store/sqlite'
import { CaptureCoordinator } from './index'

export interface CoordinatorFactoryOptions {
  /** %APPDATA%/dayfilm（截图基址） */
  userData: string
  localAi: LocalAiSettings
  store: SqliteStore
}

export function createCoordinator(options: CoordinatorFactoryOptions): CaptureCoordinator | null {
  const local = options.localAi
  if (!local.enabled) return null
  
  const classify = local.classify
  const summarize = local.summarize
  if (!classify.baseUrl || !classify.model || !summarize.baseUrl || !summarize.model) return null

  const decisionClient = new DecisionClient({
    baseUrl: classify.baseUrl,
    model: classify.model,
    timeout: classify.timeoutMs,
    screenshotBaseDir: options.userData
  })

  const summaryClient = new SummaryClient({
    baseUrl: summarize.baseUrl,
    model: summarize.model,
    timeout: summarize.timeoutMs,
    screenshotBaseDir: options.userData
  })

  const screenshotService = new ScreenshotService({
    baseDir: options.userData,
    quality: 90,
    skipIdle: true,
    idleThresholdMs: 60_000,
    allowFullScreen: false
  })

  return new CaptureCoordinator({
    screenshotService,
    decisionClient,
    summaryClient,
    store: options.store,
    getProjects: () =>
      options.store.listProjects().map((project) => ({
        id: project.id,
        name: project.name,
        description: project.description
      })),
    classificationEnabled: true,
    summaryWindowMs: summarize.summaryWindowMin * 60_000,
    minConfidence: classify.minConfidence
  })
}
