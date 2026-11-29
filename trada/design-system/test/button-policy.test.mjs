import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const repoRoot = new URL('../../../', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('trada/foundation/shared/src/app-manifest.json', repoRoot), 'utf8'))

// Deliberately bounded: inspect shared controls and literal labels/icons, not
// handler names or arbitrary business expressions. Dynamic actions still need
// app-level rendering tests and visual review.
function violations(source, file = 'fixture.tsx') {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const controls = new Map()
  const actionGroups = new Map()
  const issues = []
  function resolveExport(specifier, name, from, seen = new Set()) {
    if (specifier === '@trada/ui/controls') return ['Button', 'TextAction', 'IconButton'].includes(name) ? name : undefined
    if (['@trada/ui/layout', '@trada/ui/surfaces'].includes(specifier)) return ['PageActions', 'ModalActions', 'RowActions', 'TableActions'].includes(name) ? name : undefined
    if (!specifier.startsWith('.')) return undefined
    const base = resolve(dirname(resolve(repoRoot.pathname, from)), specifier)
    const path = [base + '.ts', base + '.tsx', base + '/index.ts', base + '/index.tsx'].find(existsSync)
    if (!path || seen.has(`${path}:${name}`)) return undefined
    seen.add(`${path}:${name}`)
    const module = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    for (const declaration of module.statements) {
      if (!ts.isExportDeclaration(declaration) || !declaration.moduleSpecifier || declaration.isTypeOnly) continue
      if (!declaration.exportClause) {
        const found = resolveExport(declaration.moduleSpecifier.text, name, path, seen)
        if (found) return found
      } else if (ts.isNamedExports(declaration.exportClause)) {
        const exported = declaration.exportClause.elements.find((item) => item.name.text === name && !item.isTypeOnly)
        if (exported) return resolveExport(declaration.moduleSpecifier.text, exported.propertyName?.text ?? exported.name.text, path, seen)
      }
    }
    return undefined
  }
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
      const imported = resolveExport(statement.moduleSpecifier.text, item.propertyName?.text ?? item.name.text, file)
      if (['Button', 'TextAction', 'IconButton'].includes(imported)) controls.set(item.name.text, imported)
      else if (imported) actionGroups.set(item.name.text, imported)
    }
  }
  function text(node) {
    if (!node) return ''
    if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    if (ts.isJsxExpression(node)) return text(node.expression)
    if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => span.literal.text).join('')
    return ''
  }
  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node
      const control = controls.get(opening.tagName.getText(ast))
      if (ts.isJsxElement(node) && actionGroups.has(opening.tagName.getText(ast))) {
        const kinds = new Set()
        function collect(child) {
          if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
            const tag = ts.isJsxElement(child) ? child.openingElement.tagName : child.tagName
            const kind = controls.get(tag.getText(ast))
            if (kind) kinds.add(kind)
            return
          }
          ts.forEachChild(child, collect)
        }
        node.children.forEach(collect)
        if ((kinds.has('Button') && kinds.has('TextAction')) || (actionGroups.get(opening.tagName.getText(ast)) === 'PageActions' && kinds.has('TextAction'))) issues.push(`${file}:${ast.getLineAndCharacterOfPosition(opening.getStart(ast)).line + 1} action group uses compact TextAction in a standard button group`)
      }
      if (['Button', 'TextAction', 'IconButton'].includes(control)) {
        const attributes = new Map(opening.attributes.properties.filter(ts.isJsxAttribute).map((attr) => [attr.name.getText(ast), attr]))
        const label = (ts.isJsxElement(node) ? node.children.map(text).join('') : '') + ['label', 'aria-label', 'title'].map((name) => text(attributes.get(name)?.initializer)).join('')
        const neutralFilterRemoval = /^(?:移除|解除)(?:当前|全部|该)?(?:筛选|过滤)/.test(label.trim())
        const destructive = (!neutralFilterRemoval && /^(?:确认)?(?:永久|彻底)?(?:删除|移除|解除)/.test(label.trim())) || /重置.*密码/.test(label) || /<Trash2(?:\s|\/|>)/.test(attributes.get('icon')?.getText(ast) ?? '')
        const danger = attributes.get('danger')
        const explicitDanger = control === 'Button'
          ? ['danger', 'danger-subtle'].includes(text(attributes.get('variant')?.initializer))
          : ['TextAction', 'IconButton'].includes(control) && danger && (!danger.initializer || (ts.isJsxExpression(danger.initializer) && danger.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword))
        if (destructive && !explicitDanger) issues.push(`${file}:${ast.getLineAndCharacterOfPosition(opening.getStart(ast)).line + 1} ${control} must explicitly use its shared danger variant`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return issues
}

test('button policy catches missing/false danger, aliases and icon-only deletion without treating reset as deletion', () => {
  const imports = `import { Button, TextAction as Action, IconButton } from '@trada/ui/controls';`
  assert.equal(violations(`${imports}<><Button>删除客户</Button><Action danger={false}>移除</Action><IconButton label="删除附件" icon={<Trash2 />} /></>`).length, 3)
  assert.deepEqual(violations(`${imports}<><Button variant="danger">删除客户</Button><Button variant="danger-subtle">删除草稿</Button><Action danger>移除</Action><Action danger={true}>解除关系</Action><Button>重置筛选</Button><Button>取消</Button><Action>移除筛选</Action><Button variant="danger">重置密码</Button><IconButton danger label="删除图层" icon={<Trash2 />} /></>`), [])
})

test('action groups reject mixed button sizes including conditional children', () => {
  const imports = `import { Button, TextAction } from '@trada/ui/controls'; import { PageActions as Actions } from '@trada/ui/layout';`
  assert.equal(violations(`${imports}<Actions><Button>编辑</Button>{allowed ? <TextAction danger>删除</TextAction> : null}</Actions>`).length, 1)
  assert.equal(violations(`${imports}<Actions><TextAction>编辑</TextAction></Actions>`).length, 1)
  assert.deepEqual(violations(`${imports}<Actions><Button>编辑</Button><Button variant="danger">删除</Button></Actions>`), [])
})

test('Stoka shared re-exports cannot hide destructive controls from the guard', () => {
  const source = `import { Button as Action } from '../../components/Primitives'; <Action>删除客户</Action>`
  assert.equal(violations(source, 'frontend/apps/stoka/src/pages/system/fixture.tsx').length, 1)
})

test('all runtime apps declare destructive semantics on shared buttons', () => {
  const issues = []
  function scan(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const url = new URL(entry.name, directory)
      if (entry.isDirectory()) scan(new URL(`${entry.name}/`, directory))
      else if (/\.tsx$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) issues.push(...violations(readFileSync(url, 'utf8'), url.pathname.replace(repoRoot.pathname, '')))
    }
  }
  for (const app of manifest.apps.filter((app) => app.runtimeEnabled)) scan(new URL(`${app.frontend.workspace}/src/`, repoRoot))
  assert.deepEqual(issues, [])
})


test('app CSS leaves standard button appearance to the shared design system', () => {
  const issues = []
  function scan(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const url = new URL(entry.name, directory)
      if (entry.isDirectory()) scan(new URL(`${entry.name}/`, directory))
      else if (entry.name.endsWith('.css')) for (const rule of collectCssRules(readFileSync(url, 'utf8'))) {
        // Context-specific layout may set width/alignment. Global button
        // variants must not redefine shared geometry, typography or colors.
        const standardVariant = splitSelectorList(rule.selector).some((selector) => /^\.(?:primary|secondary|danger|black)-button(?::[^ ]+)?$/.test(selector))
        if (standardVariant && /(?:^|;)\s*(?:min-height|height|padding(?:-[a-z]+)?|font(?:-[a-z]+)?|line-height|border(?:-[a-z]+)?|background(?:-[a-z]+)?|color)\s*:/.test(rule.body)) issues.push(`${url.pathname.replace(repoRoot.pathname, '')}:${rule.line} redefines standard button appearance`)
      }
    }
  }
  for (const app of manifest.apps.filter((app) => app.runtimeEnabled)) scan(new URL(`${app.frontend.workspace}/src/`, repoRoot))
  assert.deepEqual(issues, [])
})
