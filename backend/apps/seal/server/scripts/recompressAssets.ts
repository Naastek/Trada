import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import sharp from 'sharp'

import { normalizeAssetImage } from '../repository.js'
import { ensureRuntimeDirectories, loadRuntimeConfig } from '../runtimeConfig.js'

interface AssetVersionRow {
  asset_id: string
  id: string
  image_hash: string
  image_path: string
  width_px: number
  height_px: number
}

export interface RecompressAssetEntry {
  assetId: string
  versionId: string
  imagePath: string
  oldSize: number
  projectedSize: number
  change: boolean
  skippedReason?: string
}

export interface RecompressAssetsOptions {
  backupDir?: string
  dryRun?: boolean
  sqlitePath: string
  storageDir: string
}

export interface RecompressAssetsReport {
  backupDir?: string
  bytesSaved: number
  dryRun: boolean
  entries: RecompressAssetEntry[]
  scanned: number
  shrunk: number
  skipped: number
}

function hasImageSizeColumn(db: DatabaseSync) {
  const rows = db.prepare('pragma table_info(seal_asset_versions)').all() as Array<{ name: string }>

  return rows.some((row) => row.name === 'image_size_bytes')
}

function ensureImageSizeColumn(db: DatabaseSync) {
  if (!hasImageSizeColumn(db)) {
    db.exec('alter table seal_asset_versions add column image_size_bytes integer not null default 0')
  }
}

function timestampForPath(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-')
}

function isResolvedPathInsideStorage(target: string, storageRoot: string) {
  const relativePath = relative(storageRoot, target)

  return relativePath !== '' && !relativePath.startsWith('..') && !isAbsolute(relativePath)
}

async function storedAssetPathStatus(imagePath: string, storageDir: string): Promise<'inside' | 'missing-file' | 'outside-storage'> {
  let assetStats
  try {
    assetStats = await lstat(imagePath)
  } catch {
    return 'missing-file'
  }

  if (assetStats.isSymbolicLink()) {
    return 'outside-storage'
  }

  try {
    const storageRoot = await realpath(storageDir)
    const target = await realpath(resolve(imagePath))
    return isResolvedPathInsideStorage(target, storageRoot) ? 'inside' : 'outside-storage'
  } catch {
    return 'missing-file'
  }
}

async function reconcileStoredAssetMetadata(db: DatabaseSync, rows: AssetVersionRow[], storageDir: string) {
  for (const row of rows) {
    if (await storedAssetPathStatus(row.image_path, storageDir) !== 'inside') {
      continue
    }

    try {
      const current = await readFile(row.image_path)
      const currentHash = createHash('sha256').update(current).digest('hex')
      if (currentHash === row.image_hash) {
        continue
      }

      const metadata = await sharp(current).metadata()
      const width = metadata.width ?? row.width_px
      const height = metadata.height ?? row.height_px
      db.prepare(
        `update seal_asset_versions
         set image_hash = ?,
             image_size_bytes = ?,
             width_px = ?,
             height_px = ?
         where id = ?`,
      ).run(currentHash, current.length, width, height, row.id)
      row.image_hash = currentHash
      row.width_px = width
      row.height_px = height
    } catch {
      continue
    }
  }
}

async function replaceAssetFileAndMetadata({
  backupPath,
  db,
  nextHash,
  nextHeight,
  nextImage,
  nextWidth,
  row,
}: {
  backupPath: string
  db: DatabaseSync
  nextHash: string
  nextHeight: number
  nextImage: Buffer
  nextWidth: number
  row: AssetVersionRow
}) {
  const tempPath = join(dirname(row.image_path), `.recompress-${row.id}-${randomUUID()}.tmp`)
  let transactionOpen = false
  let replaced = false

  await mkdir(dirname(row.image_path), { recursive: true })
  await mkdir(dirname(backupPath), { recursive: true })
  await copyFile(row.image_path, backupPath)
  await writeFile(tempPath, nextImage)

  try {
    db.exec('begin immediate')
    transactionOpen = true
    db.prepare(
      `update seal_asset_versions
       set image_hash = ?,
           image_size_bytes = ?,
           width_px = ?,
           height_px = ?
       where id = ?`,
    ).run(nextHash, nextImage.length, nextWidth, nextHeight, row.id)
    await rename(tempPath, row.image_path)
    replaced = true
    // Layer placement is stored as page-relative ratios, so downscaling asset pixels does not move existing placements.
    db.exec('commit')
    transactionOpen = false
  } catch (error) {
    if (transactionOpen) {
      db.exec('rollback')
    }
    if (replaced) {
      await copyFile(backupPath, row.image_path).catch(() => undefined)
    }
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function recompressAssets(options: RecompressAssetsOptions): Promise<RecompressAssetsReport> {
  const dryRun = options.dryRun === true
  const backupDir = options.backupDir ?? join(options.storageDir, 'backups', 'asset-recompress', timestampForPath())
  const db = dryRun ? new DatabaseSync(options.sqlitePath, { readOnly: true }) : new DatabaseSync(options.sqlitePath)
  const report: RecompressAssetsReport = {
    backupDir: dryRun ? undefined : backupDir,
    bytesSaved: 0,
    dryRun,
    entries: [],
    scanned: 0,
    shrunk: 0,
    skipped: 0,
  }

  try {
    if (!dryRun) {
      ensureImageSizeColumn(db)
    }
    const rows = db
      .prepare(
        `select asset_id, id, image_path, image_hash, width_px, height_px
         from seal_asset_versions
         order by created_at asc, id asc`,
      )
      .all() as unknown as AssetVersionRow[]

    if (!dryRun) {
      await reconcileStoredAssetMetadata(db, rows, options.storageDir)
    }

    for (const row of rows) {
      report.scanned += 1
      const entry: RecompressAssetEntry = {
        assetId: row.asset_id,
        change: false,
        imagePath: row.image_path,
        oldSize: 0,
        projectedSize: 0,
        versionId: row.id,
      }

      const pathStatus = await storedAssetPathStatus(row.image_path, options.storageDir)
      if (pathStatus !== 'inside') {
        entry.skippedReason = pathStatus
        report.skipped += 1
        report.entries.push(entry)
        continue
      }

      try {
        const current = await readFile(row.image_path)
        const currentStat = await stat(row.image_path)
        const next = await normalizeAssetImage({
          buffer: current,
          mimeType: 'image/png',
          originalName: basename(row.image_path) || `${row.id}.png`,
        })
        entry.oldSize = currentStat.size
        entry.projectedSize = next.png.length
        entry.change = next.png.length < currentStat.size

        if (!entry.change) {
          report.skipped += 1
          report.entries.push(entry)
          continue
        }

        report.bytesSaved += currentStat.size - next.png.length
        if (!dryRun) {
          await replaceAssetFileAndMetadata({
            backupPath: join(backupDir, `${row.id}-${basename(row.image_path) || 'asset.png'}`),
            db,
            nextHash: next.imageHash,
            nextHeight: next.heightPx,
            nextImage: next.png,
            nextWidth: next.widthPx,
            row,
          })
        }
        report.shrunk += 1
        report.entries.push(entry)
      } catch (error) {
        entry.skippedReason = error instanceof Error ? error.message : 'recompress-failed'
        report.skipped += 1
        report.entries.push(entry)
      }
    }

    return report
  } finally {
    db.close()
  }
}

function hasDryRunArg(argv: string[]) {
  return argv.includes('--dry-run')
}

function printReport(report: RecompressAssetsReport) {
  console.table(report.entries.map((entry) => ({
    assetId: entry.assetId,
    change: entry.change,
    oldSize: entry.oldSize,
    projectedSize: entry.projectedSize,
    skippedReason: entry.skippedReason ?? '',
    versionId: entry.versionId,
  })))
  console.log(JSON.stringify({
    bytesSaved: report.bytesSaved,
    dryRun: report.dryRun,
    scanned: report.scanned,
    shrunk: report.shrunk,
    skipped: report.skipped,
  }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadRuntimeConfig()
  const dryRun = hasDryRunArg(process.argv.slice(2))
  if (!dryRun) {
    ensureRuntimeDirectories(config)
  }
  const report = await recompressAssets({
    dryRun,
    sqlitePath: config.sqlitePath,
    storageDir: config.storageDir,
  })
  printReport(report)
}
