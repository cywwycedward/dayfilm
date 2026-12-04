// 真实 Ollama 链路验证探针：与 src/main/ai-service/index.ts 完全相同的调用形态
// （OpenAI SDK + loopback baseURL + data:image/jpeg base64）。
// 输出验证矩阵：文本分类 + 视觉分类 + 摘要，逐项记录成功/失败与原因。只读 stdout，不落文件。
import OpenAI from 'openai'
import sharp from 'sharp'

const BASE_URL = process.env.DAYFILM_OLLAMA_URL ?? 'http://127.0.0.1:11434/v1'
const TEXT_MODEL = process.env.DAYFILM_OLLAMA_TEXT_MODEL ?? 'qwen3:4b'
const VISION_MODEL = process.env.DAYFILM_OLLAMA_VISION_MODEL ?? 'd1-omni:600m'

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400">
  <rect width="640" height="400" fill="#1e1e1e"/>
  <rect x="0" y="0" width="200" height="400" fill="#252526"/>
  <text x="16" y="30" fill="#cccccc" font-size="13" font-family="Consolas,monospace">app.ts</text>
  <text x="16" y="50" fill="#cccccc" font-size="13" font-family="Consolas,monospace">main.py</text>
  <text x="220" y="30" fill="#d4d4d4" font-size="14" font-family="Consolas,monospace">function handleSample(sample) {</text>
  <text x="220" y="50" fill="#d4d4d4" font-size="14" font-family="Consolas,monospace">  const row = await db.insert(sample)</text>
  <text x="220" y="70" fill="#6a9955" font-size="14" font-family="Consolas,monospace">  // async classify</text>
  <text x="220" y="90" fill="#d4d4d4" font-size="14" font-family="Consolas,monospace">  return row.id</text>
  <text x="220" y="110" fill="#d4d4d4" font-size="14" font-family="Consolas,monospace">}</text>
</svg>`

const imageBase64 = (await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer()).toString('base64')

const client = new OpenAI({ baseURL: BASE_URL, apiKey: 'ollama', timeout: 120_000 })

const projects = [
  { id: 1, name: '写代码', description: '编程开发：编辑器、终端、Git' },
  { id: 2, name: '购物', description: '浏览电商、比价、下单' }
]
const projectList = projects.map((p, i) => `${i + 1}. ${p.name} - ${p.description}`).join('\n')
const classifyPrompt = `你是任务分类助手。用户的项目列表：
${projectList}

当前窗口：
- 进程：Code.exe
- 标题：app.ts - dayfilm - Visual Studio Code

请判断当前窗口属于哪个项目，只输出数字1-${projects.length}，如果不匹配任何项目输出0。`

async function tryCall(label, model, content) {
  const t0 = Date.now()
  try {
    const res = await client.chat.completions.create({
      model,
      messages: [{ role: 'user', content }],
      max_tokens: 100,
      temperature: 0.1
    })
    const text = res.choices[0]?.message?.content?.trim() || ''
    console.log(`[OK]   ${label} model=${model} answer=${JSON.stringify(text.slice(0, 60))} latencyMs=${Date.now() - t0}`)
    return true
  } catch (err) {
    const status = err?.status ?? '?'
    const message = err?.error?.message ?? err?.message ?? String(err)
    console.log(`[FAIL] ${label} model=${model} status=${status} reason=${message}`)
    return false
  }
}

let anyOk = false
// 1. 文本分类（无图）：验证 /v1 chat 与解析链路
anyOk = (await tryCall('classify-text', TEXT_MODEL, classifyPrompt)) || anyOk
// 2. 视觉分类（带图）：验证 multimodal 链路
anyOk = (await tryCall('classify-vision', VISION_MODEL, [
  { type: 'text', text: classifyPrompt },
  { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } }
])) || anyOk
// 3. 摘要（带图，与 AiService.generateSummary 同形态）
const summaryPrompt = `你是项目摘要助手。用户在“写代码”项目中工作了25分钟。

窗口标题样本：
app.ts - dayfilm - Visual Studio Code

请用一句话（不超过50个中文字符）总结用户在做什么。只输出摘要，不要解释。`
anyOk = (await tryCall('summarize-vision', VISION_MODEL, [
  { type: 'text', text: summaryPrompt },
  { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } }
])) || anyOk

process.exitCode = anyOk ? 0 : 1
