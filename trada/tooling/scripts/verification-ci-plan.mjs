import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { assertVerificationPaths, classifyRequiredVerification, collectChangedFiles, createVerificationPlan,
  executePlan, loadAppManifest, loadDependencyContext } from './verify-affected.mjs'

import { prototypes } from './verification-groups.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function createCiVerificationPlan(classification, manifest, { base = 'HEAD' } = {}) {
  if (['full','docs'].includes(classification.scope)) return { scope: classification.scope, jobs: [] }
  const fronts = new Set(classification.scope === 'frontend' ? manifest.apps.filter(app=>app.runtimeEnabled !== false).map(app=>app.key) : classification.frontendApps)
  const backs = new Set(classification.backendApps)
  const availablePrototypes = Object.entries(prototypes).filter(([,project])=>existsSync(path.join(root,project.config))).map(([name])=>name)
  const jobs = []
  for (const key of [...new Set([...fronts,...backs])].sort()) {
    if (!/^[a-z][a-z0-9-]*$/.test(key)) throw new Error('Invalid CI App key')
    jobs.push({ id: `app-${key}`, commands: createVerificationPlan({ ...classification, scope:'apps', apps:[key],
      frontendApps:fronts.has(key)?[key]:[], backendApps:backs.has(key)?[key]:[], files:[],
      packageWorkspaces:[], groups:[], prototypes:[], hasSharedUi:false, hasFormdeskDomain:false },manifest,{base}) })
  }
  const packages = new Set(classification.packageWorkspaces ?? [])
  if (classification.scope === 'frontend') packages.add('trada/design-system')
  if (packages.size || classification.groups?.length || classification.prototypes?.length || classification.hasSharedUi) {
    const extras = { ...classification, scope:'checks', apps:[], frontendApps:[], backendApps:[], packageWorkspaces:[...packages] }
    jobs.push({ id:'checks', commands:createVerificationPlan(extras,manifest,{base,availablePrototypes}) })
  }
  if (!jobs.length) throw new Error('Scoped CI must contain at least one required task')
  return { scope:'scoped', jobs:jobs.map(job=>({...job,digest:digest(job.commands)})) }
}

export function verifyCiResults(plan, results, { head, base, runId, attempt, matrixResult }) {
  if (plan.scope !== 'scoped' || !plan.jobs.length || results.length !== plan.jobs.length) throw new Error('CI result count does not match required tasks')
  const remaining = new Map(plan.jobs.map(job=>[job.id,job]))
  for (const result of results) {
    const expected = remaining.get(result.id)
    const validAttempt = result.attempt === attempt || (matrixResult === 'success' && /^[1-9][0-9]*$/.test(result.attempt ?? '') && Number(result.attempt) < Number(attempt))
    if (!expected || result.digest !== expected.digest || result.head !== head || result.base !== base
      || result.runId !== runId || !validAttempt || result.ok !== true
      || result.commands?.length !== expected.commands.length
      || result.commands.some((command,index)=>command.status !== 0 || command.signal
        || command.command !== [expected.commands[index][0],...expected.commands[index][1]].join(' '))) throw new Error(`Missing, stale or failed CI task: ${result.id}`)
    remaining.delete(result.id)
  }
  if (remaining.size) throw new Error('Required CI tasks are missing')
  return true
}

function git(args) {
  const result = spawnSync('git',args,{cwd:root,encoding:'utf8'})
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`)
  return result.stdout.trim()
}

function main() {
  const args = process.argv.slice(2)
  for (let index=0;index<args.length;index+=2) if (!['--base','--run','--verify-results'].includes(args[index]) || !args[index+1] || args[index+1].startsWith('-')) throw new Error('Invalid CI plan arguments')
  if (args.includes('--run') && args.includes('--verify-results')) throw new Error('CI execution and aggregation are distinct modes')
  const value = flag => { const i=args.indexOf(flag); return i<0?null:args[i+1] }
  const supplied = value('--base')
  if (!supplied || supplied.startsWith('-')) throw new Error('CI plan requires an exact --base revision')
  const base = git(['rev-parse','--verify',`${supplied}^{commit}`])
  const head = git(['rev-parse','HEAD'])
  const files = collectChangedFiles(base)
  assertVerificationPaths(files)
  const manifest = loadAppManifest()
  const classification = classifyRequiredVerification(files,manifest,{dependencyContext:loadDependencyContext(base)})
  const plan = createCiVerificationPlan(classification,manifest,{base})
  const directory = value('--verify-results')
  if (directory) {
    const results = readdirSync(directory).filter(file=>file.endsWith('.json')).map(file=>JSON.parse(readFileSync(path.join(directory,file),'utf8')))
    if (process.env.TRADA_CI_MATRIX_RESULT !== 'success') throw new Error('GitHub has not confirmed successful completion of the scoped matrix')
    verifyCiResults(plan,results,{head,base,runId:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,matrixResult:process.env.TRADA_CI_MATRIX_RESULT})
    console.log('Every required scoped CI task completed successfully.')
  } else if (value('--run')) {
    const job = plan.jobs.find(job=>job.id===value('--run'))
    if (!job) throw new Error('CI task is not part of the required plan')
    const report = executePlan(job.commands)
    const output = path.join(root,'.codex-local/ci-results')
    mkdirSync(output,{recursive:true})
    writeFileSync(path.join(output,`${job.id}.json`),JSON.stringify({schema:'trada-ci-task/v1',id:job.id,digest:job.digest,head,base,
      runId:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,jobKey:process.env.GITHUB_JOB,
      environment:{node:process.version,platform:process.platform,arch:process.arch,image:process.env.ImageOS,imageVersion:process.env.ImageVersion},...report,
      ok:report.ok && git(['rev-parse','HEAD'])===head},null,2)+'\n')
    if (!report.ok) process.exitCode=report.failedCommand.status ?? 1
    else if (git(['rev-parse','HEAD'])!==head) process.exitCode=1
  } else console.log(JSON.stringify({...plan,base,head,classification:classification.scope}))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error.message); process.exitCode=1 }
}
