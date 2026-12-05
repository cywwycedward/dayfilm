// 项目筛选的纯逻辑：主列表与筛选下拉共用，保证口径一致。
import type { Scene } from '../../../shared/types'

/** 某天（或搜索结果）里出现过的 AI 项目 ID 集合。 */
export function aiProjectIds(scenes: readonly Scene[]): Set<number> {
  return new Set(
    scenes.map((s) => s.projectId).filter((id): id is number => id !== null && id !== undefined)
  )
}

/**
 * 回落筛选：当前选中的项目在可见镜头里不存在时返回 null（显示全部），
 * 避免切日期后筛选残留导致列表为空。
 */
export function settleProjectFilter(selected: number | null, available: ReadonlySet<number>): number | null {
  return selected !== null && available.has(selected) ? selected : null
}
