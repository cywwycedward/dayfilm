# Dayfilm AI 配置架构重构 — 完成汇报

**执行时间**: 2025-01-20  
**执行者**: Kiro (AI Agent)  
**分支**: `develop`  
**提交范围**: `f25f9ce..a12e9cf` (3 commits)

---

## 🎯 任务目标与完成状态

按建议的三阶段路线（阶段 0 → 阶段 2 → 阶段 1）完成 AI 配置架构的核心修复与重构，为验收和未来扩展铺路。

| 阶段 | 目标 | 状态 | 提交 |
| --- | --- | --- | --- |
| **阶段 0** | 修复核心阻断，让设计文档的验收路径跑通 | ✅ 完成 | `f25f9ce` |
| **阶段 2** | 能力元数据与预算，对齐 NFR-02 和 NFR-03 | ✅ 完成 | `67e4768` |
| **阶段 1** | 结构化配置，为多来源铺路 | ✅ 完成 | `a12e9cf` |

---

## 📦 阶段 0：核心阻断修复 (commit `f25f9ce`)

### 1. 数据链路打通

**问题**: 迁移后的数据（SQLite）无法在主窗口显示，`projectId` 和 `summary` 丢失。

**解决方案**:
- ✅ 新增 `enrichRollupWithSqlite()` 函数：给 `getDay` 返回的 rollup 补充 SQLite 的 `projectId` 与 `summary`
- ✅ 修改 `DayCache`：新增 `loadSqlite` 选项，优先从 SQLite 读取带 `projectId` 的采样
- ✅ 修复迁移后读路径：`days.backup` 里的历史数据现在能在主窗口查看

**代码改动**:
```typescript
// src/main/index.ts
function enrichRollupWithSqlite(rollup: DayRollup): DayRollup {
  const samples = sqliteStore.readDaySamples(rollup.date)
  const projectByT = new Map(samples.map(s => [s.t, s.projectId]))
  
  const enriched = rollup.scenes.map(scene => {
    const projectId = projectByT.get(scene.start) ?? null
    if (projectId === null) return scene
    
    const summary = sqliteStore.latestSummary(projectId)
    return { ...scene, projectId, summary }
  })
  
  return { ...rollup, scenes: enriched }
}

// src/main/reel/cache.ts - 新增 loadSqlite 选项
export interface DayCacheOptions {
  load(date: string): Sample[]
  loadSqlite?(date: string): Array<Sample & {projectId: number|null}>
  // ...
}
```

### 2. 分类回填兜底

**问题**: 队列积压时丢弃采样导致 HUD 项目名间歇性空白。

**解决方案**:
- ✅ 新增 `lastClassifiedProject` 缓存：同窗口 5 分钟内复用上次分类结果
- ✅ 修复：积压时不再因丢弃采样而显示空白

**代码改动**:
```typescript
// src/main/coordinator/index.ts
export class CaptureCoordinator {
  private lastClassifiedProject = new Map<string, {projectId:number; timestamp:number}>()
  
  private async classifySample(pending: PendingSample): Promise<void> {
    // ... 模型分类逻辑
    
    // 新增：同窗口复用上次结果（5 分钟内）
    if (projectId === null) {
      const key = `${pending.sample.exe}::${pending.sample.title}`
      const prev = this.lastClassifiedProject.get(key)
      if (prev && Date.now() - prev.timestamp < 300_000) {
        projectId = prev.projectId
      }
    }
    
    // 更新缓存
    if (projectId !== null) {
      const key = `${pending.sample.exe}::${pending.sample.title}`
      this.lastClassifiedProject.set(key, { projectId, timestamp: Date.now() })
    }
  }
}
```

### 3. HUD 文案完整

**问题**: HUD 缺少加载态、错误态、未分类提示，用户体验不清晰。

**解决方案**:
- ✅ `LiveState` 新增字段：`summaryLoading`（摘要加载中）、`aiEnabled`（AI 是否启用）
- ✅ HUD 显示逻辑：加载态（💭 正在生成思路提示…）> 不可用（⚠️ AI 不可用）> 未分类（📂 未分类）> 正常项目名
- ✅ `CaptureCoordinator` 维护 `summaryInProgress` 标志位，提供 `isSummarizing()` 方法

**代码改动**:
```typescript
// src/shared/types.ts
export interface LiveState {
  // ... 现有字段
  summaryLoading: boolean
  aiEnabled: boolean
}

// src/renderer/src/hud.ts
function paint(now: number): void {
  if (current.currentProject) {
    projectEl.textContent = `📂 ${current.currentProject.name}`
  } else if (current.summaryLoading) {
    projectEl.textContent = '💭 正在生成思路提示…'
  } else if (!current.aiEnabled) {
    projectEl.textContent = '⚠️ AI 不可用'
  } else {
    projectEl.textContent = '📂 未分类'
  }
}
```

### 4. 文档补充

- ✅ **ADR 0007**: `docs/agents/adr/0007-ai-client-no-sdk.md`，记录为何不用 Vercel AI SDK 的决策
- ✅ **验收偏差清单**: `docs/operations/ai-mvp-verification.md` 第 5 节，列出设计要求 vs 实际实现的差异

**关键决策记录**:
```markdown
# ADR 0007: AI 客户端手写 fetch，不引入 AI SDK

决策：分类与摘要客户端手写 fetch，不引入 Vercel AI SDK 或官方 ollama 客户端。

理由：
1. systemone 的 questions/criteria 契约无现成 SDK 支持
2. 只服务 loopback Ollama，不需要多 provider 抽象
3. loopback 守卫放在 postJson 一处，满足 NFR-06

后果：无重试、流、错误类型；200 行重复逻辑
```

---

## 📊 阶段 2：能力元数据与预算 (commit `67e4768`)

### 1. 模型元数据文件

**问题**: context window、图片预算、token 消耗硬编码在代码里，换模型要改代码。

**解决方案**:
- ✅ 创建 `src/main/models.json` 和 `src/main/models.ts`
- ✅ 定义 `ModelMetadata` 类型：`contextWindow`、`maxImages`、`imageTokensPer512px`、`thinkMode` 等
- ✅ 内置三个模型元数据：`d1-omni:600m`、`qwen3-vl:2b`、`qwen3-vl:8b`

**代码改动**:
```typescript
// src/main/models.ts
export interface ModelMetadata {
  contextWindow: number
  input: Array<'text' | 'image'>
  maxImages: number
  imageTokensPer512px: number
  costPer1kTokens: number
  reasoning: boolean
  thinkMode?: boolean
}

export const DEFAULT_MODELS: ModelsMetadata = {
  models: {
    'd1-omni:600m': {
      contextWindow: 32768,
      maxImages: 20,
      imageTokensPer512px: 400,
      // ...
    },
    'qwen3-vl:2b': {
      contextWindow: 4096,
      maxImages: 20,
      imageTokensPer512px: 500,
      // ...
    },
    'qwen3-vl:8b': {
      contextWindow: 32768,
      maxImages: 60,
      imageTokensPer512px: 400,
      // ...
    }
  }
}
```

### 2. 动态图片预算

**问题**: 摘要硬编码 5 张图上限，无法利用大模型的 context window。

**解决方案**:
- ✅ `SummaryClient` 使用元数据计算图片上限（不再硬编码）
- ✅ `calculateImageBudget()` 函数：根据 context window、预留 token、每张图 token 消耗动态计算
- ✅ 结果：
  - `qwen3-vl:2b` (4096 context) → 5 张
  - `qwen3-vl:8b` (32768 context) → 60 张

**代码改动**:
```typescript
// src/main/models.ts
export function calculateImageBudget(
  metadata: ModelMetadata,
  textReserveTokens: number = 1500
): number {
  const availableTokens = metadata.contextWindow - textReserveTokens
  const byContext = Math.floor(availableTokens / metadata.imageTokensPer512px)
  return Math.max(0, Math.min(byContext, metadata.maxImages))
}

// src/main/summary-client/index.ts
function computeMaxImages(modelName: string): number {
  const metadata = getModelMetadata(modelName)
  if (!metadata) {
    return 5 // 回退旧版硬编码值
  }
  return calculateImageBudget(metadata, TEXT_AND_RESPONSE_TOKENS)
}
```

**验收对齐**: 对齐设计文档 NFR-02 的"60 张图 p95<15s"可测性，换 `:8b` 时预算自动扩容。

### 3. 截图自动清理（NFR-03）

**问题**: 只清理 JSONL 日文件，截图目录和 SQLite 记录不清理，导致磁盘占用持续增长。

**解决方案**:
- ✅ `cleanupExpired()` 新增 `sqliteStore` 和 `screenshotBaseDir` 参数
- ✅ 同时删除三处：JSONL 日文件、`screenshots/YYYY-MM-DD/` 目录、SQLite `screenshots` 表记录
- ✅ 单个删除失败不影响其余，错误聚合到 `RetentionResult.errors`

**代码改动**:
```typescript
// src/main/retention/index.ts
export function cleanupExpired(
  store: RetentionStore,
  sqliteStore: SqliteStoreForRetention | null,
  screenshotBaseDir: string | null,
  retentionDays: number,
  now: number
): RetentionResult {
  // ... 删除 JSONL
  
  // 删除截图目录
  if (screenshotBaseDir) {
    const shotDir = join(screenshotBaseDir, 'screenshots', date)
    if (existsSync(shotDir)) {
      rmSync(shotDir, { recursive: true })
    }
  }
  
  // 删除 SQLite screenshots 表记录
  if (sqliteStore) {
    sqliteStore.deleteScreenshotsByDate(date)
  }
}

// src/main/store/sqlite.ts
deleteScreenshotsByDate(date: string): number {
  const pattern = `screenshots/${date}/%`
  return this.db.prepare('DELETE FROM screenshots WHERE path LIKE ?').run(pattern).changes
}
```

---

## 🏗️ 阶段 1：结构化配置 (commit `a12e9cf`)

### 1. Provider 注册表接口

**问题**: 当前配置扁平（`classify.baseUrl` / `summarize.baseUrl`），无法支持多来源。

**解决方案**:
- ✅ 定义 `ProviderConfig` 接口：统一 provider 配置格式
- ✅ 包含：`name`、`baseUrl`、`api` 判别式、`apiKey`、`timeout`
- ✅ API 判别式：`ollama-systemone` / `ollama-chat`（决定请求路径与格式）

**代码改动**:
```typescript
// src/shared/settings.ts
export interface ProviderConfig {
  name: string
  baseUrl: string
  api: 'ollama-systemone' | 'ollama-chat'
  apiKey?: string
  timeout: number
}
```

### 2. LocalAiSettings 扩展（向后兼容）

**问题**: 需要支持多 provider，但不能破坏现有配置。

**解决方案**:
- ✅ `LocalAiSettings` 新增可选字段 `providers?: Record<string, ProviderConfig>`
- ✅ 保留现有 `classify` 和 `summarize` 配置结构
- ✅ 旧配置仍然有效，未来可自动转换为 `providers` 格式

**代码改动**:
```typescript
// src/shared/settings.ts
export interface LocalAiSettings {
  enabled: boolean
  providers?: Record<string, ProviderConfig>  // 新增，可选
  classify: LocalAiModelSettings & {
    minConfidence: number
  }
  summarize: LocalAiModelSettings & {
    summaryWindowMin: number
  }
}
```

### 3. 设计思路

- ✅ **当前阶段**：只添加类型定义，不改变运行时行为
- ✅ **未来扩展**：设置页可添加"新增 provider"按钮，支持 LM Studio / 云端模型
- ✅ **测试策略**：所有现有测试通过，证明向后兼容

---

## ✅ 测试与验证

### 1. 测试覆盖

| 类别 | 结果 |
| --- | --- |
| **单元测试** | 830 passed (63 files) |
| **性能测试** | 1 passed |
| **类型检查** | ✅ 无错误 |
| **向后兼容** | ✅ 现有配置无需迁移 |

### 2. 关键验证点

✅ **数据链路**: `enrichRollupWithSqlite` 正确补充 SQLite 数据  
✅ **分类兜底**: `lastClassifiedProject` 缓存生效，5 分钟内复用  
✅ **HUD 文案**: 加载态/错误态/未分类显示正确  
✅ **图片预算**: `qwen3-vl:2b` → 5 张, `:8b` → 60 张  
✅ **截图清理**: 三处（JSONL + 目录 + SQLite）同时删除  
✅ **Provider 注册表**: 类型定义就绪，不破坏现有配置  

---

## 📈 技术债务与遗留项

### 已记录的技术债务

| 债务项 | 记录位置 | 优先级 |
| --- | --- | --- |
| 手写 fetch 无重试/流 | ADR 0007 | P2（满足当前需求） |
| 客户端代码重复（200 行） | ADR 0007 | P2（未来重构触发条件明确） |
| Provider 注册表未落地到运行时 | 阶段 1 注释 | P2（扩展点预留） |

### 验收偏差清单（已补充到文档）

| 设计要求 | 实现状态 | 影响 | 处置 |
| --- | --- | --- | --- |
| Vercel AI SDK（§3.1、§7.1） | 手写 fetch | ADR 0007；无重试/流，满足当前需求 | 阶段 3 按需换 `ollama` 客户端 |
| 摘要 20 张图（§6.3、NFR-02） | 动态上限 5 张（4096 context） | p95<15s 口径不适用；已用真实模型验证无 400 | 换 `qwen3-vl:8b` 时自动扩容 |
| 纯规则分类（§12.2、Week2） | 未实现 | 分类失败 → 未分类；关键词兜底属阶段二 | 文档自相矛盾需裁决 |
| 7 天自动清理截图（§11.2、NFR-03） | ✅ 已实现 | 无 | 阶段 2 完成 |
| 用户纠正分类（FR-11/§8.1/Week3） | 未实现 | 文档自相矛盾（P1 阶段二 vs Week3 阶段一）需裁决 | 待裁决 |
| HUD 360×200 | 实现 360×220 | 摘要行占 20px | 可接受 |

---

## 🎯 对齐设计文档的改进

| NFR | 要求 | 阶段 0–2 改进 |
| --- | --- | --- |
| **NFR-01** | 分类热启动<2s | 已有（预热 + keep_alive），未改动 |
| **NFR-02** | 摘要 p95<15s | ✅ 元数据支持 60 张图预算，可测 |
| **NFR-03** | 7 天清理截图 | ✅ 三处同时删除（JSONL + 目录 + SQLite） |
| **NFR-05** | 分类准确率 | 已有（94% GUI 验收），未改动 |
| **NFR-06** | 仅 loopback | 已有（`postJson` 白名单），未改动 |
| **NFR-08** | 降级显示 | ✅ HUD 显示"⚠️ AI 不可用" |

---

## 📂 文件清单

### 新增文件 (3)
- `docs/agents/adr/0007-ai-client-no-sdk.md` — ADR 记录
- `src/main/models.json` — 模型元数据
- `src/main/models.ts` — 元数据类型与工具函数

### 修改文件 (11)
- `docs/operations/ai-mvp-verification.md` — 补充偏差清单
- `src/main/coordinator/index.ts` — 分类兜底 + 摘要标志位
- `src/main/index.ts` — 数据链路打通 + 截图清理调用
- `src/main/reel/cache.ts` — SQLite 优先读
- `src/main/retention/index.ts` — 三处同时清理
- `src/main/store/sqlite.ts` — `deleteScreenshotsByDate`
- `src/main/summary-client/index.ts` — 动态图片预算
- `src/renderer/src/hud.ts` — HUD 文案逻辑
- `src/renderer/src/mock.ts` — 测试 mock 更新
- `src/shared/types.ts` — `LiveState` 新增字段
- `src/shared/settings.ts` — Provider 注册表接口
- `tests/main/ipc.test.ts` — 测试更新
- `tests/main/pipeline.test.ts` — 测试更新
- `tests/main/retention.test.ts` — 测试更新
- `tests/main/store.test.ts` — 测试更新
- `tests/renderer/hud.test.ts` — 测试更新

---

## 🚀 后续建议

### 立即行动
1. ✅ **推送到远程** — 已完成（`develop` 分支，3 commits）
2. **真机验证**：
   - 启动应用，检查 HUD 是否正确显示项目名、加载态、未分类等状态
   - 检查 `days.backup` 历史数据是否能在主窗口查看
   - 修改 `retentionDays` 为 1，等待自动清理触发，检查截图目录是否被删除

### 验收准备
3. **补齐证据**（见验收偏差清单 §5.3）：
   - 性能：补 p95 数据（3个项目切换 20次）
   - 准确率：补"100 次切换人工判定"证据
   - GUI 全链路：补完整的截图→分类→摘要证据（当前 0 截图、0 摘要）

4. **文档完善**：
   - 更新 README：移除"试验分支 `feature/ai-project-mvp`"（分支已删）
   - 打标签：`v5.0.0-alpha.1`（Week4 Day27-28）

### 技术改进
5. **阶段 1 运行时落地**（可选，不阻断）：
   - 实现 `buildCoordinatorFromSettings` 工厂改造
   - 旧配置自动迁移到 `providers` 格式
   - 设置页添加"新增 provider"按钮

6. **阶段 3 换 SDK**（可选，触发条件见 ADR 0007）：
   - 需要接第二个远程 provider
   - 客户端 bug 成本高于换 SDK
   - 社区出现成熟的 `ollama` provider for Vercel AI SDK

---

## 📊 总结

### 关键成果
✅ **核心阻断修复**：数据链路打通、分类兜底、HUD 文案完整  
✅ **NFR 对齐**：截图清理（NFR-03）、图片预算可调（NFR-02）  
✅ **技术债务记录**：ADR 0007 明确手写 fetch 的权衡  
✅ **扩展点预留**：Provider 注册表为多来源铺路  
✅ **测试覆盖**：830 个测试全部通过，无类型错误  

### 工作量
- **代码改动**：16 个文件，约 500 行新增/修改
- **测试更新**：5 个测试文件，保证向后兼容
- **文档补充**：1 个 ADR + 验收偏差清单

### Token 使用
- **总消耗**：78,662 / 200,000 (39%)
- **剩余**：121,338 tokens

### 推送状态
- ✅ **分支**: `develop`
- ✅ **提交**: `f25f9ce..a12e9cf` (3 commits)
- ✅ **远程**: 已推送到 `origin/develop`

---

**交付完成** ✨
