import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../../', import.meta.url)
const sharedPageUrl = new URL('../src/surfaces.tsx', import.meta.url)

async function readRepoFile(path) {
  return readFile(new URL(path, repoRoot), 'utf8')
}

async function appSourceFiles(dirUrl) {
  const entries = await readdir(dirUrl, { withFileTypes: true })
  const files = await Promise.all(
    entries.map((entry) => {
      const entryUrl = new URL(entry.name, dirUrl)
      if (entry.isDirectory()) return appSourceFiles(new URL(`${entry.name}/`, dirUrl))
      if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) return [entryUrl]
      return []
    }),
  )
  return files.flat()
}

test('shared Page owns the compact default title and description behavior', async () => {
  const source = await readFile(sharedPageUrl, 'utf8')

  assert.match(source, /export interface PageProps/)
  assert.match(source, /showTitle\s*=\s*false/)
  assert.match(source, /<h1 className="sr-only">\{title\}<\/h1>/)
  assert.match(source, /showTitle && description \? <p className="workspace-header__description">\{description\}<\/p> : null/)
  assert.match(source, /<div className="workspace-content">\{children\}<\/div>/)
})

test('shared Page enforces one vertical rhythm for all page children', async () => {
  const [foundation, components] = await Promise.all([
    readRepoFile('frontend/packages/ui/src/styles/foundation.css'),
    readRepoFile('frontend/packages/ui/src/styles/components.css'),
  ])

  assert.match(foundation, /--page-content-gap:\s*var\(--panel-gap\);/)
  assert.match(components, /\.workspace-content\s*\{[^}]*display:\s*grid;[^}]*gap:\s*var\(--page-content-gap\);/s)
})

test('Stoka re-exports the shared Page instead of shadowing it locally', async () => {
  const source = await readRepoFile('frontend/apps/stoka/src/components/Primitives.ts')

  assert.match(source, /export \{[^}]*\bPage\b[^}]*\} from '@trada\/ui\/surfaces'/)
  assert.doesNotMatch(source, /export function Page/)
})

test('all app page-header entry points import and render shared Page', async () => {
  const entryPoints = [
    'frontend/apps/formdesk/src/App.tsx',
    'frontend/apps/seal/src/App.tsx',
    'frontend/apps/expenses/src/App.tsx',
    'frontend/apps/richer/src/App.tsx',
    'frontend/apps/platform/src/App.tsx',
    'frontend/apps/platform/src/routes/IdManager.tsx',
    'frontend/apps/platform/src/routes/PermissionDebug.tsx',
  ]

  for (const path of entryPoints) {
    const source = await readRepoFile(path)
    assert.match(source, /from ["']@trada\/ui\/surfaces["']/, `${path} must import shared Page`)
    assert.match(source, /<Page[\s>]/, `${path} must render shared Page`)
  }
})

test('apps do not hardcode workspace-header page headers outside shared Page', async () => {
  const violations = []
  const appSrcUrl = new URL('frontend/apps/', repoRoot)

  for (const fileUrl of await appSourceFiles(appSrcUrl)) {
    const source = await readFile(fileUrl, 'utf8')
    if (!source.includes('className="workspace-header"')) continue
    violations.push(fileUrl.pathname.replace(repoRoot.pathname, ''))
  }

  assert.deepEqual(violations, [])
})
