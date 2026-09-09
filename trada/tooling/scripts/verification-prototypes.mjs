#!/usr/bin/env node

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { prototypes } from './verification-groups.mjs'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

export function verifyPrototype(name, { root = repoRoot, run = spawnSync } = {}) {
  const project = prototypes[name]
  if (!project) throw new Error(`Unknown prototype: ${name}`)
  const output = mkdtempSync(path.join(tmpdir(), 'trada-prototype-verification-'))
  try {
    // Override the preview's output directory. Verification must not overwrite
    // another task's preview build or leave generated files in the source tree.
    const result = run(process.execPath, [
      path.join(root, 'node_modules/vite/bin/vite.js'), 'build',
      '--config', path.join(root, project.config),
      '--outDir', output, '--emptyOutDir',
    ], { cwd: root, stdio: 'inherit' })
    if (result.error) throw result.error
    return result.status ?? 1
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = verifyPrototype(process.argv[2])
}
