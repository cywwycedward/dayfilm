// 模型能力元数据：context window、图片预算、token 计算等

export interface ModelMetadata {
  /** Context window 大小（token） */
  contextWindow: number
  /** 支持的输入类型 */
  input: Array<'text' | 'image'>
  /** 最大图片数量（硬限制） */
  maxImages: number
  /** 每张 512px 图片的 token 消耗（用于预算计算） */
  imageTokensPer512px: number
  /** 每 1k token 成本（美元）；本地模型为 0 */
  costPer1kTokens: number
  /** 是否是推理模型 */
  reasoning: boolean
  /** 是否支持 thinking 模式（需要 think: false 控制） */
  thinkMode?: boolean
}

export interface ModelsMetadata {
  models: Record<string, ModelMetadata>
}

/** 默认元数据（内置），用户配置覆盖 */
export const DEFAULT_MODELS: ModelsMetadata = {
  models: {
    'd1-omni:600m': {
      contextWindow: 32768,
      input: ['text', 'image'],
      maxImages: 20,
      imageTokensPer512px: 400,
      costPer1kTokens: 0,
      reasoning: false
    },
    'qwen3-vl:2b': {
      contextWindow: 4096,
      input: ['text', 'image'],
      maxImages: 20,
      imageTokensPer512px: 500,
      costPer1kTokens: 0,
      reasoning: false,
      thinkMode: true
    },
    'qwen3-vl:8b': {
      contextWindow: 32768,
      input: ['text', 'image'],
      maxImages: 60,
      imageTokensPer512px: 400,
      costPer1kTokens: 0,
      reasoning: false,
      thinkMode: true
    }
  }
}

/**
 * 获取模型元数据：优先用户配置，回退内置。
 * 未来支持从 userData/dayfilm/models.json 加载覆盖。
 */
export function getModelMetadata(modelName: string): ModelMetadata | null {
  return DEFAULT_MODELS.models[modelName] ?? null
}

/**
 * 计算图片预算：基于 context window、预留 token、每张图 token 消耗。
 * 返回值夹在 [0, maxImages] 之间。
 */
export function calculateImageBudget(
  metadata: ModelMetadata,
  textReserveTokens: number = 1500
): number {
  if (!metadata.input.includes('image') || metadata.maxImages === 0) return 0

  const availableTokens = metadata.contextWindow - textReserveTokens
  const byContext = Math.floor(availableTokens / metadata.imageTokensPer512px)
  
  return Math.max(0, Math.min(byContext, metadata.maxImages))
}
