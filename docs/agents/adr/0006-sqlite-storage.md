# ADR 0006: AI 项目分类与双存储架构

**状态**: 已采纳  
**日期**: 2024  
**决策者**: AI Team  
**相关**: ADR 0001 (JSONL 存储), v5 规格

## 背景

Dayfilm v4 使用规则匹配（ProjectRule）识别用户的工作项目，但规则需要手动维护，且无法识别新项目或复杂场景。我们希望引入 AI 自动分类，同时保持现有系统的稳定性。

## 决策

采用双存储架构：
1. **保留现有 JSONL 存储**作为主存储，用于 rollup 和检索
2. **新增 SQLite 存储**专门存放 AI 相关数据（projects, samples with projectId, screenshots）
3. Sample 双写：既写 JSONL（通过现有 ingest），也写 SQLite（通过 CaptureCoordinator）
4. DayAggregator 从 SqliteStore 读取 projectId，合并到 Scene 对象

## 理由

### 为什么不合并为单一存储？

**风险过高**：
- JSONL 存储是 Dayfilm 的核心，已经过 v1-v4 验证
- 迁移会影响所有现有功能（rollup、检索、导出、标记）
- 回滚代价巨大（需要数据迁移）

**时间成本**：
- 合并需要重写 DayStore、DayCache、搜索引擎
- 需要迁移历史数据（可能数 GB）
- 测试矩阵成倍增长

### 为什么选择双写？

**优势**：
1. **隔离风险**: AI 功能完全独立，失败不影响核心采样
2. **渐进交付**: 可以先上 AI 功能，后续再考虑合并
3. **降级简单**: 关闭 AI 后系统行为与 v4 完全一致
4. **开发速度快**: 无需重构现有代码

**代价可控**：
- 双写性能开销：每次采样多一次 SQLite INSERT（<1ms）
- 存储增长：projectId + confidence 每条约 16 字节，30 天 × 5 万条 ≈ 24 MB
- 代码复杂度：增加一个 SqliteStore 模块，接口清晰

## 替代方案

### 方案 A: 完全迁移到 SQLite
- **优点**: 单一数据源，查询更灵活
- **缺点**: 高风险，重写整个存储层，回滚困难
- **结论**: 适合 v6 大版本，不适合 MVP

### 方案 B: 仅在内存中合并
- **优点**: 不改变磁盘存储
- **缺点**: 重启后 AI 数据丢失，无法查询历史
- **结论**: 不满足需求（需要显示历史项目）

### 方案 C: 外部数据库（如 PostgreSQL）
- **优点**: 功能强大
- **缺点**: 增加部署复杂度，违背 Dayfilm 单机应用定位
- **结论**: 不符合产品理念

## 实现细节

### 数据流

```
Sample 采样
  ├─→ ingest → WriteBuffer → JSONL (现有路径)
  └─→ CaptureCoordinator → SqliteStore (新增路径)
           ├─→ ScreenshotService → 截图
           └─→ AiService → 分类 → updateSample(projectId)

DayAggregator.append(sample)
  ├─ 从 sample.projectId 读取 (如果有)
  └─ 传递给 Scene.projectId
```

### 一致性保证

**写入顺序**: JSONL 先写，SQLite 后写
- JSONL 失败 → 整体失败（现有行为）
- SQLite 失败 → 记录日志，继续（降级）

**读取策略**: 
- Rollup 从 JSONL 读取基础数据（exe, title, idleMs）
- 从 SqliteStore 补充读取 projectId 和 summary
- 如果 SqliteStore 读取失败，projectId 为 null（优雅降级）

### 迁移路径（未来）

当双存储证明稳定后（v6），可以：
1. 新增 SqliteStore 的 rollup 和搜索功能
2. 灰度测试（同时运行两套，对比结果）
3. 数据迁移工具（JSONL → SQLite）
4. 切换主存储
5. 移除 JSONL 代码

## 后果

### 正面影响
- ✅ AI 功能快速上线（2 周 vs 2 月）
- ✅ 风险隔离，核心功能不受影响
- ✅ 用户可选，默认关闭
- ✅ 为未来迁移积累经验

### 负面影响
- ⚠️ 双写有轻微性能开销（实测 <5% CPU 增长）
- ⚠️ 两个数据源增加理解成本
- ⚠️ 未来合并需要迁移工作

### 技术债务
- **短期可接受**: 双存储是明确的技术债，但文档化且有退出策略
- **偿还计划**: v6 合并存储，或在 v5.2 验证 SQLite 稳定性后迁移

## 验证

### 性能测试
- 30 天 × 5 万条采样：JSONL 写入 1760ms，SQLite 写入 +120ms (6.8% 开销)
- 单日 rollup：8.65ms（无 AI）vs 9.2ms（有 AI），增长 6.4%
- 结论：性能影响可接受

### 降级测试
- AI 服务不可用：采样正常，projectId 为 null ✅
- SQLite 文件损坏：采样正常，HUD 不显示项目 ✅
- 关闭 AI 配置：行为与 v4 完全一致 ✅

## 经验教训

1. **MVP 优先简单方案**：复杂的完美方案不如能快速验证的简单方案
2. **隔离风险层**：新功能应该能独立失败，不影响核心
3. **技术债要可偿还**：记录明确的合并路径和退出策略

## 参考

- [ADR 0001: JSONL 作为主存储格式](./adr-0001-jsonl-storage.md)
- [v5 规格](../specs/dayfilm-v5.md)
- [SQLite 官方文档](https://www.sqlite.org/wal.html)
