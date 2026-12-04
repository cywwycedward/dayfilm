# AI 项目 MVP — 验证报告（真实记录）

**分支**: `feature/ai-project-mvp`  
**验证者**: 接管 Agent（aipai-claude 配额耗尽后的后备模型）  
**验证时间**: 2026-01（本机，Windows 11 x64，Electron 45.6.1）  
**状态**: 代码与单测齐备；运行时 AI 链路未接线（见「未验证/未实现」）

本报告只记录**实际执行过的命令与结果**。上一版报告声称「814 测试全部通过、生产就绪」，其中多项内容（真实 Ollama、Windows 窗口截图、数据流端到端）当时并未验证，已被本版替换。

---

## 1. 实际验证结果

### 1.1 全量检查（接管时基线）

```powershell
npm run typecheck   # ✅ 无错误（node + web 两个工程）
npm test            # ✅ 63 个文件、819 个测试全部通过
npm run build       # ✅ electron-vite build 成功
```

> 基线 732 例 + 本分支新增测试。无测试被删除或弱化。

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
| `SqliteStore` + 迁移 | `tests/main/store/sqlite.test.ts`、`tests/main/migration.test.ts` | 真实 SQLite（临时目录），含坏行、重复 `t`、回退 |
| `ScreenshotService` | `tests/main/screenshot/index.test.ts` | **mock** `active-win` / `screenshot-desktop` / `sharp`；未在真实 Windows 硬件上截过图 |
| `AiService` | `tests/main/ai-service/index.test.ts` | **mock** OpenAI 客户端；真实 Ollama 验证见 1.4 |
| `CaptureCoordinator` | `tests/main/coordinator/index.test.ts` | mock 依赖 |
| 集成 | `tests/main/integration/ai-pipeline.test.ts` | mock Ollama 的进程内链路 |
| 项目筛选 | `tests/renderer/project-filter.test.ts`（本次新增） | 纯函数 |

---

## 2. 未验证 / 未实现（如实列出）

1. **运行时 AI 链路未接线**：`src/main/index.ts` 中 `coordinator = null`（`// shortcut: defer full coordinator initialization...`）。生产运行中截图、分类、摘要**都不会发生**；`samples.project_id` 永远为空，HUD 项目名恒为空，项目列恒为空列。
2. **摘要未接线**：`CaptureCoordinator` 没有调用 `AiService.generateSummary` 的代码，`summaries` 表不会写入；HUD 不显示摘要（只有项目名）。
3. **窗口级截图未在真实硬件验证**：ScreenshotService 的逻辑有单测（mock），但没有在真实 Windows 会话里截过当前窗口；窗口边界失败时回退全屏的策略默认关闭（`allowFullScreen: false`），符合隐私要求。
4. **`ai_stats` 表未实现**：设计文档提到的统计表不存在，设置面板没有 AI 统计展示。
5. **截图存储占用 + 手动清理未实现**：设置面板没有截图空间显示和清理入口。
6. **采样/截图周期不可配置**：`capture.ps1` 没有 `-IntervalMs`，设置没有周期字段（仍是原有 2s 节奏）。设计文档建议的 5s 默认未落地。
7. **本地 AI 设置复用 `settings.ai`**：设置面板「AI 分类与摘要」分区读写的是与 OpenAI 故事线通道同一块 `ai` 配置；loopback 限制只在 `AiService` 内部，设置白名单只要求 `http(s)` 绝对地址。
8. **视觉分类未验证**：见 1.4，本机无可用视觉模型。
9. **旧规则项目与 AI 项目是两套语义**：标题内的规则 chip（`matchProject`）与「项目」列（`Scene.projectId`）可能并存；筛选只按 `projectId` 工作。启动时 `migrateProjectRules()` 会把旧规则迁成 SQLite 项目，但规则命中本身不会回写 `project_id`。

---

## 3. 数据完整性

- 实际 schema（`src/main/store/sqlite.ts`，与设计文档一致的部分）：`meta`、`projects`（含 `color`、`deleted` 软删）、`samples`（`(day,t)` 唯一，`project_id` 外键 ON DELETE SET NULL）、`screenshots`（`sample_id` 外键 ON DELETE CASCADE）、`summaries`。WAL、外键、索引已开。
- 迁移：JSONL 目录在 `dayfilm.db` 不存在且 `days/*.jsonl` 存在时执行；原 JSONL 保留并重命名为 `days.backup`；`(day, t)` 唯一保证幂等。单测覆盖坏行、重复 `t`、空文件、失败回退。
- 未触碰本机真实 `%APPDATA%\dayfilm`；所有测试用临时目录。

## 4. 结论

- **可安全合并的部分**：SqliteStore、迁移、项目 CRUD、镜头列表项目列与筛选、HUD 项目名、打包配置、真实 Ollama 文本链路验证——均有测试或实测支撑。
- **不能宣称完成的**：AI 分类/截图/摘要的生产运行链路（coordinator 未接线）、视觉验证、统计与清理 UI。这些在合并前要么接线并真机验证，要么在发布说明里明确告知用户该功能尚未生效。
