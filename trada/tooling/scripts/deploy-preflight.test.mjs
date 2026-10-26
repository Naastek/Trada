import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  isPrimarilyChinese,
  buildReport,
  parseEnvFile,
  parseRemoteState,
  remoteStateScript,
  suggestDeployCommand,
  toolingOnlyState,
} from './ops/deploy-preflight.mjs'

const SHA = 'a'.repeat(40)
const production = { online: true, releaseCommit: SHA, journal: null, maintenanceGates: 0, deployLockUsers: 0 }

test('online planning reads the launcher private Nginx input while offline planning keeps the repository template', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trada-preflight-nginx-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const envFile = join(directory, 'deploy.env')
  const absentConfig = join(directory, 'private-nginx.conf')
  writeFileSync(envFile, `TRADA_DEPLOY_NGINX_CONFIG='${absentConfig}'\n`)
  const baseline = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  assert.throws(() => buildReport({ envFile, baseline }), /Nginx config/)
  assert.equal(buildReport({ envFile, baseline, offline: true }).plan.mode, 'noop')
})

test('parses quoted and exported deploy environment values', () => {
  const env = parseEnvFile([
    'TRADA_DEPLOY_REMOTE="ubuntu@example"',
    "export TRADA_DEPLOY_SSH_KEY='/tmp/key with spaces.pem'",
    'TRADA_DEPLOY_SSH_PORT=22',
  ].join('\n'))
  assert.equal(env.TRADA_DEPLOY_REMOTE, 'ubuntu@example')
  assert.equal(env.TRADA_DEPLOY_SSH_KEY, '/tmp/key with spaces.pem')
  assert.equal(env.TRADA_DEPLOY_SSH_PORT, '22')
})

test('parses the tab-separated production state', () => {
  const state = parseRemoteState([SHA, '/opt/trada/current', 'active', SHA, '0', '0'].join('\t') + '\n')
  assert.equal(state.releaseCommit, SHA)
  assert.deepEqual(state.journal, { phase: 'active', commit: SHA })
  assert.equal(state.maintenanceGates, 0)
  assert.equal(state.deployLockUsers, 0)
  assert.equal(parseRemoteState([SHA, '/opt/trada/current', '', '', '0', '0'].join('\t')).journal, null)
})

test('recognizes Chinese release notes without counting product names', () => {
  assert.equal(isPrimarilyChinese('修复 Expense 上传后的状态刷新'), true)
  assert.equal(isPrimarilyChinese('fix(expenses): refresh state after upload'), false)
  assert.equal(isPrimarilyChinese('Trada PDF'), false)
})

test('classifies documentation, tests and tooling as non-runtime changes', () => {
  assert.deepEqual(toolingOnlyState(['docs/ops/readme.md', 'trada/docs/development.md'], SHA, SHA),
    { tooling: false, docsOnly: true, toolsOnly: false })
  assert.deepEqual(toolingOnlyState(['docs/ops/readme.md', 'trada/tooling/scripts/ops/deploy-preflight.mjs'], SHA, SHA),
    { tooling: true, docsOnly: false, toolsOnly: true })
  assert.deepEqual(toolingOnlyState(['frontend/apps/stoka/src/App.tsx'], SHA, SHA),
    { tooling: false, docsOnly: false, toolsOnly: false })
})

test('suggests a scoped app release for one-app changes', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: ['business-backend-source'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, true)
  assert.match(result.command, /--app expenses$/)
})

test('uses the current HEAD rather than the production baseline for confirmation', () => {
  const head = 'b'.repeat(40)
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: ['business-backend-source'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    head,
    toolingState: null,
  })
  assert.match(result.command, new RegExp('--confirm-production-head ' + head + ' --app expenses$'))
})

test('suggests a frontend release without a mode flag', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'frontend', apps: ['stoka'], reasons: ['business-frontend-source'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, true)
  assert.equal(result.command, 'npm run deploy:production -- --confirm-production-head ' + SHA)
})

test('blocked scope is not bypassed by an active read-model journal', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'blocked', apps: [], reasons: ['shared-runtime-changed'] },
    production: { ...production, journal: { phase: 'active', commit: SHA } },
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, false)
  assert.equal(result.command, undefined)
  assert.match(result.hint,/blocked/)
})

test('configuration review cannot be bypassed with full release', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'blocked', apps: [], reasons: ['configuration-or-root-dependency-changed'] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, false)
  assert.equal(result.command, undefined)
})

test('blocked scope requires review before failed read-model recovery', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'blocked', apps: [], reasons: ['shared-runtime-changed'] },
    production: { ...production, journal: { phase: 'recovery-required', commit: SHA } },
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, false)
  assert.equal(result.command, undefined)
})

test('blocks release when a commit lacks Release-Note-Zh', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: [] },
    production,
    noteError: 'Release metadata: commit ' + SHA + ' requires a Chinese update note',
    dirty: false,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, false)
  assert.match(result.blockers.join('\n'), /Release-Note-Zh/)
})

test('blocks release from a dirty worktree', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: [] },
    production,
    noteError: null,
    dirty: true,
    baseline: SHA,
    toolingState: null,
  })
  assert.equal(result.ready, false)
  assert.match(result.blockers.join('\n'), /工作区不干净/)
})

test('does not require production deployment for documentation-only changes', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'noop', apps: [], reasons: [] },
    production,
    noteError: null,
    dirty: false,
    baseline: SHA,
    toolingState: { tooling: false, docsOnly: true, toolsOnly: false },
  })
  assert.equal(result.ready, true)
  assert.equal(result.command, null)
})


test('effective source state is explicit and invalid or absent overlay evidence never becomes a full baseline',()=>{
  const inventory={schemaVersion:1,commit:'b'.repeat(40),nginxHash:'sha256:'+ 'f'.repeat(64),files:{'frontend/apps/calculator/src/App.tsx':'100644:'+SHA}}
  const prefix=[SHA,'/opt/trada/current','','','0','0']
  assert.deepEqual(parseRemoteState([...prefix,JSON.stringify(inventory)].join('\t')).sourceInventory,inventory)
  assert.equal(parseRemoteState([...prefix,'unavailable'].join('\t')).sourceInventory,null)
  const result=suggestDeployCommand({plan:{mode:'blocked',apps:[],reasons:['production-effective-source-unavailable']},production,noteError:null,dirty:false,head:SHA})
  assert.equal(result.ready,false)
  assert.match(result.hint,/tools-only/)
})

test('read-only remote plan script quotes configured paths and uses the same retained-tool overlay reader',()=>{
  const env={TRADA_DEPLOY_REMOTE_ROOT:"/opt/a'b$(bad)",TRADA_CALCULATOR_WEB_ROOT:"/var/www/c a'l$(bad)"}
  const script=remoteStateScript(env,{includeSource:true})
  assert.match(script,/source-inventory/)
  assert.match(script,/tooling-release-state.mjs.* retained /)
  assert.match(script,/frontend-source.json/)
  assert.doesNotMatch(remoteStateScript(env),/source-inventory/)
  assert.match(script,/a'"'"'b\$\(bad\)/)
  assert.doesNotMatch(script,/\b(?:rm|mv|cp|systemctl|install)\b/)
})


test('local tooling descriptions never override the controller configuration gate',()=>{
  for(const paths of [['package.json'],['package.json','trada/tooling/scripts/ops/deploy-preflight.mjs']]){
    const result=suggestDeployCommand({plan:{mode:'blocked',apps:[],reasons:['configuration-or-root-dependency-changed']},production,noteError:null,dirty:false,head:SHA,toolingState:{tooling:paths.length>1,docsOnly:paths.length===1,toolsOnly:paths.length>1}})
    assert.equal(result.ready,false)
    assert.equal(result.command,undefined)
  }
})
