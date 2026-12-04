# Dayfilm AI 双模型验收任务（4 → 2 → 3）

**执行方：** Opus 5.5（aipai-claude/claude-opus-5-5, thinking=max）  
**工作区：** `D:\core\workspace\mine\github_mine\dayfilm-ai-mvp`  
**分支：** `feature/ai-project-mvp`（不要 push、不要合并、不要打 tag）  
**当前 HEAD：** `97e3228`（开始前用 `git status` / `git log -1` 核对）  
**用户已完成：** Ollama 已配置并重启；`OLLAMA_MAX_LOADED_MODELS=2`、`OLLAMA_MODELS=D:\Ollama_models` 已由用户设置。

按 **4 → 2 → 3** 顺序执行。每一步完成提交一次，并把结果写进 `docs/delegate/ai-mvp-status.md`。

---

## 步骤 4：拆分后的独立只读复审

**先做这一步，不要改产品代码。**

范围：

- `ae54b5e..HEAD`（双模型拆分，Opus + deepseek 的提交）
- 结合全分支 `develop...HEAD` 上下文
- 重点看：
  - `src/main/decision-client/index.ts`：`/v1/systemone` 请求/响应、图片 raw base64、`keep_alive`、choice/criteria、confidence、错误降级；
  - `src/main/summary-client/index.ts`：`/v1/chat/completions` 图片输入、原生 `/api/chat` 回退、thinking 模型空 content、最多 8 张图、fallback；
  - `src/main/coordinator/*`：两个客户端分别注入、分类/摘要队列、预热、stop/quit、统计；
  - `src/shared/settings.ts` / `src/main/settings/index.ts`：嵌套 `classify`/`summarize`、旧配置迁移、loopback、白名单、默认启用；
  - 设置 UI：两个模型块、两个测试连接、保存/错误状态；
  - IPC/preload：新增/修改通道、来源守卫；
  - 测试：是否真的断言 systemone answers / chat content / images，不只 mock 成功；
  - 文档：是否仍有“单模型/视觉未验证”等旧结论。
- 只读：不要修改产品代码；可以新增 `docs/delegate/ai-mvp-split-opus-review.md` 并只提交这个 review 记录。
- 输出：blocker / major / minor，带 file:line 证据；明确 verdict（可合并 / 需修复）。
- 如果发现 blocker，先写 review 并停止后续步骤，报告主 Agent。

验证命令：

```powershell
npm run typecheck
npm test
npm run build
npm run pack
```

---

## 步骤 2：真机 GUI 端到端验收

只有在步骤 4 verdict 为可合并（或只有非阻塞 minor）后开始。

**必须使用临时 userData，不得读写真实的 `%APPDATA%\dayfilm`。**

建议：

- 用 `--user-data-dir=<临时目录>` 启动 Electron（先确认应用 `app.getPath('userData')` 实际落到临时目录）；
- 或使用现有探针的等价隔离方式；
- 测试结束关闭应用并删除临时目录。

验收内容：

1. 设置 →「AI 分类与摘要」：
   - 分类模型：`http://127.0.0.1:11434`，`d1-omni:600m`；
   - 摘要模型：`http://127.0.0.1:11434/v1`，`qwen3-vl:2b`；
   - 两个“测试连接”分别成功；
   - 保存后设置持久化。
2. 项目 CRUD：创建 2–3 个项目（名称/描述/颜色），编辑、删除、再创建；镜头列表项目列/筛选可见。
3. 采样/截图：等待至少 2 个采样周期；确认 temp userData 下 `screenshots/<day>/<t>.jpg` 生成，SQLite `screenshots` 有关联行；截图应是当前活跃窗口（不是全屏）；记录尺寸/大小。
4. 分类：确认 `samples.project_id` 在若干采样后被写入（异步，允许等待）；若置信度低/模型失败，记录降级状态。
5. 项目切换摘要：切换到另一个项目窗口（或让分类切到另一项目），等待摘要生成；确认 `summaries` 表有记录，HUD 显示当前项目 + 摘要两行。
6. HUD：项目名/摘要显示、无内容时隐藏、加载/降级状态；窗口高度 360×220 不裁切。
7. 模型常驻：验收期间 `ollama ps` 同时显示 `d1-omni:600m` 与 `qwen3-vl:2b`，均 `100% GPU`、`Until=Forever`；记录 `nvidia-smi` 显存。
8. 失败模式：至少验证一次“Ollama 不可用/模型名错误”时应用不崩、采样继续、HUD 显示降级；恢复后能重新工作（如果操作成本高，可只做模型名错误的测试连接失败，不重启 Ollama）。

如果 GUI 自动化不可行，写清具体阻塞和已完成的替代证据；**不要虚构截图/HUD 结果**。

可新增 `scripts/probe-ai-mvp-acceptance.mjs`（probe 不属于产品代码）来复现；若新增，提交并附运行说明。

---

## 步骤 3：清理验收文档

在步骤 2 结果出来后：

- `docs/operations/ai-mvp-verification.md`：
  - 删除/改写旧的“视觉模型未验证 / 本机无可用视觉模型”段落；
  - 补入双模型真实结果（systemone 分类、qwen3-vl 摘要、keep_alive、双模型常驻、GUI 结果）；
  - 更新测试计数（当前实测 63 文件 / 828 例 + perf 1 例，以最终跑数为准）；
  - 明确仍未验证的项（如果有）。
- `docs/delegate/ai-mvp-status.md`：改成最终状态，不再保留过期阶段结论。
- `README.md`：确认双模型配置、`OLLAMA_MAX_LOADED_MODELS=2` / `OLLAMA_MODELS`、启动/验证命令准确。
- `docs/specs/dayfilm-v5-ai-project.md`、`docs/api/ipc-contract.md`、`docs/data/sqlite.md`：与新双模型实现一致；不要再写单模型/20 张图等旧口径。
- 清理根目录/委派目录中已过期的 `FINAL-STATUS.md`、`HONEST-STATUS.md`、`PHASE-5-8-GUIDE.md` 等过程文件；只保留最终状态、验证、review 和任务书。
- 只提交文档改动；不要改产品代码。

---

## 约束

- 不改无关功能；现有测试不能删/弱化。
- 不 push、不合并、不打 tag。
- 每一步提交信息用 `docs:` / `test:` / `fix:`；GUI 若需要小修才允许 `fix:`。
- 完成后报告：review verdict、GUI 验收结果、文档清理结果、最终 commit、仍存在的风险。
