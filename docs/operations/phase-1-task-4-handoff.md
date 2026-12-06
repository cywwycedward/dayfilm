# 阶段 1 任务交接文档

**交接时间**: 2025-01-20  
**当前分支**: `develop`  
**最新提交**: `f168035` - "feat: phase 1 complete implementation (tasks 1-3)"  
**工作目录**: `D:/core/workspace/mine/github_mine/dayfilm`

---

## ✅ 已完成任务（1-3）

### 任务 1：旧配置迁移函数 ✅
- **文件**: `src/main/settings/normalize.ts`（新建）
- **功能**: 
  - `migrateToProviders()`: 将旧的 `classify.baseUrl` / `summarize.baseUrl` 转换为 `providers` 格式
  - `needsMigration()`: 检查是否需要迁移
- **集成**: `src/main/index.ts` 中 `app.whenReady()` 自动迁移并保存

### 任务 2：Provider 解析与工厂改造 ✅
- **文件**: `src/main/coordinator/factory.ts`（修改）
- **功能**:
  - `resolveClassifyConfig()`: 优先从 `providers` 读，回退到 `classify.baseUrl`
  - `resolveSummaryConfig()`: 优先从 `providers` 读，回退到 `summarize.baseUrl`
  - `createCoordinator()`: 使用解析函数构造客户端

### 任务 3：类型扩展（providerId 字段）✅
- **文件**: `src/shared/settings.ts`（修改）
- **功能**:
  - `LocalAiSettings.classify` 新增 `providerId?: string`
  - `LocalAiSettings.summarize` 新增 `providerId?: string`
  - 解析函数已实现 providerId 引用逻辑
  - 向后兼容：providerId 可选，未设置时回退到 baseUrl

### 验收状态 ✅
- ✅ 类型检查：无错误
- ✅ 测试：830 个测试全部通过
- ✅ 推送：已推送到 `origin/develop`

---

## 🚧 待完成任务（4）

### 任务 4.1：Provider 管理区域

**目标**: 在设置页添加 provider 列表和管理功能

**文件**: `src/renderer/src/app.ts`（修改）

**步骤**:

1. **HTML 结构**（需要先查看现有 HTML 文件位置）:
```html
<!-- 在项目列表下方添加 -->
<section id="providerSection">
  <h3>AI 提供商</h3>
  <ul id="providerList"></ul>
  <button id="addProvider">+ 添加提供商</button>
</section>
```

2. **TypeScript 代码**:
```typescript
// 在 ui 对象中添加
providerList: pick<HTMLElement>('providerList'),
addProvider: pick<HTMLButtonElement>('addProvider'),

// 渲染 provider 列表
function renderProviders(): void {
  const providers = state.settings.localAi.providers || {}
  ui.providerList.innerHTML = Object.entries(providers)
    .map(([id, config]) => `
      <li>
        <span>${config.name}</span>
        <span>${config.baseUrl}</span>
        <button data-action="edit" data-id="${id}">编辑</button>
        <button data-action="delete" data-id="${id}">删除</button>
      </li>
    `)
    .join('')
}

// 添加 provider 对话框
async function addProviderDialog(): Promise<void> {
  console.log('[addProviderDialog] 开始')
  const name = prompt('提供商名称')
  console.log('[addProviderDialog] name:', name)
  if (!name) {
    console.log('[addProviderDialog] 用户取消')
    return
  }
  
  const baseUrl = prompt('Base URL (例如 http://127.0.0.1:11434)')
  console.log('[addProviderDialog] baseUrl:', baseUrl)
  if (!baseUrl) return
  
  const api = confirm('使用 System One API？\n确定=System One，取消=Chat API')
    ? 'ollama-systemone'
    : 'ollama-chat'
  console.log('[addProviderDialog] api:', api)
  
  const id = `provider-${Date.now()}`
  const provider: ProviderConfig = {
    name,
    baseUrl,
    api,
    timeout: 60000
  }
  
  try {
    console.log('[addProviderDialog] 调用 updateSettings')
    await state.source.updateSettings({
      localAi: {
        ...state.settings.localAi,
        providers: {
          ...(state.settings.localAi.providers || {}),
          [id]: provider
        }
      }
    })
    
    await loadSettings()
    renderProviders()
    setPanelStatus('提供商已添加', 'ok')
    console.log('[addProviderDialog] 成功')
  } catch (err) {
    console.error('[addProviderDialog] 失败:', err)
    setPanelStatus(`添加失败: ${err}`, 'error')
  }
}

// 事件监听
ui.addProvider.addEventListener('click', () => {
  void addProviderDialog()
})

ui.providerList.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  
  const button = target.closest<HTMLButtonElement>('button')
  if (!button) return
  
  const action = button.dataset.action
  const id = button.dataset.id
  if (!id) return
  
  if (action === 'edit') {
    void editProviderDialog(id)
  } else if (action === 'delete') {
    void deleteProviderDialog(id)
  }
})
```

3. **编辑和删除函数**:
```typescript
async function editProviderDialog(id: string): Promise<void> {
  const provider = state.settings.localAi.providers?.[id]
  if (!provider) return
  
  const name = prompt('提供商名称', provider.name)
  if (!name) return
  
  const baseUrl = prompt('Base URL', provider.baseUrl)
  if (!baseUrl) return
  
  try {
    await state.source.updateSettings({
      localAi: {
        ...state.settings.localAi,
        providers: {
          ...(state.settings.localAi.providers || {}),
          [id]: { ...provider, name, baseUrl }
        }
      }
    })
    
    await loadSettings()
    renderProviders()
    setPanelStatus('提供商已更新', 'ok')
  } catch (err) {
    setPanelStatus(`更新失败: ${err}`, 'error')
  }
}

async function deleteProviderDialog(id: string): Promise<void> {
  const provider = state.settings.localAi.providers?.[id]
  if (!provider) return
  
  if (!confirm(`确定删除提供商「${provider.name}」？`)) return
  
  try {
    const { [id]: _, ...rest } = state.settings.localAi.providers || {}
    await state.source.updateSettings({
      localAi: {
        ...state.settings.localAi,
        providers: rest
      }
    })
    
    await loadSettings()
    renderProviders()
    setPanelStatus('提供商已删除', 'ok')
  } catch (err) {
    setPanelStatus(`删除失败: ${err}`, 'error')
  }
}
```

---

### 任务 4.2：分类/摘要下拉选择 provider

**目标**: 在分类/摘要配置区域添加 provider 选择下拉框

**步骤**:

1. **找到现有的分类/摘要配置区域**（需要先 grep 查找）

2. **添加 provider 下拉框**:
```html
<!-- 在分类配置区域 -->
<label for="classifyProvider">Provider</label>
<select id="classifyProvider">
  <option value="">(直接配置 URL)</option>
  <!-- 动态填充 -->
</select>

<!-- 在摘要配置区域 -->
<label for="summaryProvider">Provider</label>
<select id="summaryProvider">
  <option value="">(直接配置 URL)</option>
  <!-- 动态填充 -->
</select>
```

3. **渲染函数**:
```typescript
function renderClassifyProviderSelect(): void {
  const providers = state.settings.localAi.providers || {}
  const options = Object.entries(providers)
    .filter(([_, config]) => config.api === 'ollama-systemone')
    .map(([id, config]) => `<option value="${id}">${config.name}</option>`)
  
  ui.classifyProviderSelect.innerHTML = `
    <option value="">(直接配置 URL)</option>
    ${options.join('')}
  `
  
  ui.classifyProviderSelect.value = state.settings.localAi.classify.providerId || ''
}

function renderSummaryProviderSelect(): void {
  const providers = state.settings.localAi.providers || {}
  const options = Object.entries(providers)
    .filter(([_, config]) => config.api === 'ollama-chat')
    .map(([id, config]) => `<option value="${id}">${config.name}</option>`)
  
  ui.summaryProviderSelect.innerHTML = `
    <option value="">(直接配置 URL)</option>
    ${options.join('')}
  `
  
  ui.summaryProviderSelect.value = state.settings.localAi.summarize.providerId || ''
}
```

4. **事件监听**:
```typescript
ui.classifyProviderSelect.addEventListener('change', async () => {
  const providerId = ui.classifyProviderSelect.value || undefined
  
  try {
    await state.source.updateSettings({
      localAi: {
        ...state.settings.localAi,
        classify: {
          ...state.settings.localAi.classify,
          providerId
        }
      }
    })
    
    await loadSettings()
    setPanelStatus('分类 provider 已更新', 'ok')
  } catch (err) {
    setPanelStatus(`更新失败: ${err}`, 'error')
  }
})

// 摘要同理
```

---

## 📋 实施检查清单

### 前置工作
- [ ] 找到设置页的 HTML 文件位置（可能是 `index.html` 或在 `src/renderer/` 下）
- [ ] 确认现有的分类/摘要配置区域结构
- [ ] 确认 `state.source.updateSettings` 的 API 签名

### 任务 4.1
- [ ] 添加 HTML 结构（provider 列表区域）
- [ ] 添加 UI 元素引用到 `ui` 对象
- [ ] 实现 `renderProviders()`
- [ ] 实现 `addProviderDialog()`
- [ ] 实现 `editProviderDialog()`
- [ ] 实现 `deleteProviderDialog()`
- [ ] 添加事件监听器
- [ ] 在 `loadSettings()` 后调用 `renderProviders()`

### 任务 4.2
- [ ] 添加 provider 下拉框到分类/摘要配置区域
- [ ] 添加 UI 元素引用
- [ ] 实现 `renderClassifyProviderSelect()`
- [ ] 实现 `renderSummaryProviderSelect()`
- [ ] 添加 change 事件监听器
- [ ] 在 `loadSettings()` 后调用渲染函数

### 验收
- [ ] `npm run typecheck` 通过
- [ ] `npm test` 通过
- [ ] `npm start` 启动应用
- [ ] 设置页能看到 provider 列表
- [ ] 点击"添加提供商"能弹出对话框并保存
- [ ] 编辑/删除 provider 功能正常
- [ ] 分类/摘要下拉框能选择 provider
- [ ] 选择后 `providerId` 保存成功

---

## 🛠️ 调试建议

### prompt() 问题
- 当前代码已添加 `console.log` 调试，查看控制台输出
- 如果 `prompt()` 不工作，考虑改用自定义对话框或 `window.confirm` + 输入框

### 找不到元素
- 使用 `grep` 查找现有的 HTML 结构
- 检查 `ui` 对象的初始化位置

### 更新不生效
- 检查 `updateSettings` 是否触发了 IPC 调用
- 检查主进程是否正确保存了配置

---

## 📌 重要提示

1. **不要重复任务 1-3 的工作**，它们已经完成并推送
2. **只实现任务 4**（设置页 UI）
3. **测试优先**：每个函数实现后立即测试
4. **渐进式开发**：先完成 4.1，测试通过后再做 4.2
5. **保持向后兼容**：确保旧配置仍然工作

---

## 📚 相关文件

- 配置迁移：`src/main/settings/normalize.ts`
- 解析函数：`src/main/coordinator/factory.ts`
- 类型定义：`src/shared/settings.ts`
- 主进程集成：`src/main/index.ts`
- 设置页前端：`src/renderer/src/app.ts`（待修改）

---

**交接完成**，请新 agent 继续任务 4 的实施。
