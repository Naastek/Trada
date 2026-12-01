import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { applyToolingState, commitToolingState, isToolingPath, proveToolingState, retainedToolingRoot, retainedToolingRoots, rollbackToolingState } from './tooling-release-state.mjs'

const sha = (character) => String(character).repeat(40)
const blob = (contents) => createHash('sha1').update(`blob ${Buffer.byteLength(contents)}\0`).update(contents).digest('hex')
const entry = (contents, mode = '100644') => `${mode}:${blob(contents)}`

function write(root, sourcePath, contents, mode = '100644') {
  const file = path.join(root, sourcePath)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, contents)
  chmodSync(file, mode === '100755' ? 0o755 : 0o644)
  return entry(contents, mode)
}

function inventory(commit, files) {
  return { schemaVersion: 1, commit, nginxHash: `sha256:${'e'.repeat(64)}`, files }
}

function release(root, commit, files) {
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, '.trada-source.json'), `${JSON.stringify(inventory(commit, files))}\n`)
  writeFileSync(path.join(root, '.trada-release.json'), `${JSON.stringify({ source: { commit, dirty: false } })}\n`)
}

function fixture() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'trada-tooling-state-')))
  const deploy = path.join(root, 'deploy')
  const runtime = path.join(deploy, 'releases', 'runtime')
  const candidate = path.join(deploy, 'releases', 'candidate')
  const runtimeTool = 'trada/tooling/scripts/ops/deploy-production.sh'
  const candidateTool = 'trada/tooling/scripts/ops/deploy-production.sh'
  const runtimeFiles = {
    [runtimeTool]: write(runtime, runtimeTool, '#!/usr/bin/env bash\necho runtime\n', '100755'),
    'frontend/apps/richer/src/App.tsx': write(runtime, 'frontend/apps/richer/src/App.tsx', 'runtime business\n'),
    'package.json': write(runtime, 'package.json', '{"runtime":true}\n'),
  }
  const candidateFiles = {
    [candidateTool]: write(candidate, candidateTool, '#!/usr/bin/env bash\necho candidate\n', '100755'),
    'frontend/apps/richer/src/App.tsx': write(candidate, 'frontend/apps/richer/src/App.tsx', 'candidate business\n'),
    'package.json': write(candidate, 'package.json', '{"candidate":true}\n'),
  }
  release(runtime, sha('a'), runtimeFiles)
  release(candidate, sha('b'), candidateFiles)
  return { root, deploy, runtime, candidate, runtimeFiles, candidateFiles, runtimeTool }
}

test('tooling state overlays only verified tool paths and retains its immutable candidate root', () => {
  const f = fixture()
  try {
    const state = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    assert.equal(state.runtimeCommit, sha('a'))
    assert.equal(state.toolCommit, sha('b'))
    assert.equal(state.files[f.runtimeTool], f.candidateFiles[f.runtimeTool])
    const applied = applyToolingState(f.runtimeFiles && inventory(sha('a'), f.runtimeFiles), path.join(f.deploy, 'tooling-source.json'), f.runtime)
    assert.equal(applied.files[f.runtimeTool], f.candidateFiles[f.runtimeTool])
    assert.equal(applied.files['frontend/apps/richer/src/App.tsx'], f.runtimeFiles['frontend/apps/richer/src/App.tsx'])
    assert.equal(retainedToolingRoot(path.join(f.deploy, 'tooling-source.json'), f.runtime), f.candidate)
    assert.deepEqual(proveToolingState(f.deploy, f.runtime, sha('b')), state)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('prebuilt Python verifier is approved by content while unrelated Python remains outside tooling', () => {
  const f = fixture()
  try {
    const helper = 'trada/tooling/scripts/ops/prebuilt-container-bundle.py'
    f.candidateFiles[helper] = write(f.candidate, helper, 'print("validated bundle")\n')
    release(f.candidate, sha('b'), f.candidateFiles)
    const state = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    assert.equal(state.files[helper], f.candidateFiles[helper])
    assert.deepEqual(proveToolingState(f.deploy, f.runtime, sha('b')), state)
    writeFileSync(path.join(f.candidate, helper), 'print("tampered")\n')
    assert.throws(() => proveToolingState(f.deploy, f.runtime, sha('b')), /content differs/)
    assert.equal(isToolingPath('trada/tooling/scripts/ops/unreviewed.py'), false)
    assert.equal(isToolingPath('backend/apps/stoka/server/tool.py'), false)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('tooling state records deletions and rejects missing, symlinked, tampered or mismatched source files', () => {
  const f = fixture()
  try {
    const removed = 'trada/tooling/scripts/ops/legacy.mjs'
    const runtimeFiles = JSON.parse(readFileSync(path.join(f.runtime, '.trada-source.json'))).files
    runtimeFiles[removed] = write(f.runtime, removed, 'legacy\n')
    release(f.runtime, sha('a'), runtimeFiles)
    const state = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    assert.equal(state.files[removed], null)
    assert.equal(existsSync(path.join(f.candidate, removed)), false)
    writeFileSync(path.join(f.candidate, f.runtimeTool), 'tampered\n')
    assert.throws(() => applyToolingState(inventory(sha('a'), runtimeFiles), path.join(f.deploy, 'tooling-source.json'), f.runtime), /content differs/)
    write(f.candidate, f.runtimeTool, '#!/usr/bin/env bash\necho candidate\n', '100755')
    symlinkSync('/tmp', path.join(f.candidate, 'trada/tooling/scripts/ops/linked.mjs'))
    const candidateSource = JSON.parse(readFileSync(path.join(f.candidate, '.trada-source.json')))
    candidateSource.files['trada/tooling/scripts/ops/linked.mjs'] = entry('linked\n')
    writeFileSync(path.join(f.candidate, '.trada-source.json'), JSON.stringify(candidateSource))
    assert.throws(() => commitToolingState(f.deploy, f.runtime, f.candidate, sha('b')), /symbolic-link/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('state validation refuses tool scope expansion, root escape, runtime-anchor drift and bad persisted state', () => {
  const f = fixture()
  try {
    assert.equal(isToolingPath('trada/tooling/scripts/ops/a.test.mjs'), true)
    assert.equal(isToolingPath('trada/tooling/scripts/release/resolve-release-metadata.mjs'), true)
    for (const sourcePath of ['package.json', 'package-lock.json', 'docs/ops/nginx-trada-dual-app.conf', 'backend/apps/stoka/drizzle/0001.sql', 'trada/tooling/scripts/ops/readme.md']) assert.equal(isToolingPath(sourcePath), false)
    const state = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    const originalState = JSON.stringify(state)
    state.files['package.json'] = f.candidateFiles['package.json']
    writeFileSync(path.join(f.deploy, 'tooling-source.json'), JSON.stringify(state))
    assert.throws(() => retainedToolingRoot(path.join(f.deploy, 'tooling-source.json'), f.runtime), /invalid file mapping/)
    writeFileSync(path.join(f.deploy, 'tooling-source.json'), originalState)
    rmSync(path.join(f.deploy, 'tooling-source.json'))
    symlinkSync(path.join(f.deploy, 'missing-state.json'), path.join(f.deploy, 'tooling-source.json'))
    assert.throws(() => applyToolingState(inventory(sha('a'), f.runtimeFiles), path.join(f.deploy, 'tooling-source.json'), f.runtime), /regular non-symlink/)
    rmSync(path.join(f.deploy, 'tooling-source.json'))
    writeFileSync(path.join(f.deploy, 'tooling-source.json'), originalState)
    commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    const shifted = path.join(f.deploy, 'releases', 'runtime-next')
    release(shifted, sha('c'), f.runtimeFiles)
    assert.equal(retainedToolingRoot(path.join(f.deploy, 'tooling-source.json'), shifted), null)
    assert.deepEqual(applyToolingState(inventory(sha('c'), f.runtimeFiles), path.join(f.deploy, 'tooling-source.json'), shifted), inventory(sha('c'), f.runtimeFiles))
    assert.throws(() => commitToolingState(f.deploy, f.runtime, path.join(f.root, 'outside'), sha('b')), /unavailable|outside/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('a failed state commit preserves the prior atomic state', () => {
  const f = fixture()
  try {
    const initial = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    const previous = readFileSync(path.join(f.deploy, 'tooling-source.json'), 'utf8')
    const candidateRelease = JSON.parse(readFileSync(path.join(f.candidate, '.trada-release.json')))
    candidateRelease.source.dirty = true
    writeFileSync(path.join(f.candidate, '.trada-release.json'), JSON.stringify(candidateRelease))
    assert.throws(() => commitToolingState(f.deploy, f.runtime, f.candidate, sha('b')), /clean full-SHA/)
    assert.equal(readFileSync(path.join(f.deploy, 'tooling-source.json'), 'utf8'), previous)
    assert.deepEqual(JSON.parse(previous), initial)
    assert.equal(lstatSync(path.join(f.deploy, 'tooling-source.json')).isSymbolicLink(), false)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('the previous verified tooling state is retained and rollback swaps it with a SHA compare-and-set', () => {
  const f = fixture()
  try {
    const first = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    const next = path.join(f.deploy, 'releases', 'candidate-next')
    const nextFiles = {
      [f.runtimeTool]: write(next, f.runtimeTool, '#!/usr/bin/env bash\necho next\n', '100755'),
      'frontend/apps/richer/src/App.tsx': write(next, 'frontend/apps/richer/src/App.tsx', 'candidate business\n'),
      'package.json': write(next, 'package.json', '{"candidate":true}\n'),
    }
    release(next, sha('c'), nextFiles)
    const second = commitToolingState(f.deploy, f.runtime, next, sha('c'))
    const previousFile = path.join(f.deploy, 'tooling-source.previous.json')
    assert.deepEqual(JSON.parse(readFileSync(previousFile)), first)
    assert.deepEqual(retainedToolingRoots(path.join(f.deploy, 'tooling-source.json'), f.runtime).sort(), [f.candidate, next].sort())
    assert.throws(() => rollbackToolingState(f.deploy, f.runtime, sha('b')), /does not match/)
    assert.deepEqual(rollbackToolingState(f.deploy, f.runtime, sha('c')), first)
    assert.deepEqual(JSON.parse(readFileSync(path.join(f.deploy, 'tooling-source.json'))), first)
    assert.deepEqual(JSON.parse(readFileSync(previousFile)), second)
    assert.equal(retainedToolingRoot(path.join(f.deploy, 'tooling-source.json'), f.runtime), f.candidate)
    assert.deepEqual(retainedToolingRoots(path.join(f.deploy, 'tooling-source.json'), f.runtime).sort(), [f.candidate, next].sort())
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})


test('coverage profile is the only additional JSON file allowed in a tooling release', () => {
  assert.equal(isToolingPath('trada/tooling/scripts/ops/release-coverage.json'), true)
  for (const file of ['trada/tooling/scripts/ops/private.json', 'scripts/ops/release-coverage.json', 'trada/foundation/shared/src/app-manifest.json']) {
    assert.equal(isToolingPath(file), false)
  }
})


test('explicit installation proves unchanged tools for a business-only recovery candidate without applying business files', () => {
  const f = fixture()
  try {
    f.candidateFiles[f.runtimeTool] = write(f.candidate, f.runtimeTool, '#!/usr/bin/env bash\necho runtime\n', '100755')
    release(f.candidate, sha('b'), f.candidateFiles)
    const state = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    assert.equal(state.runtimeCommit, sha('a'))
    assert.equal(state.toolCommit, sha('b'))
    assert.deepEqual(proveToolingState(f.deploy, f.runtime, sha('b')), state)
    const applied = applyToolingState(inventory(sha('a'), f.runtimeFiles), path.join(f.deploy, 'tooling-source.json'), f.runtime)
    assert.deepEqual(applied.files, f.runtimeFiles)
    writeFileSync(path.join(f.candidate, f.runtimeTool), 'tampered after identical install\n')
    assert.throws(() => proveToolingState(f.deploy, f.runtime, sha('b')), /content differs/)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('upgrading past a retired tooling path validates legacy tooling-source.json and records its removal', () => {
  const f = fixture()
  try {
    const retired = 'trada/tooling/scripts/ops/stoka-projection-lock.py'
    assert.equal(isToolingPath(retired), false)
    const runtimeFiles = {
      ...f.runtimeFiles,
      [retired]: write(f.runtime, retired, 'print("legacy lock")\n', '100755'),
    }
    release(f.runtime, sha('a'), runtimeFiles)
    const legacyTool = path.join(f.deploy, 'releases', 'legacy-tooling')
    const legacyToolFiles = {
      [f.runtimeTool]: write(legacyTool, f.runtimeTool, '#!/usr/bin/env bash\necho legacy\n', '100755'),
      [retired]: write(legacyTool, retired, 'print("legacy lock v2")\n', '100755'),
      'package.json': write(legacyTool, 'package.json', '{"legacy":true}\n'),
    }
    release(legacyTool, sha('d'), legacyToolFiles)
    const legacyState = {
      schemaVersion: 1,
      runtimeCommit: sha('a'),
      runtimeRelease: path.basename(f.runtime),
      toolRoot: legacyTool,
      toolCommit: sha('d'),
      files: {
        [f.runtimeTool]: legacyToolFiles[f.runtimeTool],
        [retired]: legacyToolFiles[retired],
      },
    }
    writeFileSync(path.join(f.deploy, 'tooling-source.json'), `${JSON.stringify(legacyState, null, 2)}\n`)

    const upgraded = commitToolingState(f.deploy, f.runtime, f.candidate, sha('b'))
    assert.equal(upgraded.files[retired], null)
    assert.deepEqual(proveToolingState(f.deploy, f.runtime, sha('b')), upgraded)
    assert.deepEqual(retainedToolingRoots(path.join(f.deploy, 'tooling-source.json'), f.runtime).sort(), [f.candidate, legacyTool].sort())
    const applied = applyToolingState(inventory(sha('a'), runtimeFiles), path.join(f.deploy, 'tooling-source.json'), f.runtime)
    assert.equal(Object.hasOwn(applied.files, retired), false)
    assert.deepEqual(rollbackToolingState(f.deploy, f.runtime, sha('b')), legacyState)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})
