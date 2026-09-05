import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const root = new URL('../../../../', import.meta.url)
// These are immediate decision constraints, not instructional background.
// A removed exception must be removed here too; new copy needs an explicit review.
const persistentConstraints = new Map([
  ['frontend/apps/seal/src/App.tsx:替换图片会生成新版本；删除会彻底移除该印章。', 'Irreversible stamp deletion and replacement outcome'],
  ['frontend/apps/richer/src/App.tsx:多币种不合并', 'Amounts in different currencies cannot be added'],
  ['frontend/apps/richer/src/App.tsx:按执行数量分摊；不可跨负责人', 'Allocation basis and responsible-person boundary'],
])

async function sources(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    return entry.isDirectory() ? sources(url)
      : entry.name.endsWith('.tsx') && !entry.name.includes('.test.') ? [url] : []
  }))
  return nested.flat()
}

function literalText(initializer) {
  if (!initializer) return null
  if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)) return initializer.text
  if (ts.isJsxExpression(initializer) || ts.isParenthesizedExpression(initializer)) return literalText(initializer.expression)
  return null
}

function panelHints(source, filename) {
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const hints = []
  function visit(node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && ['Panel', 'CollapsiblePanel'].includes(node.tagName.getText(tree))) {
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || attribute.name.getText(tree) !== 'hint') continue
        const text = literalText(attribute.initializer)
        if (text !== null && text.trim()) hints.push({ text, line: tree.getLineAndCharacterOfPosition(attribute.pos).line + 1 })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return hints
}

// This narrow guard covers direct literals only. Identifiers, conditional copy,
// field descriptions and prose require the seven-app review checklist; treating
// every expression as teaching would hide real runtime constraints and status.
test('the direct-literal copy guard leaves expressions for content review', () => {
  const source = `const teaching = '重复教学'; <><Panel hint="重复教学" /><CollapsiblePanel hint={'背景解释'} /><Panel hint={teaching} /><Panel hint={ready ? '就绪' : '阻断'} /><Panel hint={count + ' 条'} /><Panel titleHint="按需说明" /></>`
  assert.deepEqual(panelHints(source, 'fixture.tsx').map((item) => item.text), ['重复教学', '背景解释'])
})

test('runtime app Panel hint direct literals contain only reviewed visible constraints', async () => {
  const manifest = JSON.parse(await readFile(new URL('packages/shared/src/app-manifest.json', root), 'utf8'))
  const apps = manifest.apps.filter((app) => app.runtimeEnabled && app.frontend)
  const violations = []
  const observedConstraints = new Set()
  for (const app of apps) {
    const files = (await Promise.all(app.frontend.sourceRoots.map((sourceRoot) =>
      sources(new URL(`${app.frontend.workspace}/${sourceRoot}/`, root))))).flat()
    assert.ok(files.length, `No frontend files examined for ${app.key}`)
    for (const file of files) {
      const filename = file.pathname.slice(root.pathname.length)
      for (const hint of panelHints(await readFile(file, 'utf8'), filename)) {
        const key = `${filename}:${hint.text}`
        if (persistentConstraints.has(key)) observedConstraints.add(key)
        else violations.push(`${filename}:${hint.line}: move explanation to titleHint/HelpTip or review its immediate decision role: ${hint.text}`)
      }
    }
  }
  assert.deepEqual(violations, [])
  // A retired app must not remain a dependency of this manifest-driven guard.
  const activePrefixes = apps.map((app) => `${app.frontend.workspace}/`)
  for (const key of persistentConstraints.keys()) {
    if (activePrefixes.some((prefix) => key.startsWith(prefix))) assert.ok(observedConstraints.has(key), `Remove obsolete help exception: ${key}`)
  }
})
