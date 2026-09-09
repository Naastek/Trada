#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

function copyFileIntoLayout(source, destination) {
  mkdirSync(path.dirname(destination), { recursive: true })
  copyFileSync(source, destination)
}

export function copyWorkspaceManifests(layoutRoot, sourceRoot = repoRoot) {
  copyFileIntoLayout(path.join(sourceRoot, 'package.json'), path.join(layoutRoot, 'package.json'))
  copyFileIntoLayout(path.join(sourceRoot, 'package-lock.json'), path.join(layoutRoot, 'package-lock.json'))

  const { workspaces } = JSON.parse(readFileSync(path.join(sourceRoot, 'package.json'), 'utf8'))
  for (const workspace of workspaces) {
    if (!workspace.endsWith('/*')) {
      copyFileIntoLayout(
        path.join(sourceRoot, workspace, 'package.json'),
        path.join(layoutRoot, workspace, 'package.json'),
      )
      continue
    }
    const parent = workspace.slice(0, -2)
    const sourceParent = path.join(sourceRoot, parent)
    for (const entry of readdirSync(sourceParent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const manifest = path.join(sourceParent, entry.name, 'package.json')
      if (existsSync(manifest)) {
        copyFileIntoLayout(manifest, path.join(layoutRoot, parent, entry.name, 'package.json'))
      }
    }
  }
}

function run(command, args, options) {
  const result = spawnSync(command, args, {
    ...options,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail ? `:\n${detail}` : ''}`)
  }
  return result
}

function createEmptySealDatabase(sqlitePath) {
  mkdirSync(path.dirname(sqlitePath), { recursive: true })
  const db = new DatabaseSync(sqlitePath)
  try {
    db.exec(`
      create table seal_asset_versions (
        asset_id text not null,
        id text primary key,
        image_path text not null,
        image_hash text not null,
        width_px integer not null,
        height_px integer not null,
        created_at text not null
      );
    `)
  } finally {
    db.close()
  }
}

export function verifySealProductionLayout() {
  const layoutRoot = mkdtempSync(path.join(os.tmpdir(), 'trada-seal-production-layout-'))
  const sealCompiledSource = path.join(repoRoot, 'backend/apps/seal/dist-server')
  const sharedCompiledSource = path.join(repoRoot, 'trada/foundation/shared/dist')

  try {
    if (!existsSync(path.join(sealCompiledSource, 'server/scripts/recompressAssets.js'))) {
      throw new Error('Seal compiled command is missing; run the Seal backend build first')
    }
    if (!existsSync(path.join(sharedCompiledSource, 'runtimeTopology.js'))) {
      throw new Error('Shared compiled package is missing; run the shared package build first')
    }

    copyWorkspaceManifests(layoutRoot)
    cpSync(sealCompiledSource, path.join(layoutRoot, 'backend/apps/seal/dist-server'), { recursive: true })
    cpSync(sharedCompiledSource, path.join(layoutRoot, 'trada/foundation/shared/dist'), { recursive: true })

    run('npm', ['ci', '--omit=dev', '--workspaces'], {
      cwd: layoutRoot,
      env: {
        ...process.env,
        npm_config_audit: 'false',
        npm_config_fund: 'false',
      },
    })

    const installedTsxPath = path.join(layoutRoot, 'node_modules', 'tsx')
    if (existsSync(installedTsxPath)) {
      throw new Error(`Production dependency layout unexpectedly installed tsx at ${installedTsxPath}`)
    }

    const compiledCommand = realpathSync(path.join(
      layoutRoot,
      'backend/apps/seal/dist-server/server/scripts/recompressAssets.js',
    ))
    run(
      process.execPath,
      ['--input-type=module', '--eval', `await import(${JSON.stringify(pathToFileURL(compiledCommand).href)})`],
      { cwd: layoutRoot, env: { ...process.env, NODE_ENV: 'production' } },
    )

    const sqlitePath = path.join(layoutRoot, 'verification-data', 'seal.sqlite')
    const storageDir = path.join(layoutRoot, 'verification-data', 'files')
    createEmptySealDatabase(sqlitePath)
    mkdirSync(storageDir, { recursive: true })
    const execution = run(process.execPath, [compiledCommand, '--dry-run'], {
      cwd: layoutRoot,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PLATFORM_AUTH_MODE: 'required',
        PLATFORM_AUTH_VERIFY_URL: 'http://127.0.0.1/production-layout-verification',
        SEAL_STORAGE_DIR: storageDir,
        SQLITE_PATH: sqlitePath,
        TRADA_INTERNAL_TOKEN: `${randomUUID()}-${randomUUID()}`,
      },
    })
    if (!execution.stdout.includes('"scanned": 0') || !execution.stdout.includes('"dryRun": true')) {
      throw new Error(`Seal compiled command did not produce the expected dry-run report:\n${execution.stdout}`)
    }

    return { dependencyLayout: 'npm ci --omit=dev --workspaces', executed: true, imported: true }
  } finally {
    rmSync(layoutRoot, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const result = verifySealProductionLayout()
  console.log(`Seal production layout verified: ${JSON.stringify(result)}`)
}
