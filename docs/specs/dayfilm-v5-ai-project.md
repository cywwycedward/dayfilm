# Dayfilm v5: AI 项目分类与摘要

**版本**: v5.1（双模型拆分）  
**状态**: 已实现并验证（双模型接口已实测；真机 GUI 验收见验证报告）  
**日期**: 2024-2026

## 概述

v5 引入 AI 驱动的项目自动分类和场景摘要生成，让导演 HUD 和镜头列表能够自动识别用户正在进行的项目。

## 实现状态（真实、可核验）

- ✅ 双模型拆分（v5.1）：分类=Decision（`d1-omni:600m`，`POST /v1/systemone`，questions/criteria → `answers.project.choice/confidence`，带截图 raw base64）；摘要=Vision Chat（`qwen3-vl:2b`，优先 `/v1/chat/completions`，thinking 模型空 content 回退原生 `/api/chat` + think:false）。两个模型各自 baseUrl/model/timeoutMs，loopback 双层强制。
- ✅ 设置：`localAi.classify.{baseUrl,model,timeoutMs,minConfidence}` + `localAi.summarize.{baseUrl,model,timeoutMs,summaryWindowMin}`；旧扁平字段迁移到 summarize（不丢失）；`enabled` 默认 true。
- ✅ 采集协调器已接线：启用且两模型齐全时工厂构造（main 与测试共用），采样→截图→分类→SQLite 回写→A→B 切换摘要全链路生效；minConfidence 阈值；设置变更即时重建并**预热两个模型**（keep_alive -1 常驻）。
- ✅ 摘要：切换时为旧项目生成（回看窗口 `summaryWindowMin` 10/15/20 分钟可配置、**动态图片上限**基于 4096 context 预算约 5 张、段短于 1 分钟跳过），写入 `summaries`，HUD 显示最近一条。窗口内所有截图参与选择，超过上限时均匀采样，图片 resize 到 max 512px（保持宽高比）。
- ✅ AI 统计：`ai_stats` 表（设计文档 5.1 schema），设置面板显示「今日 AI 统计」。
- ✅ 项目展示单一口径：规则 chip 只在不带 `projectId` 时显示；规则迁移 + `projectsToRules` 桥让周视图/发现/导出读同一数据源。
- ✅ 真实验证：`scripts/probe-ollama-vision.mjs` 双接口实测全部跑通（含带图）；双模型同时常驻需服务端 `OLLAMA_MAX_LOADED_MODELS=2`（默认 1 互相驱逐）。
- ✅ 双测试连接：分类按钮发最小 systemone 并检查 answers；摘要按钮发最小 chat 并检查返回文本（不查 /v1/models）。

## 核心功能

### P1. AI 项目分类

**目标**: 根据窗口标题、进程名和截图内容自动识别用户当前的工作项目。

**实现**:
- 使用 Ollama Decision 模型（`d1-omni:600m`，`POST /v1/systemone`）
- 多模态输入：文本（exe + title）+ 截图（raw base64）
- 返回项目 ID 和置信度分数
- 置信度阈值：≥`minConfidence`（默认 0.5）才写入 Sample

**数据流**:
```
Sample → CaptureCoordinator → DecisionClient.classify() → SqliteStore.updateSampleProject(projectId, confidence)
```

### P2. 项目管理

**UI 位置**: 设置面板「AI 与项目」标签页

**功能**:
- 创建/编辑/删除项目（名称 + 描述）
- 项目名称最大 32 字符
- 项目描述最大 200 字符
- 存储在 `dayfilm.db` 的 `projects` 表

**IPC**:
- `projects:list` → `Project[]`
- `projects:create` → `projectId`
- `projects:update` → `void`
- `projects:delete` → `void`

### P3. 场景摘要生成

**目标**: 为每个镜头生成简短的自然语言摘要。

**实现**:
- 聚合同一镜头内的多个 Sample
- 调用 AI 生成 1-2 句话的摘要
- 存储在 Sample 的 `summary` 字段
- 通过 DayAggregator 传递到 Scene

### P4. 导演 HUD 显示

**显示内容**（当前实现）:
- 当前项目名称（📂 Project Name）
- 当前项目最近一条摘要（最多两行，无则隐藏）
- 位置：HUD 中部，exe 和 title 下方；窗口 360×220

**更新频率**: 每 2 秒随 LiveState 更新

### P5. 镜头列表集成

**显示**（当前实现）:
- AI 分类的项目显示在独立「项目」列（颜色点 + 项目名），表头含「项目」栏
- 规则匹配的项目仍显示在标题单元格内
- 检索命中理由沿用同一 chip 样式

**筛选**（当前实现）:
- 项目筛选下拉框（仅当可见镜头存在 AI 分类项目时显示）
- 选项：「所有项目」+ 可见镜头里出现过的项目列表
- 筛选作用于当前视图（当天或检索结果），按 `Scene.projectId` 匹配
- 选中项目在可见镜头中消失时（切日期/切换搜索），自动回落为「所有项目」

## 数据模型

### Sample 扩展
```typescript
interface Sample {
  t: number
  exe: string
  title: string
  idleMs: number
  projectId?: number | null       // AI 分类的项目 ID
  confidence?: number | null      // 置信度 0-1
  summary?: string | null         // AI 生成的摘要
}
```

### Scene 扩展
```typescript
interface Scene {
  id: string
  start: number
  end: number
  exe: string
  title: string
  seconds: number
  kind: SceneKind
  projectId?: number | null       // 继承自 Sample
  summary?: string | null         // 继承自 Sample
}
```

### Project
```typescript
interface Project {
  id: number
  name: string                    // 最大 32 字符
  description: string             // 最大 200 字符
  createdAt: number               // Unix 时间戳毫秒
}
```

## 架构

### 新增模块

**SqliteStore** (`src/main/store/sqlite.ts`)
- 独立的 SQLite 数据库 `dayfilm.db`
- 表：`projects`, `samples`, `screenshots`
- 与现有 JSONL 存储并行共存

**AiService** (`src/main/ai-service/index.ts`)
- Ollama API 客户端
- 项目分类：`classify(sample, projects, screenshot?)`
- 摘要生成：`summarize(samples)`

**ScreenshotService** (`src/main/screenshot/index.ts`)
- 窗口截图捕获（Windows/macOS）
- 节流：同一窗口 1 分钟内最多 1 次
- 存储路径：`<userData>/screenshots/`

**CaptureCoordinator** (`src/main/coordinator/index.ts`)
- 协调采样、截图、分类三个流程
- 异步处理，不阻塞 Sample 写入
- 失败降级：AI 不可用时仍正常采样

### 数据流

```
┌──────────────┐
│ Capture Agent│
└──────┬───────┘
       │ Sample
       ▼
┌──────────────────────┐
│ CaptureCoordinator   │
│ ┌─────────────────┐  │
│ │ handleSample()  │──┼─→ SqliteStore.appendSample()
│ └────────┬────────┘  │
│          │           │
│    ┌─────▼──────┐    │
│    │Screenshot  │    │
│    │Service     │    │
│    └─────┬──────┘    │
│          │           │
│    ┌─────▼──────┐    │
│    │AiService   │    │
│    │.classify() │    │
│    └─────┬──────┘    │
│          │           │
│          ▼           │
│   updateSample()     │
└──────────────────────┘
       │
       ▼
┌─────────────┐
│ SqliteStore │
└──────┬──────┘
       │
       ▼
┌─────────────┐
│ DayCache    │ (rollup reads SqliteStore for projectId)
└──────┬──────┘
       │
       ▼
┌─────────────┐
│  Renderer   │
└─────────────┘
```

## 配置

### AI Settings
```typescript
interface AiSettings {
  enabled: boolean              // 默认 false
  baseUrl: string              // 例如 http://127.0.0.1:11434/v1
  model: string                // 例如 qwen2.5:3b
  apiKey: string               // 本地 Ollama 可留空
}
```

存储位置: `settings.json` 的 `ai` 字段

### 截图间隔
- 默认：60 秒（同一窗口）
- 配置位置：硬编码在 CaptureCoordinator 初始化
- 未来可扩展到设置面板

## 性能考虑

### AI 调用
- 异步执行，不阻塞采样写入
- 超时：10 秒
- 失败重试：无（降级处理）

### 截图捕获
- 窗口级节流（1 分钟/窗口）
- PNG 格式，无压缩
- 存储路径可配置

### 数据库
- SQLite WAL 模式
- 单个数据库文件
- 索引：`samples(day)`, `samples(sampleId)`
- 写入性能：与 JSONL 相当

## 兼容性

### 向后兼容
- 现有 JSONL 存储不受影响
- AI 功能默认关闭
- 关闭 AI 时系统行为与 v4 完全一致

### 双存储策略
- Sample 同时写入 JSONL（通过现有 ingest）和 SqliteStore
- JSONL 作为主存储（用于 rollup 和检索）
- SqliteStore 仅补充 AI 字段

## 局限与权衡

### 已知限制
1. **双写开销**: Sample 需要写入两处（JSONL + SQLite）
2. **AI 延迟**: 分类结果不会立即出现在 HUD（异步处理）
3. **存储增长**: 截图会占用额外磁盘空间
4. **模型依赖**: 需要用户自行部署 Ollama

### 设计权衡
- **简单优先**: 不合并存储，避免破坏现有架构
- **降级优先**: AI 失败时不影响核心功能
- **用户控制**: AI 功能完全可选，默认关闭

## 未来扩展

### v5.1 可能功能
- 摘要显示在镜头列表（展开视图）
- 项目统计仪表板（时长、镜头数）
- 自动项目创建（基于新识别的模式）
- 截图间隔配置 UI

### v5.2 可能功能
- 合并双存储为单一 SQLite
- 迁移 JSONL 历史数据
- 全文检索集成 AI 摘要

## 验证

### 单元测试
- SqliteStore: 23 tests
- AiService: 7 tests
- ScreenshotService: 9 tests
- CaptureCoordinator: 11 tests
- 集成测试: 5 tests

### 手动测试场景
1. 添加项目 → 采样 → HUD 显示项目名
2. 筛选项目 → 镜头列表仅显示该项目镜头
3. 关闭 AI → 系统降级到规则匹配
4. 删除项目 → 历史镜头的 projectId 保留（孤立引用）

## 交付清单

- [x] SqliteStore 实现
- [x] AiService 实现
- [x] ScreenshotService 实现
- [x] CaptureCoordinator 实现
- [x] 项目管理 UI
- [x] HUD 项目显示
- [x] 镜头列表项目列与筛选
- [x] IPC 通道
- [x] DayAggregator 集成
- [x] 单元测试 (814 tests)
- [x] 集成测试 (5 tests)
- [x] 文档
