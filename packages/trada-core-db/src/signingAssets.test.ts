import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  alignFolioSigningAssetsToEntities,
  bufferToDataUrl,
  createFolioSigningAsset,
  createFolioSigningAssetFolder,
  deleteFolioSigningAsset,
  ensureCoreSchema,
  getFolioSigningAssetById,
  listFolioSigningAssetFolders,
  listFolioSigningAssets,
  replaceFolioSigningAssetImage,
  updateFolioSigningAsset,
} from './index.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function createPgMemPool() {
  const mem = newDb()
  const { Pool } = mem.adapters.createPg()
  return new Pool()
}

describe('folio signing assets core-db', () => {
  it('creates, lists, updates, replaces versions, and deletes folders and signing assets', async () => {
    const pool = createPgMemPool()
    await ensureCoreSchema(pool)

    const folder = await createFolioSigningAssetFolder(pool, { name: '亚太公司' })
    expect(folder.name).toBe('亚太公司')
    expect((await listFolioSigningAssetFolders(pool)).map((f) => f.id)).toEqual([folder.id])

    const stamp = await createFolioSigningAsset(pool, {
      kind: 'stamp',
      name: '亚太合同章',
      folderId: folder.id,
      entityId: 'entity-1',
      imageData: bufferToDataUrl(TINY_PNG),
      isDefault: true,
      defaultLayers: { pickup: { x: 100, y: 200, width: 120 } },
    })
    expect(stamp.widthPx).toBe(1)
    expect(stamp.heightPx).toBe(1)
    expect(stamp.isDefault).toBe(true)

    const sigAlice = await createFolioSigningAsset(pool, {
      kind: 'signature',
      name: 'Alice签名',
      ownerAuthUserId: 'auth-alice',
      imageData: bufferToDataUrl(TINY_PNG),
      isDefault: true,
    })
    const sigBob = await createFolioSigningAsset(pool, {
      kind: 'signature',
      name: 'Bob签名',
      ownerAuthUserId: 'auth-bob',
      imageData: bufferToDataUrl(TINY_PNG),
    })

    // Non-admin sees stamps + own signature only
    const aliceList = await listFolioSigningAssets(pool, { ownerAuthUserId: 'auth-alice', enabledOnly: true })
    expect(aliceList.map((a) => a.id).sort()).toEqual([stamp.id, sigAlice.id].sort())

    // Admin sees all signatures
    const adminList = await listFolioSigningAssets(pool, { includeAllSignatures: true, enabledOnly: true })
    expect(adminList.map((a) => a.id).sort()).toEqual([stamp.id, sigAlice.id, sigBob.id].sort())

    // Replacing image creates new version while keeping old version queryable by id
    const replaced = await replaceFolioSigningAssetImage(pool, stamp.id, {
      imageData: bufferToDataUrl(TINY_PNG),
      defaultRotation: 90,
      cropSourceVersionId: stamp.id,
    })
    expect(replaced).not.toBeNull()
    expect(replaced!.assetId).toBe(stamp.assetId)
    expect(replaced!.id).not.toBe(stamp.id)
    expect(replaced!.entityId).toBe('entity-1')
    expect(replaced!.defaultLayers).toEqual({ pickup: { x: 100, y: 200, width: 120 } })
    expect(replaced!.canRestoreCrop).toBe(true)

    const oldVersion = await getFolioSigningAssetById(pool, stamp.id)
    expect(oldVersion?.enabled).toBe(false)

    const updated = await updateFolioSigningAsset(pool, replaced!.id, { name: '亚太公章新版' })
    expect(updated?.name).toBe('亚太公章新版')

    const deleted = await deleteFolioSigningAsset(pool, replaced!.id)
    expect(deleted?.deletedAssetId).toBe(stamp.assetId)
    expect(deleted?.deletedVersionIds.sort()).toEqual([stamp.id, replaced!.id].sort())
  })

  it('auto-syncs entityId <-> folderId while preserving existing folder IDs and losslessly aligns existing stamps', async () => {
    const pool = createPgMemPool()
    await ensureCoreSchema(pool)

    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('ent-hw', 'entities', 'FE-000010', $1::jsonb)`,
      [JSON.stringify({ 全名: '恒伟实创（上海）食品科技有限公司', 简称: '恒伟实创', 主体用途: ['我方主体'], 资料状态: '正常' })],
    )
    const legacyFolder = await createFolioSigningAssetFolder(pool, { id: 'folder-feishu-hw', name: '恒伟实创' })

    // Existing unaligned stamps (including two duplicate shipping stamps)
    await pool.query(
      `INSERT INTO folio.signing_assets (id, asset_id, kind, stamp_type, name, folder_id, entity_id, image_data, document_sides, enabled)
       VALUES
         ('st-official', 'a-off', 'stamp', '', '恒伟实创 公章', $1, '', $2, '["pickup","delivery"]'::jsonb, true),
         ('st-ship-1', 'a-s1', 'stamp', '', '恒伟实创 发货专用章', $1, '', $2, '["pickup","delivery"]'::jsonb, true),
         ('st-ship-2', 'a-s2', 'stamp', '', '恒伟实创 发货专用章', $1, '', $2, '["pickup","delivery"]'::jsonb, true)`,
      [legacyFolder.id, bufferToDataUrl(TINY_PNG)],
    )

    const report = await alignFolioSigningAssetsToEntities(pool)
    expect(report.foldersLinked).toBe(1)
    expect(report.assetsUpdated).toBe(3)

    const official = await getFolioSigningAssetById(pool, 'st-official')
    const ship1 = await getFolioSigningAssetById(pool, 'st-ship-1')
    const ship2 = await getFolioSigningAssetById(pool, 'st-ship-2')
    expect(official?.entityId).toBe('ent-hw')
    expect(official?.stampType).toBe('official')
    expect(official?.documentSides).toEqual([])
    expect(official?.folderId).toBe('folder-feishu-hw')
    expect(ship1?.entityId).toBe('ent-hw')
    expect(ship1?.stampType).toBe('shipping')
    expect(ship1?.documentSides).toEqual(['pickup', 'delivery'])
    expect(ship2?.entityId).toBe('ent-hw')
    expect(ship2?.stampType).toBe('shipping')

    // Creating a new stamp bound to ent-hw automatically reuses folder-feishu-hw
    const created = await createFolioSigningAsset(pool, {
      kind: 'stamp',
      name: '恒伟实创 合同专用章',
      entityId: 'ent-hw',
      imageData: bufferToDataUrl(TINY_PNG),
    })
    expect(created.folderId).toBe('folder-feishu-hw')
    expect(created.stampType).toBe('contract')
    expect(created.documentSides).toEqual([])
  })
})
