import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const root = new URL('../../../../', import.meta.url)
// These are immediate decision constraints, not instructional background.
// A removed exception must be removed here too; new copy needs an explicit review.
const persistentConstraints = new Map([
  ['frontend/apps/stoka/src/pages/inventory/DynamicInventoryPanel.tsx:单位：吨；负数表示预测缺口。', 'Required quantity unit and meaning of negative values'],
  ['frontend/apps/seal/src/App.tsx:替换图片会生成新版本；删除会彻底移除该印章。', 'Irreversible stamp deletion and replacement outcome'],
  ['frontend/apps/richer/src/App.tsx:多币种不合并', 'Amounts in different currencies cannot be added'],
  ['frontend/apps/richer/src/App.tsx:按执行数量分摊；不可跨负责人', 'Allocation basis and responsible-person boundary'],
])

// Exact-copy review records, not a file-wide exemption. Existing debt cannot grow.
const summaryReviews = new Map([
  ['frontend/apps/stoka/src/pages/entry/InventoryEffectiveDateModal.tsx:库存有效日期指该日结束时的盘点库存。例如，9 月 2 日晚的库存填写 9 月 2 日。每批最多修改 200 条。', {
    kind: 'debt', owner: 'Stoka', reason: 'Existing mixed explanation and required batch limit',
    exit: 'When this copy changes, move the example to HelpTip and keep the 200-row limit visible',
  }],
  ['frontend/apps/stoka/src/pages/entry/InventoryPage.tsx:尚未选择导入模板。请先管理模板并完成规则配置后再导入。', {
    kind: 'constraint', owner: 'Stoka', reason: 'Missing template blocks importing', exit: 'Remove when this blocking state is retired',
  }],
  ['frontend/apps/stoka/src/pages/entry/InventoryPage.tsx:此模板不适用于“上传库存与在途”。统一导入要求 B 列仓库、C 列库存、D 列起在途、第 3 行开始、单位吨，并忽略合计行。', {
    kind: 'debt', owner: 'Stoka', reason: 'Existing real blocker mixed with technical template structure',
    exit: 'When this copy changes, keep the incompatible-template blocker and move template structure into the guide',
  }],
  ['frontend/apps/stoka/src/pages/entry/InventoryPage.tsx:逐条确认所选库存余量；共同原因会写入每条库存操作记录。', {
    kind: 'constraint', owner: 'Stoka', reason: 'Explains the scope of the pending bulk write and audit reason', exit: 'Remove when bulk inventory editing is retired',
  }],
  ['frontend/apps/stoka/src/pages/workbench/ComponentDemoPage.tsx:汇总条：12用于显示换算、校验和导入摘要。', {
    kind: 'example', owner: 'Stoka', reason: 'User-opened component demonstration, not a business workspace explanation', exit: 'Remove when the component demo is retired',
  }],
  ['frontend/apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx:缺少当前在途快照，窗口入仓、预测缺口和断货日期待确认。', {
    kind: 'constraint', owner: 'Stoka', reason: 'Missing evidence must remain visible', exit: 'Remove when this missing-evidence state is retired',
  }],
  ['frontend/apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx:读取库存历史中', {
    kind: 'constraint', owner: 'Stoka', reason: 'Current loading state', exit: 'Remove when this loading state is retired',
  }],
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

function staticChildren(node) {
  if (ts.isJsxText(node)) return node.text.replace(/\s+/g, ' ').trim()
  if (ts.isJsxExpression(node)) return node.expression ? literalText(node.expression) : ''
  if (!ts.isJsxElement(node) && !ts.isJsxFragment(node)) return null
  const children = node.children.map(staticChildren)
  return children.includes(null) ? null : children.join('')
}

function persistentCopy(source, filename) {
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const hints = []
  const names = new Map(['Panel', 'CollapsiblePanel', 'FormSummary'].map((name) => [name, name]))
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        const name = (binding.propertyName ?? binding.name).text
        if (['Panel', 'CollapsiblePanel', 'FormSummary'].includes(name)) names.set(binding.name.text, name)
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      for (const name of ['Panel', 'CollapsiblePanel', 'FormSummary']) names.set(`${bindings.name.text}.${name}`, name)
    }
  }
  function visit(node) {
    if (ts.isJsxElement(node) && names.get(node.openingElement.tagName.getText(tree)) === 'FormSummary') {
      const text = staticChildren(node)
      if (text?.trim()) hints.push({ kind: 'summary', text, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1 })
    }
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      && ['Panel', 'CollapsiblePanel'].includes(names.get(node.tagName.getText(tree)))) {
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || attribute.name.getText(tree) !== 'hint') continue
        const text = literalText(attribute.initializer)
        if (text !== null && text.trim()) hints.push({ kind: 'hint', text, line: tree.getLineAndCharacterOfPosition(attribute.pos).line + 1 })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return hints
}

// This guard covers literal hints and static summary children. Identifiers,
// conditional copy, field descriptions and prose require content review; treating
// every expression as teaching would hide real runtime constraints and status.
test('the direct-literal copy guard leaves expressions for content review', () => {
  const source = `const teaching = '重复教学'; <><Panel hint="重复教学" /><CollapsiblePanel hint={'背景解释'} /><Panel hint={teaching} /><Panel hint={ready ? '就绪' : '阻断'} /><Panel hint={count + ' 条'} /><Panel titleHint="按需说明" /></>`
  assert.deepEqual(persistentCopy(source, 'fixture.tsx').map((item) => item.text), ['重复教学', '背景解释'])
})

test('catches date instructions in summaries, aliases and nested markup regardless of tone', () => {
  const source = `import { FormSummary as Summary, Panel as Box } from '@trada/ui/form';
    import * as UI from '@trada/ui/surfaces';
    <><FormSummary>库存有效日期表示该日结束时的盘点库存，默认北京时间昨天。</FormSummary>
    <Summary tone="errors">例如<strong>9 月 2 日</strong>{'晚盘点'}</Summary>
    <UI.FormSummary tone="stats">补充教学</UI.FormSummary><Box hint="背景说明" />
    <Summary><>静态片段<strong>示例</strong></></Summary>
    <Summary><>{message}</></Summary>
    <Summary>{message}</Summary><Summary>{busy ? '读取中' : null}</Summary>
    <HelpTip content="日期填写示例" label="日期说明" /></>`
  assert.deepEqual(persistentCopy(source, 'fixture.tsx').map(({ kind, text }) => ({ kind, text })), [
    { kind: 'summary', text: '库存有效日期表示该日结束时的盘点库存，默认北京时间昨天。' },
    { kind: 'summary', text: '例如9 月 2 日晚盘点' },
    { kind: 'summary', text: '补充教学' },
    { kind: 'hint', text: '背景说明' },
    { kind: 'summary', text: '静态片段示例' },
  ])
})

test('runtime app persistent copy has an exact reviewed decision role or bounded existing debt', async () => {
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
      for (const hint of persistentCopy(await readFile(file, 'utf8'), filename)) {
        const key = `${filename}:${hint.text}`
        const reviews = hint.kind === 'summary' ? summaryReviews : persistentConstraints
        if (reviews.has(key)) observedConstraints.add(`${hint.kind}:${key}`)
        else violations.push(`${filename}:${hint.line}: move explanation to titleHint/HelpTip or review its immediate decision role: ${hint.text}`)
      }
    }
  }
  assert.deepEqual(violations, [])
  // A retired app must not remain a dependency of this manifest-driven guard.
  const activePrefixes = apps.map((app) => `${app.frontend.workspace}/`)
  for (const key of persistentConstraints.keys()) {
    if (activePrefixes.some((prefix) => key.startsWith(prefix))) assert.ok(observedConstraints.has(`hint:${key}`), `Remove obsolete help exception: ${key}`)
  }
  for (const [key, review] of summaryReviews) {
    assert.ok(review.owner && review.reason && review.exit, `Incomplete copy review: ${key}`)
    assert.ok(['constraint', 'debt', 'example'].includes(review.kind), `Unknown review kind: ${key}`)
    assert.ok(activePrefixes.some((prefix) => key.startsWith(prefix)) && observedConstraints.has(`summary:${key}`), `Remove obsolete summary review: ${key}`)
  }
})
