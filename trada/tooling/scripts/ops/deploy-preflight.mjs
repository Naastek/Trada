#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { isMigrationOrSeedPath, planAppRelease } from './app-release-plan.mjs'
import { createInventory, validateInventory } from './frontend-release-plan.mjs'
import { loadGitReleaseDependencyContext } from './release-dependency-context.mjs'
import { resolveReleaseMetadata } from '../release/resolve-release-metadata.mjs'
import { createReviewedReceipt, createPrimaryReviewedReceipt, readReviewedReceipt, validateReviewedReceipt } from './reviewed-full-receipt.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const SERVER_INFO_DIR = process.env.TRADA_SERVER_INFO_DIR || '/Users/junyu/DevProjects/SC Server Info/tencent cloud 1'
const DEFAULT_ENV_FILE = join(SERVER_INFO_DIR, 'trada/trada-deploy.env')
const MANIFEST_PATH = 'trada/foundation/shared/src/app-manifest.json'
const NGINX_PATH = 'docs/ops/nginx-trada-dual-app.conf'


function git(args, options = {}) {
  return spawnSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options })
}

function gitText(args) {
  const result = git(args)
  if (result.error) throw new Error('git ' + args.join(' ') + ' failed: ' + result.error.message)
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ' failed: ' + String(result.stderr || result.stdout).trim())
  return String(result.stdout).trim()
}

export function parseEnvFile(contents) {
  const env = {}
  for (const line of contents.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    env[match[1]] = value
  }
  return env
}

export function parseRemoteState(stdout) {
  const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).at(-1)
  if (!line) throw new Error('production state returned no data')
  const [releaseCommit, releasePath, journalPhase, journalCommit, maintenanceGates, deployLockUsers, effectiveSource] = line.split('\t')
  if (!/^[a-f0-9]{40}$/.test(releaseCommit || '')) throw new Error('production state returned an invalid release commit')
  let sourceInventory = null
  let sourceError = null
  if (effectiveSource) {
    try { sourceInventory = validateInventory(JSON.parse(effectiveSource)) }
    catch { sourceError = 'production-effective-source-unavailable-or-invalid' }
  }
  return {
    ...(effectiveSource ? { sourceInventory, sourceError } : {}),
    releaseCommit,
    releasePath,
    journal: journalPhase ? { phase: journalPhase, commit: journalCommit || null } : null,
    maintenanceGates: Number(maintenanceGates || 0),
    deployLockUsers: Number(deployLockUsers || 0),
  }
}

const shellQuote = value => "'" + String(value).replaceAll("'", "'\"'\"'") + "'"

export function remoteStateScript(env, { includeSource = false } = {}) {
  const deployRoot = join(env.TRADA_DEPLOY_REMOTE_ROOT || '/opt/trada','.trada-deploy')
  const roots = ['passauth','formdesk','stoka','seal','expenses','richer','calculator','folio','buttercheck','label'].flatMap(key => [key,key === 'stoka' ? join(env.TRADA_STOKA_STATIC_PARENT || '/var/www/stoka','live') : env['TRADA_'+key.toUpperCase()+'_WEB_ROOT'] || '/var/www/'+key])
  return [
    'set -euo pipefail',
    'deploy_root='+shellQuote(deployRoot),
    'release_path="$(readlink -f \"$deploy_root/current\")"',
    'release_commit="$(sudo node -e \'console.log(require(process.argv[1]).source.commit)\' "$release_path/.trada-release.json")"',
    'journal_phase=""',
    'journal_commit=""',
    'if sudo test -f /var/lib/trada-folio-cutover/pending.json; then',
    '  journal="$(sudo node -e \'const j=require(process.argv[1]);console.log(j.phase+" "+j.commit)\' /var/lib/trada-folio-cutover/pending.json)"',
    '  journal_phase="$(printf %s "$journal" | cut -d" " -f1)"',
    '  journal_commit="$(printf %s "$journal" | cut -d" " -f2)"',
    'fi',
    'maintenance="$(sudo grep -rl TRADA_MAINTENANCE_GATE /etc/nginx/sites-enabled 2>/dev/null | wc -l | tr -d " " || true)"',
    'lock_users="$(sudo fuser /opt/trada/.trada-deploy/deploy.lock 2>/dev/null | wc -w | tr -d " " || true)"',
    ...(includeSource ? [
      'source_json="unavailable"',
      'tool_root="$release_path"',
      'if retained="$(node "$release_path/trada/tooling/scripts/ops/tooling-release-state.mjs" retained "$deploy_root/tooling-source.json" "$release_path" 2>/dev/null)"; then',
      '  [[ -z "$retained" ]] || tool_root="$retained"',
      '  if inventory="$(node "$tool_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" source-inventory "$release_path" "$deploy_root/frontend-source.json" '+roots.map(shellQuote).join(' ')+' 2>/dev/null)"; then source_json="$inventory"; fi',
      'fi',
      'printf "%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$release_commit" "$release_path" "$journal_phase" "$journal_commit" "$maintenance" "$lock_users" "$source_json"',
    ] : ['printf "%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$release_commit" "$release_path" "$journal_phase" "$journal_commit" "$maintenance" "$lock_users"']),
  ].join('\n')
}

export function sshRemoteState(env, options = {}) {
  const key = env.TRADA_DEPLOY_SSH_KEY
  const remote = env.TRADA_DEPLOY_REMOTE
  if (!key || !remote) throw new Error('deploy env file is missing TRADA_DEPLOY_REMOTE or TRADA_DEPLOY_SSH_KEY')
  const script = remoteStateScript(env,options)
  const result = spawnSync('ssh', [
    '-i', key,
    '-p', String(env.TRADA_DEPLOY_SSH_PORT || '22'),
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=10',
    '-o', 'LogLevel=ERROR',
    remote,
    'sudo bash -s',
  ], { input: script, encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 })
  if (result.error) throw new Error('production state failed: ' + result.error.message)
  if (result.status !== 0) throw new Error('production state failed (' + result.status + '): ' + String(result.stderr || result.stdout).trim())
  return parseRemoteState(result.stdout)
}

export function readProductionState({ offline = false, includeSource = false, envFile = process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE } = {}) {
  if (offline) return { online: false, reason: 'offline' }
  if (!existsSync(envFile)) return { online: false, reason: 'env-file-missing' }
  try {
    const env = parseEnvFile(readFileSync(envFile, 'utf8'))
    return { online: true, ...sshRemoteState(env,{includeSource}) }
  } catch (error) {
    return { online: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

export function isPrimarilyChinese(subject) {
  const prose = String(subject).replace(/\b(?:Trada|PassAuth|FormDesk|Stoka|Seal|Expenses|Richer|Calculator|Folio|Buttercheck|Label|PDF|API|URL|ID|Git|JSON|CSV|XLSX|HTTP|HTTPS|SQL|UI|CI|CD)\b/gi, '')
  const han = (prose.match(/\p{Script=Han}/gu) || []).length
  const latin = (prose.match(/[A-Za-z]/g) || []).length
  return han >= 2 && han >= latin
}

function packageJsonWithoutScripts(commit) {
  const value = JSON.parse(gitText(['show', commit + ':package.json']))
  delete value.scripts
  return JSON.stringify(value)
}

export function toolingOnlyState(paths, baseline, candidate) {
  const tooling = paths.some((path) => path.startsWith('trada/tooling/') || path.startsWith('scripts/'))
  let packageScriptsOnly = false
  if (paths.includes('package.json')) {
    try {
      packageScriptsOnly = packageJsonWithoutScripts(baseline) === packageJsonWithoutScripts(candidate)
    } catch {
      packageScriptsOnly = false
    }
  }
  const allowed = paths.every((path) => path.startsWith('trada/tooling/') || path.startsWith('scripts/')
    || path.startsWith('.githooks/') || path === '.gitmessage'
    || path.startsWith('docs/') || path.startsWith('trada/docs/') || /\.(?:md|mdx)$/i.test(path)
    || /(?:\.(?:test|spec)\.[cm]?[jt]sx?|(?:^|\/)(?:test|tests|__tests__)\/)/.test(path)
    || (path === 'package.json' && packageScriptsOnly))
  return { tooling, docsOnly: paths.length > 0 && allowed && !tooling, toolsOnly: allowed && tooling }
}

function describeJournal(journal) {
  if (!journal) return 'none'
  return journal.phase + (journal.commit ? ' @ ' + journal.commit.slice(0, 8) : '')
}


const SIGNIFICANT_SOURCE = line => {
  const trimmed = line.trim()
  return trimmed && !/^(?:import|export)\b/.test(trimmed) && !/^from\s/.test(trimmed)
}

// A migration or seed file counts as relocated when every significant line
// already exists in another baseline file of the same App. New SQL or seed rows
// cannot satisfy that, so a real schema or data change still needs review.
function relocatedMigrationPaths(baselineCommit, head, changedPaths, manifest) {
  const relocated = []
  for (const sourcePath of changedPaths) {
    const app = manifest.apps.find(candidate => sourcePath.startsWith(candidate.backend.workspace + '/'))
    if (!app || !isMigrationOrSeedPath(sourcePath, app)) continue
    const candidate = gitText(['show', `${head}:${sourcePath}`])
    const significant = candidate.split(/\r?\n/).filter(SIGNIFICANT_SOURCE).map(line => line.trim())
    if (!significant.length) continue
    const known = new Set()
    for (const file of gitText(['ls-tree', '-r', '--name-only', baselineCommit, '--', app.backend.workspace]).split('\n').filter(Boolean)) {
      if (file === sourcePath || !/\.(?:ts|mjs|js|sql)$/.test(file)) continue
      for (const line of gitText(['show', `${baselineCommit}:${file}`]).split(/\r?\n/)) if (SIGNIFICANT_SOURCE(line)) known.add(line.trim())
    }
    if (significant.every(line => known.has(line))) relocated.push(sourcePath)
  }
  return relocated
}

export function suggestDeployCommand({ plan, production, noteError, dirty, baseline, head = baseline, toolingState, reviewedFull, reviewedPrimaryFull = false }) {
  if (dirty) return { ready: false, blockers: ['工作区不干净：先提交或切换到干净 worktree'], maintenance: false }
  if (noteError) return { ready: false, blockers: [noteError + '（提交正文补 Release-Note-Zh: 中文更新说明）'], hint: '在提交正文补 Release-Note-Zh: 中文更新说明', maintenance: false }
  if (reviewedPrimaryFull && !production.journal) return { ready: false, blockers: ['folio-primary-active-journal-required'], maintenance: false }
  if (plan && plan.mode !== 'blocked' && toolingState && toolingState.docsOnly) {
    return { ready: true, command: null, message: '仅文档/本地工具变更，无需生产发布；提交并推送 GitHub 即可。', maintenance: false }
  }
  if (plan && plan.mode !== 'blocked' && toolingState && toolingState.toolsOnly) {
    return { ready: true, command: 'npm run deploy:production -- --confirm-production-head ' + head + ' --tools-only', message: '仅本地工具/发布工具变更；如需更新服务器发布工具，使用 --tools-only。', maintenance: false }
  }
  if (!plan) return { ready: false, blockers: ['无法计算发布范围（缺少生产基线）'], maintenance: false }
  if (reviewedFull && plan.mode === 'blocked' && plan.reasons.length === 1 && plan.reasons[0] === 'deployment-tools-update-required') {
    return { ready: true, command: 'npm run deploy:production -- --confirm-production-head ' + head + ' --tools-only', message: '先安装并核验同一提交的发布工具，再重新审查生产源码并生成新的审查记录。', maintenance: false }
  }
  if (reviewedFull && plan.mode === 'full') {
    return { ready: true, command: 'npm run deploy:production -- --confirm-production-head ' + head + (reviewedPrimaryFull ? ' --folio-primary' : production.journal ? ' --folio-read-model' : ' --full') + ' --reviewed-full ' + reviewedFull, message: '完整发布前将在服务器部署锁内重新核对审查记录和生产状态。', maintenance: true }
  }
  if (plan.mode === 'noop') return { ready: true, command: null, message: '无运行代码变化，无需生产发布。', maintenance: false }
  if (plan.mode === 'tooling') return { ready: true, command: 'npm run deploy:production -- --confirm-production-head ' + head + ' --tools-only', message: '仅发布工具变更。', maintenance: false }
  if (plan.mode === 'frontend' && production.journal && production.journal.phase !== 'active') return { ready: false, blockers: ['folio-journal-recovery-required'], hint: '先恢复 Folio 保护记录，再发布前端；不得删除 journal。', maintenance: false }
  if (plan.mode === 'frontend') return { ready: true, command: 'npm run deploy:production -- --confirm-production-head ' + head, message: '前端范围发布；发布前仍需 verify:affected。', maintenance: false }
  if (plan.mode === 'app') {
    if (plan.apps.length === 1) return { ready: true, command: 'npm run deploy:production -- --confirm-production-head ' + head + ' --app ' + plan.apps[0], maintenance: false }
    return { ready: true, command: 'npm run deploy:production -- --confirm-production-head ' + head, message: '多 App 批次自动计划；确认候选范围后执行。', maintenance: false }
  }
  if (plan.reasons.includes('deployment-tools-update-required')) {
    return { ready: false, blockers: plan.reasons, hint: '同一 SHA 先 --tools-only，再发布业务范围。', maintenance: false }
  }
  if (plan.reasons.some(reason=>reason.startsWith('production-effective-source'))) return { ready: false, blockers: plan.reasons, hint: '核对生产源码状态；旧工具不支持时，先安装同一 SHA 的 --tools-only，再重新运行 deploy:plan。', maintenance: false }
  return {ready:false,blockers:plan.reasons,hint:'先处理列出的归属、配置或迁移审查项；blocked 不能用完整发布参数绕过。',maintenance:false}
}

export function buildReport({ offline = false, envFile = process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE, baseline, command = 'plan', reviewedFull } = {}) {
  const head = gitText(['rev-parse', 'HEAD'])
  const branch = gitText(['rev-parse', '--abbrev-ref', 'HEAD'])
  const dirty = gitText(['status', '--porcelain']).split(/\r?\n/).filter(Boolean)
  const production = readProductionState({ offline, envFile, includeSource: command === 'plan' && !baseline })
  const baselineCommit = baseline || (production.online ? production.releaseCommit : null)
  let plan = null
  let noteError = null
  let toolingState = null
  let reviewedPrimaryFull = false
  let changed = []
  if (reviewedFull && (command !== 'plan' || offline || baseline || !production.online || !production.sourceInventory || production.maintenanceGates !== 0 || production.deployLockUsers !== 0 || (production.journal && (production.journal.phase !== 'active' || production.journal.commit !== production.releaseCommit)))) {
    throw new Error('Reviewed full release requires online, idle production with a valid active journal and effective source inventory')
  }
  if (reviewedFull && (!/^\/[A-Za-z0-9_./-]+$/.test(reviewedFull) || resolve(reviewedFull) !== reviewedFull)) throw new Error('Reviewed receipt must use an absolute normalized path')
  if (baselineCommit && command === 'plan') {
    if (!/^[a-f0-9]{40}$/.test(baselineCommit)) throw new Error('baseline must be a full 40-character SHA')
    gitText(['cat-file', '-e', baselineCommit + '^{commit}'])
    const deployEnv = !offline && existsSync(envFile) ? parseEnvFile(readFileSync(envFile, 'utf8')) : {}
    const nginxConfig = offline ? join(REPO_ROOT, NGINX_PATH)
      : deployEnv.TRADA_DEPLOY_NGINX_CONFIG || process.env.TRADA_DEPLOY_NGINX_CONFIG
        || join(SERVER_INFO_DIR, 'trada/nginx-trada-dual-app.conf')
    const manifest = JSON.parse(gitText(['show',head+':'+MANIFEST_PATH]))
    const candidateInventory = createInventory(REPO_ROOT, head, nginxConfig)
    const baselineInventory = baseline ? createInventory(REPO_ROOT, baselineCommit, nginxConfig) : production.sourceInventory
    if (baselineInventory) {
      const dependencyContext = loadGitReleaseDependencyContext(REPO_ROOT,baselineInventory,candidateInventory,manifest)
      const receipt = reviewedFull ? readReviewedReceipt(reviewedFull) : null
      const reviewedNonruntimePaths = receipt ? validateReviewedReceipt(receipt,production.releaseCommit,baselineInventory,candidateInventory) : []
      reviewedPrimaryFull = receipt?.purpose === 'folio-primary'
      changed = [...new Set([...Object.keys(baselineInventory.files),...Object.keys(candidateInventory.files)])].filter(file=>baselineInventory.files[file]!==candidateInventory.files[file]).sort()
      const relocated = relocatedMigrationPaths(baselineInventory.commit, head, changed, manifest)
      plan = planAppRelease(baselineInventory,candidateInventory,manifest,{dependencyContext,reviewedPassauthFull:receipt?.schemaVersion === 1,reviewedPrimaryFull,reviewedNonruntimePaths,relocatedMigrationPaths: relocated})
      toolingState = toolingOnlyState(changed,baselineInventory.commit,head)
    } else if (command === 'plan') {
      plan = {mode:'blocked',apps:[],reasons:[production.sourceError || 'production-effective-source-unavailable']}
    }
  }
  try {
    resolveReleaseMetadata({ repoRoot: REPO_ROOT, revision: 'HEAD', includeWorkingTree: false })
  } catch (error) {
    noteError = error instanceof Error ? error.message : String(error)
  }
  const suggestion = suggestDeployCommand({ plan, production, noteError, dirty: dirty.length > 0, baseline: baselineCommit || '<production-sha>', head, toolingState, reviewedFull, reviewedPrimaryFull })
  return { head, branch, dirty, production, baseline: baselineCommit, plan, changed, noteError, toolingState, suggestion }
}

export function formatStatus(report) {
  const lines = []
  lines.push('Trada deploy status')
  lines.push('repository: ' + report.branch + ' @ ' + report.head.slice(0, 8) + ' (' + (report.dirty.length ? report.dirty.length + ' dirty paths' : 'clean') + ')')
  lines.push('production: ' + (report.production.online
    ? report.production.releaseCommit.slice(0, 8) + '  read-model=' + describeJournal(report.production.journal) + '  maintenanceGates=' + report.production.maintenanceGates + '  deployLockUsers=' + report.production.deployLockUsers
    : 'unavailable (' + report.production.reason + ')'))
  lines.push('next: npm run deploy:plan')
  return lines.join('\n')
}

export function formatReport(report) {
  const lines = []
  lines.push('Trada deploy preflight')
  lines.push('repository: ' + report.branch + ' @ ' + report.head.slice(0, 8) + ' (' + (report.dirty.length ? report.dirty.length + ' dirty paths' : 'clean') + ')')
  lines.push('production: ' + (report.production.online
    ? report.production.releaseCommit.slice(0, 8) + '  read-model=' + describeJournal(report.production.journal) + '  maintenanceGates=' + report.production.maintenanceGates + '  deployLockUsers=' + report.production.deployLockUsers
    : 'unavailable (' + report.production.reason + ')'))
  lines.push('baseline: ' + (report.baseline ? report.baseline.slice(0, 8) : 'unknown'))
  if (report.production.sourceInventory) lines.push('baseline source: verified runtime + App overlays + tooling overlay')
  if (report.plan?.mode !== 'blocked' && report.toolingState && report.toolingState.docsOnly) lines.push('scope: documentation-only (no production deploy)')
  else if (report.plan?.mode !== 'blocked' && report.toolingState && report.toolingState.toolsOnly) lines.push('scope: tooling-only (local; production tools optional)')
  else if (report.plan) {
    lines.push('scope: ' + report.plan.mode + (report.plan.apps.length ? ' [' + report.plan.apps.join(', ') + ']' : ''))
    if (report.plan.reasons.length) lines.push('reasons: ' + report.plan.reasons.join(', '))
  }
  if (report.changed.length) lines.push('changed paths: ' + report.changed.length)
  lines.push('release notes: ' + (report.noteError ? 'blocked - ' + report.noteError : 'ok'))
  const suggestion = report.suggestion
  if (suggestion.command) lines.push('next: ' + suggestion.command)
  if (suggestion.message) lines.push('note: ' + suggestion.message)
  if (suggestion.maintenance) lines.push('maintenance: required (all Trada apps briefly return 503)')
  if (suggestion.blockers && suggestion.blockers.length) lines.push('blockers: ' + suggestion.blockers.join('; '))
  if (suggestion.hint) lines.push('hint: ' + suggestion.hint)
  return lines.join('\n')
}

function parseArgs(argv) {
  const [command, ...rest] = argv
  const options = { command, offline: false, json: false, baseline: null, envFile: process.env.TRADA_DEPLOY_ENV_FILE || DEFAULT_ENV_FILE, reviewedInputs: [] }
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index]
    if (argument === '--offline') options.offline = true
    else if (argument === '--json') options.json = true
    else if (argument === '--baseline' && rest[index + 1]) options.baseline = rest[++index]
    else if (argument === '--env-file' && rest[index + 1]) options.envFile = rest[++index]
    else if (argument === '--reviewed-full' && rest[index + 1]) options.reviewedFull = rest[++index]
    else if (argument === '--prepare-primary-full' && rest[index + 1]) options.preparePrimaryFull = rest[++index]
    else if (argument === '--prepare-reviewed-full' && rest[index + 1]) options.prepareReviewedFull = rest[++index]
    else if (argument === '--reviewed-input' && rest[index + 1]) options.reviewedInputs.push(rest[++index])
    else throw new Error('unknown argument ' + argument)
  }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.command !== 'status' && options.command !== 'plan') {
    process.stderr.write('usage: deploy-preflight.mjs <status|plan> [--baseline <sha>] [--offline] [--json] [--env-file <path>]\n')
    process.exitCode = 2
    return
  }
  if (options.prepareReviewedFull || options.preparePrimaryFull) {
    if (options.prepareReviewedFull && options.preparePrimaryFull) throw new Error('Choose one reviewed release purpose')
    const output = options.preparePrimaryFull || options.prepareReviewedFull
    if (options.command !== 'plan' || options.offline || options.baseline || options.reviewedFull || options.json || !/^\/[A-Za-z0-9_./-]+$/.test(output) || resolve(output) !== output) throw new Error('Review receipt preparation requires an absolute normalized output path and an online production plan')
    if (gitText(['status','--porcelain'])) throw new Error('Review receipt preparation requires a clean working tree')
    const production = readProductionState({ envFile: options.envFile, includeSource: true })
    if (!production.online || !production.sourceInventory || production.maintenanceGates !== 0 || production.deployLockUsers !== 0 || (production.journal && (production.journal.phase !== 'active' || production.journal.commit !== production.releaseCommit))) throw new Error('Review receipt preparation requires online, idle production and a valid active journal')
    if (options.preparePrimaryFull && !production.journal) throw new Error('Primary cutover requires an active Folio journal')
    const head = gitText(['rev-parse','HEAD'])
    resolveReleaseMetadata({ repoRoot: REPO_ROOT, revision: 'HEAD', includeWorkingTree: false })
    const deployEnv = parseEnvFile(readFileSync(options.envFile,'utf8'))
    const nginxConfig = deployEnv.TRADA_DEPLOY_NGINX_CONFIG || process.env.TRADA_DEPLOY_NGINX_CONFIG || join(SERVER_INFO_DIR,'trada/nginx-trada-dual-app.conf')
    const receipt = (options.preparePrimaryFull ? createPrimaryReviewedReceipt : createReviewedReceipt)(production.releaseCommit,production.sourceInventory,createInventory(REPO_ROOT,head,nginxConfig),options.reviewedInputs)
    writeFileSync(output,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600})
    process.stdout.write('Reviewed release receipt written: '+output+'\nCandidate: '+head+'\nRuntime: '+production.releaseCommit+'\nExplicit non-runtime inputs: '+receipt.inputs.map(input=>input.path).join(', ')+'\n')
    return
  }
  if (options.reviewedInputs.length) throw new Error('--reviewed-input is valid only with --prepare-reviewed-full')
  const report = buildReport(options)
  if (options.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  else process.stdout.write((options.command === 'status' ? formatStatus(report) : formatReport(report)) + '\n')
  if (options.command === 'plan' && !report.suggestion.ready) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main() } catch (error) { process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n'); process.exitCode = 1 }
}
