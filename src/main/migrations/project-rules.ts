/**
 * Migration: Convert legacy ProjectRule terms into SQLite projects.
 * 
 * This one-time migration runs when the app detects settings.projects
 * and no corresponding SQLite projects exist.
 */

import type { ProjectRule } from '../../shared/settings'
import type { SqliteStore } from '../store/sqlite'

export async function migrateProjectRules(
  rules: readonly ProjectRule[],
  store: SqliteStore
): Promise<void> {
  const existing = await store.listProjects()
  
  // Skip if projects already exist
  if (existing.length > 0) return
  if (rules.length === 0) return
  
  console.log(`[migration] Converting ${rules.length} ProjectRule(s) to SQLite projects`)
  
  for (const rule of rules) {
    const description = rule.terms.length > 0
      ? `Keywords: ${rule.terms.join(', ')}`
      : ''
    
    const projectId = await store.createProject(rule.name, description)
    console.log(`[migration] Created project "${rule.name}" (id=${projectId})`)
  }
  
  console.log('[migration] ProjectRule migration complete')
}

/**
 * Adapt SQLite projects to ProjectRule format for legacy code.
 * This allows existing code (stories, week-film, exports) to continue
 * working while we transition to SQLite as the source of truth.
 */
export function projectsToRules(projects: Array<{ name: string; description: string }>): ProjectRule[] {
  return projects.map(project => {
    // Extract keywords from description if it matches the migration format
    const match = project.description.match(/^Keywords: (.+)$/)
    const terms = match ? match[1].split(', ') : []
    
    return {
      name: project.name,
      terms
    }
  })
}
