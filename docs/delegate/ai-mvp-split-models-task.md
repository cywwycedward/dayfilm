# Dayfilm AI 双模型拆分任务（分类 Decision + 摘要 Vision Chat）

**执行方：** Opus 5.5（aipai-claude/claude-opus-5-5, thinking=max）  
**工作区：** `D:\core\workspace\mine\github_mine\dayfilm-ai-mvp`  
**分支：** `feature/ai-project-mvp`（不要 push）  
**决策来源：** 用户确认：分类与摘要必须是两个模型、两套接口、设置里可分别选择；按 `d1-omni:600m + qwen3-vl:2b + 模型常驻` 实现。

---

## 0. 现状与为什么要改

当前实现把两件事混成了一个 chat 模型：

- `src/main/ai-service/index.ts` 里 `classifySample` 和 `generateSummary` 都使用 `this.config.model`，都走 `chat.completions.create`；
- `src/shared/settings.ts` 只有一个 `localAi.model`；
- 结果：`d1-omni:600m` 无法使用（它是 Decision/System One 模型，不支持 chat）。

用户已实测：`d1-omni:600m` 走 `POST /v1/systemone` 正常，返回 `choice: "code"`、`confidence: 0.9586`；warm 约 0.4s，cold 约 28s；`ollama ps` 显示 100% GPU。  
摘要需要生成式视觉模型；用户指定 `qwen3-vl:2b`（约 1.9GB，和 d1-omni 2.8GB 一起尽量常驻 6GB GPU）。

---

## 1. 目标架构

### 1.1 两个独立配置

把 `LocalAiSettings` 拆成：

```ts
export interface LocalAiModelSettings {
  baseUrl: string
  model: string
  timeoutMs: number
}

export interface LocalAiSettings {
  enabled: boolean
  /** 分类：Decision / System One 接口 */
  classify: LocalAiModelSettings & { minConfidence: number }
  /** 摘要：Vision Chat 接口 */
  summarize: LocalAiModelSettings & { summaryWindowMin: number }
}
```

默认值建议：

```ts
localAi: {
  enabled: true, // 用户要求核心功能；不可用时显示降级，不要藏成实验开关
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
}
```

要求：

- 两个 `baseUrl` 都只允许 loopback（设置层与客户端双重校验）。
- 旧 `localAi.baseUrl/model/timeoutMs` 迁移：迁移到 `summarize`（旧值通常是 chat 模型）；`classify` 用默认 `d1-omni:600m`。不要丢失旧配置。
- 设置面板拆成两个块：
  - **分类模型（Decision）**：地址、模型、超时、最低置信度、测试连接；
  - **摘要模型（Vision Chat）**：地址、模型、超时、回看窗口、测试连接。
- “测试连接”要真正测对应接口：
  - 分类：`POST /v1/systemone` 发一个最小 `choice` 问题，检查 `answers`；
  - 摘要：`POST /v1/chat/completions` 发一个最小请求，检查返回文本。
  - 不能只查 `/v1/models`。

### 1.2 两个客户端

新增/重构：

```text
src/main/ai/decision-client.ts    // POST /v1/systemone
src/main/ai/summary-client.ts     // chat completions 或原生 /api/chat
src/main/ai/index.ts              // 编排、降级、统计
```

**DecisionClient（分类）**：

```ts
POST `${baseUrl}/v1/systemone`
{
  model: classify.model,
  state: JSON.stringify({ exe, title }), // 或可读文本
  images: screenshotBase64 ? [screenshotBase64] : undefined, // raw base64，不要 data URL
  keep_alive: -1, // 或 "30m"；按客户端实现
  questions: {
    project: {
      type: 'choice',
      instructions: '用户当前在做哪个项目？',
      criteria: { '<projectId>': '<project description>', ... } // 2–26 项
    }
  }
}
```

解析：

- `answers.project.choice` → 项目 ID；
- `answers.project.confidence` → 与 `minConfidence` 比较；
- 低于阈值/无项目/请求失败 → 关键词规则或 `null`；
- 记录 `ai_stats` 的 classify 成功/失败/耗时。

**SummaryClient（摘要）**：

- 优先 `POST /v1/chat/completions`，messages 带 text + `image_url` data URL；
- 如果 `qwen3-vl:2b` 的 `/v1` 不接受 image_url，改用 Ollama 原生 `/api/chat`，`images` 传 raw base64；
- 支持 `keep_alive`（原生 API 直接传；OpenAI SDK 不支持时用 `extra_body` 或改原生）；
- 摘要输入：A→B 切换时 A 的最近 `summaryWindowMin` 分钟截图，均匀抽样；**当前 AiService 实际只送 5 张，和文档的 20 张不一致**。本次统一为 **最多 8 张**（2B/6GB 下更现实），并在 spec 里写清；如果质量不够再调。
- 失败降级为确定性摘要；写入 `summaries`。

### 1.3 模型常驻

用户要求“模型常驻”。必须处理：

- 两个客户端请求都设置 `keep_alive`（建议 `-1` 或 `"30m"`）；
- 启动/启用时预热两个模型：
  - 分类：一个最小 text-only `/v1/systemone` 请求；
  - 摘要：一个最小 text-only chat 请求；
- 验证 `ollama ps` 同时显示 `d1-omni:600m` 与 `qwen3-vl:2b` 为 100% GPU；
- 如果 Ollama 只保留一个模型，检查 `OLLAMA_MAX_LOADED_MODELS`，在 README/验证报告写清启动环境要求；不要静默接受“摘要一跑分类就冷启动 28 秒”。
- 6GB 预算：d1-omni 约 2.8GB + qwen3-vl:2b 约 1.9GB 权重；若实际超出，报告实测并给出降级/换模型建议。

---

## 2. 代码改动范围

至少涉及：

- `src/shared/settings.ts`：新类型、默认值、迁移、白名单校验；
- `src/main/settings/index.ts`：normalize/migrate；
- `src/main/ai-service/index.ts` → 拆成 decision/summary 两个客户端（保留兼容导出或更新调用方）；
- `src/main/coordinator/factory.ts`、`src/main/coordinator/index.ts`：分别注入两个客户端；分类/摘要使用对应模型；预热与 `keep_alive`；
- `src/main/index.ts`：启动/设置变更时构建协调器、预热、统计；
- `src/shared/ipc.ts`、`src/preload/index.ts`、`src/main/ipc/index.ts`：设置/探测/统计通道；
- `src/renderer/index.html`、`src/renderer/src/app.ts`、`style.css`：两个模型块、两个测试连接、状态/统计；
- `docs/specs/dayfilm-v5-ai-project.md`、`docs/api/ipc-contract.md`、`docs/data/sqlite.md`、`docs/operations/ai-mvp-verification.md`、`docs/delegate/ai-mvp-status.md`；
- 测试：`tests/main/ai-service.test.ts`、`coordinator.test.ts`、`settings.test.ts`、`ipc.test.ts`、集成测试；必要时新增 `decision-client.test.ts` / `summary-client.test.ts`。

不要动无关功能；保留现有 829+ 测试。

---

## 3. 验收标准

### 必须

- [ ] 分类走 `/v1/systemone`，使用 `d1-omni:600m`，能解析 `choice`/`confidence`；
- [ ] 摘要走 chat（或原生 `/api/chat`），使用 `qwen3-vl:2b`，能把截图作为图像输入；
- [ ] 设置里两个模型分别可配置、分别测试连接；
- [ ] 旧 `localAi` 配置迁移不丢失；
- [ ] 两个请求都设置 `keep_alive`，启动/启用时预热；
- [ ] `ollama ps` 同时显示两个模型（或明确报告不能共存的原因与替代方案）；
- [ ] `ai_stats` 分别记录 classify/summarize；
- [ ] 端到端测试（mock 两个接口）覆盖：采样→分类→切换→摘要→落库；
- [ ] `npm run typecheck`、`npm test`、`npm run build`、`npm run pack` 通过；
- [ ] 文档准确，明确“分类=Decision，摘要=Vision Chat”，不再写“一个模型同时做两件事”。

### 真实验证（若模型已拉取）

```powershell
# 分类
# 用 /v1/systemone + d1-omni:600m 发 text/image 请求，检查 answers.project

# 摘要
ollama pull qwen3-vl:2b
$env:DAYFILM_OLLAMA_VISION_MODEL='qwen3-vl:2b'
node scripts/probe-ollama-vision.mjs   # 需要把 probe 改成双模型/双接口
```

如果 `qwen3-vl:2b` 尚未拉取，不要虚构视觉摘要结果；在验证报告写清未验证项。

---

## 4. 工作方式

- 每完成一个切片（settings → decision client → summary client → coordinator → UI → tests/docs）提交一次；
- 提交信息用 `feat:` / `fix:` / `docs:` / `test:`；
- 不要 push、不要合并、不要打 tag；
- 遇到阻塞（例如 qwen3-vl 未拉取、Ollama 不能双模型常驻）写进 `docs/delegate/ai-mvp-status.md`，不要静默猜测；
- 完成后更新状态与验证报告，报告实际命令与结果。

---

## 5. 明确不做

- 用户纠正学习、微调、OCR、项目自动发现、自动清理；
- 云模型 / 非 loopback；
- 跨平台；
- 把分类和摘要重新合并成一个 chat 模型（本次要拆开）。
