// 真实 Ollama 双模型双接口验证探针：与 src/main/decision-client 与 src/main/summary-client
// 完全相同的调用形态（systemone questions/criteria；chat /v1 + 原生 /api/chat 回退）。
// 用 sharp 合成一张“代码编辑器”截图做带图请求。只读 stdout，不落文件。
import sharp from 'sharp'

const BASE_URL = process.env.DAYFILM_OLLAMA_URL ?? 'http://127.0.0.1:11434'
const DECISION_MODEL = process.env.DAYFILM_OLLAMA_DECISION_MODEL ?? 'd1-omni:600m'
const VISION_MODEL = process.env.DAYFILM_OLLAMA_VISION_MODEL ?? 'qwen3-vl:2b'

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

async function postJson(url, body, timeoutMs = 120_000) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await res.text()
  return { ok: res.ok, status: res.status, text }
}

// 1) 分类：DecisionClient 同形态（带图，keep_alive 常驻）
const t0 = Date.now()
const decision = await postJson(`${BASE_URL}/v1/systemone`, {
  model: DECISION_MODEL,
  state: JSON.stringify({ exe: 'Code', title: 'app.ts - dayfilm - Visual Studio Code' }),
  images: [imageBase64],
  keep_alive: -1,
  questions: {
    project: {
      type: 'choice',
      instructions: '用户当前在做哪个项目？',
      criteria: { 1: '写代码 - 编程开发：编辑器、终端、Git', 2: '购物 - 浏览电商、比价、下单' }
    }
  }
})
if (decision.ok) {
  const data = JSON.parse(decision.text)
  const answer = data.answers?.project
  console.log(
    `[OK] classify-vision model=${DECISION_MODEL} choice=${answer?.choice} confidence=${answer?.confidence} latencyMs=${Date.now() - t0}`
  )
} else {
  console.log(`[FAIL] classify-vision model=${DECISION_MODEL} status=${decision.status} ${decision.text.slice(0, 300)}`)
}

// 2) 摘要：SummaryClient 同形态（/v1 优先，空 content 回退原生 /api/chat）
const prompt = `你是任务摘要助手。用户在项目"写代码"（编程开发）中工作了一段时间。\n\n窗口标题：\napp.ts - dayfilm\n\n请用一句话（不超过 50 字）总结用户在做什么。只输出摘要，不要解释。`
const t1 = Date.now()
const viaV1 = await postJson(`${BASE_URL}/v1/chat/completions`, {
  model: VISION_MODEL,
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } }
      ]
    }
  ],
  max_tokens: 800,
  temperature: 0.3,
  keep_alive: -1
})
if (viaV1.ok) {
  const content = JSON.parse(viaV1.text).choices?.[0]?.message?.content?.trim() ?? ''
  if (content.length > 0) {
    console.log(`[OK] summarize-vision-v1 model=${VISION_MODEL} answer=${JSON.stringify(content.slice(0, 60))} latencyMs=${Date.now() - t1}`)
  } else {
    // thinking 模型把回答放进了 reasoning：回退原生接口（与客户端同策略）
    const t2 = Date.now()
    const native = await postJson(`${BASE_URL}/api/chat`, {
      model: VISION_MODEL,
      messages: [{ role: 'user', content: prompt, images: [imageBase64] }],
      stream: false,
      keep_alive: -1,
      think: false
    })
    if (native.ok) {
      const content2 = JSON.parse(native.text).message?.content?.trim() ?? ''
      console.log(
        `[OK] summarize-vision-native model=${VISION_MODEL} answer=${JSON.stringify(content2.slice(0, 60))} latencyMs=${Date.now() - t2} (v1 content empty, thinking model)`
      )
    } else {
      console.log(`[FAIL] summarize-vision-native model=${VISION_MODEL} status=${native.status} ${native.text.slice(0, 300)}`)
    }
  }
} else {
  console.log(`[FAIL] summarize-vision-v1 model=${VISION_MODEL} status=${viaV1.status} ${viaV1.text.slice(0, 300)}`)
}
