# ADR 0007: AI 客户端手写 fetch，不引入 AI SDK

**状态**: 已采纳  
**日期**: 2025-01-20  
**决策者**: Kiro (AI Agent)  
**相关**: [双模型拆分任务](../delegate/ai-mvp-split-models-task.md), [阶段 0 实现](#)

---

## 背景

Dayfilm AI 项目需要使用两个 Ollama 本地模型：
- **分类模型**: `d1-omni:600m`，使用 `/v1/systemone` 接口（Decision API）
- **摘要模型**: `qwen3-vl:2b`，使用 `/v1/chat/completions` 和原生 `/api/chat` 接口

设计文档（`AI-PROJECT-DESIGN.md` §3.1）推荐使用 Vercel AI SDK (`ai` + `@ai-sdk/ollama`)，但实施时发现以下问题：

1. **System One 接口无标准 SDK 支持**：`/v1/systemone` 的 `questions/criteria` 契约不符合任何 AI SDK 的抽象（包括 Vercel AI SDK 的 `decide`，后者只接 AI Gateway）
2. **非标准字段要求**：需要 `keep_alive: -1`（模型常驻）、`think: false`（qwen3-vl 的 thinking 模式控制）、空 content 时回退原生接口
3. **loopback 守卫**：NFR-06 要求只接受本机地址，需要在请求前拦截

---

## 决策

分类与摘要客户端都手写 `fetch`，不引入 Vercel AI SDK 或官方 `ollama` 客户端。

---

## 备选方案

| 方案 | systemone 支持 | chat 支持 | loopback 守卫 | 依赖 | 权衡 |
| --- | --- | --- | --- | --- | --- |
| **手写 fetch（已选）** | ✅ 完整控制 | ✅ 完整控制 | ✅ `postJson` 统一 | 0 | 无重试、流、错误类型；200 行重复逻辑 |
| Vercel AI SDK 7 | ❌ 需自定义 provider | ✅ | ⚠️ 改 fetch wrapper | +2（`ai` + `ai-sdk-ollama`） | systemone 仍需手写；Node ≥22.18 |
| 官方 `ollama` 0.6.4 | ✅ 原生方法 | ✅ 原生方法 | ✅ 传 `fetch` | +1（138KB） | 推荐，但不急于重构 |
| `openai` SDK | ❌ 路径不匹配 | ⚠️ `extra_body` 传参 | ✅ | 已有（devDep） | systemone 无解 |

---

## 决策理由

1. **唯一可行方案**：systemone 的 `questions: {id: {type, instructions, criteria}}` 契约只能手写，所有 SDK 都需绕过
2. **最小依赖**：只服务 loopback Ollama，不需要多 provider 抽象的通用层
3. **安全一致**：loopback 守卫放在 `postJson` 一处，满足 NFR-06（唯一出站检查点）
4. **可验收**：当前实现已通过真机 GUI 验收（31/33 分类成功，摘要 5/20 图真实返回）

---

## 后果

### 正面

- 完整控制请求格式，支持 `keep_alive`、`think`、原生回退
- loopback 守卫在 `isLoopbackUrl` 一处，审计简单
- 零新增依赖

### 负面

- **无重试**：网络抖动时直接失败
- **无流式**：摘要生成 3-12 秒没有进度反馈
- **重复代码**：`DecisionClient` 与 `SummaryClient` 各约 200 行，`apiUrl`/`isLoopbackUrl`/`postJson` 各写一遍
- **手动错误处理**：没有 SDK 的统一错误类型

---

## 未来重构触发条件

在以下任一情况发生时，重新评估是否换 SDK：

1. 需要接第二个远程 provider（非 loopback）
2. 客户端 bug（重试/取消/流解析）成本高于换 SDK
3. 社区出现成熟的 `ollama` provider for Vercel AI SDK，且支持 systemone

**推荐方案**：换官方 `ollama` 客户端 0.6.4（非 Vercel AI SDK），理由见调研报告。

---

## 参考

- [Ollama System One API 文档](https://docs.ollama.com/api/systemone.md)
- [Vercel AI SDK Decision API](https://vercel.com/docs/ai-gateway/getting-started/decision)（仅支持 AI Gateway，不可用于本地）
- [官方 `ollama` 客户端源码](https://github.com/ollama/ollama-js/blob/v0.6.4/src/browser.ts#L105-L120)
- 调研报告：`docs/delegate/ai-sdk-research.md`（本次生成）
