import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import ts from 'typescript'

const audit = JSON.parse(readFileSync(new URL('./catalog-v2-audit.json', import.meta.url), 'utf8'))
const archetypes = new Set(['list', 'detail', 'form', 'workspace', 'canvas'])
const surfaces = new Set(['table', 'cards', 'form', 'canvas'])
const semantics = new Set([
  'identity', 'code', 'type', 'status', 'updatedAt', 'businessDate', 'actions',
  'amount', 'quantity', 'unit', 'owner', 'location', 'note', 'tags',
  'ratio', 'duration', 'count', 'contact', 'file', 'reference',
])
const sha = value => createHash('sha256').update(value).digest('hex')
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && Boolean(value.trim())
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const safeSource = path => isText(path) && !path.startsWith('/') && !path.includes('\\') &&
  !path.split('/').some(part => !part || part === '.' || part === '..') &&
  /^(frontend\/apps\/|backend\/apps\/|trada\/)/.test(path)
const uniq = values => [...new Set(values)]
const normalized = value => value.replace(/\s+/g, ' ').trim()
const signature = binding => [
  binding.table, binding.key, binding.label, binding.semantic, binding.source,
  binding.line, binding.kind, binding.variant ?? '', binding.layout ?? '', binding.metric ?? '',
  JSON.stringify(binding.cellSemantics ?? []), binding.sourceKind ?? '',
].join('\u0000')
const digest = bindings => sha(bindings.map(signature).join('\u0001'))
export { digest as catalogBindingDigest }
const staticColumnCache = new Map()
// Cache only facts derived from the exact source text. Every validation still
// checks existence and reads through its own input, so mutation fixtures cannot
// inherit a previous catalog verdict or a stale import resolution.
const analysisCache = new Map()
const analysis = (path, source) => {
  const previous = analysisCache.get(path)
  if (previous?.source === source) return previous
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const relativeImports = [], jsxElements = []
  function visit(node) {
    let specifier = null
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) specifier = literal(node.moduleSpecifier)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) specifier = literal(node.arguments[0])
    if (specifier?.startsWith('.')) relativeImports.push(specifier)
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      jsxElements.push({ tag: node.tagName.getText(ast), attributes: node.attributes.properties.filter(ts.isJsxAttribute).map(attr => [attr.name.text, literal(attr.initializer)]) })
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  const result = { source, ast, relativeImports, jsxElements }
  analysisCache.set(path, result)
  return result
}
const parse = (path, source) => analysis(path, source).ast
const at = (ast, node) => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
const literal = node => node && ts.isStringLiteralLike(node) ? node.text : null
function findNode(ast, predicate) {
  let found = null
  function visit(node) {
    if (!found && predicate(node)) found = node
    if (!found) ts.forEachChild(node, visit)
  }
  visit(ast)
  return found
}
function variable(ast, name) {
  return findNode(ast, node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name)?.initializer
}
function property(node, name) {
  if (!node || !ts.isObjectLiteralExpression(node)) return null
  return node.properties.find(item => ts.isPropertyAssignment(item) &&
    (ts.isIdentifier(item.name) || ts.isStringLiteralLike(item.name)) && item.name.text === name)?.initializer ?? null
}
function array(node, label) {
  while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node))) node = node.expression
  if (!node || !ts.isArrayLiteralExpression(node)) throw Error(`${label}: expected literal array`)
  return node.elements
}
function namedObject(node, label) {
  if (!node || !ts.isObjectLiteralExpression(node)) throw Error(`${label}: expected literal object`)
  return node
}
function string(node, label) {
  const value = literal(node)
  if (value === null) throw Error(`${label}: expected string literal`)
  return value
}
function findJsx(ast, tag, attr, value) {
  return findNode(ast, node => (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
    node.tagName.getText(ast) === tag && node.attributes.properties.some(item => ts.isJsxAttribute(item) &&
      item.name.text === attr && item.initializer && ts.isStringLiteral(item.initializer) && item.initializer.text === value))
}
const finiteIdentity = item => [item.table, item.key, item.label, item.source, item.line,
  item.variant ?? '', item.layout ?? '', item.metric ?? '', JSON.stringify(item.cellSemantics ?? [])].join('\u0000')

// These readers reconstruct the finite keys from the owning generators. The semantic
// taxonomy remains a reviewed decision; source type/unit assertions below only prove
// meanings that the code itself declares unambiguously.
function expectedFinite(page, source) {
  const contract = page.dynamicColumnContract
  const rows = [], push = item => rows.push(item)
  const readAst = path => {
    const content = source(path)
    if (content === null) throw Error(`missing generator source ${path}`)
    return parse(path, content)
  }
  if (contract?.kind === 'finite-server-field-factory') {
    const path = contract.source, ast = readAst(path)
    const fields = name => array(variable(ast, name), name).map(node => {
      if (!ts.isCallExpression(node) || node.expression.getText(ast) !== 'field') throw Error(`${name}: unsupported field expression`)
      const [key, label, kind] = node.arguments.slice(0,3).map((value, index) => string(value, `${name}[${index}]`))
      const extra = node.arguments[4], unit = extra ? literal(property(extra, 'unit')) : null
      return { key, label, kind, unit, line: at(ast, node) }
    })
    const base = fields('baseFields'), cell = fields('cellFields')
    for (const field of base) push({ table:'supply-base', key:field.key, label:field.label, source:path, line:field.line, layout:'both', sourceType:field.kind, unit:field.unit })
    for (const field of cell) {
      push({ table:'supply-period', key:`period:{periodKey}:${field.key}`, label:field.label, source:path, line:field.line, metric:field.key, layout:'wide', sourceType:field.kind, unit:field.unit })
      push({ table:'supply-cell', key:`cell:${field.key}`, label:field.label, source:path, line:field.line, metric:field.key, layout:'long', sourceType:field.kind, unit:field.unit })
    }
    const long = findNode(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === 'supplyDemandFields')
    if (!long) throw Error('supplyDemandFields missing')
    const longFields = []
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.getText(ast) === 'field' &&
        ['periodLabel','periodStart','periodEnd'].includes(literal(node.arguments[0])))
        longFields.push({ key:string(node.arguments[0], 'long key'), label:string(node.arguments[1], 'long label'), line:at(ast,node) })
      ts.forEachChild(node, visit)
    }
    visit(long)
    if (longFields.length !== 3) throw Error('supplyDemandFields long layout must declare three date columns')
    for (const field of longFields) push({ table:'supply-long', ...field, source:path, layout:'long', sourceType:'date' })
    if (contract.baseCount !== base.length || contract.metricCount !== cell.length ||
      contract.keyTemplate !== 'period:{periodKey}:{metric}') throw Error(`supply contract count/template differs from generator: base ${base.length}/${contract.baseCount}, cell ${cell.length}/${contract.metricCount}`)
    const frontend = source(contract.frontendSource)
    if (!frontend || !/activeFields\.map\(\(field\)/.test(frontend) || !/<DataTable\s+ariaLabel="供需明细表"/.test(frontend)) throw Error('supply frontend does not render generated fields')
    return rows
  }
  if (contract?.kind === 'finite-catalog-fields') {
    const path = contract.source, ast = readAst(path), frontendPath = contract.frontendSource, frontAst = readAst(frontendPath)
    const labelPath = contract.labelSource, labelAst = readAst(labelPath)
    const skuHeaders = namedObject(variable(labelAst, 'SKU_HEADERS'), 'SKU_HEADERS')
    const table = findNode(labelAst, node => ts.isFunctionDeclaration(node) && node.name?.text === 'FolioCatalogTable')
    const header = table && findNode(table, node => ts.isFunctionDeclaration(node) && node.name?.text === 'headerLabel')
    const headerBranch = condition => header && findNode(header, node => ts.isIfStatement(node) &&
      node.expression.getText(labelAst).replace(/\s+/g,'') === condition)
    const branchLabel = condition => {
      const branch = headerBranch(condition)
      const result = branch && findNode(branch.thenStatement, ts.isReturnStatement)
      return string(result?.expression, `headerLabel ${condition}`)
    }
    const skuLabelBranch = headerBranch("catalog.key==='skus'")
    if (!skuLabelBranch?.thenStatement.getText(labelAst).includes('SKU_HEADERS[key] ?? key')) throw Error('SKU header mapping is not rendered')
    const codeLabel = branchLabel("key==='code'"), syncLabel = branchLabel("key==='sync'")
    const actionsHeading = findJsx(labelAst, 'th', 'aria-label', '操作')
    const actionsLabel = actionsHeading && string(actionsHeading.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.text === 'aria-label')?.initializer,'actions heading')
    if (!actionsLabel) throw Error('actions heading missing')
    const catalogs = array(variable(ast, 'CATALOGS'), 'CATALOGS')
    const historical = namedObject(variable(ast, 'historicalMembershipCatalog'), 'historicalMembershipCatalog')
    const variants = [...catalogs, historical].map(node => {
      const object = namedObject(node, 'catalog variant')
      const key = string(property(object, 'key'), 'catalog key')
      const fields = array(property(object, 'fields'), `${key}.fields`).map(field => {
        if (ts.isCallExpression(field)) return { name:string(field.arguments[0], `${key}.field`), type:field.expression.getText(ast) }
        const objectField = namedObject(field, `${key}.field`)
        return { name:string(property(objectField, 'name'), `${key}.name`), type:string(property(objectField, 'type'), `${key}.type`) }
      })
      return { key, fields, line:at(ast, object) }
    })
    const discovered = variants.map(item => item.key)
    if (JSON.stringify(contract.variants) !== JSON.stringify(discovered)) throw Error('catalog variants differ from source')
    const columnFactory = findNode(frontAst, node => ts.isFunctionDeclaration(node) && node.name?.text === 'folioTableColumns')
    const skuBranch = columnFactory && findNode(columnFactory, node => ts.isIfStatement(node) &&
      node.expression.getText(frontAst).replace(/\s+/g, '') === "catalog.key==='skus'")
    const skuReturn = skuBranch && findNode(skuBranch.thenStatement, ts.isReturnStatement)
    const skuRows = array(skuReturn?.expression, 'folio sku columns').map(node => {
      const object = namedObject(node, 'folio sku column')
      const key = string(property(object,'key'),'sku key')
      const label = key === 'actions' ? actionsLabel : string(property(skuHeaders,key),`SKU_HEADERS.${key}`)
      return { table:'folio-skus', key, label, source:frontendPath, line:at(frontAst,node), variant:'skus' }
    })
    const visiblePolicy = findNode(columnFactory, node => ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'slice' &&
      ts.isCallExpression(node.expression.expression) && node.expression.expression.expression.getText(frontAst) === 'catalog.fields.filter' &&
      node.expression.expression.arguments[0]?.getText(frontAst).replace(/\s+/g,'') === "(field)=>field.type!=='attachment'" &&
      node.arguments[0]?.getText(frontAst) === '0' && node.arguments[1]?.getText(frontAst) === '6')
    if (!visiblePolicy) throw Error('folio visible-field policy changed')
    rows.push(...skuRows)
    for (const item of variants.filter(value => value.key !== 'skus')) {
      const fields = item.fields.filter(field => field.type !== 'attachment').slice(0,6)
      for (const [key,label,type] of [['code',codeLabel,'code'], ...fields.map(field => [field.name,field.name,field.type]), ['sync',syncLabel,'status'], ['actions',actionsLabel,'actions']])
        push({ table:`folio-${item.key}`, key,label,source:path,line:item.line,variant:item.key,sourceType:type })
    }
    return rows
  }
  if (contract?.kind === 'finite-plan-analysis') {
    const modelPath = contract.source, ast = readAst(modelPath), frontPath = contract.frontendSource, frontAst = readAst(frontPath)
    const readEnum = name => array(variable(ast, name), name).map(node => string(node, name))
    const labels = name => namedObject(variable(ast,name),name)
    const dimensions = readEnum('dimensions'), metrics = readEnum('metrics')
    const dimLabels = labels('dimensionLabels'), metricLabels = labels('metricLabels')
    if (JSON.stringify(contract.dimensions) !== JSON.stringify(dimensions) || JSON.stringify(contract.metrics) !== JSON.stringify(metrics) ||
      contract.pivotKeyTemplate !== 'pivot:{dimensionValue}') throw Error('plan contract enum/template differs from source')
    const enumLine = name => at(ast, variable(ast,name === 'dimensions' ? 'dimensionLabels' : 'metricLabels'))
    for (const key of dimensions) {
      const label = string(property(dimLabels,key), `dimension ${key}`), line = enumLine('dimensions')
      for (const [table,layout] of [['plan-table','table'],['plan-pivot-dimension','pivot'],['plan-source-detail','detail']]) push({table,key,label,source:modelPath,line,layout})
    }
    for (const key of metrics) push({table:'plan-table',key,label:string(property(metricLabels,key),`metric ${key}`),source:modelPath,line:enumLine('metrics'),layout:'table'})
    const detail = findJsx(frontAst, 'DataTable', 'ariaLabel', '对比来源明细')
    const columnsAttr = detail?.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.text === 'columns')
    const detailExpr = columnsAttr?.initializer && ts.isJsxExpression(columnsAttr.initializer) ? columnsAttr.initializer.expression : null
    const staticDetail = array(detailExpr, 'plan detail columns').filter(ts.isObjectLiteralExpression).map(node => ({
      table:'plan-source-detail', key:string(property(node,'key'),'detail key'), label:string(property(node,'title'),'detail title'), source:frontPath,line:at(frontAst,node),layout:'detail',
    }))
    rows.push(...staticDetail)
    const pivot = findNode(frontAst, node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'pivotColumns')?.initializer
    if (!pivot || !ts.isArrayLiteralExpression(pivot)) throw Error('pivotColumns source missing')
    const pivotObjects = []
    function visit(node) { if (ts.isObjectLiteralExpression(node) && property(node,'key') && property(node,'title')) pivotObjects.push(node); ts.forEachChild(node,visit) }
    visit(pivot)
    const dynamic = pivotObjects.find(node => property(node,'key')?.getText(frontAst) === '`pivot:${key}`')
    const total = pivotObjects.find(node => literal(property(node,'key')) === 'total')
    if (!dynamic || !total || !source(frontPath).includes('metricLabels[state.pivotMetric]')) throw Error('plan pivot source missing dynamic/total columns')
    for (const metric of metrics) {
      const label = string(property(metricLabels,metric),`metric ${metric}`)
      push({table:'plan-pivot',key:'total',label:'合计',source:frontPath,line:at(frontAst,total),layout:'pivot',variant:metric})
      push({table:'plan-pivot',key:'pivot:{dimensionValue}',label:`${label} · 交叉维度值`,source:frontPath,line:at(frontAst,dynamic),layout:'pivot',variant:metric})
    }
    return rows
  }
  if (contract?.kind === 'period-keyed-matrix') {
    const path = contract.source, ast = readAst(path)
    const identity = findNode(ast, node => ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'th' &&
      node.attributes.properties.some(attr => ts.isJsxAttribute(attr) && attr.name.text === 'aria-label' && literal(attr.initializer) === '大仓 · 产品'))
    const period = findNode(ast, node => ts.isJsxOpeningElement(node) && node.tagName.getText(ast) === 'th' &&
      node.attributes.properties.some(attr => ts.isJsxAttribute(attr) && attr.name.text === 'key' &&
        ts.isJsxExpression(attr.initializer) && attr.initializer.expression?.getText(ast) === 'period.key'))
    if (!identity || !period || JSON.stringify(contract.keyTemplates) !== JSON.stringify(['period:{periodKey}']) ||
      !source(path).includes('periodHeaderAccessibleLabel(period, matrix.grain)')) throw Error('matrix source lacks keyed period heading')
    push({table:'matrix-grid',key:'dimension',label:'仓库 / 产品',source:path,line:at(ast,identity)})
    const periodMap = findNode(ast, node => ts.isCallExpression(node) && node.expression.getText(ast) === 'periods.map' &&
      node.arguments.some(argument => argument.pos <= period.pos && argument.end >= period.end))
    if (!periodMap) throw Error('matrix period column map missing')
    push({table:'matrix-period',key:'period:{periodKey}',label:'周期及日期范围',source:path,line:at(ast,periodMap),cellSemantics:['quantity','status']})
    return rows
  }
  if (contract?.kind === 'finite-role-label-projects') {
    const path = contract.source, ast = readAst(path)
    const projects = array(variable(ast,'ROLE_LABEL_PROJECTS'),'ROLE_LABEL_PROJECTS')
    const staticProject = namedObject(projects[0],'PassAuth role project')
    const spread = projects[1]
    if (projects.length !== 2 || !ts.isSpreadElement(spread) ||
      !spread.expression.getText(ast).startsWith('MODULE_OPTIONS.map(') ||
      !spread.expression.getText(ast).includes('key: module.key') ||
      !spread.expression.getText(ast).includes('label: module.label')) throw Error('role-label project generator changed')
    const key = string(property(staticProject,'key'),'role project key'), label = string(property(staticProject,'label'),'role project label')
    if (JSON.stringify(contract.keys) !== JSON.stringify([key,'module:{moduleKey}'])) throw Error('role-label contract keys changed')
    const declaration = findNode(ast, node => ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'ROLE_LABEL_PROJECTS')
    push({table:'module-notes',key,label,source:path,line:at(ast,declaration)})
    push({table:'module-notes',key:'module:{moduleKey}',label:'模块显示备注',source:path,line:at(ast,declaration)})
    return rows
  }
  if (page.id === 'seal-drafts' || page.id === 'folio-tasks') {
    const path = page.columnBindings.find(item => item.kind === 'finite-generated')?.source, ast = readAst(path)
    const condition = page.id === 'seal-drafts' ? 'feishuOnly' : "task.type === 'feishu_conflict'"
    const ternary = findNode(ast, node => ts.isConditionalExpression(node) && node.condition.getText(ast) === condition &&
      ts.isJsxExpression(node.parent) && ts.isJsxElement(node.parent.parent) && node.parent.parent.openingElement.tagName.getText(ast) === 'th' &&
      literal(node.whenTrue) !== null && literal(node.whenFalse) !== null)
    if (!ternary) throw Error(`${page.id}: conditional table heading missing`)
    const line = at(ast, ternary)
    if (page.id === 'seal-drafts') {
      push({table:'drafts',key:'title',label:string(ternary.whenFalse,'local title'),source:path,line,variant:'local'})
      push({table:'drafts',key:'purpose',label:string(ternary.whenTrue,'Feishu purpose'),source:path,line,variant:'feishu'})
    } else {
      push({table:'conflict-comparison',key:'externalValue',label:string(ternary.whenTrue,'Feishu conflict'),source:path,line,variant:'feishu_conflict'})
      push({table:'conflict-comparison',key:'externalValue',label:string(ternary.whenFalse,'source conflict'),source:path,line,variant:'source_conflict'})
    }
    return rows
  }
  throw Error(`${page.id}: finite generator has no source reader`)
}

function staticColumns(path, source) {
  const ast = parse(path, source)
  const out = new Map(), thOrdinals = new Map()
  const line = node => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
  const ancestor = (node, predicate) => {
    for (let parent = node.parent; parent; parent = parent.parent) if (predicate(parent)) return parent
    return null
  }
  const tableTag = node => ts.isJsxElement(node) && ['table', 'Table', 'DealTable'].includes(node.openingElement.tagName.getText(ast))
  function visit(node, inThead = false) {
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(ast)
      if (tag === 'th' && inThead) {
        const children = node.children.filter(child => ts.isJsxText(child) || ts.isJsxExpression(child))
        const label = children.map(child => ts.isJsxText(child) ? child.getText(ast).trim() : `{${child.expression?.getText(ast) ?? ''}}`).join('').trim()
        // Dynamic headings belong to finite generators or runtime state, not
        // this source-derived static-column inventory.
        if (label && children.every(ts.isJsxText)) {
          const at = line(node), ordinal = (thOrdinals.get(at) ?? 0) + 1
          thOrdinals.set(at, ordinal)
          const table = ancestor(node, tableTag)
          out.set(`th-position\u0000th@${at}:${ordinal}\u0000${at}`, {
            label: normalized(label), group: table && `table@${table.getStart(ast)}`,
            anchor: table && normalized(table.openingElement.getText(ast)).slice(0, 120),
          })
        }
      }
      inThead ||= tag === 'thead'
    }
    if (ts.isObjectLiteralExpression(node)) {
      const properties = Object.fromEntries(node.properties.filter(ts.isPropertyAssignment).filter(property => ts.isIdentifier(property.name)).map(property => [property.name.text, property.initializer]))
      const key = properties.key && ts.isStringLiteralLike(properties.key) ? properties.key.text : null
      const title = properties.title && ts.isStringLiteralLike(properties.title) ? properties.title.text : null
      const label = properties.label && ts.isStringLiteralLike(properties.label) ? properties.label.text : null
      const kind = properties.kind && ts.isStringLiteralLike(properties.kind) ? properties.kind.text : null
      const columns = ancestor(node, ts.isArrayLiteralExpression)
      const group = columns && `array@${columns.getStart(ast)}`
      const anchor = columns && normalized(columns.getText(ast)).slice(0, 120)
      if (key && title) out.set(`keyTitle\u0000${key}\u0000${line(node)}`, { label: title, group, anchor })
      if (label && kind) out.set(`literal-column\u0000${label}\u0000${line(node)}`, { label, sourceKind: kind, group, anchor })
    }
    ts.forEachChild(node, child => visit(child, inThead))
  }
  visit(ast)
  return out
}
export { staticColumns as catalogStaticColumnInventory }

const formdeskSettingsPanels = new Set(['customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'contracts', 'warehouses'])
const formdeskSettingsColumnsPath = 'frontend/apps/formdesk/src/features/settings/settingsTablePresentation.ts'
const formdeskSettingsViewPath = 'frontend/apps/formdesk/src/features/settings/SettingsWorkspace.tsx'
const staticIdentity = item => [item.table, item.key, item.label, item.source, item.line, item.kind, item.sourceKind ?? ''].join('\u0000')

function expectedFormdeskSettingsColumns(page, source) {
  const panel = page.id.slice('formdesk.'.length)
  if (!formdeskSettingsPanels.has(panel) && panel !== 'signing-presets') return null
  const viewSource = source(formdeskSettingsViewPath)
  if (viewSource === null) throw Error('FormDesk settings view source missing')
  const viewAst = parse(formdeskSettingsViewPath, viewSource)
  const branch = findNode(viewAst, node => ts.isConditionalExpression(node) &&
    node.condition.getText(viewAst).replace(/\s+/g, '') === "activePanel==='signingPresets'" &&
    findNode(node.whenTrue, child => ts.isCallExpression(child) && child.expression.getText(viewAst) === 'renderSigningPresetCards') &&
    findNode(node.whenFalse, child => ts.isJsxElement(child) && child.openingElement.tagName.getText(viewAst) === 'table'))
  const cardFunction = findNode(viewAst, node => ts.isFunctionDeclaration(node) && node.name?.text === 'renderSigningPresetCards')
  const cardList = cardFunction && findNode(cardFunction, node => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
    node.tagName.getText(viewAst) === 'div' && node.attributes.properties.some(attr => ts.isJsxAttribute(attr) &&
      attr.name.text === 'aria-label' && literal(attr.initializer) === '签章素材列表'))
  const tableMap = branch && findNode(branch.whenFalse, node => ts.isCallExpression(node) &&
    node.expression.getText(viewAst) === 'settingsTableColumns[activePanel].map' &&
    findNode(node, child => ts.isJsxOpeningElement(child) && child.tagName.getText(viewAst) === 'th'))
  if (!branch || !cardList || !tableMap || cardFunction && findNode(cardFunction, node => ts.isJsxOpeningElement(node) && node.tagName.getText(viewAst) === 'table'))
    throw Error('FormDesk settings card/table render branches changed')
  if (panel === 'signing-presets') return []

  const content = source(formdeskSettingsColumnsPath)
  if (content === null) throw Error('FormDesk settings column source missing')
  const ast = parse(formdeskSettingsColumnsPath, content)
  return array(property(variable(ast, 'settingsTableColumns'), panel), `settingsTableColumns.${panel}`).map(node => {
    const object = namedObject(node, `settingsTableColumns.${panel} column`)
    const label = string(property(object, 'label'), `${panel} label`)
    return {
      table:panel, key:label, label, source:formdeskSettingsColumnsPath,
      line:at(ast, node), kind:'literal-column', sourceKind:string(property(object, 'kind'), `${panel} kind`),
    }
  })
}

export function validateCatalogV2(catalog, { read, exists, reviewedAudit = audit }) {
  const errors = [], add = (rule, detail) => errors.push(`${rule}: ${detail}`)
  if (catalog?.schemaVersion !== 2) add('catalog.schema', 'schemaVersion must be 2')
  if (reviewedAudit?.review?.classification !== 'human-reviewed' || !isText(reviewedAudit.review.staticEvidence) ||
    !isText(reviewedAudit.review.limits)) add('catalog.review-method', 'classification is human-reviewed; static checks verify source evidence, not business semantics or runtime behavior')
  const sourceCache = new Map(), hashCache = new Map(), columnsCache = new Map()
  const source = path => {
    if (!safeSource(path) || !exists(path)) return null
    if (!sourceCache.has(path)) sourceCache.set(path, read(path).toString('utf8'))
    return sourceCache.get(path)
  }
  const importsCache = new Map()
  const importsFrom = path => {
    if (importsCache.has(path)) return importsCache.get(path)
    const content = source(path), targets = []
    if (content !== null) {
      for (const specifier of analysis(path, content).relativeImports) {
        const base = posix.normalize(posix.join(posix.dirname(path), specifier))
        const target = [base,`${base}.ts`,`${base}.tsx`,`${base}/index.ts`,`${base}/index.tsx`].find(item => source(item) !== null)
        if (target) targets.push(target)
      }
    }
    importsCache.set(path,targets)
    return targets
  }
  const reachable = (from,target) => {
    if (!safeSource(from) || !safeSource(target)) return false
    if (from === target) return source(from) !== null
    const scope = from.slice(0,from.indexOf('/src/')+5), seen = new Set(), pending = [from]
    while (pending.length) {
      const next = pending.pop()
      if (seen.has(next)) continue
      seen.add(next)
      for (const imported of importsFrom(next)) {
        if (imported === target) return true
        if (imported.startsWith(scope) && !seen.has(imported)) pending.push(imported)
      }
    }
    return false
  }
  const hasElement = proof => {
    const content = source(proof.source)
    if (!content || !isText(proof.element)) return false
    return analysis(proof.source, content).jsxElements.some(element => element.tag === proof.element &&
      (!proof.attribute || element.attributes.some(([name, value]) => name === proof.attribute && value === proof.value)))
  }
  const checkedSource = (item, label) => {
    if (!isObject(item) || !safeSource(item.source) || !hex(item.sourceSha256)) {
      add('catalog.source', `${label}: safe source and sha256 required`)
      return null
    }
    const content = source(item.source)
    if (content === null) add('catalog.source', `${label}: source missing: ${item.source}`)
    else {
      if (!hashCache.has(item.source)) hashCache.set(item.source, sha(content))
      if (hashCache.get(item.source) !== item.sourceSha256) add('catalog.source-sha', `${label}: stale source ${item.source}`)
    }
    return content
  }
  const columnsFor = path => {
    const content = source(path)
    if (content === null) return null
    if (!columnsCache.has(path)) {
      const cacheKey = `${path}\u0000${sha(content)}`
      if (!staticColumnCache.has(cacheKey)) staticColumnCache.set(cacheKey, staticColumns(path, content))
      columnsCache.set(path, staticColumnCache.get(cacheKey))
    }
    return columnsCache.get(path)
  }
  const actualIds = []
  for (const baseline of catalog?.appBaselines ?? []) {
    const app = baseline?.app
    const applicability = baseline?.listApplicability
    if (!isObject(applicability) || !['present', 'none'].includes(applicability.status) ||
      !isText(applicability.basis) || !Array.isArray(applicability.pageIds)) {
      add('catalog.applicability', `${app}: status, basis and pageIds required`)
      continue
    }
    const listIds = (baseline.pages ?? []).filter(page => page?.archetype === 'list').map(page => page.id)
    if (applicability.status === 'none' ? listIds.length || applicability.pageIds.length :
      !listIds.length || applicability.pageIds.length !== listIds.length ||
      applicability.pageIds.some(id => !listIds.includes(id))) add('catalog.applicability', `${app}: must enumerate exact list pages`)
    if (sha(JSON.stringify(applicability)) !== reviewedAudit.apps[app]) add('catalog.applicability-audit', `${app}: independently reviewed applicability changed`)
    for (const page of baseline.pages ?? []) {
      const id = page?.id
      actualIds.push(id)
      const expected = reviewedAudit.pages[id]
      if (!expected) { add('catalog.page-audit', `${id}: unaudited page`); continue }
      if (page.archetype === 'list') {
        const proof = expected.renderPath
        if (!isObject(proof) || !safeSource(proof.source) || !isText(proof.element) ||
          page.surface === 'table' && !['table','DataTable','Table','MatrixTable'].includes(proof.element) ||
          page.surface !== 'table' && (!isText(proof.attribute) || !isText(proof.value))) add('catalog.render-path', `${id}: reviewed table/list element proof required`)
        else if (!reachable(baseline.entry,page.entry) || !reachable(page.entry,proof.source) || !hasElement(proof) ||
          !page.urlProof?.some(item => reachable(baseline.entry,item.source))) add('catalog.render-path', `${id}: route alias, page component and list element must resolve through imports/source AST`)
      }
      if (!['archetype', 'surface', 'columns', 'columnBindings', 'listGroup'].every(key => Object.hasOwn(page, key))) add('catalog.page-fields', `${id}: v2 fields required`)
      if (!archetypes.has(page.archetype) || !surfaces.has(page.surface)) add('catalog.page-enum', `${id}: invalid archetype/surface`)
      if (page.archetype !== expected.archetype || page.surface !== expected.surface || page.listGroup !== expected.listGroup) add('catalog.page-audit', `${id}: page classification changed`)
      if (sha(JSON.stringify({
        surfaceException: page.surfaceException ?? null,
        conditionalSurface: page.conditionalSurface ?? null,
        routeAlias: page.routeAlias ?? null,
      })) !== expected.exceptionDigest) add('catalog.exception-audit', `${id}: exception/route evidence changed`)
      if (sha(JSON.stringify(page.dynamicColumnContract ?? null)) !== expected.dynamicDigest) add('catalog.dynamic-audit', `${id}: finite generator contract changed`)
      if (page.archetype === 'list' && !isText(page.listGroup) || page.archetype !== 'list' && page.listGroup !== null) add('catalog.list-group', `${id}: listGroup must match archetype`)
      const bindings = page.columnBindings
      if (!Array.isArray(bindings)) { add('catalog.bindings', `${id}: columnBindings must be an array`); continue }
      if (page.surface === 'table' && !bindings.length) add('catalog.bindings', `${id}: visible table requires column bindings`)
      if (page.archetype === 'list' && page.surface !== 'table') {
        const exception = page.surfaceException
        if (!isObject(exception) || exception.pageId !== id || !['current', 'reason', 'exitCondition', 'owner'].every(key => isText(exception[key]))) add('catalog.exception', `${id}: precise source-backed exception required`)
        else checkedSource(exception, `${id}.surfaceException`)
      }
      for (const optional of ['conditionalSurface', 'routeAlias']) if (page[optional]) checkedSource(page[optional], `${id}.${optional}`)
      if (!Array.isArray(page.columns) || page.columns.some(value => !semantics.has(value)) ||
        JSON.stringify(page.columns) !== JSON.stringify(uniq(bindings.map(binding => binding.semantic)))) add('catalog.columns', `${id}: exact deduplicated binding semantics required`)
      if (bindings.length !== expected.bindingCount || digest(bindings) !== expected.bindingDigest) add('catalog.binding-audit', `${id}: binding inventory differs from reviewed source inventory`)
      const finite = bindings.filter(binding => binding.kind === 'finite-generated')
      if (finite.length || page.dynamicColumnContract) {
        try {
          const sourceRows = expectedFinite(page, source)
          const declared = finite.map(finiteIdentity).sort(), derived = sourceRows.map(finiteIdentity).sort()
          if (JSON.stringify(declared) !== JSON.stringify(derived)) {
            const missing = derived.filter(item => !declared.includes(item))
            const invented = declared.filter(item => !derived.includes(item))
            add('catalog.dynamic-source', `${id}: ${missing.length} missing [${missing.slice(0,3).map(item => item.replaceAll('\u0000',' | ')).join('; ')}] and ${invented.length} invented/changed [${invented.slice(0,3).map(item => item.replaceAll('\u0000',' | ')).join('; ')}] finite columns`)
          }
          const derivedByIdentity = new Map(sourceRows.map(item => [finiteIdentity(item), item]))
          for (const binding of finite) {
            const actual = derivedByIdentity.get(finiteIdentity(binding))
            if (!actual) continue
            const {sourceType,unit} = actual
            const key = actual.metric ?? actual.key
            const forced = sourceType === 'date' ? 'businessDate' :
              sourceType === 'number' && unit?.includes('吨') ? 'quantity' :
              sourceType === 'number' && unit === '天' ? 'duration' :
              /QtyTon$/.test(key) ? 'quantity' : /RatePct$/.test(key) ? 'ratio' :
              /Count$/.test(key) ? 'quantity' : null
            if (forced && binding.semantic !== forced) add('catalog.binding-measure', `${id}/${binding.table}:${binding.key}: source type/unit requires ${forced}`)
          }
        } catch (error) { add('catalog.dynamic-source', `${id}: ${error.message}`) }
      }
      if (id?.startsWith('formdesk.')) {
        try {
          const sourceRows = expectedFormdeskSettingsColumns(page, source)
          if (sourceRows !== null) {
            const declared = bindings.map(staticIdentity).sort(), derived = sourceRows.map(staticIdentity).sort()
            if (JSON.stringify(declared) !== JSON.stringify(derived)) {
              const missing = derived.filter(item => !declared.includes(item))
              const foreign = declared.filter(item => !derived.includes(item))
              add('catalog.static-source', `${id}: ${missing.length} source columns missing, ${foreign.length} unrelated/changed bindings`)
            }
          }
        } catch (error) { add('catalog.static-source', `${id}: ${error.message}`) }
      }
      const seen = new Set()
      const staticGroups = new Map()
      for (const binding of bindings) {
        const label = `${id}/${binding?.table ?? '?'}:${binding?.key ?? '?'}`
        if (!isObject(binding) || !isText(binding.table) || !isText(binding.key) || !isText(binding.label) ||
          !semantics.has(binding.semantic) || !Number.isSafeInteger(binding.line) || binding.line < 1 ||
          !['th-position', 'keyTitle', 'literal-column', 'finite-generated'].includes(binding.kind)) {
          add('catalog.binding-schema', label)
          continue
        }
        const identity = `${binding.table}\u0000${binding.key}\u0000${binding.line}\u0000${binding.variant ?? ''}\u0000${binding.layout ?? ''}`
        if (seen.has(identity)) add('catalog.binding-duplicate', label)
        seen.add(identity)
        const content = checkedSource(binding, label)
        if (content === null) continue
        const lines = content.split(/\r?\n/)
        if (binding.line > lines.length) add('catalog.binding-line', label)
        if (binding.kind !== 'finite-generated') {
          const actual = columnsFor(binding.source).get(`${binding.kind}\u0000${binding.key}\u0000${binding.line}`)
          if (actual?.label !== binding.label || binding.kind === 'literal-column' && actual?.sourceKind !== binding.sourceKind) add('catalog.binding-source', `${label}: key/label is absent from source AST`)
          if (actual && !actual.group) add('catalog.static-scope', `${label}: static column has no table/array source container`)
          if (actual?.group) {
            const key = `${binding.source}\u0000${binding.kind}\u0000${actual.group}`
            if (!staticGroups.has(key)) staticGroups.set(key, { source:binding.source, kind:binding.kind, group:actual.group, declared:new Set() })
            staticGroups.get(key).declared.add(`${binding.kind}\u0000${binding.key}\u0000${binding.line}`)
          }
        }
        if (/QtyTon$/.test(binding.metric ?? binding.key) && binding.semantic !== 'quantity') add('catalog.binding-measure', `${label}: ton quantity cannot be another measure`)
        if (/Amount$/.test(binding.metric ?? binding.key) && binding.semantic !== 'amount') add('catalog.binding-measure', `${label}: amount cannot be another measure`)
      }
      const staticSelectors = expected.staticColumnContainers
      if (!Array.isArray(staticSelectors)) add('catalog.static-audit', `${id}: reviewed static container selectors required`)
      const selected = new Set()
      for (const selector of Array.isArray(staticSelectors) ? staticSelectors : []) {
        if (!isObject(selector) || !safeSource(selector.source) ||
          !['th-position', 'keyTitle', 'literal-column'].includes(selector.kind) ||
          !/^(table|array)@\d+$/.test(selector.group ?? '') || !isText(selector.anchor)) {
          add('catalog.static-audit', `${id}: invalid static container selector`)
          continue
        }
        const groupKey = `${selector.source}\u0000${selector.kind}\u0000${selector.group}`
        if (selected.has(groupKey)) { add('catalog.static-audit', `${id}: duplicate static container ${groupKey}`); continue }
        selected.add(groupKey)
        const inventory = columnsFor(selector.source)
        const expectedRows = inventory && [...inventory.entries()].filter(([key, value]) =>
          key.startsWith(`${selector.kind}\u0000`) && value.group === selector.group)
        if (!expectedRows?.length || expectedRows.some(([, value]) => value.anchor !== selector.anchor)) {
          add('catalog.static-source', `${id}: source container absent or anchor changed ${groupKey}`)
          continue
        }
        const declared = staticGroups.get(groupKey)?.declared ?? new Set()
        const missing = expectedRows.filter(([key]) => !declared.has(key))
        if (missing.length) add('catalog.static-source', `${id}: ${missing.length} unbound ${selector.kind} columns in ${selector.source} ${selector.group}`)
      }
      for (const groupKey of staticGroups.keys()) if (!selected.has(groupKey)) add('catalog.static-source', `${id}: binding belongs to unrelated source container ${groupKey}`)
      if (page.dynamicColumnContract) {
        const contract = page.dynamicColumnContract
        if (!['finite-server-field-factory', 'finite-catalog-fields', 'period-keyed-matrix', 'finite-plan-analysis', 'finite-role-label-projects'].includes(contract.kind)) add('catalog.dynamic-kind', id)
        checkedSource(contract, `${id}.dynamicColumnContract`)
        if (contract.frontendSource) checkedSource({source:contract.frontendSource,sourceSha256:contract.frontendSha256}, `${id}.dynamicColumnContract.frontend`)
        if (contract.labelSource) checkedSource({source:contract.labelSource,sourceSha256:contract.labelSha256}, `${id}.dynamicColumnContract.labels`)
        if (contract.kind === 'finite-server-field-factory' && bindings.some(item =>
          item.table === 'supply-period' && item.key !== `period:{periodKey}:${item.metric}` ||
          item.table === 'supply-cell' && item.key !== `cell:${item.metric}`)) add('catalog.dynamic-key', id)
        if (contract.kind === 'finite-catalog-fields' && bindings.some(item => item.variant && !contract.variants.includes(item.variant))) add('catalog.dynamic-key', id)
        if (contract.kind === 'period-keyed-matrix' && bindings.some(item => item.table === 'matrix-period' && item.key !== 'period:{periodKey}')) add('catalog.dynamic-key', id)
        if (contract.kind === 'finite-plan-analysis' && bindings.some(item => item.table === 'plan-pivot' && item.key.startsWith('pivot:') && item.key !== 'pivot:{dimensionValue}')) add('catalog.dynamic-key', id)
        if (contract.kind === 'finite-role-label-projects' && bindings.some(item => item.table === 'module-notes' && item.kind === 'finite-generated' && !contract.keys.includes(item.key))) add('catalog.dynamic-key', id)
      }
    }
  }
  // This scope is reviewed independently of the surviving bindings and page
  // selectors. A whole table cannot disappear from both catalog and audit
  // without leaving an uncovered AST container in one of these source files.
  const staticSources = reviewedAudit.staticSources
  if (!Array.isArray(staticSources) || staticSources.length !== 45 ||
    staticSources.some(path => !safeSource(path)) ||
    sha(JSON.stringify(staticSources)) !== 'a968da2437e8a7cb214f7b16cd96ba963a61ac7c1ddd2ffda84bed2b7a4ecabf') {
    add('catalog.static-coverage', 'the fixed 45-source static column audit scope changed')
  }
  const selectedStaticGroups = new Set()
  for (const page of Object.values(reviewedAudit.pages ?? {})) for (const selector of Array.isArray(page?.staticColumnContainers) ? page.staticColumnContainers : []) {
    if (safeSource(selector?.source) && ['th-position', 'keyTitle', 'literal-column'].includes(selector?.kind) &&
      /^(table|array)@\d+$/.test(selector?.group ?? '')) {
      selectedStaticGroups.add(`${selector.source}\u0000${selector.kind}\u0000${selector.group}`)
      if (!Array.isArray(staticSources) || !staticSources.includes(selector.source)) add('catalog.static-coverage', `selector source outside fixed audit scope: ${selector.source}`)
    }
  }
  const excludedStaticGroups = new Set()
  if (!Array.isArray(reviewedAudit.staticExclusions)) add('catalog.static-coverage', 'reviewed static exclusions must be an array')
  for (const exclusion of Array.isArray(reviewedAudit.staticExclusions) ? reviewedAudit.staticExclusions : []) {
    if (!isObject(exclusion) || !safeSource(exclusion.source) ||
      !['th-position', 'keyTitle', 'literal-column'].includes(exclusion.kind) ||
      !/^(table|array)@\d+$/.test(exclusion.group ?? '') ||
      !isText(exclusion.sourceAnchor) || !isText(exclusion.owner) || !isText(exclusion.reason) ||
      !Array.isArray(staticSources) || !staticSources.includes(exclusion.source)) {
      add('catalog.static-coverage', 'static exclusion requires source, kind, group, sourceAnchor, owner and reason in scope')
      continue
    }
    const key = `${exclusion.source}\u0000${exclusion.kind}\u0000${exclusion.group}`
    if (excludedStaticGroups.has(key) || selectedStaticGroups.has(key)) add('catalog.static-coverage', `duplicate or selected static exclusion ${key}`)
    excludedStaticGroups.add(key)
    const inventory = columnsFor(exclusion.source)
    if (!inventory || ![...inventory.entries()].some(([column, value]) =>
      column.startsWith(`${exclusion.kind}\u0000`) && value.group === exclusion.group && value.anchor === exclusion.sourceAnchor)) {
      add('catalog.static-coverage', `excluded source container absent or anchor changed ${key}`)
    }
  }
  for (const path of Array.isArray(staticSources) ? staticSources : []) {
    const inventory = columnsFor(path)
    if (!inventory) { add('catalog.static-coverage', `audited static source missing ${path}`); continue }
    const groups = new Set()
    for (const [column, value] of inventory) {
      if (!value.group) continue
      const kind = column.slice(0, column.indexOf('\u0000'))
      const key = `${path}\u0000${kind}\u0000${value.group}`
      if (!groups.has(key) && !selectedStaticGroups.has(key) && !excludedStaticGroups.has(key)) {
        add('catalog.static-coverage', `unbound source container ${key}: ${value.anchor}`)
      }
      groups.add(key)
    }
  }
  if (actualIds.length !== Object.keys(reviewedAudit.pages).length || new Set(actualIds).size !== actualIds.length ||
    actualIds.some(id => !Object.hasOwn(reviewedAudit.pages, id))) add('catalog.page-count', 'exact audited page set required')
  return errors
}
