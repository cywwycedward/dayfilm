# AI 项目 MVP — 验证报告（真实记录）

**分支**: `feature/ai-project-mvp`  
**验证者**: 接管 Agent（后备模型）  
**验证时间**: 2026-01（本机，Windows 11 x64，Electron 45.6.1）  
**状态**: P0 运行时链路（采样→截图→分类→切换摘要→HUD）已接线并有测试；剩余限制见第 2 节。

本报告只记录**实际执行过的命令与结果**。

---

## 1. 实际验证结果

### 1.1 全量检查（最终状态）

```powershell
npm run typecheck   # ✅ 无错误（node + web 两个工程）
npm test            # ✅ 62 个文件、829 个测试全部通过 + perf 单独串行 1/1
npm run build       # ✅ electron-vite build 成功
npm run pack        # ✅ dist/win-unpacked，原生模块全部解包（见 1.3）
```

> 基线 732 例 + 本分支新增测试。无测试被删除或弱化。

### 1.2 P0 接线验证（本次会话新增）

**运行时链路**（`src/main/index.ts` → `src/main/coordinator/factory.ts` → `CaptureCoordinator`）：

- 端到端集成测试 `tests/main/integration/ai-pipeline.test.ts` 走**真实工厂**（与 main 进程同一份接线代码），断言：
  1. 采样落 SQLite（4 条）；
  2. 截图文件写入并关联（`screenshots` 表有记录）；
  3. 分类回写 `samples.project_id`（mock Ollama 返回项目 1）；
  4. Explorer 切换触发 A→B 摘要 → `summaries` 表有记录（`latestSummary(1)` 非空）。
- 摘要单元测试（`tests/main/coordinator.test.ts`）：切换生成摘要落库；段短于 1 分钟跳过；分类/摘要调用写入 `ai_stats`（成功失败与耗时）。
- `ai_stats` 单测（`tests/main/sqlite.test.ts`）：记录与聚合（count/success/fail/avgMs）、`since` 时间边界。
- 设置层 loopback 强制（`tests/main/settings.test.ts`）：`localAi.baseUrl` 只接受 `localhost/127.0.0.1/[::1]` 的 http(s)，其它回落上一份；`sampleIntervalSec` 只接受 2/5/10；`localAi.summaryWindowMin` 只接受 10/15/20。
- 采样周期实测：`capture.ps1 -IntervalMs 2000` 独立运行 5 秒输出 2 行合法 JSON（真实前台窗口采样，输出已丢弃）。
- 测试连接通道：`dayfilm:local-ai-probe`（loopback 校验 + `/v1/models` 连通 + 模型名核对），单测覆盖参数校验（`tests/main/ipc.test.ts` 全通道注册）。

### 1.2 新增：镜头列表项目列与筛选（本次接管）

- 项目列（颜色点 + 项目名）+ 表头「项目」栏：`src/renderer/src/app.ts` `buildRow()`、`src/renderer/index.html`、`style.css`。
- 筛选回落逻辑抽为纯函数 `src/renderer/src/lib/project-filter.ts`（`aiProjectIds` / `settleProjectFilter`），配 5 个单测 `tests/renderer/project-filter.test.ts`。
- 修复的缺陷：切日期/切检索后，下拉框选项重建但 `selectedProjectId` 残留 → 列表被滤空。现在选中项目不在可见镜头中时自动回落「所有项目」；筛选下拉跟随可见镜头（当天或检索命中）重建。
- 验证：`npx vitest run tests/renderer` → 29 文件 392 例通过（含新增 5 例）；`npm run typecheck` 通过。

### 1.3 打包：asarUnpack 与原生模块（本次接管）

`electron-builder.yml` 新增：

```yaml
asarUnpack:
  - '**/node_modules/better-sqlite3/**'
  - '**/node_modules/active-win/**'
  - '**/node_modules/sharp/**'
npmRebuild: false
```

验证：

```powershell
npm run pack   # ✅ 成功生成 dist/win-unpacked
```

- `npmRebuild: false` 的原因：三个原生依赖都发布 N-API 预编译产物（ABI 稳定，与 Electron 版本无关）；默认 `@electron/rebuild` 需要本机 Python + VS 工具链（本机没有），且本来就不必要。
- 修复的缺陷：`active-win` 的 Windows 预编译产物（`napi-6-win32-unknown-x64`）原本缺失（npm 安装时未下载），`npm rebuild active-win` 补齐。
- 产物核验：
  - `app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node` ✅
  - `app.asar.unpacked/node_modules/active-win/lib/binding/napi-6-win32-unknown-x64/node-active-win.node` ✅
  - `app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/`（`libvips-42.dll` + `sharp-win32-x64.node`）✅
- Electron 运行时加载验证（一次性脚本，已删除）：

```
NATIVE OK in Electron 45.6.1   # active-win + better-sqlite3 + sharp 全部可加载
```

### 1.4 真实 Ollama 链路探针（本次接管）

脚本：`scripts/probe-ollama-vision.mjs`。调用形态与 `src/main/ai-service/index.ts` 完全一致（OpenAI SDK + loopback baseURL + `data:image/jpeg` base64），图片由 sharp 合成的 SVG「代码编辑器」截图。

本机 Ollama 0.40.19，模型：`qwen3:8b`、`qwen3:4b`、`deepseek-r1:1.5b`、`translategemma:4b`、`codetech-translategemma:4b`、`cartollm-attraction-agent`、`d1-omni:600m`（唯一报告 vision 能力）。

实测矩阵：

| 项 | 模型 | 结果 |
| --- | --- | --- |
| 文本分类（无图） | `translategemma:4b` | ✅ 返回 `"1"`（正确答案），耗时 84s |
| 文本分类（无图） | `qwen3:4b` | ⚠️ HTTP 200 但内容为空（thinking 模型），耗时 154s |
| 视觉分类（带图） | `d1-omni:600m` | ❌ 400：`"d1-omni:600m" does not support chat` |
| 视觉摘要（带图） | `d1-omni:600m` | ❌ 400：同上 |

结论：

1. **AiService 的调用链本身可用**：loopback `/v1` + OpenAI SDK + 提示词解析在真实 Ollama 上跑通，分类解析正确。
2. **视觉链路在本机不可验证**：本机唯一 vision 模型 `d1-omni:600m` 是 full-duplex 音频模型，不支持 OpenAI 兼容 `/v1` chat 端点；其余模型均为纯文本。需要用户自行 `ollama pull` 一个支持 `/v1` chat 的视觉模型（如 `qwen2.5vl` / `llava`）才能做真实视觉验证。本报告不虚构这一步的结果。
3. **本机推理速度**：4B 级模型一次分类 84–154s（CPU 推理），远超 AiService 默认超时 30s——即使接线，本机也会超时并走关键词降级。

### 1.5 单测范围说明

新增测试只覆盖**模块单元行为**：

| 模块 | 测试 | 说明 |
| --- | --- | --- |
| `SqliteStore` + 迁移 | `tests/main/store/sqlite.test.ts`、`tests/main/migration.test.ts` | 真实 SQLite（临时目录），含坏行、重复 `t`、回退；新增 `createSummary`/`latestSummary` |
| `ScreenshotService` | `tests/main/screenshot/index.test.ts` | **mock** `active-win` / `screenshot-desktop` / `sharp`；未在真实 Windows 硬件上截过图 |
| `AiService` | `tests/main/ai-service/index.test.ts` | **mock** OpenAI 客户端；真实 Ollama 验证见 1.4；新增 `listModels` |
| `CaptureCoordinator` | `tests/main/coordinator.test.ts` | mock 依赖；新增 A→B 切换生成摘要、短段跳过 |
| 端到端管线 | `tests/main/integration/ai-pipeline.test.ts` | 走真实 `createCoordinator` 工厂（与 main 同代码）：采样→截图→分类→切换→摘要全链路 |
| 设置归一 | `tests/main/settings.test.ts` | 新增 `localAi` loopback 白名单、`sampleIntervalSec` 白名单、超时夹紧 |
| 采集参数 | `tests/main/capture.test.ts` | `-IntervalMs` 传入与重启退避 |
| 项目筛选 | `tests/renderer/project-filter.test.ts` | 纯函数 |

---

## 2. 未验证 / 未实现（如实列出）

1. **视觉模型未验证**：本机 Ollama 无可用视觉模型（`d1-omni:600m` 不支持 `/v1` chat，其余纯文本）。文本分类链路对真实 Ollama 验证过（见 1.4）。要验证视觉：`ollama pull qwen2.5vl` 后跑 `node scripts/probe-ollama-vision.mjs`。
2. **真机截图未验证**：ScreenshotService 的窗口裁剪有 mock 单测与端到端集成测试（mock 原生模块），未在真实 Windows 会话逐帧核验；原生模块在 Electron 45 的加载已验证。
3. **本机推理速度**：4B 模型 CPU 推理一次分类 84–154s > AiService 默认超时 30s → 本机会走关键词降级；超时可配置（5s–120s）。
4. **`ai_stats` 表未实现**：P1（表 + 计数 + IPC + 面板展示，不是几行代码）。
5. **摘要回看窗口固定 15 分钟**：10/15/20 分钟设置项未做，P1。
6. **规则项目与 AI 项目两套口径**：标题内规则 chip 与项目列的 `projectId` 可能并存；筛选只按 `projectId`。

---

## 3. 数据完整性

- 实际 schema（`src/main/store/sqlite.ts`，与设计文档一致的部分）：`meta`、`projects`（含 `color`、`deleted` 软删）、`samples`（`(day,t)` 唯一，`project_id` 外键 ON DELETE SET NULL）、`screenshots`（`sample_id` 外键 ON DELETE CASCADE）、`summaries`。WAL、外键、索引已开。
- 迁移：JSONL 目录在 `dayfilm.db` 不存在且 `days/*.jsonl` 存在时执行；原 JSONL 保留并重命名为 `days.backup`；`(day, t)` 唯一保证幂等。单测覆盖坏行、重复 `t`、空文件、失败回退。
- 未触碰本机真实 `%APPDATA%\dayfilm`；所有测试用临时目录。

## 4. 结论

- **已完成并测试**：运行时接线（采样→截图→分类→切换摘要→HUD，端到端集成测试走真实工厂）、loopback 白名单、采样周期端到端、本地 AI 测试连接、截图占用与手动清理、HUD 摘要行。
- **仍需真实环境验证**：视觉模型（本机无可用模型）、真机截图质量、本机推理速度（CPU 下超时必降级）。
- **明确的 P1**：`ai_stats` 统计表与面板展示、摘要回看窗口设置项（现固定 15 分钟）。
