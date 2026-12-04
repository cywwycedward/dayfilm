# Dayfilm AI 项目 MVP — 状态报告（P0 接线完成版）

**分支**: `feature/ai-project-mvp`（独立 worktree，从未 push）  
**执行**: 接管 Agent（后备模型），继 aipai-claude 之后  
**最后更新**: 本次会话结束  
**结论**: P0 运行时链路（采样 → 截图 → 分类 → 切换摘要 → HUD）已接线并有测试；剩余已知限制见第 5 节。

---

## 1. 本次会话提交

| 提交 | 内容 |
| --- | --- |
| `69d28d7` | 运行时接线：`localAi` 设置块（loopback 白名单在设置层强制）、`sampleIntervalSec`；`CaptureCoordinator` 在 `ai.enabled`… 更准确地说在 `localAi.enabled` 时初始化；LiveState 的 `currentProject`/`currentSummary` 改从 SQLite 读；`local-ai-probe`、`screenshot-stats`、`clear-screenshots` IPC |
| `8b8bba2` | 采样周期端到端：`capture.ps1 -IntervalMs`（夹到 2s–60s，默认 5s）、主进程传设置值、设置变更时重启采集进程 |
| `4c0a639` | 摘要接线：协调器按项目段跟踪，A→B 切换时（B 可为“无项目”）为 A 生成摘要（回看 15 分钟、最多 20 张截图、段短于 1 分钟跳过），写入 `summaries` 表；`SqliteStore.createSummary/latestSummary/clearScreenshots`；`AiService.listModels` |
| `33da776` | HUD 摘要行（窗口 360×220）；设置面板：本地 AI 分区（启用/地址/模型/测试连接）、采样周期下拉、截图占用+手动清理、恢复被删掉的故事线模型通道与候选 UI（此前主窗口启动即崩） |
| `ab92e63` | 接线逻辑抽成 `src/main/coordinator/factory.ts`（main 与测试共用同一份）；端到端集成测试走真实工厂 |
| `a0be87d` | 项目展示统一口径：镜头行与放映指标的规则 chip 只在不带 `projectId` 时显示（AI 项目在“项目”列）；规则→SQLite 迁移与 `projectsToRules` 桥保持单一数据源 |
| `eca9559` | 摘要回看窗口设置（10/15/20 分钟）：`localAi.summaryWindowMin` 白名单 → 工厂 → 协调器，替换硬编码 15 分钟 |
| `4ec5182` | `ai_stats` 表（设计文档 5.1）+ 协调器记录分类/摘要成功失败与耗时 + `dayfilm:ai-stats` IPC + 设置面板“今日 AI 统计” |
| `3c1aa0e` | 双模型设置拆分：嵌套 `classify`/`summarize` 块（各自 baseUrl/model/timeoutMs + minConfidence/summaryWindowMin），旧扁平字段迁移不丢失，默认启用 |
| `e45e932` | 两个真实契约客户端：DecisionClient（/v1/systemone questions/criteria → answers.project，带图、keep_alive -1、预热）与 SummaryClient（/v1 chat + 原生 /api/chat 回退、think 模型空 content 处理、最多 8 张图、预热）；协调器 minConfidence 阈值；删除死的 ai-service 模块 |
| `cc0468f` | 设置面板两个模型块（各自地址/模型/超时/置信度/回看窗口 + 两个测试连接按钮，真实测对应接口）；删除 keep_alive 选择器（客户端固定 -1） |
| `349a793` | 测试：decision/summary 客户端真实契约单测、集成测试双接口 mock、minConfidence、loopback 拒绝 |

## 2. 现在真实存在的运行时链路

`localAi.enabled = true` 且地址/模型齐全时（设置面板「AI 分类与摘要」）：

1. `onSample` → `coordinator.handleSample` → SQLite 落采样（JSONL 主链路不变）。
2. 每个采样周期异步截图（`active-win` 窗口边界 + `screenshot-desktop` + `sharp` 裁剪，JPEG q90，存 `%APPDATA%\dayfilm\screenshots\<day>\<t>.jpg`，空闲 ≥60s 跳过，**从不静默全屏**）。
3. 单飞分类队列（相同窗口去重、60s 积压丢弃、失败不阻塞采样）：**DecisionClient** 走 `POST /v1/systemone`（questions/criteria，带截图 raw base64，keep_alive -1），`answers.project.choice` 映射回项目 ID，置信度 ≥ `classify.minConfidence` 才回写 `samples.project_id`。
4. A→B 项目切换（含切到“无项目”）为 A 生成摘要：**SummaryClient** 优先 `POST /v1/chat/completions`（image_url data URL；thinking 模型 content 为空时回退原生 `/api/chat` + think:false），回看窗口 `summarize.summaryWindowMin`、均匀取最多 **8** 张截图，输出 ≤50 中文字符写入 `summaries`；失败降级为确定性摘要。
5. `LiveState` 每 2 秒从 SQLite 读最新采样的项目与该项目最近一条摘要 → HUD 显示 `📂 项目名` + 摘要两行截断。
6. 设置变更即时重建协调器并**预热两个模型**（最小请求 + keep_alive -1 常驻）；采样周期变更即时重启采集进程。

## 3. 本次会话新增的 P0 与验证

| 项 | 状态 | 验证 |
| --- | --- | --- |
| 协调器运行时初始化 | ✅ | `buildCoordinator()` 在启动与设置变更时执行；`createCoordinator` 工厂与 main 共用 |
| 摘要 A→B 接线 | ✅ | `tests/main/coordinator.test.ts`：切换生成摘要落库、短段跳过；端到端 `tests/main/integration/ai-pipeline.test.ts` 走真实工厂断言 `project_id` 回写 + 截图关联 + 摘要落库 |
| HUD 项目+摘要 | ✅ | LiveState 加 `currentSummary`；HUD 加摘要行；HUD 高度 220 |
| 本地 AI 测试连接 | ✅ | 两个按钮各测各的接口：分类发最小 systemone 请求并检查 answers；摘要发最小 chat 请求并检查返回文本（thinking 模型自动回退原生接口）；不查 `/v1/models` |
| 双模型客户端 | ✅ | DecisionClient（questions/criteria → answers.project，带图）与 SummaryClient（/v1 优先 + 原生回退，最多 8 图）；真实 Ollama 实测见第 7 节 |
| keep_alive 常驻 + 预热 | ✅ | 两个客户端所有请求 keep_alive -1；启动/启用时预热；`ollama ps` 实测 `Until=Forever`、100% GPU |
| minConfidence 阈值 | ✅ | 低于阈值的分类不落 project_id（模型调用本身计成功）；单测覆盖 |
| 旧配置迁移 | ✅ | v5 单模型扁平字段 → summarize；早期扁平 classifyModel/summaryModel 并入对应块；keepAliveSec 废弃；嵌套块优先；单测覆盖 |
| loopback 在设置层强制 | ✅ | `normalizeLocalAi`：非 loopback 基址回落到上一份合法值；`localAiProbe` 再拒一次 |
| 采样/截图周期 2/5/10s | ✅ | 设置 → `capture.ps1 -IntervalMs` → 每周期一张截图；实测 `capture.ps1 -IntervalMs 2000` 输出合法 JSON |
| 截图占用 + 手动清理 | ✅ | `dayfilm:screenshot-stats` / `dayfilm:clear-screenshots`；设置面板显示张数/大小 + 确认后清空 |
| 项目展示单一口径 | ✅ | 有 `projectId` 的镜头只显示“项目”列（规则 chip 隐藏）；放映指标同口径；规则迁移 + `projectsToRules` 桥保证周视图/发现/导出读同一数据源 |
| 摘要回看窗口 10/15/20 分钟 | ✅ | 设置 → 工厂 → 协调器（`summaryWindowMs`）；设置变更重建协调器；白名单单测 |
| AI 统计（ai_stats） | ✅ | `ai_stats` 表（设计文档 5.1 schema）+ 分类/摘要成功失败与耗时记录 + `dayfilm:ai-stats` + 设置面板“今日 AI 统计”；sqlite 单测 + 协调器统计断言 |

## 4. 验收命令（实测）

```powershell
npm run typecheck   # ✅
npm test            # ✅ 62 文件 / 829 例 → 再单独串行跑 perf（1 例）；连续多轮全绿
npm run build       # ✅
```

> `npm test` 把 perf 基准放在最后单独串行跑（`vitest run --exclude tests/perf && vitest run tests/perf`）：基准对 CPU/磁盘争用敏感，串行保证数字可复现（与 perf-report.md 的独跑口径一致）；基准内部门槛同时兼容直接 `npx vitest run` 的全并行场景（热检索 ≤50ms 的门槛留有实测依据的争用余量：独跑 3.1ms / 62 worker 并行 11.9ms，堆与 RSS 不受影响）。

端到端集成测试断言：采样落库 → 截图文件写入并关联 → 分类回写 `project_id` → Explorer 切换触发摘要 → `summaries` 有记录。

## 5. 双模型真实验证（本机实测）

`node scripts/probe-ollama-vision.mjs`（与客户端完全相同的请求形态，sharp 合成“代码编辑器”截图）：

| 项 | 结果 |
| --- | --- |
| 分类（systemone，d1-omni:600m，带图） | ✅ choice=1 / confidence=0.70（11.6s 含冷加载）；冷重载 ~13.1–14.8s；**常驻后热请求 316ms** |
| 摘要（/v1 chat，qwen3-vl:2b，带图） | ✅ 返回真实中文摘要（12.9s 含冷加载；max_tokens 800 时 thinking 模型的 content 直接可读） |
| keep_alive -1 | ✅ `ollama ps` 显示 `Until=Forever`、100% GPU |
| 双模型同时常驻 | ✅ **已验证**：`OLLAMA_MAX_LOADED_MODELS=2` + `OLLAMA_MODELS=D:\Ollama_models` 下同时加载，`ollama ps` 实测两行：`d1-omni:600m` 2.8GB / `qwen3-vl:2b` 2.0GB，均 `100% GPU`、`Until=Forever`。默认（未设该变量）时加载第二个会驱逐第一个 |
| 显存预算 | ✅ RTX 3050 6GB：双模型常驻后 `nvidia-smi` 实测 used 5372 MiB / free 631 MiB——刚好在 6GB 内；qwen3-vl 热请求偶发 16s（显存紧张时部分层溢到 CPU），d1-omni 稳定 316ms |
| 模型文件位置 | 本机 Ollama 模型在 `D:\Ollama_models`（`OLLAMA_MODELS` 指向），不在默认 `%USERPROFILE%\.ollama` |

> 建议永久设置：系统环境变量 `OLLAMA_MODELS=D:\Ollama_models` 与 `OLLAMA_MAX_LOADED_MODELS=2`，重启 Ollama 后双模型常驻。本次实验后已恢复用户原有托盘状态。

## 6. 仍然诚实存在的限制

1. **双模型常驻依赖服务端配置**：需 `OLLAMA_MAX_LOADED_MODELS=2`（默认 1 会互相驱逐），且本机模型在 `D:\Ollama_models`（需 `OLLAMA_MODELS` 指向）；两项都已实测验证可行（见第 5 节）。未配置时每次切换模型冷加载 13–15s，应用预热只能缓解不能根治。
2. **真机截图未验证**：ScreenshotService 的窗口裁剪逻辑有 mock 单测与端到端集成测试（mock 原生模块），未在真实 Windows 会话逐帧核验；原生模块在 Electron 45 的加载已验证。
3. **本机推理速度**：d1-omni 冷加载 11–15s、qwen3-vl 冷加载 ~13s；预热后分类热请求 0.4s 级（用户实测）。默认超时（分类 60s / 摘要 120s）覆盖冷加载。
4. **规则项目与 AI 项目仍是两套识别口径（展示已统一）**：同一镜头仍可能同时命中规则与 AI 分类，展示以 `projectId` 优先（规则 chip 隐藏）；筛选只按 `projectId`。规则迁移（首次启动）与 `projectsToRules` 桥把设置里的旧规则并入 SQLite，周视图/发现/导出读的是桥后的同一数据源。
5. **截图节流**：每采样周期一张（2s 周期 = 30 张/分），空闲 ≥60s 跳过；暂无自动清理策略（用户要求“暂时不清理”，手动入口已提供）。

## 7. 未做（保持 P1，不阻塞）

- 用户纠正学习 / 细粒度摘要 / OCR / 项目自动发现（阶段 2/3）。
- 截图自动清理（7 天原图/30 天缩略图）。
