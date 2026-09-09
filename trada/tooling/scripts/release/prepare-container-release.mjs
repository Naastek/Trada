#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

import {
  RELEASE_METADATA_FILENAME,
  resolveReleaseMetadata,
  serializeReleaseMetadata,
} from './resolve-release-metadata.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_REPO_ROOT = resolve(dirname(SCRIPT_PATH), '../../../..')

function writeAtomically(path, contents) {
  mkdirSync(dirname(path), { recursive: true })
  const temporaryPath = `${path}.tmp-${process.pid}`
  writeFileSync(temporaryPath, contents, 'utf8')
  renameSync(temporaryPath, path)
}

function hasMeaningfulWorkingTreeChanges(repoRoot) {
  const result = spawnSync('git', [
    '-C', repoRoot, 'status', '--porcelain=v1', '-z', '--untracked-files=all',
    '--', '.', `:(exclude)${RELEASE_METADATA_FILENAME}`,
  ], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? String(result.stderr || '').trim()
    throw new Error(`Cannot verify clean working tree${detail ? `: ${detail}` : ''}`)
  }
  return result.stdout.length > 0
}

function invalidateGeneratedMetadata(repoRoot) {
  const metadataPath = join(repoRoot, RELEASE_METADATA_FILENAME)
  if (!existsSync(metadataPath)) return false
  let matchesGeneratedMetadata = false
  try {
    const candidate = JSON.parse(readFileSync(metadataPath, 'utf8'))
    const commit = candidate?.source?.commit
    if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) return false
    const expected = resolveReleaseMetadata({
      repoRoot,
      revision: commit,
      includeWorkingTree: false,
      expectedRevision: commit,
    })
    matchesGeneratedMetadata = JSON.stringify(candidate) === JSON.stringify(expected)
  } catch {
    return false
  }
  if (!matchesGeneratedMetadata) return false
  unlinkSync(metadataPath)
  return true
}

function refuseDirtyWorkingTree(repoRoot) {
  const invalidated = invalidateGeneratedMetadata(repoRoot)
  const detail = invalidated ? `; removed stale ${RELEASE_METADATA_FILENAME}` : ''
  throw new Error(`Container release metadata requires a clean working tree; commit or remove uncommitted source changes first${detail}`)
}

/** Prepare the exact clean-HEAD metadata required by local Docker builds. */
export function prepareContainerRelease({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const root = resolve(repoRoot)
  if (hasMeaningfulWorkingTreeChanges(root)) refuseDirtyWorkingTree(root)
  const inspected = resolveReleaseMetadata({ repoRoot: root, revision: 'HEAD', includeWorkingTree: true })
  if (inspected.source.dirty) refuseDirtyWorkingTree(root)

  const metadata = resolveReleaseMetadata({
    repoRoot: root,
    revision: inspected.source.commit,
    includeWorkingTree: false,
    expectedRevision: inspected.source.commit,
  })
  const verified = resolveReleaseMetadata({ repoRoot: root, revision: 'HEAD', includeWorkingTree: true })
  if (verified.source.dirty || verified.source.commit !== inspected.source.commit) {
    invalidateGeneratedMetadata(root)
    throw new Error('Working tree or HEAD changed while preparing container release metadata; retry from a clean checkout')
  }
  const outputPath = join(root, RELEASE_METADATA_FILENAME)
  writeAtomically(outputPath, serializeReleaseMetadata(metadata))
  return { metadata, outputPath }
}

function parseArguments(argv) {
  let repoRoot = DEFAULT_REPO_ROOT
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--repo-root' && argv[index + 1]) {
      repoRoot = argv[index + 1]
      index += 1
      continue
    }
    throw new Error(`Unknown or incomplete argument ${argv[index]}`)
  }
  return { repoRoot }
}

if (resolve(process.argv[1] ?? '') === SCRIPT_PATH) {
  try {
    const { metadata, outputPath } = prepareContainerRelease(parseArguments(process.argv.slice(2)))
    process.stdout.write(`Prepared ${outputPath} for ${metadata.source.commit} (Trada v${metadata.trada.version})\n`)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
