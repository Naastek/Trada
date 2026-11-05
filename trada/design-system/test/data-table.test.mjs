import { readCssBundle } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../', import.meta.url)

async function source(path) {
  return readFile(new URL(path, repoRoot), 'utf8')
}

test('shared operational tables expose a deliberately small semantic column contract', async () => {
  const [table, packageJson, css] = await Promise.all([
    source('trada/design-system/src/table.tsx'),
    source('trada/design-system/package.json'),
    readCssBundle(new URL('trada/design-system/src/styles/components.css', repoRoot)),
  ])

  assert.match(table, /export type DataTableColumnWidth\s*=/)
  assert.doesNotMatch(table, /\bgrant\b/)
  assert.match(table, /export function DataTableColumnGroup/)
  assert.match(table, /<colgroup>/)
  assert.match(table, /trada-data-table__column--\$\{column\.width\}/)
  assert.match(packageJson, /"\.\/table"/)
  assert.match(css, /\.trada-data-table\s*\{[^}]*table-layout:\s*fixed/s)

  for (const width of ['identity', 'status', 'compact-control', 'date', 'quantity', 'actions', 'wide-actions', 'content', 'wide-content']) {
    assert.match(table, new RegExp(`'${width}'`))
    assert.match(css, new RegExp(`\\.trada-data-table__column--${width}\\s*\\{`))
  }

  assert.match(css, /\.trada-data-table__column--wide-actions\s*\{[^}]*width:\s*14rem/s)
  assert.match(css, /\.trada-data-table__column--quantity\s*\{[^}]*width:\s*7\.5rem/s)
  assert.match(css, /\.trada-data-table__column--wide-content\s*\{[^}]*width:\s*14rem/s)
  assert.doesNotMatch(css, /\.trada-data-table__column--grant\s*\{/)
  assert.doesNotMatch(css, /data-table--semantic|nth-child/)
})
