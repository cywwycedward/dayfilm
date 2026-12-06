/**
 * 采集协调器工厂：main 进程与集成测试共用同一套接线逻辑。
 * 本地项目 AI 启用且两个模型都配置齐全时返回协调器；否则返回 null。
 * v5.1: 分类走 DecisionClient（/v1/systemone，d1-omni），摘要走 SummaryClient
 * （/v1/chat/completions，qwen3-vl:2b），两个模型各自配置、各自 loopback 校验。
 * v5.2: 新增 provider 解析层，支持从 providers 注册表读取配置。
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

export interface ResolvedProviderConfig {
  baseUrl: string
  model: string
  timeout: number
}

/**
 * 解析分类配置：优先从 providers 读（如果有 providerId），回退到 classify.baseUrl。
 * 
 * v5.2 扩展：当 classify 有 providerId 字段时，从 providers[providerId] 读取。
 * 回退：直接用 classify.baseUrl（向后兼容）。
 * 
 * @returns 解析成功返回配置，失败返回 null（表示未配置或配置无效）
 */
export function resolveClassifyConfig(
  settings: LocalAiSettings
): ResolvedProviderConfig | null {
  // 新逻辑：优先从 providers 读
  if (settings.classify.providerId && settings.providers) {
    const provider = settings.providers[settings.classify.providerId]
    if (provider && provider.api === 'ollama-systemone') {
      // 确保 model 字段存在
      if (!settings.classify.model || settings.classify.model.trim().length === 0) {
        return null
      }
      return {
        baseUrl: provider.baseUrl,
        model: settings.classify.model,  // model 仍在 classify 里
        timeout: provider.timeout
      }
    }
  }

  // 回退：直接用 classify.baseUrl（向后兼容）
  if (!settings.classify.baseUrl || settings.classify.baseUrl.trim().length === 0) {
    return null
  }
  
  if (!settings.classify.model || settings.classify.model.trim().length === 0) {
    return null
  }

  return {
    baseUrl: settings.classify.baseUrl,
    model: settings.classify.model,
    timeout: settings.classify.timeoutMs
  }
}

/**
 * 解析摘要配置：优先从 providers 读（如果有 providerId），回退到 summarize.baseUrl。
 * 
 * v5.2 扩展：当 summarize 有 providerId 字段时，从 providers[providerId] 读取。
 * 回退：直接用 summarize.baseUrl（向后兼容）。
 * 
 * @returns 解析成功返回配置，失败返回 null（表示未配置或配置无效）
 */
export function resolveSummaryConfig(
  settings: LocalAiSettings
): ResolvedProviderConfig | null {
  // 新逻辑：优先从 providers 读
  if (settings.summarize.providerId && settings.providers) {
    const provider = settings.providers[settings.summarize.providerId]
    if (provider && provider.api === 'ollama-chat') {
      // 确保 model 字段存在
      if (!settings.summarize.model || settings.summarize.model.trim().length === 0) {
        return null
      }
      return {
        baseUrl: provider.baseUrl,
        model: settings.summarize.model,  // model 仍在 summarize 里
        timeout: provider.timeout
      }
    }
  }

  // 回退：直接用 summarize.baseUrl（向后兼容）
  if (!settings.summarize.baseUrl || settings.summarize.baseUrl.trim().length === 0) {
    return null
  }
  
  if (!settings.summarize.model || settings.summarize.model.trim().length === 0) {
    return null
  }

  return {
    baseUrl: settings.summarize.baseUrl,
    model: settings.summarize.model,
    timeout: settings.summarize.timeoutMs
  }
}

export function createCoordinator(options: CoordinatorFactoryOptions): CaptureCoordinator | null {
  const local = options.localAi
  if (!local.enabled) return null
  
  // v5.2: 使用解析函数，支持从 providers 读取配置
  const classifyConfig = resolveClassifyConfig(local)
  const summaryConfig = resolveSummaryConfig(local)
  
  // 配置不齐全时返回 null
  if (!classifyConfig || !summaryConfig) return null

  const decisionClient = new DecisionClient({
    baseUrl: classifyConfig.baseUrl,
    model: classifyConfig.model,
    timeout: classifyConfig.timeout,
    screenshotBaseDir: options.userData
  })

  const summaryClient = new SummaryClient({
    baseUrl: summaryConfig.baseUrl,
    model: summaryConfig.model,
    timeout: summaryConfig.timeout,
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
    summaryWindowMs: local.summarize.summaryWindowMin * 60_000,
    minConfidence: local.classify.minConfidence
  })
}
