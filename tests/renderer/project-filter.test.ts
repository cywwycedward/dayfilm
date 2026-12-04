import { describe, expect, test } from 'vitest'
import { aiProjectIds, settleProjectFilter } from '../../src/renderer/src/lib/project-filter'
import type { Scene } from '../../src/shared/types'

function scene(projectId: number | null | undefined): Scene {
  return {
    id: `s${Math.random()}`,
    start: 0,
    end: 1000,
    exe: 'test.exe',
    title: 't',
    seconds: 1,
    kind: 'shot',
    projectId
  }
}

describe('aiProjectIds', () => {
  test('收集出现过的项目 ID，忽略 null/undefined', () => {
    expect(aiProjectIds([scene(1), scene(null), scene(undefined), scene(2)])).toEqual(new Set([1, 2]))
  })

  test('没有 AI 分类时为空集', () => {
    expect(aiProjectIds([scene(null)])).toEqual(new Set())
  })
})

describe('settleProjectFilter', () => {
  test('选中项目仍存在时保留', () => {
    expect(settleProjectFilter(2, new Set([1, 2]))).toBe(2)
  })

  test('选中项目不存在时回落为 null（显示全部）', () => {
    expect(settleProjectFilter(2, new Set([1]))).toBeNull()
    expect(settleProjectFilter(2, new Set())).toBeNull()
  })

  test('未选中时保持 null', () => {
    expect(settleProjectFilter(null, new Set([1]))).toBeNull()
  })
})
