import { copyFileSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AUTO_EXTRA_OPTIONS,
  DEFAULT_SETTINGS,
  RETENTION_OPTIONS,
  SAMPLE_INTERVAL_OPTIONS,
  SUMMARY_WINDOW_OPTIONS,
  type AiSettings,
  type HudSettings,
  type LocalAiModelSettings,
  type LocalAiSettings,
  type ProjectRule,
  type Settings,
  type SoundSettings
} from '../../shared/settings'
import { describeError } from '../errors'

const RETENTION_VALUES: readonly number[] = RETENTION_OPTIONS.map((option) => option.value)
/** 自动花絮阈值只接受这几个值（0 = 关闭）。 */
const AUTO_EXTRA_VALUES: readonly number[] = AUTO_EXTRA_OPTIONS.map((option) => option.value)
/** 采样/截图周期只接受这几个值。 */
const SAMPLE_INTERVAL_VALUES: readonly number[] = SAMPLE_INTERVAL_OPTIONS.map((option) => option.value)
/** 摘要回看窗口只接受这几个值（分钟）。 */
const SUMMARY_WINDOW_VALUES: readonly number[] = SUMMARY_WINDOW_OPTIONS.map((option) => option.value)
/** 本地 AI 请求超时上下界（毫秒）。 */
const MIN_AI_TIMEOUT_MS = 5_000
const MAX_AI_TIMEOUT_MS = 120_000
/** 本地项目 AI 只允许 loopback 主机。 */
const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]']
const SOUND_MODES: readonly SoundSettings['mode'][] = ['projector', 'cuts']
const MAX_TERM_LENGTH = 64
const MAX_TERMS = 100
const MAX_PROJECTS = 20
const MAX_PROJECT_NAME = 32
const MAX_PROJECT_TERMS = 20
const MAX_BASE_URL = 512
const MAX_MODEL = 64
const MAX_API_KEY = 256
const HTTP_URL = /^https?:\/\/[^\s]+$/i

function normalizeRetention(value: unknown, fallback: number): number {
  return typeof value === 'number' && RETENTION_VALUES.includes(value) ? value : fallback
}

/** 自动花絮阈值：只认白名单里的秒数，其它值回落到上一份合法值。 */
function normalizeAutoExtra(value: unknown, fallback: number): number {
  return typeof value === 'number' && AUTO_EXTRA_VALUES.includes(value) ? value : fallback
}

/** 采样/截图周期：只认 2/5/10 秒。 */
function normalizeSampleInterval(value: unknown, fallback: number): number {
  return typeof value === 'number' && SAMPLE_INTERVAL_VALUES.includes(value) ? value : fallback
}

/** 本地项目 AI 基址必须是 loopback http(s)；空串表示未配置。 */
function isLoopbackUrl(value: string): boolean {
  try {
    return LOOPBACK_HOSTS.includes(new URL(value).hostname)
  } catch {
    return false
  }
}

/** 音量夹到 0..1，并保留两位小数。 */
function normalizeVolume(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100
}

/** 音效：mode 只接受 projector/cuts，volume 夹紧；不是对象时返回 null（调用方回落）。 */
function normalizeSound(value: unknown, base: SoundSettings): SoundSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const mode =
    typeof record.mode === 'undefined'
      ? base.mode
      : SOUND_MODES.includes(record.mode as SoundSettings['mode'])
        ? (record.mode as SoundSettings['mode'])
        : base.mode
  return { mode, volume: normalizeVolume(record.volume, base.volume) }
}

function normalizeBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'undefined' ? fallback : Boolean(value)
}

/** trim、去空、单条 ≤64 字符、不区分大小写去重、最多 100 条；不是数组时返回 null。 */
function normalizeTerms(value: unknown, limit = MAX_TERMS): string[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const terms: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const term = item.trim().slice(0, MAX_TERM_LENGTH)
    if (term.length === 0) continue
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    terms.push(term)
    if (terms.length >= limit) break
  }
  return terms
}

/**
 * 项目规则：名称 trim 后 1–32 字、同名保留第一条、关键词去空去重且最多 20 条、
 * 没有关键词的规则丢掉、整体最多 20 条。不是数组时返回 null（调用方回落到上一份值）。
 */
function normalizeProjects(value: unknown): ProjectRule[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const projects: ProjectRule[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (typeof record.name !== 'string') continue
    const name = record.name.trim().slice(0, MAX_PROJECT_NAME)
    if (name.length === 0) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    const terms = normalizeTerms(record.terms, MAX_PROJECT_TERMS)
    if (!terms || terms.length === 0) continue
    seen.add(key)
    projects.push({ name, terms })
    if (projects.length >= MAX_PROJECTS) break
  }
  // 整个数组里一条都没活下来（而不是显式传空数组）：当坏值处理，让调用方回落到上一份。
  if (projects.length === 0 && value.length > 0) return null
  return projects
}

/** HUD 坐标：缺省沿用 base；显式传了但不是有限数就当没拖过（null）。 */
function normalizeHudCoord(value: unknown, fallback: number | null): number | null {
  if (typeof value === 'undefined') return fallback
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** HUD 设置：不是对象则不接管（返回 null，调用方回落）；visible 用 Boolean()，坐标只收有限数。 */
function normalizeHud(value: unknown, base: HudSettings): HudSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  return {
    visible: normalizeBool(record.visible, base.visible),
    x: normalizeHudCoord(record.x, base.x),
    y: normalizeHudCoord(record.y, base.y)
  }
}

/** 单行文本：去控制字符、trim、截断到上限。 */
function normalizeLine(value: unknown, limit: number, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, limit)
  return clean
}

/**
 * 模型通道：baseUrl 必须是 http(s) 绝对地址，否则回落到上一份合法值；
 * 其余字段只做单行化与截断，允许为空（空表示未配置，不启用）。
 */
function normalizeAi(value: unknown, base: AiSettings): AiSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const rawUrl = normalizeLine(record.baseUrl, MAX_BASE_URL, base.baseUrl)
  // 空串是合法的“未配置”；非空就必须是 http(s) 绝对地址。
  const baseUrl = rawUrl.length === 0 || HTTP_URL.test(rawUrl) ? rawUrl : base.baseUrl
  return {
    enabled: normalizeBool(record.enabled, base.enabled),
    baseUrl,
    model: normalizeLine(record.model, MAX_MODEL, base.model),
    apiKey: normalizeLine(record.apiKey, MAX_API_KEY, base.apiKey)
  }
}

/**
 * 本地项目 AI（v5.1 双模型）：baseUrl 非空时必须同时满足 http(s) 与 loopback；
 * timeoutMs 夹到 5s–120s；minConfidence 夹到 0–1。
 * 旧扁平字段迁移：
 * - v5 单模型 { baseUrl, model, timeoutMs, summaryWindowMin } → summarize（旧值通常是 chat 模型）；
 * - v5.1 早期扁平 { classifyModel, summaryModel, keepAliveSec } → 分别并入 classify/summarize（keepAliveSec 废弃）。
 * 嵌套块（classify/summarize）存在时逐字段覆盖迁移结果，旧值不丢失。
 */
function normalizeLocalAi(value: unknown, base: LocalAiSettings): LocalAiSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>

  // 旧扁平字段（存在时作为迁移基值）
  const legacyBaseUrl = normalizeLine(record.baseUrl, MAX_BASE_URL, '')
  const legacyModel = normalizeLine(record.model, MAX_MODEL, '')
  const legacyClassifyModel = normalizeLine(record.classifyModel, MAX_MODEL, '')
  const legacySummaryModel = normalizeLine(record.summaryModel, MAX_MODEL, '')
  const legacyTimeout =
    typeof record.timeoutMs === 'number' && Number.isFinite(record.timeoutMs)
      ? Math.round(Math.min(MAX_AI_TIMEOUT_MS, Math.max(MIN_AI_TIMEOUT_MS, record.timeoutMs)))
      : null
  const legacyWindow =
    typeof record.summaryWindowMin === 'number' && SUMMARY_WINDOW_VALUES.includes(record.summaryWindowMin)
      ? record.summaryWindowMin
      : null

  const sharedUrl = legacyBaseUrl.length > 0 ? legacyBaseUrl : ''
  const classifyBase: LocalAiModelSettings = {
    baseUrl: sharedUrl || base.classify.baseUrl,
    model: legacyClassifyModel || base.classify.model,
    timeoutMs: legacyTimeout ?? base.classify.timeoutMs
  }
  const summarizeBase: LocalAiModelSettings = {
    baseUrl: sharedUrl || base.summarize.baseUrl,
    model: legacySummaryModel || legacyModel || base.summarize.model,
    timeoutMs: legacyTimeout ?? base.summarize.timeoutMs
  }

  const classify = normalizeModelSettings(record.classify, classifyBase)
  const summarize = normalizeModelSettings(record.summarize, summarizeBase)

  const classifyRecord =
    typeof record.classify === 'object' && record.classify !== null && !Array.isArray(record.classify)
      ? (record.classify as Record<string, unknown>)
      : null
  const summarizeRecord =
    typeof record.summarize === 'object' && record.summarize !== null && !Array.isArray(record.summarize)
      ? (record.summarize as Record<string, unknown>)
      : null

  const minConfidence =
    typeof classifyRecord?.minConfidence === 'number' && Number.isFinite(classifyRecord.minConfidence)
      ? Math.min(1, Math.max(0, classifyRecord.minConfidence))
      : base.classify.minConfidence
  const summaryWindowMin =
    typeof summarizeRecord?.summaryWindowMin === 'number' && SUMMARY_WINDOW_VALUES.includes(summarizeRecord.summaryWindowMin)
      ? summarizeRecord.summaryWindowMin
      : (legacyWindow ?? base.summarize.summaryWindowMin)

  return {
    enabled: normalizeBool(record.enabled, base.enabled),
    classify: { ...classify, minConfidence },
    summarize: { ...summarize, summaryWindowMin }
  }
}

/** 单个模型的配置块：loopback 白名单、模型名单行化、超时夹紧；不是对象时回落。 */
function normalizeModelSettings(value: unknown, base: LocalAiModelSettings): LocalAiModelSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ...base }
  const record = value as Record<string, unknown>
  const rawUrl = normalizeLine(record.baseUrl, MAX_BASE_URL, base.baseUrl)
  const baseUrl = rawUrl.length === 0 || (HTTP_URL.test(rawUrl) && isLoopbackUrl(rawUrl)) ? rawUrl : base.baseUrl
  const timeoutMs =
    typeof record.timeoutMs === 'number' && Number.isFinite(record.timeoutMs)
      ? Math.round(Math.min(MAX_AI_TIMEOUT_MS, Math.max(MIN_AI_TIMEOUT_MS, record.timeoutMs)))
      : base.timeoutMs
  return {
    baseUrl,
    model: normalizeLine(record.model, MAX_MODEL, base.model),
    timeoutMs
  }
}

/** 字段级回落：缺失或类型不符的字段取 base 的同名字段。 */
export function normalizeSettings(raw: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const record = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const terms = normalizeTerms(record.redactTerms)
  const projects = normalizeProjects(record.projects)
  const hud = normalizeHud(record.hud, base.hud)
  const sound = normalizeSound(record.sound, base.sound)
  const ai = normalizeAi(record.ai, base.ai)
  const localAi = normalizeLocalAi(record.localAi, base.localAi)
  return {
    retentionDays: normalizeRetention(record.retentionDays, base.retentionDays),
    redactTerms: terms ?? [...base.redactTerms],
    autoStart: normalizeBool(record.autoStart, base.autoStart),
    paused: normalizeBool(record.paused, base.paused),
    projects: projects ?? [...base.projects],
    hud: hud ?? { ...base.hud },
    autoExtraUnderSec: normalizeAutoExtra(record.autoExtraUnderSec, base.autoExtraUnderSec),
    sound: sound ?? { ...base.sound },
    ai: ai ?? { ...base.ai },
    localAi: localAi ?? { ...base.localAi },
    sampleIntervalSec: normalizeSampleInterval(record.sampleIntervalSec, base.sampleIntervalSec)
  }
}

/** `<root>/settings.json`。读时逐字段回落并写回修复结果；写时 tmp + rename 原子替换。 */
export class SettingsStore {
  private readonly file: string
  private cached: Settings | null = null

  constructor(private readonly root: string) {
    this.file = join(root, 'settings.json')
  }

  get(): Settings {
    if (this.cached) return this.cached
    let text: string | null = null
    try {
      // PowerShell 5.1 的 `Set-Content -Encoding utf8` 会带 BOM；不剥掉会解析失败、把设置静默重置。
      text = readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')
    } catch {
      text = null
    }
    let parsed: unknown = null
    let corrupt = false
    if (text !== null) {
      try {
        parsed = JSON.parse(text)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          parsed = null
          corrupt = true
        }
      } catch {
        parsed = null
        corrupt = true
      }
    }
    const settings = normalizeSettings(parsed)
    this.cached = settings
    // 损坏的文件先原样留一份：脱敏词被清空等于原本隐藏的标题从此明文落盘，不能只留个静默重置。
    if (corrupt) this.backupCorruptFile()
    // 文件缺失、损坏或字段被归一过：把修复后的结果写回，下次启动就是干净的。
    if (text === null || text.trim() !== JSON.stringify(settings)) this.writeQuietly(settings)
    return settings
  }

  /** 覆盖写之前把损坏的原文件复制一份 `settings.corrupt-<时间戳>.json`。 */
  private backupCorruptFile(): void {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    try {
      copyFileSync(this.file, join(this.root, `settings.corrupt-${stamp}.json`))
    } catch (error) {
      console.warn('[dayfilm] 损坏的设置文件未能备份', describeError(error))
    }
  }

  /** 写盘失败抛可读错误，由调用方决定怎么暴露。 */
  save(next: Settings): void {
    const normalized = normalizeSettings(next)
    const tmp = `${this.file}.tmp`
    try {
      mkdirSync(this.root, { recursive: true })
      writeFileSync(tmp, `${JSON.stringify(normalized)}\n`, 'utf8')
      renameSync(tmp, this.file)
      this.cached = normalized
    } catch (error) {
      try {
        unlinkSync(tmp)
      } catch {
        // 临时文件可能根本没写出来
      }
      throw new Error(`设置保存失败：${describeError(error)}`)
    }
  }

  /** 只接受白名单字段，返回落盘后的完整设置。 */
  update(patch: unknown): Settings {
    const current = this.get()
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return current
    const record = patch as Record<string, unknown>
    const terms = 'redactTerms' in record ? normalizeTerms(record.redactTerms) : null
    const projects = 'projects' in record ? normalizeProjects(record.projects) : null
    const hud = 'hud' in record ? normalizeHud(record.hud, current.hud) : null
    const sound = 'sound' in record ? normalizeSound(record.sound, current.sound) : null
    const ai = 'ai' in record ? normalizeAi(record.ai, current.ai) : null
    const localAi = 'localAi' in record ? normalizeLocalAi(record.localAi, current.localAi) : null
    const next: Settings = {
      retentionDays: normalizeRetention(record.retentionDays, current.retentionDays),
      redactTerms: terms ?? current.redactTerms,
      autoStart: normalizeBool(record.autoStart, current.autoStart),
      paused: normalizeBool(record.paused, current.paused),
      projects: projects ?? current.projects,
      hud: hud ?? { ...current.hud },
      autoExtraUnderSec: normalizeAutoExtra(record.autoExtraUnderSec, current.autoExtraUnderSec),
      sound: sound ?? { ...current.sound },
      ai: ai ?? { ...current.ai },
      localAi: localAi ?? { ...current.localAi },
      sampleIntervalSec: normalizeSampleInterval(record.sampleIntervalSec, current.sampleIntervalSec)
    }
    this.save(next)
    return next
  }

  private writeQuietly(settings: Settings): void {
    try {
      this.save(settings)
    } catch (error) {
      // 读路径不能因为磁盘只读而启动不了；写入有错留给后续 update 暴露。
      console.warn('[dayfilm] 设置文件写回失败', describeError(error))
    }
  }
}
