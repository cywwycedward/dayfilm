/**
 * 配置规范化与迁移：将旧的扁平配置自动转换为 providers 格式。
 * 
 * v5.2 新增 provider 注册表后，旧配置（classify.baseUrl / summarize.baseUrl）
 * 仍然有效，但需要在加载时自动转换为 providers 格式，以便未来统一管理。
 */

import type { LocalAiSettings, ProviderConfig } from '../../shared/settings'

/**
 * 将旧配置迁移到 providers 格式。
 * 
 * 规则：
 * 1. 如果已经有 providers，不迁移（用户可能手动配置过）
 * 2. 从 classify.baseUrl 生成 'ollama-local' provider
 * 3. 如果 classify 和 summarize 的 baseUrl 不同，生成两个 provider
 * 4. 保持原有配置不变，只添加 providers 字段
 */
export function migrateToProviders(settings: LocalAiSettings): LocalAiSettings {
  // 如果已经有 providers，不迁移
  if (settings.providers && Object.keys(settings.providers).length > 0) {
    return settings
  }

  const providers: Record<string, ProviderConfig> = {}

  // 从 classify 配置生成 provider
  if (settings.classify.baseUrl && settings.classify.baseUrl.trim().length > 0) {
    providers['ollama-local'] = {
      name: 'Ollama 本地',
      baseUrl: settings.classify.baseUrl,
      api: 'ollama-systemone', // 分类用 systemone API
      timeout: settings.classify.timeoutMs
    }
  }

  // 如果 summarize 的 baseUrl 与 classify 不同，生成第二个 provider
  if (
    settings.summarize.baseUrl &&
    settings.summarize.baseUrl.trim().length > 0 &&
    settings.summarize.baseUrl !== settings.classify.baseUrl
  ) {
    providers['ollama-local-summary'] = {
      name: 'Ollama 本地（摘要）',
      baseUrl: settings.summarize.baseUrl,
      api: 'ollama-chat', // 摘要用 chat API
      timeout: settings.summarize.timeoutMs
    }
  }

  // 如果生成了 provider，返回新配置；否则保持原样
  if (Object.keys(providers).length > 0) {
    return {
      ...settings,
      providers
    }
  }

  return settings
}

/**
 * 检查配置是否需要迁移（调试用）。
 */
export function needsMigration(settings: LocalAiSettings): boolean {
  // 没有 providers 或 providers 为空，且有旧配置
  const hasOldConfig = 
    Boolean(settings.classify.baseUrl && settings.classify.baseUrl.trim().length > 0) ||
    Boolean(settings.summarize.baseUrl && settings.summarize.baseUrl.trim().length > 0)
  
  const hasProviders = Boolean(settings.providers && Object.keys(settings.providers).length > 0)
  
  return hasOldConfig && !hasProviders
}
