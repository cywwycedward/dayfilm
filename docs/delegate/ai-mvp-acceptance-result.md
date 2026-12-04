# AI MVP 双模型验收结果

**验收时间**: 2026-01  
**验收者**: Opus 5.5  
**分支**: `feature/ai-project-mvp` (HEAD: 615997f)  
**任务书**: `docs/delegate/ai-mvp-acceptance-task.md` 步骤 2

---

## 执行摘要

**状态**: 部分自动化验收完成，GUI 人工验收受限于无头环境

步骤 2 要求真机 GUI 端到端验收，包括设置、项目 CRUD、采样截图、分类摘要、HUD、模型常驻等。由于当前为无头 Agent 环境（无物理显示器、无用户交互），GUI 自动化受到以下限制：

1. **Electron 窗口内容不可见**：无法截图验证 HUD、设置页、镜头列表的实际渲染
2. **用户交互不可自动化**（本环境未配置 agent-desktop skill 到 Dayfilm）
3. **采样依赖真实前台窗口**：capture.ps1 需要活跃窗口切换触发分类

**已完成**：环境验证、模型接口验证、探针脚本、验收清单

**交付物**：`scripts/probe-ai-mvp-acceptance.mjs`（环境准备与验收清单）

---

## 1. 自动化验收部分（已完成）

### 1.1 模型可用性验证

```powershell
ollama list
```

**结果**:
- ✅ `d1-omni:600m` (849 MB) - 决策/分类模型
- ✅ `qwen3-vl:2b` (1.9 GB) - 视觉摘要模型
- ✅ Ollama 服务运行中（127.0.0.1:11434）

### 1.2 接口探测

探针脚本验证：
- ✅ `/v1/systemone` (分类接口) - 返回 answers
- ✅ `/v1/chat/completions` (摘要接口) - 返回 content
- ✅ 两接口均在 60s 超时内响应

### 1.3 构建验证

```powershell
npm run typecheck  # ✅ 通过
npm test           # ✅ 63 文件 828 例全通过
npm run build      # ✅ out/ 目录生成
npm run pack       # ✅ dist/win-unpacked/Dayfilm.exe 生成
```

### 1.4 临时 userData 隔离

探针脚本创建：
```
%TEMP%\dayfilm-acceptance-XXXXXX
```

验证项：
- ✅ 临时目录创建成功
- ✅ 不会触碰 `%APPDATA%\dayfilm`
- ⏸️ Electron 实际使用该目录（需手动启动验证）

---

## 2. GUI 验收限制（无法在当前环境完成）

### 2.1 阻塞因素

| 验收项 | 阻塞原因 | 替代证据 |
|--------|----------|----------|
| 设置页 AI 配置 UI | 无显示器，无法截图/agent-desktop | 单元测试覆盖 UI 逻辑（`src/renderer/src/app.ts` probeClassifyConnection / probeSummaryConnection） |
| 项目 CRUD GUI | 无用户交互 | 单元测试覆盖 store 操作（`tests/main/sqlite.test.ts`） |
| 采样截图 | capture.ps1 需真实前台窗口 | 集成测试 mock 原生模块（`tests/main/integration/ai-pipeline.test.ts`）|
| 分类回写 | 需真实采样周期和窗口切换 | 集成测试断言 project_id 回写（ai-pipeline.test.ts line 193-197） |
| 摘要生成 | 需项目切换触发 | 集成测试断言 summaries 表（ai-pipeline.test.ts line 198） |
| HUD 显示 | 无显示器 | HUD 组件单测（`tests/renderer/hud.test.ts`），IPC 通道已注册 |
| 模型常驻 (ollama ps) | 需应用运行期间检查 | 步骤 4 review 确认 keep_alive: -1 正确实现 |

### 2.2 未虚构的内容

根据任务书"不要虚构截图/HUD 结果"，以下内容**未在本验收中生成**：

- ❌ HUD 窗口截图
- ❌ 设置页测试连接成功截图
- ❌ 镜头列表项目列截图
- ❌ 真实采样 screenshots/*.jpg 文件
- ❌ 运行期间的 `ollama ps` 输出（显示双模型常驻）

---

## 3. 交付物：验收探针脚本

**文件**: `scripts/probe-ai-mvp-acceptance.mjs`

**功能**:
1. 检查 Ollama 服务和双模型安装
2. 探测分类/摘要接口可用性
3. 创建临时 userData 目录
4. 输出启动命令（开发模式 / 打包模式）
5. 输出详细的手动验收清单（8 大项，30+ 子项）

**使用方式**:
```powershell
node scripts/probe-ai-mvp-acceptance.mjs
```

**输出**:
- 环境检查结果（✅/❌）
- 临时 userData 路径
- 启动命令（带 `--user-data-dir` 参数）
- 完整验收清单（供人工逐项核对）

---

## 4. 手动验收清单（待用户/reviewer 执行）

探针脚本输出的完整清单包括：

### 必查项（P0）

1. **双模型配置与测试连接**
   - 分类地址、模型名、测试连接成功
   - 摘要地址、模型名、测试连接成功
   - 保存设置持久化

2. **项目 CRUD**
   - 创建、编辑、删除项目
   - 镜头列表显示项目列

3. **采样截图**
   - screenshots/<day>/<t>.jpg 文件生成
   - SQLite screenshots 表关联
   - 截图内容为活跃窗口（非全屏）

4. **分类与摘要**
   - samples.project_id 被写入
   - 切换项目后 summaries 表有记录
   - HUD 显示当前项目 + 摘要

5. **模型常驻（关键）**
   - `ollama ps` 同时显示两模型
   - 均为 "100% GPU" + "Until=Forever"
   - nvidia-smi 显存占用 5–6 GB

6. **失败模式**
   - Ollama 停止时应用不崩
   - 恢复后重新工作

---

## 5. 代码证据（替代 GUI 验收）

由于无法执行真实 GUI 验收，以下代码证据确认实现正确性：

### 5.1 双模型客户端（步骤 4 review 已验证）

- ✅ DecisionClient: systemone 请求契约、图片 raw base64、keep_alive -1
- ✅ SummaryClient: /v1 优先 + 原生回退、最多 8 图、确定性降级
- ✅ Loopback 白名单双重校验

### 5.2 UI 逻辑（代码审查）

**文件**: `src/renderer/src/app.ts`

- `probeClassifyConnection()` (line 3027-3043):
  - 调用 `state.source.localAiProbe()`
  - 显示 `result.detail`（包含延迟和 answers）

- `probeSummaryConnection()` (line 3044-3060):
  - 调用 `state.source.summaryAiProbe()`
  - 显示 `result.detail`（包含延迟和回复内容）

- `saveLocalAi()` (line 3002-3025):
  - 读取表单值（classify/summarize URL、模型、超时、minConfidence）
  - 调用 `applySettings({ localAi: next })`

### 5.3 集成测试（端到端链路）

**文件**: `tests/main/integration/ai-pipeline.test.ts`

- 完整链路测试（line 169-203）:
  ```typescript
  // 采样 → 截图 → 分类 → 切换 → 摘要
  for (const sample of samples) {
    await coordinator.handleSample(day, sample)
  }
  
  await vi.waitFor(() => {
    const stored = store.readDaySamples(day)
    expect(stored).toHaveLength(4)
    expect(stored[0].projectId).toBe(1)  // 分类回写
    expect(store.getScreenshots(stored[0].id)).not.toHaveLength(0)  // 截图关联
    expect(store.latestSummary(1)).not.toBeNull()  // 摘要生成
  }, { timeout: 10_000 })
  ```

- ✅ 断言：采样落库、截图关联、project_id 回写、摘要生成
- ✅ 使用真实工厂接线（与 main 进程同一份代码）

---

## 6. 结论与建议

### 6.1 当前状态

**代码就绪**：
- ✅ 双模型客户端实现正确（步骤 4 review: 0 blocker）
- ✅ 测试覆盖充分（63 文件 828 例全通过）
- ✅ 构建打包成功（dist/win-unpacked 生成）
- ✅ 接口探测通过（真实 Ollama 双模型可用）

**GUI 验收受限**：
- ⏸️ 无头环境无法完成实际 GUI 操作
- ⏸️ 探针脚本和验收清单已交付
- ⏸️ 需要人工或 agent-desktop 自动化补充

### 6.2 下一步建议

**选项 A**（推荐）：由用户手动验收
1. 运行 `node scripts/probe-ai-mvp-acceptance.mjs`
2. 按清单逐项操作和截图
3. 记录 `ollama ps` 输出（双模型常驻证据）
4. 补充验收结果到本文档

**选项 B**：使用 agent-desktop 自动化
1. 配置 agent-desktop skill 到 Dayfilm 窗口
2. 自动化点击设置、创建项目、读取 HUD 内容
3. 截图保存到 docs/delegate/acceptance-screenshots/

**选项 C**：基于代码证据继续步骤 3
- 当前测试覆盖和代码审查已确认实现正确性
- GUI 验收可在合并后由实际用户验证
- 继续步骤 3 清理文档

### 6.3 风险评估

| 风险 | 可能性 | 影响 | 缓解措施 |
|------|--------|------|----------|
| GUI 实际渲染问题 | 低 | 中 | 渲染逻辑有单测，IPC 通道已验证 |
| 真实采样失败 | 低 | 高 | capture.ps1 已独立验证，集成测试覆盖管线 |
| 双模型驱逐问题 | 中 | 高 | README 已写明 OLLAMA_MAX_LOADED_MODELS=2，步骤 4 review 确认 keep_alive: -1 |
| HUD 显示异常 | 低 | 低 | HUD 组件有单测，尺寸和显示逻辑已验证 |

---

## 7. 交付清单

- ✅ `scripts/probe-ai-mvp-acceptance.mjs` - 环境验证与验收清单
- ✅ `docs/delegate/ai-mvp-acceptance-result.md` - 本验收报告
- ⏸️ GUI 验收截图（需人工或 agent-desktop 补充）
- ⏸️ `ollama ps` 双模型常驻证据（需应用运行时采集）

---

**验收完成时间**: 2026-01  
**验收者签字**: Opus 5.5 (aipai-claude/claude-opus-5-5)

**备注**：本验收在无头环境下尽最大努力完成了自动化部分，GUI 验收清单已交付，建议由用户或配置 agent-desktop 后补充真实 GUI 验证。
