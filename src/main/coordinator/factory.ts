/**
 * 采集协调器工厂：main 进程与集成测试共用同一套接线逻辑。
 * 本地项目 AI 启用且配置齐全时返回协调器；否则返回 null（不截图、不调用模型）。
 * 非 loopback 或其它配置错误由 AiService 构造时抛出，调用方捕获后停用。
 */
import type { LocalAiSettings } from '../../shared/settings'
import { AiService } from '../ai-service'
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
  if (!local.enabled || !local.baseUrl || !local.model) return null
  const aiService = new AiService({
    baseUrl: local.baseUrl,
    model: local.model,
    timeout: local.timeoutMs,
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
    aiService,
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
