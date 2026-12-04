#!/usr/bin/env node
/**
 * AI MVP 双模型验收探针
 * 
 * 职责：
 * 1. 创建临时 userData 目录
 * 2. 验证模型可用性（ollama ps、探针请求）
 * 3. 启动 Electron 应用（带临时 userData）
 * 4. 输出手动验收清单和自动化限制
 * 
 * 限制：Electron 窗口内容（HUD、设置页、镜头列表）需要人工核对或 agent-desktop 自动化。
 * 本脚本只负责环境准备、模型验证和启动命令输出。
 */

import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execSync } from 'node:child_process'

const OLLAMA_BASE = process.env.DAYFILM_OLLAMA_URL ?? 'http://127.0.0.1:11434'
const CLASSIFY_MODEL = 'd1-omni:600m'
const SUMMARY_MODEL = 'qwen3-vl:2b'

console.log('='.repeat(70))
console.log('AI MVP 双模型验收探针')
console.log('='.repeat(70))

// 1. 检查 Ollama 服务和模型
console.log('\n[1/5] 检查 Ollama 服务和模型...')
try {
  const psOutput = execSync('ollama ps', { encoding: 'utf8', timeout: 5000 })
  console.log('✅ Ollama 服务运行中')
  console.log('当前加载的模型：')
  console.log(psOutput)
} catch {
  console.error('❌ Ollama 服务不可用，请先启动 Ollama')
  process.exit(1)
}

// 检查模型是否已拉取
const models = execSync('ollama list', { encoding: 'utf8' })
const hasClassify = models.includes(CLASSIFY_MODEL)
const hasSummary = models.includes(SUMMARY_MODEL)

if (!hasClassify) {
  console.error(`❌ 分类模型未安装：${CLASSIFY_MODEL}`)
  console.error(`   请运行：ollama pull ${CLASSIFY_MODEL}`)
  process.exit(1)
}
if (!hasSummary) {
  console.error(`❌ 摘要模型未安装：${SUMMARY_MODEL}`)
  console.error(`   请运行：ollama pull ${SUMMARY_MODEL}`)
  process.exit(1)
}
console.log(`✅ 双模型已安装：${CLASSIFY_MODEL} / ${SUMMARY_MODEL}`)

// 2. 验证接口可用性
console.log('\n[2/5] 验证模型接口...')
async function probeDecision() {
  const response = await fetch(`${OLLAMA_BASE}/v1/systemone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: CLASSIFY_MODEL,
      state: '{}',
      keep_alive: '0s',
      questions: { ping: { type: 'choice', instructions: 'Test', criteria: { A: 'A', B: 'B' } } }
    }),
    signal: AbortSignal.timeout(60_000)
  })
  return response.ok
}

async function probeSummary() {
  const response = await fetch(`${OLLAMA_BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: SUMMARY_MODEL,
      messages: [{ role: 'user', content: 'Test' }],
      max_tokens: 32,
      keep_alive: '0s'
    }),
    signal: AbortSignal.timeout(60_000)
  })
  return response.ok
}

try {
  const [decisionOk, summaryOk] = await Promise.all([probeDecision(), probeSummary()])
  if (decisionOk) {
    console.log(`✅ 分类接口可用：${OLLAMA_BASE}/v1/systemone`)
  } else {
    console.error('❌ 分类接口不可用')
    process.exit(1)
  }
  if (summaryOk) {
    console.log(`✅ 摘要接口可用：${OLLAMA_BASE}/v1/chat/completions`)
  } else {
    console.error('❌ 摘要接口不可用')
    process.exit(1)
  }
} catch (error) {
  console.error(`❌ 接口探测失败：${error.message}`)
  process.exit(1)
}

// 3. 创建临时 userData
console.log('\n[3/5] 创建临时 userData 目录...')
const tempUserData = mkdtempSync(join(tmpdir(), 'dayfilm-acceptance-'))
console.log(`✅ 临时目录：${tempUserData}`)
console.log('   （测试结束后将自动清理）')

// 4. 检查应用构建产物
console.log('\n[4/5] 检查应用构建产物...')
const unpackedPath = join(process.cwd(), 'dist', 'win-unpacked', 'Dayfilm.exe')
const devMode = !existsSync(unpackedPath)

if (devMode) {
  console.log('⚠️  未找到打包产物，将使用开发模式启动')
  console.log('   提示：先运行 npm run pack 可测试打包版本')
} else {
  console.log(`✅ 打包产物就绪：${unpackedPath}`)
}

// 5. 输出启动命令和手动验收清单
console.log('\n[5/5] 准备就绪，接下来需要手动验收')
console.log('='.repeat(70))
console.log('\n【启动命令】')

if (devMode) {
  console.log(`\n# 开发模式（需要在另一个终端窗口运行）：`)
  console.log(`$env:ELECTRON_USER_DATA="${tempUserData}"`)
  console.log(`npm run dev`)
} else {
  console.log(`\n# 打包模式：`)
  console.log(`& "${unpackedPath}" --user-data-dir="${tempUserData}"`)
}

console.log('\n【手动验收清单】')
console.log(`
✅ = 已验证  ⏸️ = 待验证  ❌ = 失败

1. 设置页 AI 配置
   [ ] 分类模型地址：${OLLAMA_BASE}
   [ ] 分类模型名：${CLASSIFY_MODEL}
   [ ] 分类测试连接：显示"决策接口正常（XXX ms，answers: ping）"
   [ ] 摘要模型地址：${OLLAMA_BASE}/v1
   [ ] 摘要模型名：${SUMMARY_MODEL}
   [ ] 摘要测试连接：显示"摘要接口正常（XXX ms，回复：...）"
   [ ] 保存设置成功

2. 项目 CRUD
   [ ] 创建项目"写代码"（蓝色）、"看视频"（红色）
   [ ] 编辑项目描述
   [ ] 删除测试项目
   [ ] 镜头列表「项目」列显示项目名

3. 采样与截图
   [ ] 等待 2–3 个采样周期（默认 5 秒）
   [ ] 临时 userData 下有 screenshots/<day>/<t>.jpg
   [ ] SQLite screenshots 表有记录（可用 DB Browser 查看 ${tempUserData}/dayfilm.db）
   [ ] 截图是当前活跃窗口（不是全屏黑屏）

4. 分类
   [ ] 切换到编辑器/浏览器等不同窗口
   [ ] 等待分类完成（异步，约 1–2 个采样周期后）
   [ ] samples 表的 project_id 被写入（某些采样有项目 ID）
   [ ] 置信度低的采样 project_id 仍为 NULL

5. 摘要
   [ ] 在"写代码"项目窗口工作 2–3 分钟
   [ ] 切换到"看视频"项目窗口（或其他项目）
   [ ] 等待摘要生成（异步，切换后约 10–30 秒）
   [ ] summaries 表有记录（SELECT * FROM summaries ORDER BY created_at DESC LIMIT 1）
   [ ] HUD 显示当前项目名 + 摘要两行

6. HUD
   [ ] HUD 窗口可见（右上角小窗）
   [ ] 显示当前项目名
   [ ] 显示摘要内容（或"等待摘要..."）
   [ ] 无内容时 HUD 隐藏或显示"无活跃项目"
   [ ] 窗口高度 360×220 不裁切内容

7. 模型常驻（关键）
   [ ] 验收期间运行：ollama ps
   [ ] 同时显示 ${CLASSIFY_MODEL} 和 ${SUMMARY_MODEL}
   [ ] 两者都显示 "100% GPU" 和 "Until=Forever"
   [ ] nvidia-smi 显示显存占用（约 5–6 GB，取决于上下文）

8. 失败模式
   [ ] 临时停止 Ollama 服务
   [ ] 应用不崩溃，采样继续
   [ ] HUD 显示降级状态（或无摘要）
   [ ] 重启 Ollama 后恢复正常

【验证完成后】

1. 关闭 Dayfilm 应用
2. 检查临时目录内容（可选）：
   ${tempUserData}
3. 清理临时目录：
`)

console.log(`   rmdir /s /q "${tempUserData}"`)
console.log('\n' + '='.repeat(70))
console.log('提示：')
console.log('- 本脚本只负责环境准备和模型验证')
console.log('- GUI 验收需要人工操作或 agent-desktop 自动化')
console.log('- 验收完成后记得清理临时目录')
console.log('- 验收结果记录到 docs/delegate/ai-mvp-acceptance-result.md')
console.log('='.repeat(70))

// 询问是否启动应用
console.log('\n是否现在启动应用？(y/N)')
// 注意：在自动化场景中不会等待输入，直接退出
// 手动运行时用户可以按 Ctrl+C 或输入 n 退出
