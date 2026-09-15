import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createRepository } from './repository'
import type { FolioCatalog } from './folioTypes'

let tempDir = ''

function initialPasswordFor(username: string): string {
  return `TestOnly-${username}-InitialPassword!`
}

function catalog(overrides: Partial<FolioCatalog> = {}): FolioCatalog {
  return {
    parties: [],
    ownEntities: [],
    products: [],
    categories: [],
    customerGroups: [],
    ...overrides,
  }
}

describe('folioStore via repository', () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'formdesk-folio-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('mirrors Folio catalog fields, records updates, and acknowledges notices', () => {
    const repository = createRepository({
      sqlitePath: join(tempDir, 'test.sqlite'),
      initialPasswordProvider: initialPasswordFor,
    })
    const admin = repository.authenticateUser('junyu', initialPasswordFor('junyu'))
    expect(admin).not.toBeNull()

    repository.applyFolioCatalog(catalog({
      parties: [{
        id: 'party-acme',
        name: 'Acme 餐饮有限公司',
        taxId: '91310000TEST',
        customerGroupId: 'group-1',
        customerGroupName: 'Acme 集团',
        roles: ['customer'],
        contactName: '张三',
        contactPhone: '13800000000',
        status: 'active',
      }],
    }))

    const created = repository.listMasterData().customers.find((row) => row.folioId === 'party-acme')
    expect(created).toMatchObject({
      name: 'Acme 餐饮有限公司',
      taxId: '91310000TEST',
      customerGroupName: 'Acme 集团',
      contactName: '张三',
      folioStatus: 'active',
    })
    expect(created?.folioPayloadJson).toBeUndefined()

    repository.applyFolioCatalog(catalog({
      parties: [{
        id: 'party-acme',
        name: 'Acme 餐饮（更名）',
        taxId: '91310000CHANGED',
        customerGroupId: 'group-1',
        customerGroupName: 'Acme 集团',
        roles: ['customer'],
        contactName: '李四',
        contactPhone: '13800000000',
        status: 'active',
      }],
    }))

    const notices = repository.listFolioNotices(admin!.id)
    expect(notices).toEqual(expect.arrayContaining([
      expect.objectContaining({
        resource: 'customers',
        eventType: 'updated',
        title: '客户资料已更新',
      }),
    ]))
    const updateNotice = notices.find((notice) => notice.eventType === 'updated')
    expect(updateNotice?.impactLines.join('\n')).toContain('税号：91310000CHANGED')
    expect(updateNotice?.impactLines.join('\n')).toContain('单位名称：Acme 餐饮（更名）')

    repository.acknowledgeFolioNotice(admin!.id, updateNotice!.id)
    expect(repository.listFolioNotices(admin!.id)).toHaveLength(0)

    repository.applyFolioCatalog(catalog())
    const deletedNotices = repository.listFolioNotices(admin!.id)
    expect(deletedNotices).toEqual([
      expect.objectContaining({
        eventType: 'deleted',
        title: '资料已删除',
        restorePayload: expect.objectContaining({ kind: 'party', name: 'Acme 餐饮（更名）' }),
      }),
    ])
    expect(deletedNotices[0]?.impactLines).toContain('删除人待确认 · 时间待确认')
    expect(repository.listMasterData().customers.find((row) => row.folioId === 'party-acme')?.folioDeleted).toBe(true)

    repository.close()
  })

  it('does not overwrite FormDesk overlay fields when remirroring a named product', () => {
    const repository = createRepository({
      sqlitePath: join(tempDir, 'product.sqlite'),
      initialPasswordProvider: initialPasswordFor,
    })
    const existing = repository.listMasterData().products[0]
    expect(existing).toBeTruthy()

    repository.updateRecord('products', existing.id, {
      officialName: existing.officialName,
      aliasName: '制单别称',
      specification: existing.specification,
      unit: existing.unit,
      requiresContract: existing.requiresContract,
    })

    repository.applyFolioCatalog(catalog({
      categories: [{ id: 'cat-1', name: '油脂', status: 'active' }],
      products: [{
        id: 'prd-folio',
        code: 'PRD-000009',
        name: existing.officialName,
        categoryId: 'cat-1',
        specification: '20kg/箱',
        status: 'active',
      }],
    }))

    const mirrored = repository.listMasterData().products.find((row) => row.id === existing.id)
    expect(mirrored).toMatchObject({
      folioId: 'prd-folio',
      code: 'PRD-000009',
      categoryName: '油脂',
      specification: '20kg/箱',
      aliasName: '制单别称',
    })

    repository.close()
  })
})
