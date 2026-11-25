import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildReport,
  parseEnvFile,
  parseRemoteState,
  remoteStateScript,
  suggestDeployCommand,
} from './ops/deploy-preflight.mjs'

const SHA = 'a'.repeat(40)
const production = { online: true, releaseCommit: SHA, journal: null, maintenanceGates: 0, deployLockUsers: 0 }

test('actual Nginx and symlink blockers do not suggest an executable release', () => {
  const reasons = ['nginx-config-changed', 'changed-symbolic-link']
  const result = suggestDeployCommand({ plan: { mode: 'blocked', apps: ['richer'], reasons }, production, dirty: false, metadataError: null, baseline: SHA })
  assert.equal(result.ready, false)
  assert.equal(result.command, undefined)
  assert.deepEqual(result.blockers, reasons)
})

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


test('suggests a scoped app release for one-app changes', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: ['business-backend-source'] },
    production,
    metadataError: null,
    dirty: false,
    baseline: SHA,
  })
  assert.equal(result.ready, true)
  assert.match(result.command, /--app expenses$/)
})

test('uses the current HEAD rather than the production baseline for confirmation', () => {
  const head = 'b'.repeat(40)
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: ['business-backend-source'] },
    production,
    metadataError: null,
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
    metadataError: null,
    dirty: false,
    baseline: SHA,
  })
  assert.equal(result.ready, true)
  assert.equal(result.command, 'npm run deploy:production -- --confirm-production-head ' + SHA)
})

test('shared and dependency full plans need no receipt or confirmation flag', () => {
  const result=suggestDeployCommand({plan:{mode:'full',apps:[],reasons:['shared-runtime-changed']},production,metadataError:null,dirty:false,baseline:SHA})
  assert.equal(result.ready,true)
  assert.ok(result.command.endsWith(' --full'))
  assert.doesNotMatch(result.command,/reviewed|confirm-risky/)
})

test('migration plan uses one confirmation and retains the existing runtime mode', () => {
  const result=suggestDeployCommand({plan:{mode:'full',apps:['stoka'],reasons:[],requiresConfirmation:true},production:{...production,journal:{phase:'active',commit:SHA}},metadataError:null,dirty:false,baseline:SHA})
  assert.equal(result.ready,true)
  assert.ok(result.command.endsWith(' --folio-read-model --confirm-risky-change'))
})

test('core-pg production with historical active journal suggests normal --full instead of retired --folio-read-model', () => {
  const parsed = parseRemoteState([SHA, '/opt/trada/current', 'active:core-pg', SHA, '0', '0'].join('\t') + '\n')
  assert.deepEqual(parsed.journal, { phase: 'active', commit: SHA, corePg: true })
  const result = suggestDeployCommand({
    plan: { mode: 'full', apps: [], reasons: ['shared-runtime-changed'] },
    production: { ...production, journal: parsed.journal },
    metadataError: null,
    dirty: false,
    baseline: SHA,
  })
  assert.equal(result.ready, true)
  assert.ok(result.command.endsWith(' --full'))
  assert.doesNotMatch(result.command, /--folio-read-model/)
})

test('failed runtime journal requires recovery even for a normal full plan', () => {
  const result=suggestDeployCommand({plan:{mode:'full',apps:[],reasons:[]},production:{...production,journal:{phase:'recovery-required',commit:SHA}},metadataError:null,dirty:false,baseline:SHA})
  assert.equal(result.ready,false)
  assert.deepEqual(result.blockers,['folio-journal-recovery-required'])
})


test('blocks release from a dirty worktree', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'app', apps: ['expenses'], reasons: [] },
    production,
    metadataError: null,
    dirty: true,
    baseline: SHA,
  })
  assert.equal(result.ready, false)
  assert.match(result.blockers.join('\n'), /工作区不干净/)
})

test('does not require production deployment for documentation-only changes', () => {
  const result = suggestDeployCommand({
    plan: { mode: 'noop', apps: [], reasons: [] },
    production,
    metadataError: null,
    dirty: false,
    baseline: SHA,
  })
  assert.equal(result.ready, true)
  assert.equal(result.command, null)
})


test('effective source state is explicit and invalid or absent overlay evidence never becomes a full baseline',()=>{
  const inventory={schemaVersion:1,commit:'b'.repeat(40),nginxHash:'sha256:'+ 'f'.repeat(64),files:{'frontend/apps/calculator/src/App.tsx':'100644:'+SHA}}
  const prefix=[SHA,'/opt/trada/current','','','0','0']
  assert.deepEqual(parseRemoteState([...prefix,JSON.stringify(inventory)].join('\t')).sourceInventory,inventory)
  assert.equal(parseRemoteState([...prefix,'unavailable'].join('\t')).sourceInventory,null)
  const result=suggestDeployCommand({plan:{mode:'blocked',apps:[],reasons:['production-effective-source-unavailable']},production,metadataError:null,dirty:false,head:SHA})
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
