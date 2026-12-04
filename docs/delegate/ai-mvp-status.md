# Dayfilm AI 项目 MVP — 状态报告（接管版）

**分支**: `feature/ai-project-mvp`（从 `develop` @ `b0f2134` 切出，独立 worktree）  
**执行**: 原 `aipai-claude`（配额耗尽）→ 接管 Agent（后备模型）  
**最后更新**: 本次会话结束  
**结论**: **MVP 未完成**。代码与单测齐备，但运行时 AI 链路（截图/分类/摘要）从未接线；视觉分类在本机不可验证。详情见下。

> 注意：本文件**替换**了上一版「全部完成并验证」的报告。上一版多项结论（真实 Ollama、真机截图、生产就绪）当时没有实际验证，不采信。真实记录见 `docs/operations/ai-mvp-verification.md`。

---

## 1. 本次接管做了什么（提交记录）

| 提交 | 内容 | 验证 |
| --- | --- | --- |
| `37f3d76` | 镜头列表行内显示 AI 摘要（未提交的改动，接管时先验证后提交） | typecheck ✅；`tests/renderer` 387 例 ✅ |
| `7165839` | 镜头列表新增「项目」列（颜色点+项目名）+ 表头；修复筛选残留缺陷（切日期/检索后选中项目消失时回落全部；筛选跟随可见镜头重建）；`Project` 类型补 `color` | typecheck ✅；`tests/renderer` 392 例 ✅（新增 5 例纯函数测试） |
| `9b454b6` | `electron-builder.yml`：asarUnpack 三个原生模块 + `npmRebuild: false`；补齐 `active-win` 缺失的 win32 N-API 预编译产物 | `npm run pack` ✅；`app.asar.unpacked` 内三个模块的 `.node`/libvips 齐全 ✅；Electron 45 运行时加载验证 ✅ |
| `872d037` | `scripts/probe-ollama-vision.mjs`：与 AiService 同形态的真实 Ollama 探针（文本分类 ✅ / 视觉 ❌，矩阵见下） | 本机实测（见验证报告 1.4） |
| 本分支后续 | 文档修正与状态（本次会话最后一个 docs 提交） | — |

## 2. 真实实现状态

### 已实现且有测试/实测支撑

- `SqliteStore`（`src/main/store/sqlite.ts`）：`meta` / `projects` / `samples` / `screenshots` / `summaries` 五张表，WAL、外键、索引、软删项目。
- JSONL → SQLite 迁移（备份 `days.backup`、坏行跳过、幂等、失败回退），单测覆盖。
- 项目 CRUD：IPC（`list-projects` / `create-project` / `update-project` / `delete-project`）+ 设置面板 UI + 旧规则迁移（`migrateProjectRules` / `projectsToRules`）。
- 镜头列表：项目列（颜色点）+ 表头 + 筛选（回落逻辑修复，`Scene.projectId` 口径）+ 行内摘要 chip。
- HUD：`LiveState.currentProject` + `📂 项目名` 显示（数据来自 SQLite，链路未接线时恒为空）。
- 打包：asarUnpack + 免重建配置，产物已核验；三个原生模块在 Electron 45 中加载通过。
- `AiService` 文本分类链路对真实 Ollama 跑通（`translategemma:4b` 返回正确项目号）。

### 未实现（如实）

1. **采集协调器未初始化**：`src/main/index.ts` `coordinator = null`。生产运行中截图、分类、摘要都不会发生——这是整个 MVP 最大的缺口，上一版报告把它写成「deferred、风险低」，实际上等于核心功能没有上线。
2. **摘要未接线**：`CaptureCoordinator` 没有调用 `generateSummary` 的代码；`summaries` 表从不写入；HUD 不显示摘要。
3. **视觉分类未验证**：本机 Ollama 唯一 vision 模型 `d1-omni:600m` 不支持 OpenAI 兼容 `/v1` chat（400）；其余模型纯文本。需要用户 pull 一个支持 `/v1` 的视觉模型才能验证。
4. **`ai_stats` 表**：未实现，设置面板无统计。
5. **截图占用显示 + 手动清理**：未实现。
6. **采样/截图周期可配置（2/5/10s）**：未实现，`capture.ps1` 无 `-IntervalMs`。
7. **设置面板「测试连接」**：本地项目 AI 没有测试连接按钮（现有 `ai-probe` 属于 OpenAI 故事线通道）。
8. **设置白名单不限制 `ai.baseUrl` 为 loopback**：loopback 校验只在 `AiService` 内部。

## 3. 关键决策记录

1. **截图库**：`active-win`（窗口边界）+ `screenshot-desktop`（显示器）+ `sharp`（裁剪/JPEG）——沿用前序实现；窗口级失败时不静默全屏（`allowFullScreen: false` 默认）。⚠️ 未在真机验证。
2. **AI SDK**：复用现有 `openai` SDK 走 Ollama 的 `/v1`，未引入 `ai` + `@ai-sdk/ollama`；与 OpenAI 故事线通道共用 `settings.ai` 配置块（差异已写入 ipc-contract 文档）。
3. **存储抽象**：双存储（JSONL 主链路 + SQLite 项目/截图/摘要），未替换 `DayStore`；ADR 0006 记录了合并路径。
4. **打包**：`npmRebuild: false`——三模块都是 N-API 预编译（ABI 稳定），默认 rebuild 需要本机没有的 Python/VS 工具链，且不必要。
5. **本机推理速度**：4B 模型 CPU 推理一次分类 84–154s > AiService 默认超时 30s → 即使接线，本机也会超时走关键词降级。接线时必须把超时做成可配置，或在文档里写清硬件要求。

## 4. 验收对照（任务书第 5 节）

- [x] `npm run typecheck` / `npm test` / `npm run build` 通过（819 例）
- [x] SQLite 迁移 + 备份 + 回退（单测）
- [ ] 截图与采样关联（**运行时未接线**；代码与单测有）
- [ ] 本地 Ollama 配置 + 测试连接（配置 UI 有；测试连接无；文本链路实测过，视觉不可验证）
- [x] 项目 CRUD（IPC + UI + 测试）
- [ ] 采样分类 + 切换摘要 + HUD 显示（**运行时未接线**）
- [ ] 设置页项目 AI 分区 + 统计（分区有；统计无）
- [ ] IPC/preload/类型/文档同步（类型/IPC 已同步；ipc-contract 已补项目通道）
- [x] 新增测试；全量通过
- [x] 状态报告（本文件）+ 验证报告（`docs/operations/ai-mvp-verification.md`）

## 5. 遗留事项与建议

1. **接线采集协调器**（第一优先）：在 `src/main/index.ts` 用设置里的 `ai` 配置构造 `AiService`（loopback 校验）与 `ScreenshotService`，`ai.enabled` 为真时启用；`ai.baseUrl` 非 loopback 时直接禁用并记日志。工作量小（协调器已测过），但接完后需要真机验证截图与分类。
2. **补视觉模型后重跑探针**：`ollama pull qwen2.5vl`（或 llava）→ `node scripts/probe-ollama-vision.mjs`。
3. **摘要链路**：协调器里补 A→B 切换时对 A 的摘要生成，HUD 显示最近一条。
4. **超时可配置**：本机 4B 模型 84–154s/次，默认 30s 超时实际等于永远降级。
5. 删除/合并遗留的状态文件（`STATUS_FINAL.md`、`docs/delegate/*` 大量过程文件）留给主 Agent 决定。

## 6. 验证命令与结果（本次会话实测）

```powershell
npm run typecheck   # ✅
npm test            # ✅ 63 文件 / 819 例
npm run build       # ✅
npm run pack        # ✅ dist/win-unpacked，unpacked 原生模块齐全
node scripts/probe-ollama-vision.mjs
# [OK]   classify-text model=translategemma:4b answer="1" latencyMs=83929
# [FAIL] classify-vision model=d1-omni:600m status=400 reason="d1-omni:600m" does not support chat
# [FAIL] summarize-vision model=d1-omni:600m status=400 同上
```

未 push、未打 tag，只在本 worktree 提交。
