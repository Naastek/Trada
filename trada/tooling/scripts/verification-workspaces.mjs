import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = fileURLToPath(new URL('../../../', import.meta.url))

/** Prepare only the declared local dependencies of selected workspaces. */
export function workspacePreparation(targets, { root = defaultRoot } = {}) {
  const visited = new Set()
  const visiting = new Set()
  const builds = []
  const visit = (workspace, target = false) => {
    if (visited.has(workspace)) return
    if (visiting.has(workspace)) throw new Error(`Workspace dependency cycle: ${workspace}`)
    const directory = path.resolve(root, workspace)
    if (!directory.startsWith(path.resolve(root) + path.sep)) throw new Error(`Workspace escapes repository: ${workspace}`)
    const pkg = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'))
    visiting.add(workspace)
    for (const version of Object.values({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies })) {
      if (typeof version !== 'string' || !version.startsWith('file:')) continue
      visit(path.relative(root, path.resolve(directory, version.slice(5))).replaceAll('\\', '/'))
    }
    visiting.delete(workspace)
    visited.add(workspace)
    if (!target && !targets.includes(workspace)) {
      if (!pkg.scripts?.build) throw new Error(`Required workspace build script is missing: ${workspace}`)
      builds.push(workspace)
    }
  }
  for (const target of [...new Set(targets)]) visit(target, true)
  // These two package interfaces invoke one atomic, joint producer.
  const joint = 'trada/foundation/shared'
  return [...new Set(builds.map(workspace => workspace === 'trada/foundation/contracts' ? joint : workspace))]
    .map(workspace => ['npm', ['--workspace', `./${workspace}`, 'run', 'build']])
}
