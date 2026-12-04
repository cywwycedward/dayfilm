#!/usr/bin/env node
/**
 * AI MVP 最终 GUI 验收（使用 agent-desktop exe + 真实 window IDs）
 */

import { spawn, execSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const PORT = 9444
const OLLAMA_BASE = 'http://127.0.0.1:11434'
const AGENT_DESKTOP_EXE = 'D:\\nvm\\v22.19.0\\node_global\\node_modules\\agent-desktop\\bin\\agent-desktop-win32-x64.exe'
const NOTEPAD_WINDOW_ID = 'w-6558322'
const CODE_WINDOW_ID = 'w-67994'

console.log('='.repeat(70))
console.log('AI MVP 最终 GUI 验收（真实 window IDs）')
console.log('='.repeat(70))

const tempUserData = mkdtempSync(join(tmpdir(), 'dayfilm-final-real-'))
const agentDesktopHome = mkdtempSync(join(tmpdir(), 'agent-desktop-'))
console.log(`✅ 临时 userData: ${tempUserData}`)
console.log(`✅ agent-desktop HOME: ${agentDesktopHome}`)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 验证 agent-desktop
console.log('\n[1/11] 验证 agent-desktop...')
try {
  const windows = execSync(`"${AGENT_DESKTOP_EXE}" list-windows`, {
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
  })
  console.log('✅ agent-desktop 可用')
  console.log('当前窗口:', windows.split('\n').slice(0, 5).join('\n'))
} catch (error) {
  console.error('❌ agent-desktop 失败:', error.message)
  process.exit(1)
}

// 检查 Ollama
console.log('\n[2/11] 检查 Ollama...')
try {
  execSync('ollama ps', { encoding: 'utf8', timeout: 5000 })
  console.log('✅ Ollama 服务运行中')
} catch {
  console.error('❌ Ollama 服务不可用')
  process.exit(1)
}

const models = execSync('ollama list', { encoding: 'utf8' })
if (!models.includes('d1-omni:600m') || !models.includes('qwen3-vl:2b')) {
  console.error('❌ 缺少必需模型')
  process.exit(1)
}
console.log('✅ 双模型已安装')

// 启动 Electron
console.log('\n[3/11] 启动 Electron 应用...')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const child = spawn(
  electron,
  ['.', `--remote-debugging-port=${PORT}`, `--user-data-dir=${tempUserData}`],
  { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }
)

// CDP helpers
async function getTarget() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'))
      if (page) return page
    } catch {}
    await sleep(250)
  }
  throw new Error('未找到主窗口')
}

const page = await getTarget()
console.log(`✅ 应用启动成功`)

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))

let seq = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data)
  const waiter = pending.get(msg.id)
  if (!waiter) return
  pending.delete(msg.id)
  if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
  else waiter.resolve(msg.result)
})

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    seq += 1
    pending.set(seq, { resolve, reject })
    ws.send(JSON.stringify({ id: seq, method, params }))
  })

const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails))
  return res.result.value
}

await sleep(3000)

// 配置双模型
console.log('\n[4/11] 配置双模型...')
await evaluate(`(async () => {
  await window.dayfilm.setSettings({
    localAi: {
      enabled: true,
      classify: {
        baseUrl: '${OLLAMA_BASE}',
        model: 'd1-omni:600m',
        timeoutMs: 60000,
        minConfidence: 0.5
      },
      summarize: {
        baseUrl: '${OLLAMA_BASE}/v1',
        model: 'qwen3-vl:2b',
        timeoutMs: 120000,
        summaryWindowMin: 15
      }
    },
    sampleIntervalSec: 5
  })
})()`)
console.log('✅ 双模型已配置')

// 创建项目
console.log('\n[5/11] 创建项目...')
const projects = await evaluate(`(async () => {
  const p1 = await window.dayfilm.createProject('文档处理', 'notepad、文本编辑', '#3b82f6')
  const p2 = await window.dayfilm.createProject('写代码', 'Code、编程', '#10b981')
  return { p1, p2 }
})()`)
console.log(`✅ 项目已创建: 文档处理(${projects.p1}), 写代码(${projects.p2})`)

// 聚焦 Notepad 并保持活跃
console.log(`\n[6/11] 聚焦 Notepad (${NOTEPAD_WINDOW_ID}) 并保持活跃（90秒）...`)
try {
  execSync(`"${AGENT_DESKTOP_EXE}" focus-window --window-id ${NOTEPAD_WINDOW_ID}`, {
    timeout: 5000,
    stdio: 'inherit',
    env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
  })
  console.log('✅ Notepad 已聚焦')
  
  // 保持活跃：每 25 秒点击标题栏
  for (let i = 0; i < 4; i++) {
    await sleep(25000)
    try {
      // 点击 Notepad 标题栏（假设在 100,10 附近）
      execSync(`"${AGENT_DESKTOP_EXE}" mouse-click --xy 100,10 --headed`, {
        timeout: 3000,
        stdio: 'inherit',
        env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
      })
      console.log(`   ${(i + 1) * 25}s - 点击标题栏保持活跃`)
    } catch {
      console.log(`   ${(i + 1) * 25}s - 点击失败（继续）`)
    }
  }
} catch (error) {
  console.error('❌ 聚焦 Notepad 失败:', error.message)
}

// 检查截图
console.log('\n[7/11] 检查截图生成...')
await sleep(5000)
const today = new Date().toISOString().split('T')[0]
const shotsDir = join(tempUserData, 'screenshots', today)

let screenshotFiles = []
if (existsSync(shotsDir)) {
  const { readdirSync } = await import('node:fs')
  screenshotFiles = readdirSync(shotsDir).filter(f => f.endsWith('.jpg'))
  console.log(`✅ 截图文件: ${screenshotFiles.length} 个`)
  for (const f of screenshotFiles.slice(0, 3)) {
    console.log(`   ${f}`)
  }
} else {
  console.log('⚠️  截图目录不存在')
}

// 切换到 Code
console.log(`\n[8/11] 切换到 Code (${CODE_WINDOW_ID})（60秒）...`)
try {
  execSync(`"${AGENT_DESKTOP_EXE}" focus-window --window-id ${CODE_WINDOW_ID}`, {
    timeout: 5000,
    stdio: 'inherit',
    env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
  })
  console.log('✅ Code 已聚焦')
  
  // 保持活跃 60 秒
  for (let i = 0; i < 2; i++) {
    await sleep(30000)
    try {
      execSync(`"${AGENT_DESKTOP_EXE}" mouse-click --xy 100,10 --headed`, {
        timeout: 3000,
        stdio: 'inherit',
        env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
      })
      console.log(`   ${(i + 1) * 30}s - 保持活跃`)
    } catch {}
  }
} catch (error) {
  console.error('❌ 切换到 Code 失败:', error.message)
}

// 检查采样/分类/摘要
console.log('\n[9/11] 检查采样/分类/摘要（JSONL）...')
const jsonlPath = join(tempUserData, 'days', `${today}.jsonl`)
let samples = []
let classified = 0
if (existsSync(jsonlPath)) {
  const { readFileSync } = await import('node:fs')
  const lines = readFileSync(jsonlPath, 'utf8').trim().split('\n')
  samples = lines.map(l => JSON.parse(l))
  classified = samples.filter(s => s.projectId != null).length
  console.log(`✅ 采样记录: ${samples.length} 条`)
  console.log(`${classified > 0 ? '✅' : '⚠️ '} 分类记录: ${classified} 条有 projectId`)
  
  if (classified > 0) {
    const byProject = {}
    samples.filter(s => s.projectId != null).forEach(s => {
      byProject[s.projectId] = (byProject[s.projectId] || 0) + 1
    })
    console.log('   分类分布:', JSON.stringify(byProject))
  }
} else {
  console.log('⚠️  未找到 JSONL 文件')
}

// 检查摘要（SQLite）
let summaries = 0
let summaryRecords = []
try {
  const dbPath = join(tempUserData, 'dayfilm.db')
  const db = new Database(dbPath, { readonly: true })
  summaryRecords = db.prepare('SELECT * FROM summaries').all()
  summaries = summaryRecords.length
  db.close()
  console.log(`${summaries > 0 ? '✅' : '⚠️ '} 摘要记录: ${summaries} 条`)
  for (const s of summaryRecords) {
    console.log(`   项目 ${s.project_id}: ${s.content}`)
  }
} catch {
  console.log('⚠️  无法读取 SQLite summaries（可能未迁移）')
}

// 检查模型常驻
console.log('\n[10/11] 检查模型常驻（ollama ps）...')
let ollamaPs = ''
try {
  ollamaPs = execSync('ollama ps', { encoding: 'utf8', timeout: 3000 })
  writeFileSync(join(tempUserData, 'ollama-ps-final.txt'), ollamaPs)
  
  const hasD1 = ollamaPs.includes('d1-omni:600m')
  const hasQwen = ollamaPs.includes('qwen3-vl:2b')
  
  console.log(`${hasD1 ? '✅' : '⚠️ '} d1-omni:600m ${hasD1 ? '已加载' : '未加载'}`)
  console.log(`${hasQwen ? '✅' : '⚠️ '} qwen3-vl:2b ${hasQwen ? '已加载' : '未加载'}`)
  
  if (hasD1 && hasQwen) {
    console.log('✅ 双模型同时常驻')
  } else {
    console.log('⚠️  单模型常驻（OLLAMA_MAX_LOADED_MODELS 未生效或模型被驱逐）')
  }
  
  console.log('\n完整 ollama ps:')
  console.log(ollamaPs)
} catch (error) {
  console.log('❌ ollama ps 失败:', error.message)
}

// 截图
console.log('\n[11/11] 截图...')
const mainShot = await send('Page.captureScreenshot', { format: 'png' })
const mainShotPath = join(tempUserData, 'main-window-final.png')
writeFileSync(mainShotPath, Buffer.from(mainShot.data, 'base64'))
console.log(`✅ 主窗口截图: ${mainShotPath}`)

try {
  const allTargets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const hudTarget = allTargets.find((t) => t.url.includes('hud.html'))
  
  if (hudTarget) {
    const hudWs = new WebSocket(hudTarget.webSocketDebuggerUrl)
    await new Promise((resolve) => hudWs.addEventListener('open', resolve, { once: true }))
    
    let hudSeq = 0
    const hudPending = new Map()
    hudWs.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data)
      const waiter = hudPending.get(msg.id)
      if (waiter) {
        hudPending.delete(msg.id)
        if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
        else waiter.resolve(msg.result)
      }
    })
    
    const hudSend = (method, params = {}) =>
      new Promise((resolve, reject) => {
        hudSeq += 1
        hudPending.set(hudSeq, { resolve, reject })
        hudWs.send(JSON.stringify({ id: hudSeq, method, params }))
      })
    
    const hudContent = await hudSend('Runtime.evaluate', {
      expression: 'document.body.innerText',
      returnByValue: true
    })
    console.log('✅ HUD 内容:', hudContent.result.value.replace(/\s+/g, ' ').slice(0, 80))
    
    const hudShot = await hudSend('Page.captureScreenshot', { format: 'png' })
    const hudShotPath = join(tempUserData, 'hud-window-final.png')
    writeFileSync(hudShotPath, Buffer.from(hudShot.data, 'base64'))
    console.log(`✅ HUD 截图: ${hudShotPath}`)
    
    hudWs.close()
  }
} catch (error) {
  console.log('⚠️  HUD 截图失败:', error.message)
}

// 清理
ws.close()
child.kill()
await sleep(2000)

// 生成报告
const report = {
  timestamp: new Date().toISOString(),
  tempUserData,
  passed: {
    userDataIsolation: true,
    modelConfiguration: true,
    projectCreation: true,
    sampling: samples.length > 0,
    screenshots: screenshotFiles.length > 0,
    classification: classified > 0,
    summaries: summaries > 0,
    dualModelResident: ollamaPs.includes('d1-omni:600m') && ollamaPs.includes('qwen3-vl:2b')
  },
  counts: {
    samples: samples.length,
    screenshots: screenshotFiles.length,
    classified,
    summaries
  }
}

writeFileSync(join(tempUserData, 'final-report.json'), JSON.stringify(report, null, 2))

console.log('\n' + '='.repeat(70))
const passedCount = Object.values(report.passed).filter(Boolean).length
console.log(`结果: ${passedCount}/8 通过`)
console.log(`\n证据目录: ${tempUserData}`)
console.log(`  - 采样: ${samples.length} 条`)
console.log(`  - 分类: ${classified} 条`)
console.log(`  - 截图: ${screenshotFiles.length} 个`)
console.log(`  - 摘要: ${summaries} 条`)

process.exit(0)
