// 用户设置与脱敏规则的共享定义。主进程负责持久化，界面只负责展示与提交。

/** 项目规则：把镜头归到"故事线"上，而不是散落的进程名。 */
export interface ProjectRule {
  /** 项目名，界面显示 */
  name: string
  /** 命中关键词（标题或进程名，不区分大小写） */
  terms: string[]
}

/** 导演 HUD：置顶小窗的开关与上次位置。 */
export interface HudSettings {
  visible: boolean
  /** 屏幕坐标；null 表示还没拖过，用默认位置 */
  x: number | null
  y: number | null
}

/**
 * 模型通道：OpenAI 兼容端点。默认关闭，只有用户点按钮时才发请求。
 * apiKey 以明文存 settings.json（与 coding agent 的配置文件同一口径），文档与界面都写明。
 */
export interface AiSettings {
  /** 打开后才会发请求；关掉即回到纯规则口径 */
  enabled: boolean
  /** OpenAI 兼容基址，例如 https://api.openai.com/v1；空串表示未配置 */
  baseUrl: string
  /** 模型名，例如 gpt-4o-mini；空串表示未配置 */
  model: string
  /** 非本地模型需要的 key；本地服务可留空 */
  apiKey: string
}

/** 单个模型的本地配置：分类与摘要各一份，两套接口互不影响。 */
/** Provider 配置：为未来多来源铺路，单个 provider 可以同时服务分类与摘要。 */
export interface ProviderConfig {
  /** 显示名 */
  name: string
  /** 只接受 loopback（localhost / 127.0.0.1 / [::1]）的 http(s) 地址；空串表示未配置 */
  baseUrl: string
  /** 协议判别式：决定请求路径与格式 */
  api: 'ollama-systemone' | 'ollama-chat'
  /** API key（本地 Ollama 可留空）；支持 "$ENV_VAR" 插值 */
  apiKey?: string
  /** 单次请求超时（毫秒），夹到 5s–120s */
  timeout: number
}

export interface LocalAiModelSettings {
  /** 只接受 loopback（localhost / 127.0.0.1 / [::1]）的 http(s) 地址；空串表示未配置 */
  baseUrl: string
  /** Ollama 模型名；空串表示未配置 */
  model: string
  /** 单次请求超时（毫秒），夹到 5s–120s */
  timeoutMs: number
}

/**
 * 本地项目 AI（v5.1 双模型）：分类（Decision/System One）与摘要（Vision Chat）
 * 是两个模型、两套接口，分别配置。旧扁平字段（baseUrl/model/timeoutMs 与
 * classifyModel/summaryModel/keepAliveSec）在 normalizeLocalAi 里迁移，不丢失。
 *
 * v5.2 新增 provider 注册表（可选）：支持多来源，为未来接入 LM Studio / 云端铺路。
 * 旧配置仍然可用，自动转换为 providers 格式。
 */
export interface LocalAiSettings {
  /** 启用后采集协调器才会接线并发出请求；模型不可用时显示降级，不隐藏开关 */
  enabled: boolean
  /** Provider 注册表（可选）：id → 配置；旧配置迁移时自动生成 'ollama-local' */
  providers?: Record<string, ProviderConfig>
  /** 分类：Decision / System One 接口（POST /v1/systemone） */
  classify: LocalAiModelSettings & {
    /** 分类置信度低于此值时不落 project_id（0..1） */
    minConfidence: number
    /** v5.2: 引用 providers 的 key（可选）；未设置时回退到 baseUrl */
    providerId?: string
  }
  /** 摘要：Vision Chat 接口（优先 /v1/chat/completions，空响应回退原生 /api/chat） */
  summarize: LocalAiModelSettings & {
    /** 摘要回看窗口（分钟）：10 / 15 / 20 */
    summaryWindowMin: number
    /** v5.2: 引用 providers 的 key（可选）；未设置时回退到 baseUrl */
    providerId?: string
  }
}

/** 放映音效：模式与音量。 */
export interface SoundSettings {
  /** projector = 放映机底噪 + 剪辑咔哒；cuts = 只有剪辑咔哒 */
  mode: 'projector' | 'cuts'
  /** 0..1 */
  volume: number
}

export interface Settings {
  /** 保留天数；0 表示不自动清理 */
  retentionDays: number
  /** 用户自定义脱敏关键词，命中即隐藏标题 */
  redactTerms: string[]
  /** 开机自启 */
  autoStart: boolean
  /** 用户手动暂停采样 */
  paused: boolean
  /** 项目规则；命中最先匹配的一条 */
  projects: ProjectRule[]
  /** 导演 HUD */
  hud: HudSettings
  /** 短于这个秒数的镜头自动算花絮；0 表示关闭 */
  autoExtraUnderSec: number
  /** 放映音效 */
  sound: SoundSettings
  /** 模型通道（故事线候选，v3） */
  ai: AiSettings
  /** 本地项目 AI（Ollama 分类与摘要，v5） */
  localAi: LocalAiSettings
  /** 采样与截图周期（秒）：2 / 5 / 10 */
  sampleIntervalSec: number
}

export const DEFAULT_SETTINGS: Settings = {
  retentionDays: 30,
  redactTerms: [],
  autoStart: false,
  paused: false,
  projects: [],
  hud: { visible: true, x: null, y: null },
  autoExtraUnderSec: 0,
  sound: { mode: 'projector', volume: 0.35 },
  ai: { enabled: false, baseUrl: '', model: '', apiKey: '' },
  localAi: {
    enabled: true,
    classify: {
      baseUrl: 'http://127.0.0.1:11434',
      model: 'd1-omni:600m',
      timeoutMs: 60_000,
      minConfidence: 0.5
    },
    summarize: {
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3-vl:2b',
      timeoutMs: 120_000,
      summaryWindowMin: 15
    }
  },
  sampleIntervalSec: 5
}

export const AUTO_EXTRA_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 0, label: '不自动标记' },
  { value: 3, label: '3 秒以下' },
  { value: 10, label: '10 秒以下' },
  { value: 30, label: '30 秒以下' }
] as const

/** 采样与截图周期：更短 = 素材更密、截图更多（每周期一张）。 */
export const SAMPLE_INTERVAL_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 2, label: '2 秒' },
  { value: 5, label: '5 秒' },
  { value: 10, label: '10 秒' }
] as const

/** 摘要回看窗口：项目切换时为旧项目取最近这么久的截图与标题。 */
export const SUMMARY_WINDOW_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 10, label: '10 分钟' },
  { value: 15, label: '15 分钟' },
  { value: 20, label: '20 分钟' }
] as const

export const RETENTION_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
  { value: 365, label: '365 天' },
  { value: 0, label: '不自动清理' }
] as const

/** 内置脱敏关键词，与规格 R10.2 一致。界面只展示，不可在界面编辑。 */
export const BUILTIN_REDACT_TERMS: readonly string[] = [
  '1password',
  'keepass',
  'bitwarden',
  'lastpass',
  'incognito',
  'inprivate',
  '隐私',
  'bank',
  '银行',
  '网银',
  '支付',
  'wallet'
] as const

export const REDACTED_TITLE = '[已隐藏]'
