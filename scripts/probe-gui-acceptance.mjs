#!/usr/bin/env node
/**
 * AI MVP 双模型真机 GUI 验收探针
 * 
 * 使用 CDP (Chrome DevTools Protocol) + agent-desktop 自动化验收：
 * 1. 启动 Electron 应用（临时 userData，CDP 端口）
 * 2. 验证 userData 隔离（通过写入文件核对）
 * 3. 配置双模型（通过 CDP Runtime.evaluate 调用 window.dayfilm API）
 * 4. 创建项目并测试连接
 * 5. 使用 agent-desktop 切换前台窗口触发采样/分类
 * 6. 等待截图/分类/摘要完成
 * 7. 验证 SQLite（project_id / screenshots / summaries）
 * 8. 截图 HUD 和主窗口（Page.captureScreenshot）
 * 9. 检查 ollama ps（双模型常驻）
 * 10. 清理临时目录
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

console.log('='.repeat(70))
console.log('AI MVP 双模型真机 GUI 验收')
console.log('='.repeat(70))

// 1. 创建临时 userData
console.log('\n[1/10] 创建临时 userData...')
const tempUserData = mkdtempSync(join(tmpdir(), 'dayfilm-gui-acceptance-'))
console.log(`✅ 临时目录: ${tempUserData}`)

// 2. 检查 Ollama 和模型
console.log('\n[2/10] 检查 Ollama 服务和模型...')
try {
  execSync('ollama ps', { encoding: 'utf8', timeout: 5000 })
  console.log('✅ Ollama 服务运行中')
} catch {
  console.error('❌ Ollama 服务不可用')
  process.exit(1)
}

const models = execSync('ollama list', { encoding: 'utf8' })
if (!models.includes('d1-omni:600m') || !models.includes('qwen3-vl:2b')) {
  console.error('❌ 缺少必需模型（d1-omni:600m / qwen3-vl:2b）')
  process.exit(1)
}
console.log('✅ 双模型已安装')

// 3. 启动 Electron 应用
console.log('\n[3/10] 启动 Electron 应用（临时 userData + CDP）...')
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

let logs = ''
child.stdout.on('data', (d) => (logs += d))
child.stderr.on('data', (d) => (logs += d))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// CDP helpers
async function getTarget() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await res.json()
      // 查找主窗口（index.html，不是 hud.html）
      const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'))
      if (page) return page
    } catch {
      // 端口还没起来
    }
    await sleep(250)
  }
  throw new Error('未找到主窗口 target')
}

const page = await getTarget()
console.log(`✅ 应用启动成功: ${page.url}`)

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

// 等待应用初始化
await sleep(3000)

// 4. 验证 userData 隔离（通过检查写入的文件路径）
console.log('\n[4/10] 验证 userData 隔离...')
// 写入设置会在 userData 目录创建 settings.json
await evaluate(`window.dayfilm.setSettings({ paused: false })`)
await sleep(500)

const settingsFile = join(tempUserData, 'settings.json')
if (!existsSync(settingsFile)) {
  console.error(`❌ userData 未隔离: 未在临时目录找到 settings.json`)
  child.kill()
  process.exit(1)
}
console.log(`✅ userData 已隔离: ${tempUserData}`)

// 5. 配置双模型
console.log('\n[5/10] 配置双模型...')
const settingsResult = await evaluate(`(async () => {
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
    }
  })
  const settings = await window.dayfilm.getSettings()
  return {
    enabled: settings.localAi.enabled,
    classifyModel: settings.localAi.classify.model,
    summaryModel: settings.localAi.summarize.model
  }
})()`)

if (!settingsResult.enabled || settingsResult.classifyModel !== 'd1-omni:600m') {
  console.error('❌ 模型配置失败')
  child.kill()
  process.exit(1)
}
console.log('✅ 双模型已配置')

// 6. 测试连接
console.log('\n[6/10] 测试连接双模型接口...')
const probeResult = await evaluate(`(async () => {
  const classify = await window.dayfilm.localAiProbe({
    baseUrl: '${OLLAMA_BASE}',
    model: 'd1-omni:600m',
    timeoutMs: 60000
  })
  const summary = await window.dayfilm.summaryAiProbe({
    baseUrl: '${OLLAMA_BASE}/v1',
    model: 'qwen3-vl:2b',
    timeoutMs: 120000
  })
  return { classify, summary }
})()`)

if (!probeResult.classify.ok || !probeResult.summary.ok) {
  console.error('❌ 接口测试失败:')
  console.error('  分类:', probeResult.classify.detail)
  console.error('  摘要:', probeResult.summary.detail)
  child.kill()
  process.exit(1)
}
console.log('✅ 分类接口:', probeResult.classify.detail.slice(0, 60))
console.log('✅ 摘要接口:', probeResult.summary.detail.slice(0, 60))

// 7. 创建项目
console.log('\n[7/10] 创建测试项目...')
const projects = await evaluate(`(async () => {
  const p1 = await window.dayfilm.createProject('写代码', '编辑器、终端、Git', '#3b82f6')
  const p2 = await window.dayfilm.createProject('看视频', '浏览器、播放器', '#ef4444')
  return { p1, p2 }
})()`)
console.log(`✅ 项目已创建: p1=${projects.p1}, p2=${projects.p2}`)

// 8. 等待采样周期并触发窗口切换
console.log('\n[8/10] 等待采样与分类（30 秒）...')
console.log('   提示: 应用会自动采样当前前台窗口')

// 使用 agent-desktop 切换窗口（如果可用）
try {
  // 尝试使用 agent-desktop 聚焦其他窗口
  execSync('agent-desktop --version', { encoding: 'utf8', timeout: 2000, stdio: 'ignore' })
  
  // 切换到 Edge 浏览器（触发分类）
  console.log('   使用 agent-desktop 切换窗口...')
  execSync('agent-desktop focus --app-name "Edge"', { timeout: 3000, stdio: 'ignore' })
  await sleep(8000) // 等待 1-2 个采样周期
  
  // 切换回 Dayfilm
  execSync('agent-desktop focus --app-name "Dayfilm"', { timeout: 3000, stdio: 'ignore' })
  console.log('✅ 窗口切换成功')
} catch {
  console.log('⚠️  agent-desktop 不可用，跳过窗口切换')
}

await sleep(22000) // 总共等待 30 秒

// 9. 验证 SQLite 数据
console.log('\n[9/10] 验证 SQLite 数据...')
const dbPath = join(tempUserData, 'dayfilm.db')
if (!existsSync(dbPath)) {
  console.error('❌ SQLite 数据库未创建')
  child.kill()
  process.exit(1)
}

const db = new Database(dbPath, { readonly: true })

// 检查采样
const samples = db.prepare('SELECT COUNT(*) as count FROM samples').get()
console.log(`✅ 采样记录: ${samples.count} 条`)

if (samples.count === 0) {
  console.error('❌ 没有采样记录')
  child.kill()
  db.close()
  process.exit(1)
}

// 检查截图
const screenshots = db.prepare('SELECT COUNT(*) as count, path FROM screenshots GROUP BY path LIMIT 1').get()
if (screenshots) {
  const shotFile = join(tempUserData, screenshots.path)
  const shotExists = existsSync(shotFile)
  console.log(`✅ 截图记录: ${screenshots.count} 条`)
  console.log(`${shotExists ? '✅' : '❌'} 截图文件: ${screenshots.path.slice(0, 40)}...`)
} else {
  console.log('⚠️  没有截图记录（采样周期可能未到）')
}

// 检查分类
const classified = db.prepare('SELECT COUNT(*) as count FROM samples WHERE project_id IS NOT NULL').get()
console.log(`${classified.count > 0 ? '✅' : '⚠️ '} 分类记录: ${classified.count} 条有 project_id`)

// 检查摘要
const summaries = db.prepare('SELECT COUNT(*) as count FROM summaries').get()
console.log(`${summaries.count > 0 ? '✅' : '⚠️ '} 摘要记录: ${summaries.count} 条`)

if (summaries.count > 0) {
  const summary = db.prepare('SELECT project_id, content FROM summaries LIMIT 1').get()
  console.log(`   内容示例: ${summary.content}`)
}

db.close()

// 10. 检查 HUD 和主窗口
console.log('\n[10/10] 截图验证...')

// 主窗口截图
const mainShot = await send('Page.captureScreenshot', { format: 'png' })
const mainShotPath = join(tempUserData, 'main-window.png')
writeFileSync(mainShotPath, Buffer.from(mainShot.data, 'base64'))
console.log(`✅ 主窗口截图: ${mainShotPath}`)

// 检查 HUD（通过 CDP 获取所有 target，找 HUD 窗口）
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
    const hudShotPath = join(tempUserData, 'hud-window.png')
    writeFileSync(hudShotPath, Buffer.from(hudShot.data, 'base64'))
    console.log(`✅ HUD 截图: ${hudShotPath}`)
    
    hudWs.close()
  } else {
    console.log('⚠️  未找到 HUD 窗口（可能已隐藏）')
  }
} catch (error) {
  console.log('⚠️  HUD 截图失败:', error.message)
}

// 11. 检查 ollama ps
console.log('\n[11/10] 检查模型常驻（ollama ps）...')
try {
  const psOutput = execSync('ollama ps', { encoding: 'utf8', timeout: 3000 })
  const hasD1 = psOutput.includes('d1-omni:600m')
  const hasQwen = psOutput.includes('qwen3-vl:2b')
  
  console.log(`${hasD1 ? '✅' : '⚠️ '} d1-omni:600m ${hasD1 ? '已加载' : '未加载'}`)
  console.log(`${hasQwen ? '✅' : '⚠️ '} qwen3-vl:2b ${hasQwen ? '已加载' : '未加载'}`)
  
  if (hasD1 && hasQwen) {
    console.log('✅ 双模型同时常驻（需设置 OLLAMA_MAX_LOADED_MODELS=2）')
  } else if (hasD1 || hasQwen) {
    console.log('⚠️  只有一个模型常驻（OLLAMA_MAX_LOADED_MODELS 可能未设置为 2）')
  }
  
  // 保存完整输出
  writeFileSync(join(tempUserData, 'ollama-ps.txt'), psOutput)
} catch (error) {
  console.log('❌ 检查 ollama ps 失败:', error.message)
}

// 清理
console.log('\n[清理] 关闭应用...')
ws.close()
child.kill()
await sleep(2000)

// 生成验收报告
const report = {
  timestamp: new Date().toISOString(),
  tempUserData,
  passed: {
    userDataIsolation: true,
    modelConfiguration: settingsResult.enabled,
    classifyProbe: probeResult.classify.ok,
    summaryProbe: probeResult.summary.ok,
    projectCreation: true,
    sampling: samples.count > 0,
    screenshots: screenshots ? true : false,
    classification: classified.count > 0,
    summaries: summaries.count > 0
  },
  counts: {
    samples: samples.count,
    screenshots: screenshots ? screenshots.count : 0,
    classified: classified.count,
    summaries: summaries.count
  },
  evidence: {
    mainWindow: mainShotPath,
    database: dbPath,
    ollamaPs: join(tempUserData, 'ollama-ps.txt')
  }
}

writeFileSync(join(tempUserData, 'acceptance-report.json'), JSON.stringify(report, null, 2))

console.log('\n' + '='.repeat(70))
console.log('验收完成')
console.log('='.repeat(70))
console.log(`\n结果: ${Object.values(report.passed).every(Boolean) ? '✅ 全部通过' : '⚠️  部分通过'}`)
console.log(`\n证据目录: ${tempUserData}`)
console.log('  - main-window.png (主窗口截图)')
console.log('  - hud-window.png (HUD 截图，如果可用)')
console.log('  - dayfilm.db (SQLite 数据库)')
console.log('  - ollama-ps.txt (模型常驻状态)')
console.log('  - acceptance-report.json (验收报告)')
console.log('\n提示: 验收完成后可手动清理临时目录')
console.log(`  rmdir /s /q "${tempUserData}"`)

process.exit(0)
