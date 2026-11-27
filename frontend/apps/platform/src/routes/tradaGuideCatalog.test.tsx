import { describe, expect, it } from 'vitest'
import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import {
  DEFAULT_WORKFLOW_CHAIN_ID,
  TRADA_APP_ENTRIES,
  TRADA_APP_ENTRY_BY_KEY,
  TRADA_APP_GROUPS,
  TRADA_WORKFLOW_CHAINS,
  TRADA_WORKFLOW_CHAIN_BY_ID,
} from './tradaGuideCatalog'

const FORBIDDEN_TERMS = [
  'SQLite',
  'PostgreSQL',
  'schema',
  '数据边界',
  '流程图',
  '树状图',
  '返回全景',
  '打开应用',
  '上游依赖',
  '下游协作',
]

describe('tradaGuideCatalog', () => {
  it('stays 1:1 aligned with every runtime-enabled app in app-manifest.json', () => {
    expect(TRADA_APP_ENTRIES.map((entry) => entry.key).sort()).toEqual(
      RUNTIME_ENABLED_APPS.map((app) => app.key).sort(),
    )

    for (const app of RUNTIME_ENABLED_APPS) {
      const entry = TRADA_APP_ENTRY_BY_KEY.get(app.key)
      expect(entry, `missing entry for ${app.key}`).toBeDefined()
      expect(entry?.label).toBe(app.label)
      expect(entry?.chineseName).toBe(app.chineseName)
      expect(entry?.href).toBe(app.publicBasePath)
    }

    expect(TRADA_APP_GROUPS.reduce((sum, group) => sum + group.apps.length, 0)).toBe(RUNTIME_ENABLED_APPS.length)
  })

  it('covers all 11 runtime-enabled apps across the cross-app workflow chains with valid edges', () => {
    expect(TRADA_WORKFLOW_CHAIN_BY_ID.has(DEFAULT_WORKFLOW_CHAIN_ID)).toBe(true)
    expect(TRADA_WORKFLOW_CHAINS.length).toBeGreaterThanOrEqual(4)

    const coveredApps = new Set<RuntimeEnabledAppKey>()
    for (const chain of TRADA_WORKFLOW_CHAINS) {
      const nodeIds = new Set(chain.nodes.map((node) => node.id))
      expect(nodeIds.size).toBe(chain.nodes.length)
      expect(chain.edges.length).toBeGreaterThanOrEqual(2)

      for (const node of chain.nodes) {
        expect(TRADA_APP_ENTRY_BY_KEY.has(node.appKey)).toBe(true)
        expect(node.module.trim().length).toBeGreaterThan(0)
        expect(node.action.trim().length).toBeGreaterThan(0)
        expect(node.action.length).toBeLessThanOrEqual(16)
        coveredApps.add(node.appKey)
      }

      for (const edge of chain.edges) {
        expect(nodeIds.has(edge.from), `${chain.id}: missing from node ${edge.from}`).toBe(true)
        expect(nodeIds.has(edge.to), `${chain.id}: missing to node ${edge.to}`).toBe(true)
        expect(edge.from).not.toBe(edge.to)
      }
    }

    expect([...coveredApps].sort()).toEqual(RUNTIME_ENABLED_APPS.map((app) => app.key).sort())
  })

  it('keeps workflow copy free of developer jargon and redundant UI labels', () => {
    const allCopy = TRADA_WORKFLOW_CHAINS.flatMap((chain) => [
      chain.title,
      ...chain.lanes.map((lane) => lane.title ?? ''),
      ...chain.nodes.flatMap((node) => [node.module, node.action]),
      ...chain.edges.map((edge) => edge.label ?? ''),
    ]).join(' ')

    for (const term of FORBIDDEN_TERMS) {
      expect(allCopy).not.toContain(term)
    }
  })
})
