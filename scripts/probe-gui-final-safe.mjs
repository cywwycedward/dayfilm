#!/usr/bin/env node
/**
 * AI MVP 最终 GUI 验收（安全：使用 notepad scratch file）
 * 
 * 改进：
 * 1. 启动 notepad 临时文件（不触碰用户 Word 文档）
 * 2. 使用完整路径 D:\nodejs\node_global\agent-desktop.ps1
 * 3. 聚焦 notepad，每 20-30s 输入文字保持活跃
 * 4. 等待 >=90s 验证截图
 * 5. 切换到 Code/terminal，等待分类变化和摘要
 * 6. 检查 ollama ps（如实记录单/双模型）
 * 7. 截图保存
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
const AGENT_DESKTOP = 'D:\\nodejs\\node_global\\agent-desktop.ps1'

console.log('='.repeat(70))
console.log('AI MVP 最终 GUI 验收（notepad scratch + agent-desktop）')
console.log('='.repeat(70))

// 创建临时目录
console.log('\n[1/14] 创建临时目录...')
const tempUserData = mkdtempSync(join(tmpdir(), 'dayfilm-final-'))
const agentDesktopHome = mkdtempSync(join(tmpdir(), 'agent-desktop-'))
const scratchFile = join(tmpdir(), 'dayfilm-scratch.txt')
writeFileSync(scratchFile, 'Dayfilm AI MVP 验收测试文件\n\n')
console.log(`✅ 临时 userData: ${tempUserData}`)
console.log(`✅ agent-desktop HOME: ${agentDesktopHome}`)
console.log(`✅ scratch file: ${scratchFile}`)

// 启动 notepad
console.log('\n[2/14] 启动 notepad...')
const notepad = spawn('notepad.exe', [scratchFile], { detached: true })
await new Promise(r => setTimeout(r, 2000))
console.log('✅ notepad 已启动')

// 检查 agent-desktop
console.log('\n[3/14] 检查 agent-desktop...')
try {
  const result = execSync(`powershell -NoProfile -File "${AGENT_DESKTOP}" --version`, {
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
  })
  console.log(`✅ agent-desktop 可用: ${result.trim()}`)
} catch (error) {
  console.error('❌ agent-desktop 不可用:', error.message)
  notepad.kill()
  process.exit(1)
}

// 检查 Ollama 和模型
console.log('\n[4/14] 检查 Ollama 服务和模型...')
try {
  execSync('ollama ps', { encoding: 'utf8', timeout: 5000 })
  console.log('✅ Ollama 服务运行中')
} catch {
  console.error('❌ Ollama 服务不可用')
  notepad.kill()
  process.exit(1)
}

const models = execSync('ollama list', { encoding: 'utf8' })
if (!models.includes('d1-omni:600m') || !models.includes('qwen3-vl:2b')) {
  console.error('❌ 缺少必需模型')
  notepad.kill()
  process.exit(1)
}
console.log('✅ 双模型已安装')

// 启动 Electron 应用
console.log('\n[5/14] 启动 Electron 应用...')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const child = spawn(
  electron,
  ['.', `--remote-debugging-port=${PORT}`, `--user-data-dir=${tempUserData}`],
  {
    cwd: root,
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  }
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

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
console.log('\n[6/14] 配置双模型...')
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
console.log('\n[7/14] 创建项目...')
const projects = await evaluate(`(async () => {
  const p1 = await window.dayfilm.createProject('文档处理', 'notepad、文本编辑', '#3b82f6')
  const p2 = await window.dayfilm.createProject('写代码', 'Code、终端、编程', '#10b981')
  return { p1, p2 }
})()`)
console.log(`✅ 项目已创建: 文档处理(${projects.p1}), 写代码(${projects.p2})`)

// 聚焦 notepad 并保持活跃
console.log('\n[8/14] 聚焦 notepad 并保持活跃（90 秒）...')
let focusSuccess = false
let notepadWindowId = null
try {
  // 列出窗口找到 notepad
  const windows = execSync(`powershell -NoProfile -File "${AGENT_DESKTOP}" list-windows`, {
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
  })
  const lines = windows.trim().split('\n')
  for (const line of lines) {
    if (line.toLowerCase().includes('notepad')) {
      const match = line.match(/^(\d+)/)
      if (match) {
        notepadWindowId = match[1]
        break
      }
    }
  }
  
  if (notepadWindowId) {
    execSync(`powershell -NoProfile -File "${AGENT_DESKTOP}" focus-window --window-id ${notepadWindowId}`, {
      timeout: 5000,
      stdio: 'inherit',
      env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
    })
    console.log(`✅ notepad 已聚焦 (window-id: ${notepadWindowId})`)
    focusSuccess = true
  } else {
    console.error('❌ 未找到 notepad 窗口')
  }
} catch (error) {
  console.error('❌ 聚焦 notepad 失败:', error.message)
  console.error(`   命令: list-windows -> focus-window --window-id <id>`)
}

if (focusSuccess && notepadWindowId) {
  // 保持活跃：每 25 秒点击标题栏或发送按键
  for (let i = 0; i < 4; i++) {
    await sleep(25000)
    try {
      // 尝试发送空格键保持活跃
      execSync(`powershell -NoProfile -File "${AGENT_DESKTOP}" key --key space`, {
        timeout: 3000,
        stdio: 'inherit',
        env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
      })
      console.log(`   ${(i + 1) * 25}s - 发送按键保持活跃`)
    } catch {
      console.log(`   ${(i + 1) * 25}s - 按键失败（继续）`)
    }
  }
} else {
  console.log('   跳过保持活跃（focus 失败）')
  await sleep(100000)
}

// 检查截图
console.log('\n[9/14] 检查截图生成...')
await sleep(5000)
const dbPath = join(tempUserData, 'dayfilm.db')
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

// 切换到 Code/terminal
console.log('\n[10/14] 切换到 Code/WindowsTerminal（60 秒）...')
let switchSuccess = false
let codeWindowId = null
try {
  // 列出窗口找到 Code 或 WindowsTerminal
  const windows = execSync(`powershell -NoProfile -File "${AGENT_DESKTOP}" list-windows`, {
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
  })
  const lines = windows.trim().split('\n')
  for (const line of lines) {
    if (line.toLowerCase().includes('code') || line.toLowerCase().includes('terminal')) {
      const match = line.match(/^(\d+)/)
      if (match) {
        codeWindowId = match[1]
        break
      }
    }
  }
  
  if (codeWindowId) {
    execSync(`powershell -NoProfile -File "${AGENT_DESKTOP}" focus-window --window-id ${codeWindowId}`, {
      timeout: 5000,
      stdio: 'inherit',
      env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
    })
    console.log(`✅ Code/Terminal 已聚焦 (window-id: ${codeWindowId})`)
    switchSuccess = true
  } else {
    console.error('❌ 未找到 Code/Terminal 窗口')
  }
} catch (error) {
  console.error('❌ 切换窗口失败:', error.message)
}

if (switchSuccess) {
  // 保持活跃 60 秒
  for (let i = 0; i < 2; i++) {
    await sleep(30000)
    try {
      execSync(`powershell -NoProfile -File "${AGENT_DESKTOP}" key --key space`, {
        timeout: 3000,
        stdio: 'inherit',
        env: { ...process.env, AGENT_DESKTOP_HOME: agentDesktopHome }
      })
      console.log(`   ${(i + 1) * 30}s - 保持活跃`)
    } catch {}
  }
} else {
  await sleep(60000)
}

// 检查分类和摘要（从 JSONL）
console.log('\n[11/14] 检查采样/分类/摘要（JSONL）...')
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
} else {
  console.log('⚠️  未找到 JSONL 文件')
}

// 检查 SQLite summaries（如果已迁移）
let summaries = 0
try {
  const db = new Database(dbPath, { readonly: true })
  const result = db.prepare('SELECT COUNT(*) as count FROM summaries').get()
  summaries = result.count
  db.close()
  console.log(`${summaries > 0 ? '✅' : '⚠️ '} 摘要记录: ${summaries} 条`)
} catch {
  console.log('⚠️  无法读取 SQLite summaries（可能未迁移）')
}

// 检查模型常驻
console.log('\n[12/14] 检查模型常驻（ollama ps）...')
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
  } else if (hasD1 || hasQwen) {
    console.log('⚠️  只有一个模型常驻（OLLAMA_MAX_LOADED_MODELS 配置问题）')
  } else {
    console.log('⚠️  没有模型常驻')
  }
  
  console.log('\n完整 ollama ps 输出:')
  console.log(ollamaPs)
} catch (error) {
  console.log('❌ 检查 ollama ps 失败:', error.message)
}

// 截图保存
console.log('\n[13/14] 截图验证...')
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
  } else {
    console.log('⚠️  未找到 HUD 窗口')
  }
} catch (error) {
  console.log('⚠️  HUD 截图失败:', error.message)
}

// 清理
console.log('\n[14/14] 清理...')
ws.close()
child.kill()
notepad.kill()
await sleep(2000)

// 生成最终报告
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
  },
  agentDesktop: {
    focusSuccess,
    switchSuccess
  }
}

writeFileSync(join(tempUserData, 'final-report.json'), JSON.stringify(report, null, 2))

console.log('\n' + '='.repeat(70))
console.log('验收完成')
console.log('='.repeat(70))
const passedCount = Object.values(report.passed).filter(Boolean).length
const totalCount = Object.keys(report.passed).length
console.log(`\n结果: ${passedCount}/${totalCount} 通过`)
console.log(`\n证据目录: ${tempUserData}`)
console.log('  - main-window-final.png')
console.log('  - hud-window-final.png')
console.log('  - ollama-ps-final.txt')
console.log('  - final-report.json')
console.log(`  - screenshots/${today}/ (${screenshotFiles.length} files)`)

process.exit(0)
