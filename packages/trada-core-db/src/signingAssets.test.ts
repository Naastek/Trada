import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newDb } from 'pg-mem'
import { afterEach, describe, expect, it } from 'vitest'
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
  migrateSigningAssetsToCorePg,
  replaceFolioSigningAssetImage,
  updateFolioSigningAsset,
} from './index.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const tempDirs: string[] = []
function makeTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'core-db-signing-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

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

  it('losslessly migrates Seal SQLite and FormDesk SQLite assets into Core PG without overwriting', async () => {
    const dir = makeTempDir()
    const sealSqlitePath = path.join(dir, 'seal.sqlite')
    const sealStorageDir = path.join(dir, 'seal-files')
    const formdeskSqlitePath = path.join(dir, 'formdesk.sqlite')
    const sealImgPath = path.join(dir, 'seal-stamp.png')
    writeFileSync(sealImgPath, TINY_PNG)

    const sealDb = new DatabaseSync(sealSqlitePath)
    sealDb.exec(`
      create table seal_asset_folders (id text primary key, kind text not null, name text not null, created_at text not null);
      create table seal_asset_versions (
        id text primary key, asset_id text not null, kind text not null, name text not null,
        folder_id text not null, owner_auth_user_id text not null, image_path text not null,
        image_hash text not null, image_size_bytes integer not null, width_px integer not null,
        height_px integer not null, default_rotation integer not null, enabled integer not null, created_at text not null
      );
    `)
    sealDb.prepare(`insert into seal_asset_folders values (?, 'stamp', ?, ?)`).run('folder-feishu-1', '集团总部', '2026-01-01T00:00:00.000Z')
    sealDb.prepare(`insert into seal_asset_versions values (?, ?, 'stamp', ?, ?, '', ?, 'hash1', 68, 1, 1, 0, 1, ?)`).run(
      'seal-ver-1',
      'seal-asset-feishu-1',
      '总部公章',
      'folder-feishu-1',
      sealImgPath,
      '2026-01-01T00:00:00.000Z',
    )
    sealDb.close()

    const fdDb = new DatabaseSync(formdeskSqlitePath)
    fdDb.exec(`
      create table users (id text primary key, name text not null, auth_user_id text, signature_image text not null default '');
      create table legacy_folio_id_aliases (resource_type text not null, legacy_source_id text not null, folio_record_id text not null, archived_at text not null);
      create table signing_presets (
        id text primary key, kind text not null, name text not null, image_data text not null,
        user_id text not null, service_company_id text not null, document_sides text not null,
        default_layers text not null, is_default integer not null, created_at text not null, updated_at text not null
      );
    `)
    fdDb.prepare(`insert into users values (?, ?, ?, ?)`).run('local-u1', '张三', 'auth-zhangsan', bufferToDataUrl(TINY_PNG))
    fdDb.prepare(`insert into legacy_folio_id_aliases values ('serviceCompanies', 'local-co-1', 'folio-entity-1', '2026-01-01T00:00:00.000Z')`).run()
    fdDb.prepare(`insert into signing_presets values (?, 'stamp', ?, ?, '', 'local-co-1', '["pickup"]', ?, 1, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`).run(
      'fd-preset-1',
      '制单业务章',
      bufferToDataUrl(TINY_PNG),
      JSON.stringify({ pickup: { x: 80, y: 120, width: 110 } }),
    )
    fdDb.close()

    const pool = createPgMemPool()
    const report = await migrateSigningAssetsToCorePg({
      pool,
      sealSqlitePath,
      sealStorageDir,
      formdeskSqlitePath,
    })

    expect(report.foldersInserted).toBe(1)
    expect(report.sealAssetsInserted).toBe(1)
    expect(report.formdeskPresetsInserted).toBe(1)
    expect(report.formdeskUserSignaturesInserted).toBe(1)
    expect(report.sealMissingImageFiles).toEqual([])

    const sealMigrated = await getFolioSigningAssetById(pool, 'seal-ver-1')
    expect(sealMigrated?.assetId).toBe('seal-asset-feishu-1')
    expect(sealMigrated?.folderId).toBe('folder-feishu-1')

    const fdMigrated = await getFolioSigningAssetById(pool, 'fd-preset-1')
    expect(fdMigrated?.entityId).toBe('folio-entity-1')
    expect(fdMigrated?.documentSides).toEqual(['pickup'])
    expect(fdMigrated?.defaultLayers).toEqual({ pickup: { x: 80, y: 120, width: 110 } })

    const sigMigrated = await getFolioSigningAssetById(pool, 'formdesk-user-sig-local-u1')
    expect(sigMigrated?.ownerAuthUserId).toBe('auth-zhangsan')

    // Re-running migration is idempotent and skips existing rows
    const secondReport = await migrateSigningAssetsToCorePg({
      pool,
      sealSqlitePath,
      sealStorageDir,
      formdeskSqlitePath,
    })
    expect(secondReport.foldersInserted).toBe(0)
    expect(secondReport.sealAssetsInserted).toBe(0)
    expect(secondReport.formdeskPresetsInserted).toBe(0)
    expect(secondReport.formdeskUserSignaturesInserted).toBe(0)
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
