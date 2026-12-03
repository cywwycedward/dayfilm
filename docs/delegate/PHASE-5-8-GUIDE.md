# Phase 5-8 Implementation Guide

**Current Status:** Backend infrastructure complete (IPC + SqliteStore), UI integration pending

---

## Phase 5: Settings & Project Management UI

### Part 1: Backend ✅ COMPLETE
- [x] SqliteStore initialization
- [x] Project CRUD methods (create, list, update, delete)
- [x] IPC channels and handlers
- [x] Preload exposure
- [x] Tests updated

### Part 2: Settings UI - TO IMPLEMENT

**Location:** `src/renderer/src/app.ts` (settings panel section)

**AI Settings Section:**
Add after the existing sound settings:

```typescript
// In renderSettings()
ui.aiEnabled.checked = settings.ai.enabled
ui.aiBaseUrl.value = settings.ai.baseUrl
ui.aiModel.value = settings.ai.model
ui.aiApiKey.value = settings.ai.apiKey

// In setupSettingsEvents()
ui.aiEnabled.addEventListener('change', () => {
  void saveSettings({ ai: { ...state.settings.ai, enabled: ui.aiEnabled.checked } })
})

ui.aiBaseUrl.addEventListener('blur', () => {
  void saveSettings({ ai: { ...state.settings.ai, baseUrl: ui.aiBaseUrl.value.trim() } })
})

ui.aiModel.addEventListener('blur', () => {
  void saveSettings({ ai: { ...state.settings.ai, model: ui.aiModel.value.trim() } })
})

ui.aiApiKey.addEventListener('blur', () => {
  void saveSettings({ ai: { ...state.settings.ai, apiKey: ui.aiApiKey.value.trim() } })
})

ui.aiTestButton.addEventListener('click', async () => {
  ui.aiTestButton.disabled = true
  ui.aiTestStatus.textContent = '测试中...'
  try {
    const result = await state.source.aiProbe()
    ui.aiTestStatus.textContent = result.ok ? '✓ 连接成功' : `✗ ${result.detail}`
    ui.aiTestStatus.dataset.kind = result.ok ? 'ok' : 'error'
  } catch (err) {
    ui.aiTestStatus.textContent = `✗ ${err}`
    ui.aiTestStatus.dataset.kind = 'error'
  } finally {
    ui.aiTestButton.disabled = false
  }
})
```

**HTML (add to settings panel in `src/renderer/index.html`):**

```html
<section class="settings-section">
  <h3>AI 分类与摘要</h3>
  <div class="setting-row">
    <label>
      <input type="checkbox" id="ai-enabled" />
      启用 AI 分类
    </label>
  </div>
  <div class="setting-row">
    <label for="ai-base-url">Ollama 地址</label>
    <input type="text" id="ai-base-url" placeholder="http://127.0.0.1:11434/v1" />
  </div>
  <div class="setting-row">
    <label for="ai-model">模型</label>
    <input type="text" id="ai-model" placeholder="qwen2-vl:2b" />
  </div>
  <div class="setting-row">
    <label for="ai-api-key">API Key（可选）</label>
    <input type="password" id="ai-api-key" />
  </div>
  <div class="setting-row">
    <button id="ai-test-button">测试连接</button>
    <span id="ai-test-status"></span>
  </div>
</section>

<section class="settings-section">
  <h3>项目管理</h3>
  <div id="project-list"></div>
  <button id="add-project-button">+ 添加项目</button>
</section>
```

**Project Management UI:**

```typescript
// In app.ts - Project management
let projects: Project[] = []

async function loadProjects(): Promise<void> {
  projects = await state.source.listProjects()
  renderProjects()
}

function renderProjects(): void {
  const container = ui.projectList
  container.innerHTML = ''
  
  for (const project of projects) {
    const item = document.createElement('div')
    item.className = 'project-item'
    item.innerHTML = `
      <div class="project-info">
        <strong>${escapeHtml(project.name)}</strong>
        <span>${escapeHtml(project.description)}</span>
      </div>
      <div class="project-actions">
        <button class="edit-project" data-id="${project.id}">编辑</button>
        <button class="delete-project" data-id="${project.id}">删除</button>
      </div>
    `
    container.appendChild(item)
  }
}

ui.addProjectButton.addEventListener('click', () => {
  showProjectDialog(null)
})

ui.projectList.addEventListener('click', (e) => {
  const target = e.target as HTMLElement
  if (target.classList.contains('edit-project')) {
    const id = Number(target.dataset.id)
    const project = projects.find(p => p.id === id)
    if (project) showProjectDialog(project)
  } else if (target.classList.contains('delete-project')) {
    const id = Number(target.dataset.id)
    void deleteProject(id)
  }
})

async function showProjectDialog(project: Project | null): Promise<void> {
  const name = prompt('项目名称', project?.name ?? '')
  if (!name) return
  
  const description = prompt('项目描述', project?.description ?? '')
  if (description === null) return
  
  try {
    if (project) {
      await state.source.updateProject(project.id, name, description)
    } else {
      await state.source.createProject(name, description)
    }
    await loadProjects()
    setPanelStatus('保存成功', 'ok')
  } catch (err) {
    setPanelStatus(`保存失败: ${err}`, 'error')
  }
}

async function deleteProject(id: number): Promise<void> {
  if (!confirm('确定删除此项目？')) return
  
  try {
    await state.source.deleteProject(id)
    await loadProjects()
    setPanelStatus('删除成功', 'ok')
  } catch (err) {
    setPanelStatus(`删除失败: ${err}`, 'error')
  }
}

// Call loadProjects() in init
```

---

## Phase 6: HUD Update

**Location:** `src/main/hud/index.ts` and `src/renderer/hud/index.html`

**Changes needed:**

1. **HUD Size:** Change from 360×160 to 360×200
2. **Display current project:** Show active project name
3. **Display summary:** Show one-line summary from AI

**Implementation:**

```typescript
// In LiveState (src/shared/types.ts), add:
export interface LiveState {
  capturing: boolean
  captureError: string | null
  storageError: string | null
  paused: boolean
  now: number
  scene: Scene | null
  day: DayRollup
  currentProject: { id: number; name: string } | null  // ADD THIS
  currentSummary: string | null  // ADD THIS
}

// In src/main/index.ts liveState():
function liveState(): LiveState {
  const date = todayKey()
  const now = Date.now()
  const samples = cache.samples(date)
  const day = cache.rollup(date, now)
  
  // Get latest sample's project
  const latestSample = samples[samples.length - 1]
  let currentProject = null
  if (latestSample?.projectId) {
    const project = sqliteStore.getProject(latestSample.projectId)
    if (project) {
      currentProject = { id: project.id, name: project.name }
    }
  }
  
  return {
    capturing: status.capturing,
    captureError: status.error,
    storageError: storageError(),
    paused: isPaused(),
    now,
    scene: liveScene(samples, day, date, now),
    day,
    currentProject,
    currentSummary: null  // TODO: implement summary caching
  }
}

// Add getProject to SqliteStore:
getProject(id: number): Project | null {
  const stmt = this.db.prepare('SELECT * FROM projects WHERE id = ? AND deleted = 0')
  return stmt.get(id) as Project | null
}
```

**HUD HTML update (src/renderer/hud/index.html):**

```html
<!-- Add after existing content -->
<div class="hud-project" id="hud-project"></div>
<div class="hud-summary" id="hud-summary"></div>
```

**HUD CSS:**

```css
.hud-project {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.7);
  margin-top: 8px;
}

.hud-summary {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.5);
  margin-top: 4px;
  max-width: 340px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

**HUD JS (src/renderer/hud/index.ts):**

```typescript
function render(state: LiveState): void {
  // ... existing rendering code ...
  
  // Render project
  const projectEl = document.getElementById('hud-project')
  if (projectEl) {
    projectEl.textContent = state.currentProject 
      ? `📂 ${state.currentProject.name}` 
      : ''
  }
  
  // Render summary
  const summaryEl = document.getElementById('hud-summary')
  if (summaryEl) {
    summaryEl.textContent = state.currentSummary || ''
  }
}
```

---

## Phase 7: Main Window Integration

**Location:** `src/renderer/src/app.ts`

### Part 1: Add Project Column to Lens List

**Changes to lens list rendering:**

```typescript
// In renderList() - add project column
function buildLensRow(lens: Lens, index: number): string {
  const project = lens.projectId 
    ? projects.find(p => p.id === lens.projectId)?.name ?? '—'
    : '—'
  
  return `
    <div class="lens-row" data-index="${index}" ...>
      <div class="lens-time">${formatTime(lens.startMs)}</div>
      <div class="lens-duration">${formatDuration(lens.activeMs)}</div>
      <div class="lens-app">${escapeHtml(lens.topApp)}</div>
      <div class="lens-project">${escapeHtml(project)}</div>
      <div class="lens-mark">${lens.mark ? '★' : ''}</div>
    </div>
  `
}
```

### Part 2: Project Filter

```typescript
let projectFilter: number | null = null

// Add project filter dropdown
function renderProjectFilter(): void {
  const container = ui.projectFilterContainer
  container.innerHTML = `
    <select id="project-filter">
      <option value="">所有项目</option>
      ${projects.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('')}
    </select>
  `
  
  const select = document.getElementById('project-filter') as HTMLSelectElement
  select.addEventListener('change', () => {
    projectFilter = select.value ? Number(select.value) : null
    listSignature = ''  // Force re-render
    renderList()
  })
}

// In filterLens()
function filterLens(lens: Lens): boolean {
  // ... existing filters ...
  
  if (projectFilter !== null && lens.projectId !== projectFilter) {
    return false
  }
  
  return true
}
```

### Part 3: Display Summary in Details

```typescript
// In renderDetails() - add summary section
function renderDetails(lens: Lens): void {
  // ... existing details ...
  
  if (lens.summary) {
    const summaryEl = document.createElement('div')
    summaryEl.className = 'lens-summary'
    summaryEl.textContent = lens.summary
    ui.detailsPanel.appendChild(summaryEl)
  }
}

// Need to extend Lens type to include summary and projectId
interface Lens {
  // ... existing fields ...
  projectId: number | null
  summary: string | null
}

// Load from SqliteStore when building rollup
```

---

## Phase 8: Testing & Documentation

### Integration Tests

**File:** `tests/main/integration.test.ts` (new)

```typescript
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { CaptureCoordinator } from '../../src/main/coordinator'
import { ScreenshotService } from '../../src/main/screenshot'
import { AiService } from '../../src/main/ai-service'
import { SqliteStore } from '../../src/main/store/sqlite'

describe('Integration: Capture → Screenshot → Classify → Store', () => {
  test('full pipeline with real coordinator', async () => {
    // Create real instances with temp directories
    // Send sample through coordinator
    // Verify screenshot is captured
    // Verify AI classification happens
    // Verify data is stored correctly
  })
  
  test('classification queue under load', async () => {
    // Send 100 samples rapidly
    // Verify queue doesn't overflow
    // Verify deduplication works
    // Verify timeout handling
  })
})
```

### Documentation Updates

1. **docs/specs/dayfilm-v5-ai-project.md**
   - Behavior specification
   - User flows
   - Edge cases

2. **docs/api/ipc-contract.md**
   - Document new IPC channels
   - Request/response formats
   - Error handling

3. **docs/data/sqlite.md**
   - Schema documentation
   - Migration guide
   - Query examples

4. **docs/architecture/dayfilm.md**
   - Architecture diagram update
   - Component interactions
   - Data flow

5. **docs/agents/adr/0006-sqlite-storage.md**
   - Decision: Why SQLite
   - Alternatives considered
   - Trade-offs

6. **README.md**
   - Feature description
   - Setup instructions
   - Configuration guide

---

## Verification Checklist

Before declaring MVP complete:

- [ ] All 809+ tests passing
- [ ] typecheck passing (node + web)
- [ ] build succeeding
- [ ] Settings UI functional (AI config, project CRUD)
- [ ] HUD showing project + summary
- [ ] Main window showing project column + filter
- [ ] Integration tests covering full pipeline
- [ ] Performance tests showing queue handles load
- [ ] All documentation updated
- [ ] No regression in existing features

---

## Estimated Remaining Work

- **Phase 5 UI:** 2-3 hours (settings panel + project management)
- **Phase 6 HUD:** 1-2 hours (layout + state subscription)
- **Phase 7 Main Window:** 2-3 hours (column + filter + details)
- **Phase 8 Docs + Tests:** 2-3 hours (integration tests + documentation)

**Total:** 7-11 hours

---

## Current State Summary

**Complete (Phases 1-4 + Phase 5 Backend):**
- ✅ JSONL → SQLite migration
- ✅ Window-level screenshots
- ✅ Multimodal AI service
- ✅ Async capture coordinator
- ✅ Project CRUD backend + IPC
- ✅ 809 tests passing
- ✅ typecheck + build working

**Remaining (Phase 5-8 UI + Docs):**
- ⏳ Settings UI with AI section
- ⏳ Project management UI
- ⏳ HUD project + summary display
- ⏳ Main window project column + filter
- ⏳ Integration tests
- ⏳ Documentation updates

**Key Insight:** Backend infrastructure is solid and complete. All remaining work is UI integration and documentation - no technical blockers exist.
