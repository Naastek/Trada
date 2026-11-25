import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { ALL_SHARED_WORKSPACES } from '../path-ownership.mjs'

function checkedJson(bytes, entry) {
  const blob=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
  if (entry?.split(':')[1]!==blob) return null
  return JSON.parse(bytes.toString('utf8'))
}

function matchingJson(roots, sourcePath, inventory, savedSources = {}) {
  const entry = inventory.files[sourcePath]
  if (!/^100(?:644|755):[a-f0-9]{40}$/.test(entry ?? '')) return null
  for (const root of roots) {
    const filename = path.resolve(root, sourcePath)
    try {
      if (realpathSync(filename) !== filename) continue
      const bytes = readFileSync(filename)
      const value=checkedJson(bytes,entry)
      if(value) return value
    } catch { /* An unavailable source root cannot establish a dependency baseline. */ }
  }
  if(typeof savedSources[sourcePath]==='string') return checkedJson(Buffer.from(savedSources[sourcePath]),entry)
  return null
}

function workspacePaths(manifest) {
  return [...new Set([...manifest.apps.flatMap(app=>[app.frontend.workspace,app.backend.workspace]),...ALL_SHARED_WORKSPACES])]
}

export function validateReleaseDependencySources(inventory,sources) {
  if (!sources || typeof sources!=='object' || Array.isArray(sources)) throw new Error('Invalid saved dependency sources')
  for(const [sourcePath,text]of Object.entries(sources)) {
    if (!(sourcePath==='package-lock.json' || sourcePath==='package.json' || /^[a-zA-Z0-9/_-]+\/package\.json$/.test(sourcePath)) || typeof text!=='string' || !/^100(?:644|755):[a-f0-9]{40}$/.test(inventory.files[sourcePath]??'') || !checkedJson(Buffer.from(text),inventory.files[sourcePath])) throw new Error(`Saved dependency source differs from inventory: ${sourcePath}`)
  }
  return sources
}

/** Keep small, public dependency inputs when frontend-only candidate trees are removed. */
export function captureReleaseDependencySources(root,inventory,manifest) {
  const result={}
  for(const sourcePath of ['package.json','package-lock.json',...workspacePaths(manifest).map(workspace=>`${workspace}/package.json`)]) {
    if(!inventory.files[sourcePath]) continue
    if(!matchingJson([root],sourcePath,inventory)) throw new Error(`Dependency source does not match inventory: ${sourcePath}`)
    result[sourcePath]=readFileSync(path.join(root,sourcePath),'utf8')
  }
  return result
}

/** Read only source bytes whose Git blob identity matches the effective tree. */
function dependencyContext(baseline, candidate, manifest, read) {
  const basePackage = read(baseline,'package.json')
  const baseLock = read(baseline,'package-lock.json')
  const headPackage = read(candidate,'package.json')
  const headLock = read(candidate,'package-lock.json')
  if (!basePackage || !baseLock || !headPackage || !headLock) return null
  const workspaces = workspacePaths(manifest)
  const workspacePackages = Object.fromEntries([...new Set(workspaces)].map(workspace=>[workspace,{
    before:read(baseline,`${workspace}/package.json`),
    after:read(candidate,`${workspace}/package.json`),
  }]))
  return {basePackage,baseLock,headPackage,headLock,workspacePackages}
}

export function loadReleaseDependencyContext(baseline, candidate, manifest, { baselineRoots, candidateRoot, baselineSources = {} }) {
  return dependencyContext(baseline,candidate,manifest,(inventory,sourcePath)=>matchingJson(inventory===baseline?baselineRoots:[candidateRoot],sourcePath,inventory,inventory===baseline?baselineSources:{}))
}

/** Local preflight reads immutable Git objects, including mixed overlay trees. */
export function loadGitReleaseDependencyContext(repoRoot, baseline, candidate, manifest) {
  return dependencyContext(baseline,candidate,manifest,(inventory,sourcePath)=>{
    const entry=inventory.files[sourcePath]
    if (!/^100(?:644|755):[a-f0-9]{40}$/.test(entry??'')) return null
    try { return JSON.parse(execFileSync('git',['-C',repoRoot,'cat-file','blob',entry.split(':')[1]],{encoding:'utf8',maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']})) }
    catch { return null }
  })
}
