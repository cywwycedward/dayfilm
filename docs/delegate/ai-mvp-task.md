# Dayfilm AI 项目 MVP 委派任务书

**委派方：** 主 Agent  
**执行方：** `aipai-claude/claude-opus-5-5`（thinking=max）  
**工作区：** `D:\core\workspace\mine\github_mine\dayfilm-ai-mvp`  
**分支：** `feature/ai-project-mvp`（从 `develop` @ `b0f2134` 切出）  
**目标：** 完成 `AI-PROJECT-DESIGN.md` 定义的阶段 1（MVP），交付可运行、可验证、已提交的完整链路。

---

## 0. 先读这些

1. 本文件。
2. 工作区根目录的 `AI-PROJECT-DESIGN.md`（57 KB，权威设计；先通读，按它实施）。
3. `AGENTS.md`、`docs/agents/INDEX.md`、`docs/agents/policies/collaboration.md`、`docs/engineering/conventions.md`、`docs/engineering/git-workflow.md`。
4. 相关现有契约与文档：
   - `docs/api/ipc-contract.md`
   - `docs/data/store-format.md`
   - `docs/architecture/dayfilm.md`
   - `docs/specs/INDEX.md`
   - `docs/operations/run.md`

工作区是独立 worktree。只在当前目录工作，不要切换到主 checkout，不要推送到远端。

---

## 1. 当前基线（不要重做）

- Electron 已升级到 `45.6.1`（Node `24.23.0`），electron-vite `6`、Vite `8`、Vitest `5`。
- `better-sqlite3@13.2.0` 已加入 `dependencies`，并已在 Electron 45 中验证可加载。
- 已实现 `src/main/store/sqlite.ts`：
  - Schema：`meta`、`projects`、`samples`、`screenshots`、`summaries`。
  - 方法：`appendSample(day, sample, projectId?, confidence?)`、`readDaySamples`、`listDays`、`createProject`、`listProjects`、`attachScreenshot`、`close`。
  - WAL、外键、索引已配置。
- 已实现 `tests/main/sqlite.test.ts`（16 例，当前通过）。
- 现有 732 个测试、typecheck、build 都应先跑一遍确认基线。
- 工作区没有 `node_modules`；先执行 `npm ci`（或 `npm install`），再跑基线。

**第一步：** 跑基线并记录结果：

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

如果基线失败，先修基线或报告阻塞；不要在坏基线上继续堆功能。

---

## 2. 范围：只做阶段 1（MVP）

按设计文档 Week 1 Day 3-7 → Week 4 实施。**不要做阶段 2/3**（用户纠正学习、截图压缩/清理策略、项目自动发现、细粒度摘要、OCR、7B 模型、RAG、视频理解）。

MVP 必须包含：

1. **JSONL → SQLite 迁移**（Day 3-4）
   - 启动时检测：`dayfilm.db` 不存在且 `days/*.jsonl` 存在 → 迁移。
   - 迁移前备份/保留原 JSONL；迁移后重命名为 `days.backup`（或等价安全位置）。
   - 逐日读取、跳过坏行、批量事务写入；`(day, t)` 唯一。
   - 迁移报告：天数、条数、错误、耗时；失败可回退到 JSONL 模式并暴露错误。
   - 迁移幂等（重复启动不重复插入）。
   - 保留 `readDay` / `listDays` / `append` / `sizeOf` / `removeDay` 语义，供 `DayCache`、`retention`、`buffer` 使用。
   - 为迁移写单元/集成测试（含坏行、重复 t、空文件、失败回退）。

2. **截图采集**（Day 5-7）
   - 每个采样周期截取**当前活跃窗口**，不是全屏。
   - 先审查成熟库：`screenshot-desktop`（只截显示器，不截窗口）、`node-screenshots`（Rust，支持窗口）、`active-win` + `screenshot-desktop` + `sharp` 裁剪等。选择能满足“窗口级截图”的成熟方案；不要手搓 Win32 GDI。
   - 如果窗口级方案不可行，才退回全屏；全屏必须是**显式设置**并在界面/文档中说明隐私差异，不能静默全屏。
   - 截图存 `%APPDATA%\dayfilm\screenshots\YYYY-MM-DD\<t>.jpg`；JPEG 质量优先 90；使用 `sharp` 做压缩/缩放（若库本身支持 JPEG 可简化）。
   - 截图与采样关联到 `screenshots` 表；截图失败记 `null`，不阻塞采样。
   - 截图与采样解耦：截图慢不能阻塞 `capture.ps1` 的行处理；有背压/丢弃策略。
   - 跳过锁屏/away/空闲状态截图（至少跳过 `isAway`；空闲 ≥60s 也建议跳过，并在文档说明）。
   - MVP **不做自动清理**（用户明确“截图暂时先不清理”），但要在设置页显示已用空间，并提供手动清理入口（低风险、可做）。
   - 采样周期可配置：`capture.ps1` 支持 `-IntervalMs`；设置项默认值、范围、UI 一起改。默认值按设计文档建议取 5 秒（2/5/10 可选），以减少截图爆炸；在交付说明里明确“默认从 2s 改为 5s”的产品影响。若你认为应保持 2s，必须写明理由与存储估算。

3. **AI 服务层**（Day 8-12）
   - 只连本地 Ollama；禁止云端。`baseUrl` 默认 `http://127.0.0.1:11434`，校验只允许 loopback（`localhost` / `127.0.0.1` / `[::1]`）；非 loopback 直接拒绝并在设置页说明。
   - **优先成熟库**：现有 `openai` SDK 已能走 Ollama 的 OpenAI 兼容 `/v1`；设计文档推荐 `ai` + `@ai-sdk/ollama`。先审查两者，选一个并记录理由；不要手写 fetch/SSE 解析。若选 `ai`，注意与现有 `openai` 依赖共存。
   - 分类：输入项目列表（名称+描述）+ 当前窗口 `exe/title` + 截图；输出项目 ID 或 null；解析失败/超时降级为 `null` 或关键词规则。
   - **分类不能每条都同步等模型**：2B 模型单次 5–15 秒，采样 2–5 秒。实现异步队列：单飞（single-flight）、相同窗口去重、积压时复用最近结果/标 pending；采样落库不被阻塞。每个采样最终都要有 `project_id` 或明确 `null`；不要假装实时。
   - 摘要：项目 A → B 切换时，为 **A** 生成摘要（不是 B）。取 A 最近 N 分钟的截图（设置项 10/15/20 分钟），最多取 M 张（例如 20 张，均匀抽样），加上 A 的窗口标题/进程摘要；输出一句话（≤50 中文字符）。
   - 摘要异步、可取消；只保留最新请求；失败降级为确定性摘要（“你在 Code 里编辑了 …”）。
   - 摘要写入 `summaries` 表；HUD 显示“当前项目 + 该项目最近一条摘要”。
   - 统计：记录 classify/summarize 的次数、成功/失败、耗时；写入 `ai_stats` 表（设计文档有定义），设置页展示。
   - 超时、重试、日志：不记录截图 base64/完整标题；错误信息可展示但不含敏感内容。

4. **采集协调层**（Day 13-14）
   - 新增 `CaptureCoordinator`（或等价模块）：合并窗口采样 + 截图 + 分类 + 存储；保持 `capture.ps1` 只管窗口事实。
   - 处理采集暂停/恢复、休眠、跨天、应用退出；退出前 flush 队列，避免丢最后一批。
   - 与现有 `ingest` 的时钟守卫、脱敏、写缓冲、`DayCache` 协作；不要绕过脱敏。
   - 截图与采样使用相同的 `t`/day；截图路径关联到 sample 行。

5. **设置与项目管理 UI**（Day 15-17）
   - 设置抽屉新增分区（建议“项目 AI”或“AI 与项目”），包含：
     - Ollama 地址、模型名、超时、测试连接；
     - 采样/截图为同一周期（2/5/10 秒）；
     - 摘要回看窗口（10/15/20 分钟）；
     - 截图存储占用 + 手动清理；
     - 项目管理（新增/编辑/删除；名称 ≤32 字，描述 ≤200 字，颜色）；
     - AI 统计。
   - 设置写入走现有 `SettingsStore` 白名单校验；新字段必须校验、回落、持久化；不要破坏旧设置文件（未知字段丢弃、缺省用默认）。
   - 项目管理 IPC 与 UI 一起完成；删除项目时采样 `project_id` 置 NULL（外键已设）。
   - 现有“模型”分区是 OpenAI 故事线候选，不要和本地项目 AI 混在一起；可以复用 `ai` 配置或新增 `localAi`，但要在文档写清两者区别。

6. **HUD**（Day 18-19）
   - 从 360×148 调整到能容纳“项目 + 一句话摘要”（建议 360×200；同步修改 `HUD_HEIGHT`、CSS、位置夹紧测试）。
   - 显示：当前项目名 + 摘要（最多 2 行，超出截断/展开）；加载中/降级状态；点击项目打开主窗口并定位到该项目（若主窗口已有筛选/列表）。
   - 订阅 AI 状态推送；不要在 HUD 里发写操作（沿用现有 HUD 只读约定）。
   - 保留现有 HUD 的状态、应用/标题、时长、今日统计、节奏柱；不要丢功能。

7. **主窗口**（Day 20-21）
   - 镜头列表新增“项目”列（可切换/默认显示），按项目筛选；项目颜色点。
   - 项目切换摘要可在镜头行/详情中查看（至少显示最近一条摘要）。
   - 保持现有虚拟列表、键盘导航、搜索、日期切换行为；不要破坏现有 732 测试。

8. **测试与交付**（Day 22-28）
   - 单元测试：迁移、截图命名/失败、分类队列/降级、摘要解析/降级、设置校验、IPC 注册、项目 CRUD。
   - 集成测试：临时 userData 下“采样→截图（mock）→分类（mock Ollama）→切换→摘要→HUD 状态”；不得依赖真实 Ollama。
   - 性能/容量：至少测 30 天 × 4.3 万条迁移；截图写入吞吐；分类队列积压；记录数字。
   - 全量 `npm run typecheck`、`npm test`、`npm run build` 通过；保留现有 732 例。
   - 新增 `scripts/probe-ai-mvp.mjs`（若可行）：用 mock 数据/假 Ollama 验证 HUD 项目+摘要、设置页项目 CRUD、迁移。探针需独立 userData，不碰本机数据。
   - 文档：新增/更新
     - `docs/specs/dayfilm-v5-ai-project.md`（行为规格，登记到 `docs/specs/INDEX.md`）
     - `docs/api/ipc-contract.md`（新通道、设置字段）
     - `docs/data/sqlite.md` 或更新 `docs/data/store-format.md`（Schema、迁移、截图目录）
     - `docs/architecture/dayfilm.md`（采集/AI/存储分层）
     - `docs/agents/adr/0006-sqlite-storage.md`（ADR：为什么从 JSONL 换 SQLite；更新 ADR 索引）
     - `docs/operations/ai-mvp-verification.md`（实际验证记录）
     - `README.md` 的功能/设置说明（简要）
   - 不要修改 `AI-PROJECT-DESIGN.md`（它是输入，不是交付物）；如需偏差，写在状态报告里。

---

## 3. 关键约束

1. **隐私**：截图和 AI 推理全部本地；只允许 loopback Ollama；不得新增任何云端请求；日志不记录截图内容/完整标题/base64。
2. **成熟库优先**：截图、SQLite、AI SDK、图像处理优先用成熟依赖；新增依赖前做审查（维护状态、下载量、Electron 45 兼容、License），并把选型理由写进状态报告/ADR。不要手搓截图、HTTP 流、SQL 迁移框架。
3. **不破坏现有功能**：现有日/周视图、搜索、导出、HUD、托盘、快捷键、标记、手记、安全守卫都必须保留；现有测试不能删/改弱来通过。
4. **docs-first**：先写/改规格与契约，再改代码；实现与文档不一致时，先改文档再改代码，或记录偏差。
5. **单写者**：只有你在这个 worktree 写代码；不要启动子 Agent；不要碰主 checkout。
6. **提交**：每个阶段至少一次提交；提交信息用 `feat:` / `fix:` / `docs:` / `test:` / `refactor:`；不要 push、不要打 tag。
7. **数据安全**：迁移前备份；测试只用临时目录；不要读写真实的 `%APPDATA%\dayfilm`。
8. **失败降级**：Ollama 不可用、截图失败、迁移失败、模型超时都不能让应用崩溃或阻塞采样；HUD/设置页要有可读状态。

---

## 4. 需要你做的技术决策（写进状态报告）

1. 截图库：`screenshot-desktop` 只能截显示器；窗口级用 `node-screenshots` 还是 `active-win` + `screenshot-desktop` + `sharp` 裁剪？选一个并验证 Windows 上能截当前窗口；说明失败回退。
2. AI SDK：复用现有 `openai` SDK（Ollama OpenAI 兼容 `/v1`）还是新增 `ai` + `@ai-sdk/ollama`？选一个并说明与现有 `openai` 故事线通道的关系。
3. 存储抽象：直接替换 `DayStore` 为 `SqliteStore`，还是抽 `SampleStore` 接口 + JSONL/SQLite 两实现？优先低风险、可回退。
4. 采样/截图默认周期：设计文档建议 5s，现有实现是 2s；默认值、设置范围、迁移策略（升级后是否保留 2s）由你定，但必须写清存储估算与产品影响。
5. 分类队列：单飞 + 去重 + 积压复用；明确“每条采样最终都有 project_id 或 null”的保证与延迟上界。
6. 摘要范围：A→B 切换时总结 A 的最近 N 分钟；最多几张图；如何均匀抽样；如何避免 token 爆炸。
7. HUD 高度/布局：360×200 是否够；多屏夹紧、焦点、点击行为。
8. 迁移回退：迁移失败时如何继续用 JSONL；是否双写；如何避免用户数据丢失。

---

## 5. 交付物与验收

### 必须交付

- [ ] 可运行的 `npm run build` / `npm start`（MVP 链路可手工验证）
- [ ] SQLite 迁移完成，旧 JSONL 有备份，失败可回退
- [ ] 截图（窗口级，或显式全屏设置）+ 与采样关联
- [ ] 本地 Ollama 配置 + 测试连接
- [ ] 项目 CRUD + 采样分类 + 切换摘要 + HUD 显示
- [ ] 设置页项目 AI 分区 + 统计
- [ ] IPC/preload/类型/文档同步
- [ ] 新增测试；全量 732+ 通过；typecheck/build 通过
- [ ] `docs/delegate/ai-mvp-status.md`：分阶段进展、提交、决策、验证数字、已知问题
- [ ] 最终报告：怎么跑、怎么配 Ollama、怎么验证、哪些没做/没验

### 验收命令

```powershell
npm run typecheck
npm test
npm run build
# 可选：
node scripts/probe-ai-mvp.mjs
```

### 失败即不接受

- 删除/弱化现有测试来“通过”
- 截图默认全屏且未告知
- 把截图/标题发到非 loopback 地址
- 分类同步阻塞采样导致采样丢失
- 迁移失败后原 JSONL 不可用/被删
- 破坏现有日/周/搜索/导出/HUD/托盘功能

---

## 6. 工作方式与汇报

1. **自主推进**：不要在每个小步骤停下来等确认。按 Week 1 → Week 4 顺序做；每个阶段结束提交一次，并更新 `docs/delegate/ai-mvp-status.md`。
2. **状态文件**：每完成一个阶段，在 `docs/delegate/ai-mvp-status.md` 写：
   - 阶段/日期
   - 提交 ID
   - 改动文件
   - 验证命令与结果
   - 关键决策与偏差
   - 阻塞/风险
   - 下一步
3. **阻塞**：只有遇到无法安全默认的产品/隐私决策时才停；在状态文件写清问题、候选、你的建议，然后保持终端等待。不要静默猜测。
4. **长报告**：写文件，不要只在终端里刷。
5. **完成后**：最后一条状态写“MVP 完成/未完成”，列出未完成项和验证结果；不要自行 push 或发版。

---

## 7. 明确不做（阶段 2/3）

- 用户纠正学习 / 离线微调 / corrections 表的使用
- 截图自动清理（7 天原图/30 天缩略图）——MVP 只做手动清理/占用显示
- 项目自动发现 / 聚类
- 细粒度摘要 / OCR / 7B 模型 / RAG / 视频理解
- 云模型 / 非 loopback 端点
- 跨平台（仍只 Windows）
- 破坏现有 JSONL 兼容性的迁移（必须可回退）

---

**开始条件：** 基线检查通过；`AI-PROJECT-DESIGN.md` 已读；本任务书已读。  
**完成条件：** 第 5 节全部满足，状态文件与最终报告齐全。
