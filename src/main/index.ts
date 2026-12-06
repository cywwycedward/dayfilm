import { app, BrowserWindow, dialog, globalShortcut, ipcMain, powerMonitor, session } from 'electron'
import { readdirSync, rmSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '../shared/ipc'
import type { Settings } from '../shared/settings'
import { storyCandidates, type StorySuggestions } from '../shared/stories'
import type { AiOpStats, DayRollup, LiveState, Sample, ScreenplayExport } from '../shared/types'
import { aiConfigured, probeModel, suggestStoriesWithModel } from './ai'
import { probeDecision } from './decision-client'
import { probeSummary } from './summary-client'
import { CaptureCoordinator } from './coordinator'
import { createCoordinator } from './coordinator/factory'
import { migrateProjectRules } from './migrations/project-rules'
import { projectsToRules } from './migrations/project-rules'
import { loginItemSettings } from './autostart'
import { createCapture, resolveCaptureScript, type Capture } from './capture'
import { parseEdlDate, writeEdlFile } from './edl'
import { describeError, describeWriteError } from './errors'
import { ensureExtension, ensureMarkdownPath } from './export'
import { createHud, hudPagePath, type HudHandle } from './hud'
import { createIngest, type IngestResult } from './ingest'
import {
  GUARDED_CHANNELS,
  MAXIMIZED_CHANGED_CHANNEL,
  PROJECTION_TOGGLE_CHANNEL,
  SEND_CHANNELS,
  WINDOW_CHANNELS,
  createHandlers,
  createSendHandlers,
  createWindowHandlers,
  parseDayRequest,
  type GuardedChannel,
  type GuardedHandler,
  type SendChannel,
  type WindowChannel
} from './ipc'
import { SqliteStore } from './store/sqlite'
import { MarksStore } from './marks'
import { NotesStore } from './notes'
import { buildScriptHtml } from './pdf'
import { writePdf } from './pdf/render'
import { buildDayRollup, liveScene, renderScreenplay } from './reel'
import { DayCache } from './reel/cache'
import { previousEpisode } from './reel/previous-episode'
import { searchOutcome } from './reel/search'
import { resolveResource } from './resources'
import { cleanupExpired } from './retention'
import { MAX_BASE64_LENGTH, decodePngBase64, sanitizeImageName } from './save-image'
import { isLocalRequest, isTrustedFrameUrl, isTrustedSenderInfo, type TrustedOrigin } from './security'
import { SettingsStore } from './settings'
import { registerShortcuts, type ShortcutResult } from './shortcuts'
import { DayStore, localDate } from './store'
import { WriteBuffer } from './store/buffer'
import { migrate, needsMigration, formatMigrationResult } from './store/migration'
import { createTray, type TrayHandle } from './tray'
import { bindMaximizeEvents, createWindowActions } from './window-chrome'
import type { TrayState } from './tray/tooltip'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
/** 故事线候选最多回看最近 30 天（规格 S1.2）。 */
const SUGGEST_DAYS = 30
/** 确定性候选与模型候选合并后的上限。 */
const SUGGEST_LIMIT = 12
const TICK_MS = 2000
const DAY_MS = 86_400_000
/** 单日文件超过这个体积就提示（规格 R14.3）。 */
const DAY_FILE_LIMIT_BYTES = 64 * 1024 * 1024
/** 每这么多条采样检查一次文件体积（约 5 分钟）。 */
const SIZE_CHECK_APPENDS = 150
/** 自身进程名：开发时是 electron，打包后是 dayfilm（与采集脚本的 ProcessName 同源）。 */
const SELF_EXE = basename(process.execPath, '.exe')

let settings: SettingsStore
let notes: NotesStore
let marks: MarksStore
let store: DayStore
let sqliteStore: SqliteStore
let cache: DayCache
let coordinator: CaptureCoordinator | null = null
let writeBuffer: WriteBuffer | null = null
let capture: Capture | null = null
let hud: HudHandle | null = null
let shortcuts: ShortcutResult | null = null
let shortcutWarning: string | null = null
let tray: TrayHandle | null = null
let mainWindow: BrowserWindow | null = null
let tickTimer: NodeJS.Timeout | null = null
let isQuitting = false
let status = { capturing: false, error: null as string | null }

/** 无边框窗口的三个按钮：目标是主窗口；窗口不存在（例如退出中）时静默忽略。 */
const windowActions = createWindowActions(() => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null))
let writeError: string | null = null
let sizeWarning: string | null = null
let retentionError: string | null = null
let appendCount = 0
/** 托盘建不起来时必须让窗口可见，否则 --hidden 会留下无窗口无托盘的进程。 */
let forceShowWindow = false
let ingest: ((raw: Sample) => IngestResult) | null = null

function todayKey(): string {
  return localDate(Date.now())
}

function storageError(): string | null {
  return writeError ?? retentionError ?? sizeWarning
}

function isPaused(): boolean {
  return settings.get().paused
}

/** 保留期内的日期（规格 R11.3）：即使清理失败，也不把过期日期给界面。 */
function keptDays(): string[] {
  const days = store.listDays()
  const retention = settings.get().retentionDays
  if (retention <= 0) return days
  const cutoff = localDate(Date.now() - retention * DAY_MS)
  return days.filter((date) => date >= cutoff)
}

/** Get settings with SQLite projects as the source of truth */
function getSettingsWithProjects(): Settings {
  const baseSettings = settings.get()
  const sqliteProjects = sqliteStore.listProjects()
  const projectRules = projectsToRules(sqliteProjects)
  return {
    ...baseSettings,
    projects: projectRules
  }
}

function rollupFor(date: string): DayRollup {
  return cache.rollup(date, Date.now())
}

/**
 * 给 rollup 的 scenes 补充 SQLite 的 projectId 与 summary（迁移后新增的采样只在 SQLite）。
 * 按 scene.start 匹配 sample.t，scene 来自 JSONL 聚合，项目分类与摘要来自 SQLite。
 */
function enrichRollupWithSqlite(rollup: DayRollup): DayRollup {
  const samples = sqliteStore.readDaySamples(rollup.date)
  if (samples.length === 0) return rollup  // 还没迁移或这天没有采样

  // 按 t 建索引：scene.start 就是这个 run 的第一条采样的 t
  const projectByT = new Map<number, number | null>()
  for (const s of samples) {
    if (s.projectId !== null) projectByT.set(s.t, s.projectId)
  }

  // 给每个 scene 补充 projectId 与 summary
  const enriched = rollup.scenes.map((scene) => {
    const projectId = projectByT.get(scene.start) ?? null
    if (projectId === null) return scene

    const summary = sqliteStore.latestSummary(projectId)
    return { ...scene, projectId, summary }
  })

  return { ...rollup, scenes: enriched }
}

/** 候选与模型摘要都只看最近 30 天，按日期倒序取窗口。 */
function suggestDays(): DayRollup[] {
  return [...keptDays()]
    .sort()
    .reverse()
    .slice(0, SUGGEST_DAYS)
    .map(rollupFor)
}

/** 纯规则候选：不发网络请求，不写任何设置。 */
function suggestStories(): StorySuggestions {
  try {
    const rules = getSettingsWithProjects().projects
    return { candidates: storyCandidates(suggestDays(), rules), failure: null }
  } catch (error) {
    console.warn('[dayfilm] 读取最近 30 天失败', describeError(error))
    return { candidates: [], failure: { kind: 'read', detail: '读取最近 30 天失败' } }
  }
}

/** 用户点按钮：确定性候选 + 模型补充；模型失败时仍然返回确定性候选。 */
async function aiStories(): Promise<StorySuggestions> {
  const base = suggestStories()
  const ai = settings.get().ai
  if (!aiConfigured(ai)) return { candidates: base.candidates, failure: { kind: 'not-configured', detail: '模型通道未配置' } }
  const days = suggestDays()
  const outcome = await suggestStoriesWithModel(ai, days, getSettingsWithProjects().projects)
  const merged = [...base.candidates]
  for (const candidate of outcome.candidates) {
    const clash = merged.some((item) => item.term.includes(candidate.term) || candidate.term.includes(item.term))
    if (!clash) merged.push(candidate)
  }
  return { candidates: merged.slice(0, SUGGEST_LIMIT), failure: outcome.failure }
}

function liveState(): LiveState {
  const date = todayKey()
  const now = Date.now()
  const samples = cache.samples(date)
  const day = cache.rollup(date, now)

  // 当前项目与摘要来自 SQLite（分类链路写入），JSONL 采样不带项目字段
  let currentProject: { id: number; name: string } | null = null
  let currentSummary: string | null = null
  const daySamples = sqliteStore.readDaySamples(date)
  const latest = daySamples[daySamples.length - 1]
  if (latest && latest.projectId !== null) {
    const project = sqliteStore.getProject(latest.projectId)
    if (project) {
      currentProject = { id: project.id, name: project.name }
      currentSummary = sqliteStore.latestSummary(project.id)
    }
  }

  return {
    capturing: status.capturing,
    captureError: status.error,
    storageError: storageError(),
    paused: isPaused(),
    now,
    scene: liveScene(samples, day, date, now),
    day,
    currentProject,
    currentSummary,
    summaryLoading: coordinator?.isSummarizing() ?? false,
    aiEnabled: coordinator !== null
  }
}

function trayStateOf(state: LiveState): TrayState {
  return {
    paused: state.paused,
    captureError: state.captureError,
    storageError: state.storageError,
    hudVisible: settings.get().hud.visible,
    shortcutWarning,
    activeMs: state.day.activeMs
  }
}

function broadcast(): void {
  const state = liveState()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.tick, state)
  }
  tray?.setState(trayStateOf(state))
}

async function exportScreenplay(date: string): Promise<ScreenplayExport> {
  // 契约：非法日期返回空路径，由界面提示，不抛错。
  if (!DATE_PATTERN.test(date)) return { path: '' }
  const options = {
    defaultPath: `dayfilm-${date}.md`,
    filters: [{ name: 'Markdown', extensions: ['md'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused ? await dialog.showSaveDialog(focused, options) : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return { path: '' }
  // 用户手输 x.txt 也要落成 x.md（R15.3 固定扩展名）。
  const target = ensureMarkdownPath(result.filePath)
  try {
    // 手记与项目规则参与导出（规格 R23.4 / R26.1）
    const text = renderScreenplay(rollupFor(date), { note: notes.get(date), projects: getSettingsWithProjects().projects })
    await writeFile(target, text, 'utf8')
  } catch (error) {
    throw new Error(`剧本保存失败：${describeWriteError(error)}`)
  }
  return { path: target }
}

/** 海报/图片保存：界面把渲好的 PNG 交过来，主进程只负责校验、选路径、落盘。 */
async function saveImage(defaultName: unknown, pngBase64: unknown): Promise<{ path: string }> {
  if (typeof pngBase64 !== 'string' || pngBase64.length > MAX_BASE64_LENGTH) return { path: '' }
  const bytes = decodePngBase64(pngBase64)
  if (!bytes) return { path: '' }
  const options = {
    defaultPath: sanitizeImageName(defaultName),
    filters: [{ name: 'PNG', extensions: ['png'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused ? await dialog.showSaveDialog(focused, options) : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return { path: '' }
  const target = ensureExtension(result.filePath, 'png')
  try {
    await writeFile(target, bytes)
  } catch (error) {
    throw new Error(`海报保存失败：${describeWriteError(error)}`)
  }
  return { path: target }
}

/** EDL 导出（规格 R42）：日期校验 → 对话框 → 固定 .edl 扩展名 → 写盘。 */
async function exportEdl(rawDate: unknown): Promise<{ path: string }> {
  const date = parseEdlDate(rawDate)
  if (!date) return { path: '' }
  const options = {
    defaultPath: `dayfilm-${date}.edl`,
    filters: [{ name: 'CMX3600 EDL', extensions: ['edl'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused ? await dialog.showSaveDialog(focused, options) : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return { path: '' }
  const target = ensureExtension(result.filePath, 'edl')
  // 写盘失败抛可读错误；IPC 层会把 rejection 交给界面提示（不静默）
  await writeEdlFile(target, rollupFor(date))
  return { path: target }
}

/** 剧本 PDF 导出（规格 R53）：日期校验 → 对话框 → 固定 .pdf 扩展名 → 隐藏窗口打印 → 写盘。 */
async function exportPdf(rawDate: unknown): Promise<{ path: string }> {
  const date = parseEdlDate(rawDate)
  if (!date) return { path: '' }
  const options = {
    defaultPath: `dayfilm-${date}.pdf`,
    filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused ? await dialog.showSaveDialog(focused, options) : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return { path: '' }
  const target = ensureExtension(result.filePath, 'pdf')
  const html = buildScriptHtml(rollupFor(date), { note: notes.get(date), projects: getSettingsWithProjects().projects })
  await writePdf(html, target)
  return { path: target }
}

/**
 * 标记某天的一个镜头（花絮/正片/清除），返回重算后的当日汇总。
 * 标记变了就把该日从缓存剔除再重算，避免任何一处拿到旧快照。
 */
function setMarkAndRollup(date: unknown, startMs: unknown, mark: unknown): DayRollup {
  if (typeof date !== 'string' || !DATE_PATTERN.test(date)) throw new Error('标记日期不合法')
  if (typeof startMs !== 'number' || !Number.isFinite(startMs)) throw new Error('标记的镜头时刻不合法')
  if (mark !== null && mark !== 'feature' && mark !== 'extra') throw new Error('标记类型不合法')
  marks.set(date, startMs, mark)
  cache.invalidate(date)
  return rollupFor(date)
}

/** 显示/隐藏导演 HUD：界面与托盘共用一个实现，设置落盘后立即生效。 */
function setHudVisible(visible: unknown): { visible: boolean } {
  const next = Boolean(visible)
  const current = settings.get().hud
  if (current.visible !== next) applySettings({ hud: { ...current, visible: next } })
  hud?.setVisible(next)
  return { visible: next }
}

function rendererFileUrl(): string {
  return pathToFileURL(join(__dirname, '../renderer/index.html')).href
}

/** 打包版一律忽略 devserver 环境变量，外部注入的源不能成为可信来源（R15.2）。 */
function devServerUrl(): string | undefined {
  return app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
}

function trustedOrigin(): TrustedOrigin {
  return { devUrl: devServerUrl(), rendererFileUrl: rendererFileUrl() }
}

/** 只接受本应用窗口、本应用页面发起的调用（规格 R15.2）。invoke 与 send 事件共用。 */
function isTrustedSender(event: { sender: Electron.WebContents; senderFrame: Electron.WebFrameMain | null }): boolean {
  let frameUrl = ''
  try {
    frameUrl = event.senderFrame?.url ?? ''
  } catch {
    return false
  }
  return isTrustedSenderInfo(
    { frameUrl, hasWindow: Boolean(BrowserWindow.fromWebContents(event.sender)) },
    trustedOrigin()
  )
}

function handleIpc(channel: GuardedChannel | WindowChannel, handler: GuardedHandler): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!isTrustedSender(event)) {
      // 只记通道名，不记参数：参数里可能有窗口标题。
      console.warn(`[dayfilm] 拒绝不可信来源的 IPC：${channel}`)
      throw new Error('调用来源不可信')
    }
    return handler(...args)
  })
}

/** 单向 send 通道（如 HUD 单击）同样过来源守卫，不合法直接丢弃。 */
function listenIpc(channel: SendChannel, handler: GuardedHandler): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => {
    if (!isTrustedSender(event)) {
      console.warn(`[dayfilm] 拒绝不可信来源的 IPC：${channel}`)
      return
    }
    handler(...args)
  })
}

function registerIpc(): void {
  const handlers = createHandlers({
    getDay: (date) => {
      const request = parseDayRequest(date)
      if (request.kind === 'today') return enrichRollupWithSqlite(rollupFor(todayKey()))
      // 非法日期回填请求的日期，而不是写成今天
      if (request.kind === 'invalid') return buildDayRollup([], request.date, Date.now())
      return enrichRollupWithSqlite(rollupFor(request.date))
    },
    listDays: () => keptDays(),
    live: () => liveState(),
    search: (query) => searchOutcome(query, { retained: keptDays, day: rollupFor }),
    previousEpisode: (date) =>
      typeof date === 'string' && DATE_PATTERN.test(date)
        ? previousEpisode(date, { retained: keptDays, day: rollupFor, projects: () => getSettingsWithProjects().projects })
        : null,
    exportScreenplay: (date) => (typeof date === 'string' ? exportScreenplay(date) : { path: '' }),
    getSettings: () => getSettingsWithProjects(),
    setSettings: (patch) => applySettings(patch),
    getNote: (date) => (typeof date === 'string' && DATE_PATTERN.test(date) ? notes.get(date) : ''),
    setNote: (date, text) => {
      if (typeof date !== 'string' || !DATE_PATTERN.test(date) || typeof text !== 'string') return ''
      return notes.set(date, text)
    },
    saveImage: (defaultName, pngBase64) => saveImage(defaultName, pngBase64),
    exportEdl: (date) => exportEdl(date),
    exportPdf: (date) => exportPdf(date),
    setMark: (date, startMs, mark) => setMarkAndRollup(date, startMs, mark),
    suggestStories: () => suggestStories(),
    aiStories: () => aiStories(),
    aiProbe: () => probeModel(settings.get().ai),
    setHud: (visible) => setHudVisible(visible),
    quit: () => {
      quitApp()
    },
    listProjects: () => sqliteStore.listProjects(),
    createProject: (name, description) => {
      if (typeof name !== 'string' || typeof description !== 'string') {
        throw new Error('Invalid project data')
      }
      return sqliteStore.createProject(name, description)
    },
    updateProject: (id, name, description) => {
      if (typeof id !== 'number' || typeof name !== 'string' || typeof description !== 'string') {
        throw new Error('Invalid project data')
      }
      sqliteStore.updateProject(id, name, description)
    },
    deleteProject: (id) => {
      if (typeof id !== 'number') {
        throw new Error('Invalid project ID')
      }
      sqliteStore.deleteProject(id)
    },
    localAiProbe: (config) => classifyProbe(config),
    summaryAiProbe: (config) => summaryProbe(config),
    screenshotStats: () => screenshotUsage(),
    clearScreenshots: () => clearAllScreenshots(),
    aiStats: () => aiStatsToday()
  })
  // 通道清单是单一来源：新增通道却漏给守卫，tests/main/ipc.test.ts 会失败。
  for (const channel of Object.values(GUARDED_CHANNELS)) handleIpc(channel, handlers[channel])

  const sendHandlers = createSendHandlers({ hudOpen: () => showWindow() })
  for (const channel of Object.values(SEND_CHANNELS)) listenIpc(channel, sendHandlers[channel])

  // 无边框窗口的三个按钮：同样过来源守卫
  const windowHandlers = createWindowHandlers(windowActions)
  for (const channel of Object.values(WINDOW_CHANNELS)) handleIpc(channel, windowHandlers[channel])
}

/** 应用设置变更的副作用：暂停/继续采集、同步启动项、立即清理过期数据、HUD 显隐、本地 AI 接线。 */
function applySettings(patch: unknown): Settings {
  const before = settings.get()
  const next = settings.update(patch)
  if (next.hud.visible !== before.hud.visible) hud?.setVisible(next.hud.visible)
  if (next.paused !== before.paused) {
    if (next.paused) stopCapture()
    else startCapture()
  }
  if (next.autoStart !== before.autoStart) applyAutoStart(next.autoStart)
  if (next.retentionDays !== before.retentionDays) runRetention()
  // 自动花絮阈值影响所有已加载日期的汇总：改了就把缓存全清，下次读取按新规则算
  if (next.autoExtraUnderSec !== before.autoExtraUnderSec) cache.invalidate()
  // 本地项目 AI 配置变了就重建协调器（关闭/缺配置时停用）
  if (JSON.stringify(next.localAi) !== JSON.stringify(before.localAi)) {
    buildCoordinator()
  }
  // 采样/截图周期变了：重启采集进程带上新参数（暂停中则下次启动生效）
  if (next.sampleIntervalSec !== before.sampleIntervalSec && capture) {
    stopCapture()
    startCapture()
  }
  broadcast()
  return next
}

function applyAutoStart(openAtLogin: boolean): void {
  try {
    // portable 目标下 process.execPath 是 %TEMP% 副本，真正的 exe 在 PORTABLE_EXECUTABLE_FILE
    app.setLoginItemSettings(loginItemSettings(openAtLogin, process.env, process.execPath))
  } catch (error) {
    console.warn('[dayfilm] 写入开机自启失败', describeError(error))
  }
}

function runRetention(): void {
  const result = cleanupExpired(
    store,
    sqliteStore,
    app.getPath('userData'),
    settings.get().retentionDays,
    Date.now()
  )
  for (const date of result.removed) cache.invalidate(date)
  retentionError =
    result.errors.length > 0
      ? `清理过期数据失败（${result.errors[0].message}），${result.errors.length} 个日文件未能删除`
      : null
}

function checkDayFileSize(date: string): void {
  const bytes = store.sizeOf(date)
  sizeWarning =
    bytes > DAY_FILE_LIMIT_BYTES
      ? `今日数据已超过 64 MB（约 ${Math.round(bytes / (1024 * 1024))} MB），建议导出剧本后清理`
      : null
}

function onSample(raw: Sample): void {
  ingest?.(raw)
  // AI classification and screenshot capture in background
  if (coordinator) {
    const day = localDate(raw.t)
    void coordinator.handleSample(day, raw)
  }
}

/**
 * 构造（或停用）采集协调器：本地项目 AI 启用且两个模型都配置齐全时才接线。
 * 非 loopback 或其它配置错误会被客户端构造器拒绝，这里捕获后停用并告警。
 * 接线成功后预热两个模型（keep_alive -1 常驻），失败只记日志不阻塞启动。
 */
function buildCoordinator(): void {
  coordinator?.stop()
  coordinator = null
  try {
    coordinator = createCoordinator({
      userData: app.getPath('userData'),
      localAi: settings.get().localAi,
      store: sqliteStore
    })
    if (coordinator) {
      void coordinator.prewarm().catch((error) => {
        console.warn('[dayfilm] 本地模型预热失败', describeError(error))
      })
    }
  } catch (error) {
    coordinator = null
    console.warn('[dayfilm] 本地项目 AI 初始化失败，已停用', describeError(error))
  }
}

/** 测试分类（Decision）：最小 systemone 请求并检查 answers。 */
function classifyProbe(config: unknown): Promise<{ ok: boolean; detail: string }> {
  return probeDecision(parseProbeConfig(config))
}

/** 测试摘要（Vision Chat）：最小 chat 请求并检查返回文本。 */
function summaryProbe(config: unknown): Promise<{ ok: boolean; detail: string }> {
  return probeSummary(parseProbeConfig(config))
}

/** 测试连接的入参归一：baseUrl/model/timeoutMs，缺字段时交给探针报可读错误。 */
function parseProbeConfig(config: unknown): { baseUrl: string; model: string; timeoutMs: number } {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    return { baseUrl: '', model: '', timeoutMs: 30_000 }
  }
  const record = config as Record<string, unknown>
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : ''
  const model = typeof record.model === 'string' ? record.model.trim() : ''
  const timeoutMs =
    typeof record.timeoutMs === 'number' && Number.isFinite(record.timeoutMs) ? Math.round(record.timeoutMs) : 30_000
  if (!baseUrl || !model) {
    return { baseUrl: '', model: '', timeoutMs }
  }
  return { baseUrl, model, timeoutMs }
}

/** 截图目录占用：递归统计文件数与字节数。 */
function screenshotUsage(): { files: number; bytes: number } {
  const root = join(app.getPath('userData'), 'screenshots')
  let files = 0
  let bytes = 0
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        try {
          bytes += statSync(full).size
          files += 1
        } catch {
          // 单文件统计失败不影响整体
        }
      }
    }
  }
  try {
    walk(root)
  } catch {
    // 目录不存在：0 文件 0 字节
  }
  return { files, bytes }
}

/** 手动清理：删除全部截图文件与数据库记录。 */
function clearAllScreenshots(): { removed: number; bytes: number } {
  const before = screenshotUsage()
  try {
    rmSync(join(app.getPath('userData'), 'screenshots'), { recursive: true, force: true })
  } catch (error) {
    console.warn('[dayfilm] 清理截图目录失败', describeError(error))
  }
  sqliteStore.clearScreenshots()
  return { removed: before.files, bytes: before.bytes }
}

/** 今日（本地零点起）的 AI 调用统计。 */
function aiStatsToday(): { classify: AiOpStats; summarize: AiOpStats } {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  return sqliteStore.aiStatsSince(start.getTime())
}

function startCapture(): void {
  if (capture) return
  capture = createCapture({
    script: resolveCaptureScript({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath
    }),
    intervalMs: settings.get().sampleIntervalSec * 1000,
    onSample,
    onStatus(next) {
      status = next
    }
  })
  capture.start()
}

function stopCapture(): void {
  const current = capture
  capture = null
  current?.stop()
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    // 无边框：标题栏与窗口按钮由界面自绘（v2.1）。thickFrame 保证拖边缘仍能缩放，
    // roundedCorners 让 Win11 的圆角生效；背景色与界面一致，避免启动白闪。
    frame: false,
    thickFrame: true,
    roundedCorners: true,
    show: false,
    backgroundColor: '#0a0b0d',
    title: 'Dayfilm',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win

  // 最大化状态变化 → 界面换按钮图标
  const unbindMaximize = bindMaximizeEvents(win, (maximized) => {
    if (!win.isDestroyed()) win.webContents.send(MAXIMIZED_CHANGED_CHANNEL, maximized)
  })

  win.once('ready-to-show', () => {
    if (!startedHidden() || forceShowWindow) win.show()
  })

  // 除应用自身页面外一律不允许导航、不开新窗口（规格 R15.2）。
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedFrameUrl(url, trustedOrigin())) event.preventDefault()
  })

  // 关窗只收进托盘；真正退出走托盘"退出"或界面 quit 通道（规格 R12.1）。
  win.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    win.hide()
  })

  win.on('closed', () => {
    unbindMaximize()
    if (mainWindow === win) mainWindow = null
  })

  const devUrl = devServerUrl()
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function startedHidden(): boolean {
  return process.argv.includes('--hidden')
}

function quitApp(): void {
  isQuitting = true
  app.quit()
}

function installNetworkGuard(): void {
  // 回环 http(s)/ws(s) 只给开发模式的 vite HMR 用，打包后一律取消（R15.5）。
  const allowLoopback = devServerUrl() !== undefined
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isLocalRequest(details.url, { allowLoopback }) })
  })
}

function setupTray(): void {
  const paths = {
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath
  }
  try {
    tray = createTray({
      icons: {
        active: resolveResource('tray.png', paths),
        paused: resolveResource('tray-paused.png', paths),
        error: resolveResource('tray-error.png', paths)
      },
      state: trayStateOf(liveState()),
      actions: {
        open: () => showWindow(),
        togglePause: () => {
          applySettings({ paused: !isPaused() })
        },
        toggleHud: () => {
          setHudVisible(!settings.get().hud.visible)
        },
        quit: () => quitApp()
      }
    })
  } catch (error) {
    tray = null
    console.warn('[dayfilm] 托盘创建失败', describeError(error))
    // 没有托盘又没有窗口，用户只能去任务管理器里杀进程。
    if (startedHidden()) {
      forceShowWindow = true
      showWindow()
    }
  }
}

/** 导演 HUD：按设置创建并按需显示（规格 R40）。页面缺失时内部会告警一次并保持隐藏。 */
function setupHud(): void {
  hud = createHud({
    settings: () => settings.get().hud,
    savePosition: (x, y) => {
      const current = settings.get().hud
      try {
        applySettings({ hud: { ...current, x, y } })
      } catch (error) {
        // 位置写不进去不影响 HUD 使用，下次拖动再试
        console.warn('[dayfilm] HUD 位置保存失败', describeError(error))
      }
    },
    preload: join(__dirname, '../preload/index.js'),
    hudFile: hudPagePath(__dirname),
    devUrl: devServerUrl()
  })
  hud.setVisible(settings.get().hud.visible)
}

/**
 * 全局快捷键（规格 R54）：HUD 开关与放映切换。被占用时只记录 + 托盘提示一次，
 * 不重试、不阻塞启动。
 */
function setupShortcuts(): void {
  shortcuts = registerShortcuts(
    {
      register: (accelerator, callback) => globalShortcut.register(accelerator, callback),
      unregisterAll: () => globalShortcut.unregisterAll()
    },
    {
      toggleHud: () => {
        setHudVisible(!settings.get().hud.visible)
      },
      toggleProjection: () => {
        showWindow()
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(PROJECTION_TOGGLE_CHANNEL)
        }
      }
    }
  )
  if (shortcuts.failures.length > 0) {
    shortcutWarning = '快捷键被占用'
    // 只记一次，不重试
    console.warn('[dayfilm] 全局快捷键注册失败', shortcuts.failures.join(', '))
  }
}

function setupPowerMonitor(): void {  powerMonitor.on('suspend', () => {
    stopCapture()
  })
  powerMonitor.on('resume', () => {
    if (!isPaused()) startCapture()
  })
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => showWindow())

  app.whenReady().then(async () => {
    const root = app.getPath('userData')
    
    // 检查并执行 JSONL → SQLite 迁移
    if (needsMigration(root)) {
      console.log('[dayfilm] 检测到 JSONL 文件，开始迁移到 SQLite...')
      const migrationResult = migrate(root)
      console.log(formatMigrationResult(migrationResult))
      
      if (!migrationResult.success) {
        dialog.showErrorBox(
          'Dayfilm 数据迁移失败',
          `无法将历史数据迁移到新格式。\n\n错误：${migrationResult.errors[0]?.message || '未知错误'}\n\n应用将继续启动，但可能无法访问历史数据。`
        )
      } else if (migrationResult.migratedSamples > 0) {
        console.log(`[dayfilm] 迁移成功：${migrationResult.migratedDays} 天，${migrationResult.migratedSamples} 条采样`)
      }
    }
    
    settings = new SettingsStore(root)
    notes = new NotesStore(root)
    marks = new MarksStore(root)
    store = new DayStore(root)
    sqliteStore = new SqliteStore(join(root, 'dayfilm.db'))
    
    // Migrate legacy ProjectRule terms to SQLite projects
    await migrateProjectRules(settings.get().projects, sqliteStore)
    
    // v5.2: Migrate legacy localAi flat config to providers format
    const currentSettings = settings.get()
    const { migrateToProviders, needsMigration: needsAiMigration } = await import('./settings/normalize')
    if (needsAiMigration(currentSettings.localAi)) {
      console.log('[dayfilm] 迁移旧 AI 配置到 providers 格式...')
      const migratedLocalAi = migrateToProviders(currentSettings.localAi)
      settings.update({ localAi: migratedLocalAi })
      console.log('[dayfilm] AI 配置迁移完成')
    }
    cache = new DayCache({
      load: (date) => store.readDay(date),
      loadSqlite: (date) => sqliteStore.readDaySamples(date),
      keep: SELF_EXE.length > 0 ? (sample) => sample.exe !== SELF_EXE : undefined,
      // 标记是读取时叠加的，变了不需要重建增量状态
      marks: (date) => marks.get(date),
      autoExtraUnderSec: () => settings.get().autoExtraUnderSec
    })

    // 本地项目 AI：启用且配置齐全时接线（截图 → 分类 → 摘要）
    buildCoordinator()
    const buffer = new WriteBuffer({
      write: (sample) => store.append(sample),
      onError: (message) => {
        writeError = message
      }
    })
    writeBuffer = buffer
    buffer.start()

    ingest = createIngest({
      cache,
      settings,
      buffer,
      onClockDrop: (count) => {
        // 只报计数，不进日志正文（R15.4）
        if (count === 1 || count % 50 === 0) {
          console.warn(`[dayfilm] 已丢弃 ${count} 条倒序采样（系统时钟回拨）`)
        }
      },
      onAccepted: (date) => {
        appendCount += 1
        if (appendCount % SIZE_CHECK_APPENDS === 0) checkDayFileSize(date)
      }
    })

    installNetworkGuard()
    applyAutoStart(settings.get().autoStart)
    runRetention()
    checkDayFileSize(todayKey())

    createWindow()
    if (!isPaused()) startCapture()
    registerIpc()
    setupShortcuts()
    setupTray()
    setupHud()
    setupPowerMonitor()
    tickTimer = setInterval(broadcast, TICK_MS)

    app.on('activate', () => showWindow())
  })

  app.on('before-quit', () => {
    isQuitting = true
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    // 先停采集，再冲刷缓冲，避免收尾期间还有新采样进缓冲。
    stopCapture()
    ingest = null
    coordinator?.stop()
    coordinator = null
    writeBuffer?.stop()
    writeBuffer?.drain()
    writeBuffer = null
    tray?.destroy()
    tray = null
    hud?.destroy()
    hud = null
    shortcuts?.unregisterAll()
    shortcuts = null
  })

  app.on('window-all-closed', () => {
    // 常驻托盘：关窗只隐藏。托盘没建起来时退回"关完就退"，避免留下看不见的进程。
    if (!tray && process.platform !== 'darwin') app.quit()
  })
} else {
  app.quit()
}
