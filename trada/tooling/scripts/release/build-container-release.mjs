#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareContainerRelease } from './prepare-container-release.mjs'
import { RELEASE_METADATA_FILENAME, serializeReleaseMetadata } from './resolve-release-metadata.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_ROOT = resolve(dirname(SCRIPT_PATH), '../../../..')

/** Docker receives an immutable Git archive, never the mutable checkout. */
export async function withContainerReleaseContext({ repoRoot = DEFAULT_ROOT, appKey }, build) {
  if (!['stoka', 'richer'].includes(appKey)) throw new Error('Container App must be stoka or richer')
  const root = resolve(repoRoot)
  const { metadata } = prepareContainerRelease({ repoRoot: root })
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'trada-container-release-'))
  const cleanup = () => rmSync(temporaryRoot, { recursive: true, force: true })
  const controller = new AbortController()
  const interrupt = () => { process.exitCode = 130; controller.abort() }
  const terminate = () => { process.exitCode = 143; controller.abort() }
  process.once('exit', cleanup)
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  try {
    const context = join(temporaryRoot, 'context')
    const archive = join(temporaryRoot, 'source.tar')
    mkdirSync(context)
    await runCommand('git', ['-C', root, 'archive', '--format=tar', `--output=${archive}`, metadata.source.commit], controller.signal)
    await runCommand('tar', ['-xf', archive, '-C', context], controller.signal)
    controller.signal.throwIfAborted()
    writeFileSync(join(context, RELEASE_METADATA_FILENAME), serializeReleaseMetadata(metadata))
    return await build({ context, metadata, dockerfile: join(context, 'backend/apps', appKey, 'Dockerfile'), signal: controller.signal })
  } finally {
    cleanup()
    process.removeListener('exit', cleanup)
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', terminate)
  }
}

function runCommand(command, args, signal) {
  return new Promise((done, reject) => {
    if (signal.aborted) { reject(new Error('Container build interrupted')); return }
    const child = spawn(command, args, { stdio: 'inherit' })
    const interrupt = () => child.kill('SIGTERM')
    signal.addEventListener('abort', interrupt, { once: true })
    const removeHandler = () => signal.removeEventListener('abort', interrupt)
    child.once('error', (error) => { removeHandler(); reject(error) })
    child.once('exit', (code, exitSignal) => {
      removeHandler()
      if (code === 0 && !signal.aborted) done()
      else reject(new Error(`${command} failed (${exitSignal || code})`))
    })
  })
}

async function main(argv) {
  const options = { repoRoot: DEFAULT_ROOT, appKey: '', tag: '', target: '' }
  const names = { '--repo-root': 'repoRoot', '--app': 'appKey', '--tag': 'tag', '--target': 'target' }
  for (let index = 0; index < argv.length; index += 2) {
    const name = names[argv[index]]
    if (!name || !argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error(`Unknown or incomplete argument ${argv[index]}`)
    options[name] = argv[index + 1]
  }
  await withContainerReleaseContext(options, async ({ context, metadata, dockerfile, signal }) => {
    const tag = options.tag || `trada-${options.appKey}:${metadata.source.commit.slice(0, 12)}`
    const lockSha = createHash('sha256').update(readFileSync(join(context, 'package-lock.json'))).digest('hex')
    const args = ['build', '--label', `org.opencontainers.image.revision=${metadata.source.commit}`, '--label', `io.trada.app=${options.appKey}`, '--label', `io.trada.lock.sha256=${lockSha}`, '--file', dockerfile, '--tag', tag, '--build-arg', `TRADA_RELEASE_COMMIT=${metadata.source.commit}`]
    if (options.target) args.push('--target', options.target)
    args.push(context)
    await runCommand('docker', args, signal)
    process.stdout.write(`Built ${tag} from ${metadata.source.commit}\n`)
  })
}

if (resolve(process.argv[1] ?? '') === SCRIPT_PATH) {
  main(process.argv.slice(2)).catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode ||= 1 })
}
