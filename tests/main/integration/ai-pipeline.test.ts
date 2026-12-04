import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { SqliteStore } from '../../../src/main/store/sqlite'
import type { Sample } from '../../../src/shared/types'

describe('AI Pipeline Integration', () => {
  let tempDir: string
  let store: SqliteStore

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dayfilm-ai-test-'))
    store = new SqliteStore(join(tempDir, 'test.db'))
  })

  afterEach(async () => {
    store.close()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('stores samples with projectId', async () => {
    const projectId = await store.createProject('Test Project', 'A test project')
    expect(projectId).toBeGreaterThan(0)

    const sample: Sample = {
      t: Date.now(),
      exe: 'Code',
      title: 'Working on dayfilm AI features',
      idleMs: 0
    }

    const day = '2024-01-15'
    const sampleId = store.appendSample(day, sample, projectId, 0.95)
    expect(sampleId).toBeGreaterThan(0)

    const samples = store.readDaySamples(day)
    expect(samples).toHaveLength(1)
    expect(samples[0].exe).toBe('Code')
    expect(samples[0].title).toBe('Working on dayfilm AI features')
    expect(samples[0].projectId).toBe(projectId)
  })

  it('handles multiple samples for the same day', async () => {
    const day = '2024-01-15'
    const projectId = await store.createProject('Coding', 'Software development')

    const samples: Sample[] = [
      { t: Date.now(), exe: 'Code', title: 'Feature A', idleMs: 0 },
      { t: Date.now() + 10000, exe: 'Code', title: 'Feature B', idleMs: 0 },
      { t: Date.now() + 20000, exe: 'Chrome', title: 'Research', idleMs: 0 }
    ]

    for (const sample of samples) {
      store.appendSample(day, sample, projectId)
    }

    const stored = store.readDaySamples(day)
    expect(stored).toHaveLength(3)
    expect(stored.map((s: Sample) => s.exe)).toEqual(['Code', 'Code', 'Chrome'])
  })

  it('stores samples without projectId', async () => {
    const sample: Sample = {
      t: Date.now(),
      exe: 'Terminal',
      title: 'bash',
      idleMs: 0
    }

    const day = '2024-01-15'
    const id = store.appendSample(day, sample, null)
    expect(id).toBeGreaterThan(0)

    const samples = store.readDaySamples(day)
    expect(samples).toHaveLength(1)
    expect(samples[0].projectId).toBeNull()
  })

  it('retrieves projects from store', async () => {
    await store.createProject('Project A', 'First project')
    await store.createProject('Project B', 'Second project')

    const projects = await store.listProjects()
    expect(projects).toHaveLength(2)
    expect(projects[0].name).toBe('Project A')
    expect(projects[1].name).toBe('Project B')
  })

  it('handles project deletion', async () => {
    const id = await store.createProject('Temp', 'Temporary')
    await store.deleteProject(id)

    const projects = await store.listProjects()
    expect(projects).toHaveLength(0)
  })
})
