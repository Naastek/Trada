import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const repoRoot = new URL('../../../../', import.meta.url)

async function source(path) {
  return readFile(new URL(path, repoRoot), 'utf8')
}

function count(value, pattern) {
  return [...value.matchAll(pattern)].length
}

test('shared table viewport preserves intrinsic table geometry and scrolls both axes', async () => {
  const [css, foundation] = await Promise.all([
    source('frontend/packages/ui/src/styles/components.css'),
    source('frontend/packages/ui/src/styles/foundation.css'),
  ])

  assert.match(css, /\.table-viewport\s*\{[^}]*max-width:\s*100%/s)
  assert.match(css, /\.table-viewport\s*\{[^}]*max-height:\s*var\(--trada-table-viewport-max-height,\s*min\(70vh,\s*720px\)\)/s)
  assert.match(css, /\.table-viewport\s*\{[^}]*overflow:\s*auto/s)
  assert.match(css, /\.table-viewport\s*\{[^}]*scrollbar-gutter:\s*stable/s)
  assert.match(css, /\.table-viewport\s*>\s*table\s*\{[^}]*width:\s*max-content/s)
  assert.match(css, /\.table-viewport\s*>\s*table\s*\{[^}]*min-width:\s*100%/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*thead\s*\{[^}]*background:\s*var\(--color-surface-subtle\)/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*thead\s*\{[^}]*position:\s*sticky/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*thead\s*\{[^}]*z-index:\s*var\(--trada-z-table-header\)/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*thead\s*\{[^}]*top:\s*0/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*tfoot\s*\{[^}]*background:\s*var\(--color-surface-subtle\)/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*tfoot\s*\{[^}]*position:\s*sticky/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*tfoot\s*\{[^}]*z-index:\s*var\(--trada-z-table-header\)/s)
  assert.match(css, /\.table-viewport\s*>\s*table:not\(\.trada-table-own-sticky-header\)\s*>\s*tfoot\s*\{[^}]*bottom:\s*0/s)
  assert.match(foundation, /--trada-z-table-header:\s*5;/)
})

test('all interactive table implementations consume the shared viewport', async () => {
  const [stoka, accountTable, idManager, formdesk, formdeskCss, seal, expenses, expensesAudit, richer] = await Promise.all([
    source('frontend/apps/stoka/src/components/TableSystem.tsx'),
    source('frontend/apps/platform/src/components/AccountTable.tsx'),
    source('frontend/apps/platform/src/routes/IdManager.tsx'),
    source('frontend/apps/formdesk/src/App.tsx'),
    source('frontend/apps/formdesk/src/App.css'),
    source('frontend/apps/seal/src/App.tsx'),
    source('frontend/apps/expenses/src/App.tsx'),
    source('frontend/apps/expenses/src/components/AuditLog.tsx'),
    source('frontend/apps/richer/src/App.tsx'),
  ])

  assert.match(stoka, /className=\{\['table-wrap', 'table-viewport', virtualConfig \? 'table-wrap--virtual' : undefined\]\.filter\(Boolean\)\.join\(' '\)\}/)
  assert.match(stoka, /className=\{`\$\{wrapClassName\} table-viewport`\}/)
  assert.match(stoka, /trada-table-own-sticky-header/)
  assert.equal(count(accountTable, /className="table-wrap table-viewport"/g), 1)
  assert.equal(count(idManager, /className="table-wrap table-viewport"/g), 2)
  assert.match(formdesk, /className="table-viewport settings-table-viewport"/)
  assert.doesNotMatch(formdeskCss, /\.data-table,\s*\.data-table thead,\s*\.data-table tbody,[\s\S]*?display:\s*block/)
  assert.equal(count(seal, /className="archive-table-wrap table-viewport"/g), 5)
  assert.match(expenses, /className="reference-tables table-viewport"/)
  assert.match(expensesAudit, /className="table-wrap table-viewport"/)
  assert.match(richer, /<ScrollArea\s+[^>]*className="richer-table-scroll"/s)
})

test('document preview tables remain an explicit fixed-layout exception', async () => {
  const preview = await source('frontend/apps/formdesk/src/components/DocumentPreview.tsx')

  assert.ok(count(preview, /<table\b/g) > 0)
  assert.doesNotMatch(preview, /table-viewport/)
})
