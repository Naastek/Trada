import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createApp } from '../server/createApp.js'
import { createRepository } from '../server/repository.js'

const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url))
if (process.env.NODE_ENV !== 'development' || resolve(process.cwd()) !== resolve(repositoryRoot)) {
  throw new Error('Label QA fixture requires NODE_ENV=development and the repository root as cwd')
}

const fixtureDirectory = resolve(repositoryRoot, '.codex-local/label-qa/label')
const markerPath = resolve(fixtureDirectory, '.label-qa-marker')
const marker = 'label-qa-only-v1\n'
if (existsSync(fixtureDirectory)) {
  if (!lstatSync(fixtureDirectory).isDirectory() || lstatSync(fixtureDirectory).isSymbolicLink()) throw new Error('Label QA path is not a private directory')
  if (!existsSync(markerPath) && readdirSync(fixtureDirectory).length > 0) throw new Error('Label QA directory has unknown data')
  if (existsSync(markerPath) && (!lstatSync(markerPath).isFile() || lstatSync(markerPath).isSymbolicLink())) throw new Error('Label QA marker is not a private file')
  if (existsSync(markerPath) && readFileSync(markerPath, 'utf8') !== marker) throw new Error('Label QA marker does not match')
} else mkdirSync(fixtureDirectory, { recursive: true })
if (!existsSync(markerPath)) writeFileSync(markerPath, marker, { flag: 'wx' })

const sqlitePath = resolve(fixtureDirectory, 'label.sqlite')
if (existsSync(sqlitePath) && (!lstatSync(sqlitePath).isFile() || lstatSync(sqlitePath).isSymbolicLink())) throw new Error('Label QA database is not a private file')
const repository = createRepository(sqlitePath)
const server = createApp(repository, {
  authOverride: { authUserId: 'qa:label', username: 'qa-label', displayName: 'Label 本地验收', isPlatformAdmin: false },
  folio: { baseUrl: 'http://127.0.0.1:18897', token: 'label-qa-local-token' },
}).listen(18899, '127.0.0.1', () => console.log('Label QA fixture listening on http://127.0.0.1:18899'))

function shutdown() { server.close(() => { repository.close(); process.exit(0) }) }
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
