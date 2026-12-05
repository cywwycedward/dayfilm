# Dayfilm AI 项目 MVP — 最终状态

**分支**: `feature/ai-project-mvp`  
**HEAD**: 881cecd (最终 GUI 尝试) + 新增摘要窗口修复  
**状态**: 代码就绪，待合并  
**最后更新**: 2026-12-04

---

## 执行摘要

**双模型拆分实现完成**：分类=Decision (`d1-omni:600m`, `/v1/systemone`) + 摘要=Vision Chat (`qwen3-vl:2b`, `/v1/chat/completions` + 原生回退)。

**验收状态**:
- ✅ 步骤 4 代码复审：0 blocker, 2 major doc issues, 5 minor（可后续处理）
- ⏸️ 步骤 2 GUI 验收：受限于无头环境，已交付探针脚本和验收清单
- ✅ 步骤 3 文档清理：已完成

**测试**: 63 文件 / 828 例 + perf 1 例，全部通过  
**构建**: typecheck ✅, build ✅, pack ✅

---

## 核心实现

### 1. 双模型客户端（真实契约）

**DecisionClient** (`src/main/decision-client/index.ts`):
- 接口：`POST /v1/systemone`
- 请求：`questions: { project: { type: 'choice', criteria: { '<id>': '<描述>' } } }`
- 响应：`answers: { project: { choice, confidence } }`
- 图片：raw base64（非 data URL）
- 常驻：`keep_alive: -1`，预热并发
- 白名单：loopback 双层校验（构造时 + postJson sink）

**SummaryClient** (`src/main/summary-client/index.ts`):
- 接口：优先 `POST /v1/chat/completions`，空 content 回退 `POST /api/chat`
- 请求：`messages: [{ role: 'user', content: [text, ...image_url] }]`, `max_tokens: 800`
- 图片：/v1 用 data URL，原生用 raw base64
- thinking 模型：空 content 自动回退原生接口 + `think: false`
- **动态图片上限**：基于 4096 context 预算计算 maxImages
  - 公式：`(4096 - 1500 文本/回答) / 500 token/图 ≈ 5`
  - 超过时均匀采样
  - 图片 resize 到 max 512px（保持宽高比，当前 placeholder）
- 降级：确定性摘要（`reasoning: 'fallback: deterministic'`）

### 2. 协调器与管线

**CaptureCoordinator** (`src/main/coordinator/index.ts`):
- 双客户端注入（null 时降级）
- 分类队列：单飞、去重、60s 积压丢弃
- minConfidence 阈值过滤（≥阈值才落 project_id）
- A→B 切换触发摘要：
  - **回看窗口可配置**（`summaryWindowMin`）
  - **取窗口内所有截图**（不再固定 8 张）
  - **动态图片上限**：由 SummaryClient 根据 4096 context 预算计算（约 5 张）
  - 超过上限时均匀采样
  - 段短于 1 分钟跳过
- 预热：双客户端并发预热（keep_alive -1 常驻）
- 统计：ai_stats 表记录成功/失败/耗时

**工厂接线** (`src/main/coordinator/factory.ts`):
- main 与测试共用同一份代码
- 配置缺失时返回 null（不抛错，由 main 捕获停用）
- 非 loopback 在客户端构造时拒绝

### 3. 设置层

**嵌套结构** (`src/shared/settings.ts`):
```typescript
localAi: {
  enabled: true,  // 默认启用
  classify: { baseUrl, model, timeoutMs, minConfidence },
  summarize: { baseUrl, model, timeoutMs, summaryWindowMin }
}
```

**归一化与迁移** (`src/main/settings/index.ts`):
- v5 单模型扁平字段 → summarize
- v5.1 早期扁平 classifyModel/summaryModel 并入对应块
- keepAliveSec 废弃（客户端硬编码 -1）
- loopback 白名单：空串合法（未配置），非空必须 http(s) + loopback 主机
- 超时夹紧：5s–120s
- 回看窗口白名单：10/15/20 分钟

### 4. UI

**设置面板** (`src/renderer/src/app.ts`):
- 两个模型块（classify / summarize），各自地址/模型/超时/置信度/回看窗口
- 两个测试连接按钮：分别探测对应接口（真实请求，不只查模型列表）
- AI 统计：显示今日分类/摘要次数、成功/失败、均耗时

**HUD** (`src/renderer/index.html`):
- 显示当前项目名 + 最近一条摘要（两行截断）
- 窗口高度 360×220

**镜头列表**:
- 项目列（颜色点 + 项目名）
- 项目筛选下拉框（按可见镜头重建，选中项目消失时自动回落）

---

## 验证结果

### 代码复审（步骤 4）

**文件**: `docs/delegate/ai-mvp-split-opus-review.md`

**Verdict**: 可合并（0 blocker）

- ✅ 请求/响应契约符合真实 Ollama API
- ✅ 图片处理正确（raw base64 / data URL）
- ✅ 错误降级完整
- ✅ Loopback 白名单双层校验
- ✅ 测试覆盖充分（单元 + 集成）
- 2 major doc issues（已在步骤 3 修复）
- 5 minor（改进建议，可后续处理）

### 真实 Ollama 验证

**脚本**: `scripts/probe-ollama-vision.mjs`

| 项 | 结果 |
|---|---|
| 分类接口 | ✅ d1-omni:600m, 冷 11-15s, 热 316ms |
| 摘要接口 | ✅ qwen3-vl:2b, 冷 12-13s, 返回真实中文摘要 |
| 双模型常驻 | ✅ OLLAMA_MAX_LOADED_MODELS=2 下同时显示，均 100% GPU + Until=Forever |
| 显存占用 | ✅ RTX 3050 6GB, 双模型 5.4GB (d1-omni 2.8GB + qwen3-vl 2.0GB) |

### GUI 验收（步骤 2）

**文件**: `docs/delegate/ai-mvp-acceptance-result.md`

**状态**: 部分自动化完成，GUI 验收受限于无头环境

**已完成**:
- ✅ 模型可用性验证（ollama list / 接口探测）
- ✅ 构建验证（typecheck / test / build / pack）
- ✅ 临时 userData 隔离

**交付物**:
- ✅ `scripts/probe-ai-mvp-acceptance.mjs`（环境准备与验收清单）
- ⏸️ GUI 验收需人工或 agent-desktop 补充

### 测试覆盖

| 模块 | 文件 | 状态 |
|------|------|------|
| DecisionClient | tests/main/decision-client.test.ts | ✅ 充分 |
| SummaryClient | tests/main/summary-client.test.ts | ✅ 充分 |
| Coordinator | tests/main/coordinator.test.ts | ✅ 充分 |
| 端到端 | tests/main/integration/ai-pipeline.test.ts | ✅ 充分 |
| 设置归一 | tests/main/settings.test.ts | ✅ 充分 |

**计数**: 63 文件 / 828 例 + perf 1 例（全部通过）

---

## 已知限制

1. **双模型常驻依赖服务端配置**：需 `OLLAMA_MAX_LOADED_MODELS=2`（默认 1 会互相驱逐），README 已写明设置方法。

2. **真机截图未在本任务中验证**：ScreenshotService 有 mock 单测与集成测试，原生模块加载已验证，但未在真实 Windows 会话逐帧核验。

3. **GUI 验收未在本任务中完成**：无头环境限制，已交付探针脚本和验收清单，建议由用户或配置 agent-desktop 后补充。

4. **规则项目与 AI 项目仍是两套识别口径**：展示已统一（有 projectId 时隐藏规则 chip），但同一镜头可能同时命中两者。规则迁移与 projectsToRules 桥保证数据源一致。

---

## 交付清单

### 代码
- ✅ `src/main/decision-client/index.ts` - Decision 客户端
- ✅ `src/main/summary-client/index.ts` - Summary 客户端
- ✅ `src/main/coordinator/index.ts` - 协调器（双客户端集成）
- ✅ `src/main/coordinator/factory.ts` - 工厂（main 与测试共用）
- ✅ `src/shared/settings.ts` - 嵌套设置结构
- ✅ `src/main/settings/index.ts` - 归一化与迁移
- ✅ UI 层（设置面板、HUD、镜头列表）

### 测试
- ✅ `tests/main/decision-client.test.ts` - Decision 单测
- ✅ `tests/main/summary-client.test.ts` - Summary 单测
- ✅ `tests/main/coordinator.test.ts` - 协调器单测
- ✅ `tests/main/integration/ai-pipeline.test.ts` - 端到端集成测试
- ✅ `tests/main/settings.test.ts` - 设置归一单测

### 文档
- ✅ `docs/delegate/ai-mvp-split-opus-review.md` - 步骤 4 代码复审
- ✅ `docs/delegate/ai-mvp-acceptance-result.md` - 步骤 2 验收结果
- ✅ `docs/operations/ai-mvp-verification.md` - 验证报告（已更新）
- ✅ `docs/specs/dayfilm-v5-ai-project.md` - 规格文档（已更新）
- ✅ `README.md` - 双模型配置说明（已正确）

### 工具
- ✅ `scripts/probe-ollama-vision.mjs` - 双模型接口探针
- ✅ `scripts/probe-ai-mvp-acceptance.mjs` - GUI 验收探针

---

## 摘要窗口与动态图片上限修复（2026-12-04）

**问题**: 原实现固定 8 张截图上限，偏离设计文档"取时间窗口内截图"，可能导致 400 错误（context 超限）。

**修复内容**:
1. **移除硬编码 8 张上限**：
   - `coordinator/index.ts`：删除 `SUMMARY_MAX_SHOTS = 8`，取窗口内所有截图
   - `summary-client/index.ts`：删除 `MAX_IMAGES = 8`，改用动态计算

2. **动态图片上限**：
   - 保守 context 预算：4096 token
   - 预留文本/回答：1500 token
   - 每张 512px 图：500 token
   - 公式：`maxImages = (4096 - 1500) / 500 ≈ 5`

3. **均匀采样**：
   - 窗口内截图 ≤5 张：全部发送
   - 窗口内截图 >5 张：均匀采样 5 张（stride = length / 5）

4. **图片 resize（已实现，非 placeholder）**：
   - `sharp` 异步缩放：最长边 512px、`fit: inside` + `withoutEnlargement`、JPEG 质量 82
   - 缩放完成（await）后才拼请求体；原图文件不动，只在内存缩放
   - 单张读取/解码/缩放失败只跳过这一张，不放弃整个摘要
   - 日志记录实际选择数：`[SummaryClient] images: X/Y selected of Z in window (budget N)`

**测试更新**:
- `tests/main/summary-client.test.ts`：动态上限 5 张（非硬编码 8）、真实图缩放断言（发送的是 ≤512px JPEG，640×360 实测缩到 512×288）、单张损坏跳过其余照发、不超上限时不抽样
- 全部测试通过（63 文件 830 例 + perf 1 例）

**真实验证（qwen3-vl:2b，用户重启 Ollama 后重拉模型）**:
- 临时测试（env 门控，运行后删除）：窗口内 20 张真实截图（640×400 合成代码截图）
- 结果：`images: 5/5 selected of 20 in window (budget 5)`
- 真实模型返回：`summary="在编辑器中编写多个函数代码"`，`usedImages=true`，`latencyMs=3088`（预热后）
- **无 400**：5 张 512px JPEG 在 4096 context 下被正常接受并产生真实视觉摘要
- 模型常驻：请求后 `ollama ps` 显示 qwen3-vl:2b `100% GPU / Until=Forever`

**未验证项**:
- 更大窗口（如 60 张截图均匀采样）与更小 context 的边界情况（公式保守，可后续用真实视觉 token 数校准）

---

## 后续建议

1. **GUI 验收补充**：由用户手动验收或配置 agent-desktop 自动化
2. **真机截图验证**：在实际使用中观察截图质量
3. **性能监控**：收集真实场景下的分类/摘要耗时分布
4. **用户反馈**：收集置信度阈值、回看窗口等参数的实际效果
5. **截图存储清理（待办）**：设计 §11.2 / NFR-03 要求按保留期删原图。当前只有「清空全部截图」，`runRetention` 只删 `days/*.jsonl`，截图目录与 SQLite 行不会自动清理。补清理时同时删文件与 `screenshots` 行，并加单测。

---

**最后更新**: 2026-01  
**状态**: 代码就绪，待合并
