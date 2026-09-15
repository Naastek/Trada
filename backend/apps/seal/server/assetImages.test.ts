import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import request from 'supertest'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { ASSET_IMAGE_MAX_SIDE_PX, createRepository, normalizeAssetImage, type Repository } from './repository.js'
import { recompressAssets } from './scripts/recompressAssets.js'
import { createTestServerRegistry } from './testServer.js'

function stampSvg(width: number, height: number) {
  return Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <rect width="${width}" height="${height}" fill="none"/>
      <circle cx="${height / 2}" cy="${height / 2}" r="${height * 0.36}" fill="rgba(210,0,0,0.82)"/>
      <text x="${height * 0.9}" y="${height * 0.55}" font-family="Arial" font-size="${height * 0.27}" fill="#c40000">TRADA</text>
      <rect x="${height * 0.92}" y="${height * 0.62}" width="${width * 0.36}" height="${height * 0.08}" fill="#c40000"/>
    </svg>
  `)
}

function lowColorRgbaFixture(width: number, height: number) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      const inBar = x > width * 0.15 && x < width * 0.85 && y > height * 0.4 && y < height * 0.62
      const inBlock = x > width * 0.35 && x < width * 0.65 && y > height * 0.18 && y < height * 0.82
      if (inBar || inBlock) {
        data[offset] = inBlock ? 205 : 165
        data[offset + 1] = 0
        data[offset + 2] = 0
        data[offset + 3] = 210
      }
    }
  }

  return sharp(data, { raw: { channels: 4, height, width } }).png().toBuffer()
}

function highColorGradientFixture(width: number, height: number) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      data[offset] = Math.round((x / (width - 1)) * 255)
      data[offset + 1] = Math.round((y / (height - 1)) * 255)
      data[offset + 2] = (x * 17 + y * 11) % 256
      data[offset + 3] = 96 + ((x + y) % 160)
    }
  }

  return sharp(data, { raw: { channels: 4, height, width } }).png().toBuffer()
}

async function rawRgba(buffer: Buffer) {
  return sharp(buffer).ensureAlpha().raw().toBuffer()
}

async function tableColumns(sqlitePath: string, table: string) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true })
  try {
    return (db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name)
  } finally {
    db.close()
  }
}

describe('Seal asset image handling', { timeout: 15_000 }, () => {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository: Repository
  let sqlitePath = ''
  let storageDir = ''

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-assets-'))
    sqlitePath = join(runtimeDir, 'seal.sqlite')
    storageDir = join(runtimeDir, 'files')
    repository = createRepository({ sqlitePath, storageDir })
    repository.provisionPlatformUserProfile('auth-user-1', {
      displayName: 'Operator',
      username: 'operator',
    })
  })

  afterEach(async () => {
    await testServers.closeAll()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  it('caps oversized dimensions, preserves alpha, and beats a naive PNG re-encode', async () => {
    const input = await sharp(stampSvg(2400, 900)).png().toBuffer()
    const naive = await sharp(input).rotate().png().toBuffer()
    const normalized = await normalizeAssetImage({
      buffer: input,
      mimeType: 'image/png',
      originalName: 'oversized-stamp.png',
    })
    const metadata = await sharp(normalized.png).metadata()

    expect(metadata.format).toBe('png')
    expect(metadata.hasAlpha).toBe(true)
    expect(Math.max(normalized.widthPx, normalized.heightPx)).toBeLessThanOrEqual(ASSET_IMAGE_MAX_SIDE_PX)
    expect(normalized.widthPx).toBe(1600)
    expect(normalized.heightPx).toBe(600)
    expect(normalized.png.length).toBeLessThan(naive.length)
  })

  it('uses palette PNG only for low-color effectively lossless assets and preserves alpha', async () => {
    const lowColor = await lowColorRgbaFixture(640, 240)
    const lowColorFullPng = await sharp(lowColor)
      .png({ adaptiveFiltering: true, compressionLevel: 9, effort: 10, palette: false })
      .toBuffer()
    const normalizedLowColor = await normalizeAssetImage({
      buffer: lowColor,
      mimeType: 'image/png',
      originalName: 'low-color-stamp.png',
    })
    const lowMetadata = await sharp(normalizedLowColor.png).metadata()

    expect(lowMetadata.isPalette).toBe(true)
    expect(lowMetadata.hasAlpha).toBe(true)
    expect(normalizedLowColor.png.length).toBeLessThan(lowColorFullPng.length)

    const gradient = await highColorGradientFixture(320, 180)
    const normalizedGradient = await normalizeAssetImage({
      buffer: gradient,
      mimeType: 'image/png',
      originalName: 'gradient-signature.png',
    })
    const gradientMetadata = await sharp(normalizedGradient.png).metadata()

    expect(gradientMetadata.isPalette).toBe(false)
    expect(gradientMetadata.hasAlpha).toBe(true)
    expect(await rawRgba(normalizedGradient.png)).toEqual(await rawRgba(gradient))
  })

  it('returns 304 without image bytes when If-None-Match matches the asset ETag', async () => {
    const app = await testServers.listen(createApp(repository, {
      authOverride: { authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' },
    }))
    const agent = request.agent(app)
    const image = await sharp(stampSvg(320, 180)).png().toBuffer()
    const created = await agent
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '经办人签名')
      .attach('file', image, {
        contentType: 'image/png',
        filename: 'signature.png',
      })
      .expect(201)

    const first = await agent
      .get(`/api/assets/${created.body.asset.id}/image`)
      .expect('content-type', /image\/png/)
      .expect('cache-control', 'private, max-age=0, must-revalidate')
      .expect(200)
    const etag = first.headers.etag
    expect(etag).toBe(`"seal-asset-${created.body.asset.id}-${created.body.asset.imageHash}"`)
    expect(Buffer.from(first.body).length).toBeGreaterThan(0)

    const second = await agent
      .get(`/api/assets/${created.body.asset.id}/image`)
      .set('If-None-Match', etag)
      .expect('etag', etag)
      .expect(304)
    expect(Buffer.from(second.body).length).toBe(0)
  })

  it('crops a public stamp into a new version and persists its default rotation', async () => {
    repository.setSealRole('auth-user-1', {
      role: 'admin',
      actor: { authUserId: 'test-admin', displayName: 'Test Admin', username: 'test-admin' },
    })
    const app = await testServers.listen(createApp(repository, {
      authOverride: { authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' },
    }))
    const agent = request.agent(app)
    const image = await sharp(stampSvg(400, 200)).png().toBuffer()
    await agent
      .post('/api/assets')
      .field('kind', 'stamp')
      .field('name', '无效角度印章')
      .field('defaultRotation', '181')
      .attach('file', image, { contentType: 'image/png', filename: 'invalid-stamp.png' })
      .expect(400, { message: '默认旋转角度必须在 -180 到 180 度之间' })
    expect(repository.listAssets({ authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' })).toEqual([])

    const created = await agent
      .post('/api/assets')
      .field('kind', 'stamp')
      .field('name', '合同专用章')
      .field('defaultRotation', '15')
      .attach('file', image, { contentType: 'image/png', filename: 'stamp.png' })
      .expect(201)

    expect(created.body.asset).toEqual(expect.objectContaining({ defaultRotation: 15, heightPx: 200, widthPx: 400 }))
    await agent
      .post(`/api/assets/${created.body.asset.id}/image-settings/restore-crop`)
      .expect(409, { message: '当前图片没有可恢复的裁切版本' })
    const cropped = await agent
      .post(`/api/assets/${created.body.asset.id}/image-settings`)
      .send({
        crop: { xRatio: 0.25, yRatio: 0, widthRatio: 0.5, heightRatio: 1 },
        defaultRotation: -30,
      })
      .expect(200)

    expect(cropped.body.asset.id).not.toBe(created.body.asset.id)
    expect(cropped.body.asset).toEqual(expect.objectContaining({
      assetId: created.body.asset.assetId,
      canRestoreCrop: true,
      defaultRotation: -30,
      enabled: true,
      heightPx: 200,
      widthPx: 200,
    }))
    expect(repository.listAssetVersions([created.body.asset.id])[0]).toEqual(expect.objectContaining({
      defaultRotation: 15,
      enabled: false,
    }))
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'asset_image_cropped' }),
    ]))
    await agent
      .post(`/api/assets/${created.body.asset.id}/image-settings`)
      .send({ defaultRotation: 10 })
      .expect(409, { message: '该印章图片版本已不是当前版本，请刷新后重试' })

    const rotated = await agent
      .post(`/api/assets/${cropped.body.asset.id}/image-settings`)
      .send({ defaultRotation: 45 })
      .expect(200)
    expect(rotated.body.asset).toEqual(expect.objectContaining({
      defaultRotation: 45,
      heightPx: 200,
      widthPx: 200,
    }))
    expect(rotated.body.asset.id).not.toBe(cropped.body.asset.id)
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'asset_default_rotation_updated' }),
    ]))

    await agent
      .post(`/api/assets/${rotated.body.asset.id}/image-settings`)
      .send({})
      .expect(400, { message: '请提供裁剪范围或默认旋转角度' })

    await agent
      .post(`/api/assets/${rotated.body.asset.id}/image-settings`)
      .send({ crop: { xRatio: 0.8, yRatio: 0, widthRatio: 0.4, heightRatio: 1 }, defaultRotation: 0 })
      .expect(400, { message: '裁剪范围超出图片边界' })

    const restored = await agent
      .post(`/api/assets/${rotated.body.asset.id}/image-settings/restore-crop`)
      .expect(200)
    expect(restored.body.asset).toEqual(expect.objectContaining({
      canRestoreCrop: false,
      defaultRotation: 45,
      heightPx: 200,
      widthPx: 400,
    }))
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'asset_crop_restored' }),
    ]))

    const concurrent = await Promise.all([
      agent.post(`/api/assets/${restored.body.asset.id}/image-settings`).send({ defaultRotation: 10 }),
      agent.post(`/api/assets/${restored.body.asset.id}/image-settings`).send({ defaultRotation: 20 }),
    ])
    expect(concurrent.map((response) => response.status).sort()).toEqual([200, 409])
    const versions = repository.listAssets({ authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' })
      .filter((asset) => asset.assetId === created.body.asset.assetId)
    expect(versions.filter((asset) => asset.enabled)).toHaveLength(1)
  })

  it('rejects an image update that races with stamp metadata changes', async () => {
    repository.setSealRole('auth-user-1', {
      role: 'admin',
      actor: { authUserId: 'test-admin', displayName: 'Test Admin', username: 'test-admin' },
    })
    const actor = { authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' }
    const image = await sharp(stampSvg(800, 400)).png().toBuffer()
    const created = await repository.createAsset({
      buffer: image,
      kind: 'stamp',
      mimeType: 'image/png',
      name: '修改前名称',
      originalName: 'stamp.png',
    }, actor)

    const pendingCrop = repository.updateAssetImageSettings(created.id, {
      crop: { xRatio: 0.1, yRatio: 0.1, widthRatio: 0.8, heightRatio: 0.8 },
      defaultRotation: 30,
    }, actor)
    repository.updateAsset(created.id, { name: '修改后名称' }, actor)

    await expect(pendingCrop).rejects.toMatchObject({
      message: '该印章图片版本已不是当前版本，请刷新后重试',
      status: 409,
    })
    const versions = repository.listAssets(actor).filter((asset) => asset.assetId === created.assetId)
    expect(versions).toHaveLength(1)
    expect(versions[0]).toEqual(expect.objectContaining({ enabled: true, name: '修改后名称' }))
  })

  it('backfills only smaller asset files, is idempotent, and keeps dry-run read-only', { timeout: 30_000 }, async () => {
    const placeholder = await sharp(stampSvg(160, 48)).png().toBuffer()
    const oversized = await sharp(stampSvg(1800, 350)).png({ compressionLevel: 0 }).toBuffer()
    const created = await repository.createAsset({
      buffer: placeholder,
      kind: 'signature',
      mimeType: 'image/png',
      name: '待压缩签名',
      originalName: 'signature.png',
    }, { authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' })
    await writeFile(created.imagePath, oversized)
    const oversizedHash = createHash('sha256').update(oversized).digest('hex')
    const oversizedMetadata = await sharp(oversized).metadata()
    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update seal_asset_versions
       set image_hash = ?,
           image_size_bytes = ?,
           width_px = ?,
           height_px = ?
       where id = ?`,
    ).run(oversizedHash, oversized.length, oversizedMetadata.width ?? 0, oversizedMetadata.height ?? 0, created.id)
    db.close()

    const beforeDryRun = await readFile(created.imagePath)
    const dryRun = await recompressAssets({ dryRun: true, sqlitePath, storageDir })
    expect(dryRun.scanned).toBe(1)
    expect(dryRun.shrunk).toBe(1)
    expect(dryRun.bytesSaved).toBeGreaterThan(0)
    expect(await readFile(created.imagePath)).toEqual(beforeDryRun)

    const first = await recompressAssets({ sqlitePath, storageDir })
    const afterFirst = await stat(created.imagePath)
    const storedAfterFirst = await readFile(created.imagePath)
    expect(first.scanned).toBe(1)
    expect(first.shrunk).toBe(1)
    expect(first.bytesSaved).toBeGreaterThan(0)
    expect(afterFirst.size).toBeLessThan(oversized.length)

    const verifyDb = new DatabaseSync(sqlitePath)
    const row = verifyDb.prepare('select image_hash, image_size_bytes, width_px, height_px from seal_asset_versions where id = ?').get(created.id) as {
      height_px: number
      image_hash: string
      image_size_bytes: number
      width_px: number
    }
    verifyDb.close()
    expect(row.image_hash).toBe(createHash('sha256').update(storedAfterFirst).digest('hex'))
    expect(row.image_size_bytes).toBe(afterFirst.size)
    expect(Math.max(row.width_px, row.height_px)).toBeLessThanOrEqual(ASSET_IMAGE_MAX_SIDE_PX)

    const second = await recompressAssets({ sqlitePath, storageDir })
    expect(second.scanned).toBe(1)
    expect(second.shrunk).toBe(0)
    expect(second.skipped).toBe(1)
    expect(await readFile(created.imagePath)).toEqual(storedAfterFirst)
  })

  it('keeps dry-run read-only even when the legacy image size column is missing', async () => {
    const legacySqlitePath = join(runtimeDir, 'legacy-seal.sqlite')
    const legacyStorageDir = join(runtimeDir, 'legacy-files')
    const legacyAssetPath = join(legacyStorageDir, 'assets', 'legacy-version.png')
    const legacyImage = await sharp(stampSvg(1200, 260)).png({ compressionLevel: 0 }).toBuffer()
    const legacyHash = createHash('sha256').update(legacyImage).digest('hex')
    const legacyMetadata = await sharp(legacyImage).metadata()

    await mkdir(join(legacyStorageDir, 'assets'), { recursive: true })
    await writeFile(legacyAssetPath, legacyImage)
    const legacyDb = new DatabaseSync(legacySqlitePath)
    legacyDb.exec(`
      create table seal_asset_versions (
        id text primary key,
        asset_id text not null,
        kind text not null,
        name text not null,
        folder_id text not null default '',
        owner_auth_user_id text not null,
        image_path text not null,
        image_hash text not null,
        width_px integer not null,
        height_px integer not null,
        enabled integer not null default 1,
        created_at text not null
      )
    `)
    legacyDb.prepare(
      `insert into seal_asset_versions(
         id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, width_px, height_px, enabled, created_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(
      'legacy-version',
      'legacy-asset',
      'signature',
      'Legacy Signature',
      '',
      'auth-user-1',
      legacyAssetPath,
      legacyHash,
      legacyMetadata.width ?? 0,
      legacyMetadata.height ?? 0,
      '2026-01-01T00:00:00.000Z',
    )
    legacyDb.close()

    const beforeSchema = await tableColumns(legacySqlitePath, 'seal_asset_versions')
    const beforeDb = await readFile(legacySqlitePath)
    const beforeImage = await readFile(legacyAssetPath)
    const report = await recompressAssets({ dryRun: true, sqlitePath: legacySqlitePath, storageDir: legacyStorageDir })

    expect(report.scanned).toBe(1)
    expect(report.shrunk).toBe(1)
    expect(report.bytesSaved).toBeGreaterThan(0)
    expect(report.entries[0].oldSize).toBe(legacyImage.length)
    expect(report.entries[0].projectedSize).toBeLessThan(legacyImage.length)
    expect(await tableColumns(legacySqlitePath, 'seal_asset_versions')).toEqual(beforeSchema)
    expect(await tableColumns(legacySqlitePath, 'seal_asset_versions')).not.toContain('image_size_bytes')
    expect(await readFile(legacySqlitePath)).toEqual(beforeDb)
    expect(await readFile(legacyAssetPath)).toEqual(beforeImage)
  })

  it('heals stale asset image metadata from the stored file before recompressing', async () => {
    const image = await sharp(stampSvg(420, 160)).png().toBuffer()
    const created = await repository.createAsset({
      buffer: image,
      kind: 'signature',
      mimeType: 'image/png',
      name: '需修复签名',
      originalName: 'signature.png',
    }, { authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' })
    const stored = await readFile(created.imagePath)
    const storedHash = createHash('sha256').update(stored).digest('hex')
    const storedMetadata = await sharp(stored).metadata()
    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update seal_asset_versions
       set image_hash = ?,
           image_size_bytes = ?,
           width_px = ?,
           height_px = ?
       where id = ?`,
    ).run('stale-hash', 1, 1, 1, created.id)
    db.close()

    const report = await recompressAssets({ sqlitePath, storageDir })

    expect(report.scanned).toBe(1)
    const verifyDb = new DatabaseSync(sqlitePath, { readOnly: true })
    const row = verifyDb.prepare('select image_hash, image_size_bytes, width_px, height_px from seal_asset_versions where id = ?').get(created.id) as {
      height_px: number
      image_hash: string
      image_size_bytes: number
      width_px: number
    }
    verifyDb.close()
    expect(row.image_hash).toBe(storedHash)
    expect(row.image_size_bytes).toBe(stored.length)
    expect(row.width_px).toBe(storedMetadata.width)
    expect(row.height_px).toBe(storedMetadata.height)
    expect(await readFile(created.imagePath)).toEqual(stored)
  })

  it('keeps the CLI dry-run from creating missing runtime directories', async () => {
    const cliRuntimeDir = join(runtimeDir, 'cli-dry-run')
    const sqlitePathForCli = join(cliRuntimeDir, 'dbdir', 'seal.sqlite')
    const storageDirForCli = join(cliRuntimeDir, 'storage')
    const result = spawnSync('npm', ['run', 'assets:recompress', '--', '--dry-run'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'development',
        SEAL_STORAGE_DIR: storageDirForCli,
        SQLITE_PATH: sqlitePathForCli,
      },
    })

    expect(result.status).not.toBe(0)
    expect(existsSync(join(cliRuntimeDir, 'dbdir'))).toBe(false)
    expect(existsSync(storageDirForCli)).toBe(false)
  })

  it('skips symlinked asset paths that resolve outside storage', async () => {
    const symlinkSqlitePath = join(runtimeDir, 'symlink-seal.sqlite')
    const symlinkStorageDir = join(runtimeDir, 'symlink-files')
    const outsideDir = join(runtimeDir, 'outside')
    const outsidePath = join(outsideDir, 'outside.png')
    const linkedPath = join(symlinkStorageDir, 'assets', 'linked.png')
    const image = await sharp(stampSvg(900, 220)).png({ compressionLevel: 0 }).toBuffer()
    const imageHash = createHash('sha256').update(image).digest('hex')

    await mkdir(join(symlinkStorageDir, 'assets'), { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await writeFile(outsidePath, image)
    await symlink(outsidePath, linkedPath)
    const db = new DatabaseSync(symlinkSqlitePath)
    db.exec(`
      create table seal_asset_versions (
        id text primary key,
        asset_id text not null,
        kind text not null,
        name text not null,
        folder_id text not null default '',
        owner_auth_user_id text not null,
        image_path text not null,
        image_hash text not null,
        image_size_bytes integer not null default 0,
        width_px integer not null,
        height_px integer not null,
        enabled integer not null default 1,
        created_at text not null
      )
    `)
    db.prepare(
      `insert into seal_asset_versions(
         id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, image_size_bytes, width_px, height_px, enabled, created_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run('linked-version', 'linked-asset', 'signature', 'Linked', '', 'auth-user-1', linkedPath, imageHash, image.length, 900, 220, '2026-01-01T00:00:00.000Z')
    db.close()

    const report = await recompressAssets({ dryRun: true, sqlitePath: symlinkSqlitePath, storageDir: symlinkStorageDir })

    expect(report.scanned).toBe(1)
    expect(report.shrunk).toBe(0)
    expect(report.skipped).toBe(1)
    expect(report.entries[0].skippedReason).toBe('outside-storage')
  })

  it('skips corrupt stale-metadata assets without aborting the backfill', async () => {
    const image = await sharp(stampSvg(420, 160)).png().toBuffer()
    const created = await repository.createAsset({
      buffer: image,
      kind: 'signature',
      mimeType: 'image/png',
      name: '损坏签名',
      originalName: 'signature.png',
    }, { authUserId: 'auth-user-1', displayName: 'Operator', username: 'operator' })
    await writeFile(created.imagePath, Buffer.from('not a png'))
    const db = new DatabaseSync(sqlitePath)
    db.prepare(
      `update seal_asset_versions
       set image_hash = ?,
           image_size_bytes = ?,
           width_px = ?,
           height_px = ?
       where id = ?`,
    ).run('stale-hash', 9, 1, 1, created.id)
    db.close()

    const report = await recompressAssets({ sqlitePath, storageDir })

    expect(report.scanned).toBe(1)
    expect(report.shrunk).toBe(0)
    expect(report.skipped).toBe(1)
    expect(report.entries[0].skippedReason).toContain('unsupported image format')
  })
})
