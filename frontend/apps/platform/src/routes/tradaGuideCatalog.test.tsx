import { describe, expect, it } from 'vitest'
import { RUNTIME_ENABLED_APPS } from '@trada/shared/appManifest'
import {
  TRADA_APP_GUIDES,
  TRADA_APP_GUIDE_BY_KEY,
  TRADA_GUIDE_GROUPS,
  TRADA_PANORAMA_EDGES,
  getAppRelations,
} from './tradaGuideCatalog'

describe('tradaGuideCatalog', () => {
  it('stays 1:1 aligned with every runtime-enabled app in app-manifest.json', () => {
    expect(TRADA_APP_GUIDES.map((entry) => entry.key).sort()).toEqual(
      RUNTIME_ENABLED_APPS.map((app) => app.key).sort(),
    )

    for (const app of RUNTIME_ENABLED_APPS) {
      const entry = TRADA_APP_GUIDE_BY_KEY.get(app.key)
      expect(entry, `missing guide entry for ${app.key}`).toBeDefined()
      expect(entry?.label).toBe(app.label)
      expect(entry?.chineseName).toBe(app.chineseName)
      expect(entry?.href).toBe(app.publicBasePath)
      expect(entry?.tagline.trim().length).toBeGreaterThan(0)
      expect(entry?.dataBoundary.trim().length).toBeGreaterThan(0)
    }
  })

  it('defines valid tree or flow diagram nodes for every app', () => {
    const flowKeys = TRADA_APP_GUIDES.filter((entry) => entry.diagramKind === 'flow').map((entry) => entry.key).sort()
    const treeKeys = TRADA_APP_GUIDES.filter((entry) => entry.diagramKind === 'tree').map((entry) => entry.key).sort()

    expect(flowKeys).toEqual(['buttercheck', 'expenses', 'formdesk', 'pacta', 'richer', 'seal'])
    expect(treeKeys).toEqual(['calculator', 'folio', 'label', 'passauth', 'stoka'])

    for (const entry of TRADA_APP_GUIDES) {
      if (entry.diagramKind === 'tree') {
        expect(entry.treeRoot, `${entry.key} treeRoot`).toBeDefined()
        expect(entry.treeRoot?.children?.length ?? 0).toBeGreaterThanOrEqual(2)
      } else {
        expect(entry.flowSteps?.length ?? 0).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('keeps all panorama relation edges pointing to valid runtime-enabled apps', () => {
    expect(TRADA_PANORAMA_EDGES.length).toBeGreaterThan(0)
    for (const edge of TRADA_PANORAMA_EDGES) {
      expect(TRADA_APP_GUIDE_BY_KEY.has(edge.from)).toBe(true)
      expect(TRADA_APP_GUIDE_BY_KEY.has(edge.to)).toBe(true)
      expect(edge.from).not.toBe(edge.to)
      expect(edge.label.trim().length).toBeGreaterThan(0)
    }

    const folioRelations = getAppRelations('folio')
    expect(folioRelations.upstream.length).toBeGreaterThan(0)
    expect(folioRelations.downstream.length).toBeGreaterThanOrEqual(4)
    expect(TRADA_GUIDE_GROUPS.reduce((sum, group) => sum + group.apps.length, 0)).toBe(RUNTIME_ENABLED_APPS.length)
  })
})
