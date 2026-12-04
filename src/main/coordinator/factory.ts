/**
 * 采集协调器工厂：main 进程与集成测试共用同一套接线逻辑。
 * 本地项目 AI 启用且配置齐全时返回协调器；否则返回 null（不截图、不调用模型）。
 * v5.1: 使用 DecisionClient（分类）+ SummaryClient（摘要）双客户端架构。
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
  if (!local.enabled || !local.baseUrl || !local.classifyModel || !local.summaryModel) return null
  
  const decisionClient = new DecisionClient({
    baseUrl: local.baseUrl,
    model: local.classifyModel,
    timeout: local.timeoutMs,
    keepAliveSec: local.keepAliveSec
  })
  
  const summaryClient = new SummaryClient({
    baseUrl: local.baseUrl,
    model: local.summaryModel,
    timeout: local.timeoutMs,
    screenshotBaseDir: options.userData,
    keepAliveSec: local.keepAliveSec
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
    summaryWindowMs: local.summaryWindowMin * 60_000
  })
}
