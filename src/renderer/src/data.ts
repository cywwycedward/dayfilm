/**
 * 数据入口。唯一一条规则：window.dayfilm 不存在时用本地 mock，
 * 这样界面可以脱离主进程独立开发和演示。
 */
import type { DayfilmApi, Project } from '../../shared/ipc'
import { matchProject } from '../../shared/projects'
import { DEFAULT_SETTINGS, type Settings } from '../../shared/settings'
import { storyCandidates, type StorySuggestions } from '../../shared/stories'
import type { DayRollup, EpisodeRef, LiveState, SceneMark, SearchHit, SearchOutcome, AiOpStats } from '../../shared/types'
import { buildMockDay, buildMockLive, mockDates } from './mock'
import { fmtClock, fmtDuration, isoDate, startOfDay } from './lib/time'
import { formatEdl } from './lib/edl'
import { mondayOf, weekDates } from './lib/week-film'

export interface DayfilmSource {
  readonly mode: 'live' | 'mock'
  listDays(): Promise<string[]>
  getDay(date: string): Promise<DayRollup>
  live(): Promise<LiveState>
  search(query: string): Promise<SearchOutcome>
  /** 所查看日期的锚点上一次出现的镜头；没有命中返回 null。 */
  previousEpisode(date: string): Promise<EpisodeRef | null>
  /** 返回供提示语展示的路径或说明。 */
  exportScreenplay(date: string): Promise<string>
  getSettings(): Promise<Settings>
  /** 只提交改动的字段，返回落盘后的完整设置。 */
  setSettings(patch: Partial<Settings>): Promise<Settings>
  /** 导演手记；没有时返回空串。 */
  getNote(date: string): Promise<string>
  setNote(date: string, text: string): Promise<string>
  /** 把 base64 PNG 存到用户选择的路径；返回空串表示用户取消。 */
  saveImage(defaultName: string, pngBase64: string): Promise<string>
  /** 导出 CMX3600 EDL；返回落盘路径或说明，空串表示取消。 */
  exportEdl(date: string): Promise<string>
  /** 标记花絮 / 正片；传 null 清除。返回更新后的当天汇总。 */
  setMark(date: string, startMs: number, mark: SceneMark | null): Promise<DayRollup>
  /** 导出剧本 PDF；返回落盘路径，空串表示取消。 */
  exportPdf(date: string): Promise<{ path: string }>
  /** 显隐导演 HUD；返回切换后的状态。 */
  setHud(visible: boolean): Promise<boolean>
  /** 故事线候选（纯规则）。 */
  suggestStories(): Promise<StorySuggestions>
  /** 用户点按钮时让模型补充候选。 */
  aiStories(): Promise<StorySuggestions>
  /** 设置页的“测试连接”。 */
  aiProbe(): Promise<{ ok: boolean; detail: string }>
  /** 真正退出应用。 */
  quit(): Promise<void>
  onTick(cb: (state: LiveState) => void): () => void
  /** 列出所有项目。 */
  listProjects(): Promise<Project[]>
  /** 创建项目。 */
  createProject(name: string, description: string): Promise<number>
  /** 更新项目。 */
  updateProject(id: number, name: string, description: string): Promise<void>
  /** 删除项目。 */
  deleteProject(id: number): Promise<void>
  /** 分类模型的“测试连接”。 */
  localAiProbe(config: { baseUrl: string; model: string; timeoutMs: number }): Promise<{ ok: boolean; detail: string }>
  /** 摘要模型的“测试连接”。 */
  summaryAiProbe(config: { baseUrl: string; model: string; timeoutMs: number }): Promise<{ ok: boolean; detail: string }>
  /** 截图目录占用。 */
  screenshotStats(): Promise<{ files: number; bytes: number }>
  /** 删除全部截图。 */
  clearScreenshots(): Promise<{ removed: number; bytes: number }>
  /** 今日 AI 调用统计。 */
  aiStats(): Promise<{ classify: AiOpStats; summarize: AiOpStats }>
}

/**
 * 新版 preload 才有的通道：缺失时给出可读错误，而不是假装保存成功。
 * 这样旧构建下打开设置面板会看到明确提示，界面不会崩。
 */
function missing(name: string): Promise<never> {
  return Promise.reject(new Error(`当前构建未暴露 ${name} 接口，重启应用后再试`))
}

function liveSource(api: DayfilmApi): DayfilmSource {
  // 预加载脚本可能落后于 shared 契约，按运行时实际暴露的成员判断
  const exposed = api as Partial<DayfilmApi>
  return {
    mode: 'live',
    listDays: () => api.listDays(),
    getDay: (date) => api.getDay(date),
    live: () => api.live(),
    search: (query) => api.search(query),
    previousEpisode: (date) => exposed.previousEpisode?.(date) ?? missing('previousEpisode'),
    exportScreenplay: async (date) => (await api.exportScreenplay(date)).path,
    getSettings: () => exposed.getSettings?.() ?? missing('getSettings'),
    setSettings: (patch) => exposed.setSettings?.(patch) ?? missing('setSettings'),
    getNote: (date) => exposed.getNote?.(date) ?? missing('getNote'),
    setNote: (date, text) => exposed.setNote?.(date, text) ?? missing('setNote'),
    saveImage: async (defaultName, pngBase64) =>
      (await (exposed.saveImage?.(defaultName, pngBase64) ?? missing('saveImage'))).path,
    exportEdl: async (date) => (await (exposed.exportEdl?.(date) ?? missing('exportEdl'))).path,
    setMark: (date, startMs, mark) => exposed.setMark?.(date, startMs, mark) ?? missing('setMark'),
    exportPdf: (date) => exposed.exportPdf?.(date) ?? missing('exportPdf'),
    setHud: async (visible) => (await (exposed.setHud?.(visible) ?? missing('setHud'))).visible,
    suggestStories: () => exposed.suggestStories?.() ?? missing('suggestStories'),
    aiStories: () => exposed.aiStories?.() ?? missing('aiStories'),
    aiProbe: () => exposed.aiProbe?.() ?? missing('aiProbe'),
    quit: () => exposed.quit?.() ?? missing('quit'),
    onTick: (cb) => api.onTick(cb),
    listProjects: () => exposed.listProjects?.() ?? missing('listProjects'),
    createProject: (name, description) => exposed.createProject?.(name, description) ?? missing('createProject'),
    updateProject: (id, name, description) => exposed.updateProject?.(id, name, description) ?? missing('updateProject'),
    deleteProject: (id) => exposed.deleteProject?.(id) ?? missing('deleteProject'),
    localAiProbe: (config) => exposed.localAiProbe?.(config) ?? missing('localAiProbe'),
    summaryAiProbe: (config) => exposed.summaryAiProbe?.(config) ?? missing('summaryAiProbe'),
    screenshotStats: () => exposed.screenshotStats?.() ?? missing('screenshotStats'),
    clearScreenshots: () => exposed.clearScreenshots?.() ?? missing('clearScreenshots'),
    aiStats: () => exposed.aiStats?.() ?? missing('aiStats')
  }
}

export function screenplay(day: DayRollup): string {
  const lines = [`# ${day.date} 剧本`, '']
  for (const scene of day.scenes) {
    const label = scene.kind === 'intermission' ? '中场休息' : scene.exe
    const title = scene.title.length > 0 ? scene.title : '—'
    lines.push(
      `- ${fmtClock(scene.start)}–${fmtClock(scene.end)} · ${label} · ${title} · ${fmtDuration(scene.seconds)}`
    )
  }
  lines.push('', `题材：${day.verdict.label}。${day.verdict.note}`)
  return `${lines.join('\n')}\n`
}

/**
 * mock 的设置只存在内存里，行为与真实设置一致，便于自查与演示。
 * ?mock=error | storage | burst 是自查入口：采集错误 / 写入异常 / 密集长列表。
 */
function mockSource(): DayfilmSource {
  // ?mock=error+storage+burst 可组合：自查采集错误 / 写入异常 / 500+ 行长列表
  const modes = new Set(
    (new URLSearchParams(window.location.search).get('mock') ?? '')
      .split(/[+,\s]+/)
      .filter(Boolean)
  )
  const captureError = modes.has('error') ? '采样子进程已退出（代码 1），30 秒后重试' : null
  const storageError = modes.has('storage')
    ? '写入 days\\2026-11-22.jsonl 失败（磁盘空间不足），采样已转入内存缓冲并重试'
    : null
  const dense = modes.has('burst')
  // ?mock=fresh 模拟首次运行：当天还没有任何镜头（引导卡片自查用）
  const fresh = modes.has('fresh')
  const readonly = modes.has('readonly')
  // ?mock=sparse 让较早的几天没有采样，用来验收“点没有数据的天”
  const sparse = modes.has('sparse')
  // mock 默认给三条项目规则，周视图的故事线与主角切换才有内容
  let settings: Settings = {
    ...DEFAULT_SETTINGS,
    redactTerms: [],
    projects: [
      // 顺序有意义：命中取第一条，设计类先·排，避免被标题里的 "Dayfilm" 抢走
      { name: '设计', terms: ['figma', 'notion'] },
      { name: 'Dayfilm', terms: ['dayfilm', 'visual studio code'] },
      { name: '阅读', terms: ['mdn', 'github', '文档'] }
    ]
  }
  const notes = new Map<string, string>()
  // 导演剪辑标记：`${date}|${start}` → { mark, source }；source 由 mock 按阈值推断（主进程侧同理）
  const marks = new Map<string, { mark: SceneMark; source: 'manual' | 'auto' }>()

  const applyMarks = (date: string, base: DayRollup): DayRollup => {
    if (marks.size === 0) return base
    let touched = false
    const scenes = base.scenes.map((scene) => {
      const entry = marks.get(`${date}|${scene.start}`)
      if (entry === undefined) return scene
      touched = true
      return { ...scene, mark: entry.mark, markSource: entry.source }
    })
    if (!touched) return base
    const featureMs = scenes
      .filter((scene) => scene.mark !== 'extra')
      .reduce((sum, scene) => sum + scene.seconds * 1000, 0)
    const extraMs = scenes
      .filter((scene) => scene.mark === 'extra')
      .reduce((sum, scene) => sum + scene.seconds * 1000, 0)
    return { ...base, scenes, featureMs, extraMs }
  }

  const today = (): string => isoDate(Date.now())
  // ?mock=sparse 让本周周一到周三没有采样，用来验收“无记录”整列
  const sparseDates = sparse ? new Set(weekDates(mondayOf(today())).slice(0, 3)) : new Set<string>()
  const dayFor = (date: string): DayRollup => {
    if (fresh) return applyMarks(date, buildMockDay(date, startOfDay(date)))
    if (sparseDates.has(date)) return applyMarks(date, buildMockDay(date, startOfDay(date)))
    const end = date === today() ? Date.now() : startOfDay(date) + 22 * 3_600_000
    return applyMarks(date, buildMockDay(date, end, { dense }))
  }
  const liveNow = (): LiveState => {
    if (fresh) {
      const live = buildMockLive(today(), startOfDay(today()), {
        captureError,
        storageError,
        paused: settings.paused,
        dense
      })
      return { ...live, day: applyMarks(live.day.date, live.day) }
    }
    const live = buildMockLive(today(), Date.now(), {
      captureError,
      storageError,
      paused: settings.paused,
      dense
    })
    return { ...live, day: applyMarks(live.day.date, live.day) }
  }
  const clone = (value: Settings): Settings => ({
    ...value,
    redactTerms: [...value.redactTerms],
    projects: value.projects.map((rule) => ({ name: rule.name, terms: [...rule.terms] })),
    hud: { ...value.hud }
  })

  /** 演示用的上一集：口径与主进程一致（原始标题相同 / 同一项目），逐日向前找。 */
  const previousEpisodeFor = (date: string): EpisodeRef | null => {
    const anchor = dayFor(date).longestShot
    if (anchor === null) return null
    const project = matchProject(anchor, settings.projects)
    const earlier = mockDates(Date.now())
      .filter((item) => item < date)
      .reverse()
    for (const candidate of earlier) {
      const matches = dayFor(candidate).scenes.filter(
        (scene) =>
          scene.kind === 'shot' &&
          ((anchor.title.length > 0 && scene.title === anchor.title) ||
            (project !== null && matchProject(scene, settings.projects) === project))
      )
      const hit = matches[matches.length - 1]
      if (hit) {
        return {
          date: candidate,
          start: hit.start,
          exe: hit.exe,
          title: hit.title,
          seconds: hit.seconds,
          match: hit.title === anchor.title ? 'title' : 'project',
          project: matchProject(hit, settings.projects)
        }
      }
    }
    return null
  }

  return {
    mode: 'mock',
    listDays: async () => mockDates(Date.now()),
    getDay: async (date) => dayFor(date),
    live: async () => liveNow(),
    previousEpisode: async (date) => previousEpisodeFor(date),
    search: async (query) => {
      const needle = query.trim().toLowerCase()
      const dates = mockDates(Date.now())
      const hits: SearchHit[] = []
      if (needle.length > 0) {
        for (const date of dates) {
          for (const scene of dayFor(date).scenes) {
            if (scene.kind !== 'shot') continue
            if (
              scene.title.toLowerCase().includes(needle) ||
              scene.exe.toLowerCase().includes(needle)
            ) {
              hits.push({ scene, reason: { tokens: [needle], dates: [] } })
            }
          }
        }
      }
      return {
        hits: hits.sort((a, b) => b.scene.start - a.scene.start).slice(0, 200),
        coverage: 'full',
        retainedFrom: dates[0] ?? null
      }
    },
    exportScreenplay: async (date) => {
      const name = `dayfilm-${date}.md`
      const url = URL.createObjectURL(new Blob([screenplay(dayFor(date))], { type: 'text/markdown' }))
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      return `${name}（演示环境：浏览器下载）`
    },
    getSettings: async () => clone(settings),
    setSettings: async (patch) => {
      // ?mock=readonly 用来预览保存失败路径（面板内报错、不假装成功）
      if (readonly) throw new Error('演示环境：设置只读，写入被拒绝')
      settings = clone({ ...settings, ...patch })
      return clone(settings)
    },
    getNote: async (date) => notes.get(date) ?? '',
    setNote: async (date, text) => {
      if (readonly) throw new Error('演示环境：手记只读，写入被拒绝')
      const value = text.slice(0, 200)
      // 清空就是删掉这一天的键，不写空串
      if (value.length === 0) notes.delete(date)
      else notes.set(date, value)
      return value
    },
    saveImage: async (defaultName, pngBase64) => {
      const binary = atob(pngBase64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
      const link = document.createElement('a')
      link.href = url
      link.download = defaultName
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      return `${defaultName}（演示环境：浏览器下载）`
    },
    quit: async () => {
      // 演示环境不真的退出，界面会提示这一点
    },
    exportEdl: async (date) => {
      const name = `dayfilm-${date}.edl`
      const text = formatEdl(dayFor(date))
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      return `${name}（演示环境：浏览器下载）`
    },
    // 演示环境不生成 PDF；界面据此提示“演示环境不支持导出 PDF”
    exportPdf: async () => ({ path: '' }),
    setHud: async (visible) => {
      if (readonly) throw new Error('演示环境：设置只读，写入被拒绝')
      settings = clone({ ...settings, hud: { ...settings.hud, visible } })
      return visible
    },
    suggestStories: async () => ({
      candidates: storyCandidates(mockDates(Date.now()).slice(0, 30).map(dayFor), settings.projects),
      failure: null
    }),
    // 演示环境没有模型通道：保留规则候选，“未配置”是可展示的失败说明
    aiStories: async () => ({
      candidates: storyCandidates(mockDates(Date.now()).slice(0, 30).map(dayFor), settings.projects),
      failure: { kind: 'not-configured', detail: '演示环境不支持模型' }
    }),
    aiProbe: async () => ({ ok: false, detail: '演示环境不支持模型' }),
    setMark: async (date, startMs, mark) => {
      const key = `${date}|${startMs}`
      if (mark === null) {
        marks.delete(key)
      } else {
        const scene = dayFor(date).scenes.find((item) => item.start === startMs)
        const threshold = settings.autoExtraUnderSec
        const auto = mark === 'extra' && threshold > 0 && scene !== undefined && scene.seconds < threshold
        marks.set(key, { mark, source: auto ? 'auto' : 'manual' })
      }
      return dayFor(date)
    },
    onTick: (cb) => {
      const timer = window.setInterval(() => cb(liveNow()), 2000)
      return () => window.clearInterval(timer)
    },
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('演示环境：不支持项目管理')
    },
    updateProject: async () => {
      throw new Error('演示环境：不支持项目管理')
    },
    deleteProject: async () => {
      throw new Error('演示环境：不支持项目管理')
    },
    localAiProbe: async () => ({ ok: false, detail: '演示环境：不支持本地 AI' }),
    summaryAiProbe: async () => ({ ok: false, detail: '演示环境：不支持本地 AI' }),
    screenshotStats: async () => ({ files: 0, bytes: 0 }),
    clearScreenshots: async () => ({ removed: 0, bytes: 0 }),
    aiStats: async () => ({
      classify: { count: 0, success: 0, fail: 0, totalMs: 0, avgMs: null },
      summarize: { count: 0, success: 0, fail: 0, totalMs: 0, avgMs: null }
    })
  }
}

export function createSource(): DayfilmSource {
  const api: DayfilmApi | undefined = typeof window === 'undefined' ? undefined : window.dayfilm
  return api ? liveSource(api) : mockSource()
}
