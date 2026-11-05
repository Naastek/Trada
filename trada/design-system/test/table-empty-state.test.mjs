import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../', import.meta.url)

async function source(path) {
  return readFile(new URL(path, repoRoot), 'utf8')
}

async function sourceTree(path) {
  const directory = new URL(path, repoRoot)
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const entryUrl = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    return entry.isDirectory()
      ? sourceTree(new URL(`${entry.name}/`, directory).pathname.replace(repoRoot.pathname, ''))
      : /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)
        ? readFile(entryUrl, 'utf8')
        : ''
  }))
  return nested.flat().join('\n')
}

test('TableEmptyState owns the semantic empty table row behind a small interface', async () => {
  const table = await source('trada/design-system/src/table.tsx')
  const block = table.slice(table.indexOf('export interface TableEmptyStateProps'), table.indexOf('export type DataTableColumnWidth'))

  assert.match(block, /colSpan: number/)
  assert.match(block, /title\?: ReactNode/)
  assert.match(block, /message\?: ReactNode/)
  assert.match(block, /action\?: ReactNode/)
  assert.match(block, /<tr className="trada-table-empty-state">/)
  assert.match(block, /<td className="trada-table-empty-state__cell" colSpan=\{colSpan\}>/)
  assert.match(block, /<EmptyState[\s\S]*className="trada-table-empty-state__content"/)
  assert.doesNotMatch(block, /fetch|permission|sort|filter|rows:/i)
})

test('TableEmptyState is centered on a shared subtle table-body surface', async () => {
  const [css, foundation] = await Promise.all([
    readCssBundle(new URL('trada/design-system/src/styles/components.css', repoRoot)),
    readCssBundle(new URL('../src/styles/foundation.css', import.meta.url)),
  ])

  assert.match(foundation, /--trada-table-empty-state-min-height:\s*144px/)
  assert.doesNotMatch(css, /\.trada-scroll-area__viewport\s*\{[^}]*container-type:\s*inline-size/s)
  assert.match(css, /\.table-viewport\s*\{[^}]*container-type:\s*inline-size/s)
  assert.match(css, /\.trada-table-empty-state:hover\s*>\s*\.trada-table-empty-state__cell[^{]*\{[^}]*background:\s*var\(--color-surface-alt\)/s)
  assert.match(css, /\.trada-table-empty-state__content\s*\{[^}]*min-height:\s*var\(--trada-table-empty-state-min-height\)/s)
  assert.match(css, /\.trada-table-empty-state__content\s*\{[^}]*position:\s*sticky/s)
  assert.match(css, /\.trada-table-empty-state__content\s*\{[^}]*width:\s*100cqi/s)
  assert.match(css, /\.trada-table-empty-state__content\s*\{[^}]*display:\s*grid/s)
  assert.match(css, /\.trada-table-empty-state__content\s*\{[^}]*place-content:\s*center/s)
  assert.match(css, /\.trada-table-empty-state__content\s*\{[^}]*justify-items:\s*center/s)
  assert.match(css, /\.trada-table-empty-state__content\s*\{[^}]*text-align:\s*center/s)
})

test('active apps with header-kept empty tables consume the shared table state', async () => {
  const [richer, stoka, seal, platformAccounts, platformRoles, formdesk] = await Promise.all([
    sourceTree('frontend/apps/richer/src/'),
    source('frontend/apps/stoka/src/components/TableSystem.tsx'),
    sourceTree('frontend/apps/seal/src/'),
    source('frontend/apps/platform/src/components/AccountTable.tsx'),
    source('frontend/apps/platform/src/routes/IdManager.tsx'),
    sourceTree('frontend/apps/formdesk/src/'),
  ])

  for (const appSource of [richer, stoka, seal, platformAccounts, platformRoles, formdesk]) {
    assert.match(
      appSource,
      /import\s+\{[^}]*TableEmptyState[^}]*\}\s+from\s+['"]@trada\/ui\/table['"]/,
    )
    assert.match(appSource, /<TableEmptyState\b/)
  }

  assert.ok((richer.match(/<TableEmptyState\b/g) ?? []).length >= 4)
  assert.ok((seal.match(/<TableEmptyState\b/g) ?? []).length >= 3)
})
