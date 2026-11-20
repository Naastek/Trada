import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LEGACY_PLAN_NET_WEIGHT_EXPRESSION,
  LEGACY_PRIMARY_LINK_NAME_EXPRESSION,
  TRADA_BASE_TOKEN,
  TRADA_TABLES,
  UNIFIED_PLAN_NET_WEIGHT_EXPRESSION,
  UNIFIED_PRIMARY_LINK_NAME_EXPRESSION,
  buildBaselineSummary,
  buildMigrationOperations,
  buildRollbackOperations,
  buildStokaProductCodeMapping,
  buildUpdatedFolioFeishuConfig,
  encodeRecordCellPatch,
  formatProductFullName,
  pairProductsAndSkus,
  verifyMigratedBase,
} from './feishu-base-product-merge.mjs'

function makeRealisticFixture() {
  const productsFields = [
    { field_id: 'fldMzKoaje', field_name: '关联名称', type: 'formula', raw_type: 20, is_primary: true, expression: '[产品名称]' },
    { field_id: 'fldQTZR2d5', field_name: '产品名称', type: 'text', raw_type: 1 },
    { field_id: 'fldw5mXTG7', field_name: '品牌', type: 'text', raw_type: 1 },
    {
      field_id: 'fldGoLW845',
      field_name: '资料状态',
      type: 'select',
      raw_type: 3,
      property: { options: [{ name: '使用中', color: 10 }, { name: '停用', color: 4 }, { name: '正常', color: 0 }] },
    },
    { field_id: 'fldXcz4768', field_name: '产品规格', type: 'link', raw_type: 21, link_table: TRADA_TABLES.skus },
    { field_id: 'fldq2qtuGC', field_name: 'Folio ID', type: 'text', raw_type: 1 },
    { field_id: 'fldRVvUlHt', field_name: 'Folio编号', type: 'text', raw_type: 1 },
    { field_id: 'fldshVZduU', field_name: 'Folio版本', type: 'number', raw_type: 2 },
    { field_id: 'fld5gt48ap', field_name: 'Folio状态', type: 'text', raw_type: 1 },
    { field_id: 'fldSzG3QFE', field_name: '编号', type: 'auto_number', raw_type: 1005 },
  ]

  const skusFields = [
    { field_id: 'fldZ29HBCJ', field_name: '所属产品', type: 'link', raw_type: 21, link_table: TRADA_TABLES.products },
    { field_id: 'fldazKnxlw', field_name: '规格名称', type: 'text', raw_type: 1 },
    { field_id: 'fldUZFeyXg', field_name: '每包装净含量', type: 'number', raw_type: 2 },
    { field_id: 'fldWK96hEy', field_name: '计量单位', type: 'select', raw_type: 3 },
    { field_id: 'fldFQ2HWSO', field_name: '包装单位', type: 'select', raw_type: 3 },
    { field_id: 'fldZpAkcW9', field_name: '每包装净重', type: 'number', raw_type: 2 },
    { field_id: 'fldjc4Whwt', field_name: '净重单位', type: 'select', raw_type: 3 },
  ]

  const plansFields = [
    { field_id: 'flducv8QeZ', field_name: '计划 ID', type: 'text', raw_type: 1, is_primary: true },
    { field_id: 'fldDenbSq8', field_name: '客户', type: 'link', raw_type: 18, link_table: 'tblqVQhyaj8jfwnD' },
    { field_id: 'fldBehyuk0', field_name: 'Folio 产品', type: 'link', raw_type: 18, link_table: TRADA_TABLES.products },
    { field_id: 'fldGh1HB2b', field_name: 'Folio 仓库', type: 'link', raw_type: 18, link_table: 'tblYyGP1lRb4xY0V' },
    { field_id: 'fldMpyjBZ7', field_name: '日期', type: 'datetime', raw_type: 5 },
    { field_id: 'fld9JbRU5A', field_name: '数量', type: 'number', raw_type: 2 },
    { field_id: 'fldReeAxq0', field_name: '规格转化系数', type: 'text', raw_type: 1 },
    { field_id: 'fldfJOkqTe', field_name: '同步产品', type: 'formula', raw_type: 20, expression: 'IF(AND([Folio 产品].COUNTA()=1,[Folio 产品].[Folio状态].ARRAYJOIN("")="available"),[Folio 产品].[产品名称].ARRAYJOIN(""),"")' },
    { field_id: 'fldwLyyCtl', field_name: 'Folio 参考净重（kg/箱）', type: 'formula', raw_type: 20, expression: LEGACY_PLAN_NET_WEIGHT_EXPRESSION },
    { field_id: 'fldqjNroZ9', field_name: '每箱净重（kg）', type: 'formula', raw_type: 20 },
    { field_id: 'fld4nIt1U0', field_name: '计划重量（吨）', type: 'formula', raw_type: 20 },
  ]

  const ordersFields = [
    { field_id: 'fldCtmuzSn', field_name: '订单 ID', type: 'text', raw_type: 1, is_primary: true },
    { field_id: 'fldRXJtgUC', field_name: '产品', type: 'text', raw_type: 1 },
    { field_id: 'fldA1bXXsa', field_name: '数量', type: 'number', raw_type: 2 },
  ]

  const contractsFields = [
    { field_id: 'fldBSmzB2V', field_name: '关联名称', type: 'formula', raw_type: 20, is_primary: true },
    { field_id: 'fldcED93UK', field_name: '涉及产品', type: 'link', raw_type: 21, link_table: TRADA_TABLES.products },
  ]

  const pairs = [
    ['recP1', 'recS1', 'id-p1', 'FOL-P-000001', 'id-s1', 'FOL-S-000001', 'available', '黄维艺起酥油', '16 kg/箱', 16, 'kg', '箱', []],
    ['recP2', 'recS2', 'id-p2', 'FOL-P-000002', 'id-s2', 'FOL-S-000002', 'available', '1/4细薯', '12 kg', 12, 'kg', null, []],
    ['recP3', 'recS3', 'id-p3', 'FOL-P-000003', 'id-s3', 'FOL-S-000003', 'available', '紫维艺起酥油', '16 kg/箱', 16, 'kg', '箱', []],
    ['recP4', 'recS4', 'id-p4', 'FOL-P-000004', 'id-s4', 'FOL-S-000004', 'available', '新西兰两点水黄油', '25 kg/件', 25, 'kg', '件', []],
    ['recP5', 'recS5', 'id-p5', 'FOL-P-000005', 'id-s5', 'FOL-S-000005', 'available', '新西兰两点水奶粉', '25 kg/袋', 25, 'kg', '袋', []],
    ['recP6', 'recS6', 'id-p6', 'FOL-P-000006', 'id-s6', 'FOL-S-000006', 'archived', '奥尔良风味鸡腿排', '9.68 kg/箱', 9.68, 'kg', '箱', []],
    ['recP7', 'recS7', 'id-p7', 'FOL-P-000007', 'id-s7', 'FOL-S-000007', 'available', '3/8粗薯', '12 kg', 12, 'kg', null, ['正常']],
    ['recP8', 'recS8', 'id-p8', 'FOL-P-000008', 'id-s8', 'FOL-S-000008', 'available', '无盐黄油', '25 kg/箱', 25, 'kg', '箱', ['正常']],
  ]

  const productRecords = pairs.map(([pRec, sRec, pId, pCode, , , status, name, , , , , lifecycle]) => ({
    record_id: pRec,
    'Folio ID': pId,
    Folio编号: pCode,
    Folio版本: 6,
    Folio状态: status,
    产品名称: name,
    关联名称: name,
    产品规格: [{ id: sRec }],
    资料状态: lifecycle,
  }))

  const skuRecords = pairs.map(([pRec, sRec, , , sId, sCode, status, name, spec, amt, cUnit, pUnit]) => ({
    record_id: sRec,
    'Folio ID': sId,
    Folio编号: sCode,
    Folio版本: 7,
    Folio状态: status,
    所属产品: [{ id: pRec }],
    规格名称: spec,
    每包装净含量: amt,
    计量单位: [cUnit],
    包装单位: pUnit ? [pUnit] : [],
    每包装净重: amt,
    净重单位: ['kg'],
    原规格描述: spec,
    原代码及来源线索: `clue:${pCodeFor(sCode)}`,
    规格与换算依据: pUnit ? `${name} ${spec}` : null,
  }))

  // 42 plans matching production totals: 18 黄维艺 + 24 紫维艺, total boxes = 1,186,718, total tons = 18,987.488
  const planRecords = []
  const boxesPerYellow = [65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928, 65928 - 18 * 1000]
  // Build exact 42 plan records totaling 1,186,718 boxes
  const yellowBoxes = Array(18).fill(25000)
  const purpleBoxes = Array(24).fill(30000)
  // 18*25000 + 24*30000 = 450,000 + 720,000 = 1,170,000 -> add remaining 16,718 to last row
  purpleBoxes[23] += 16718
  for (let i = 0; i < 18; i++) {
    const b = yellowBoxes[i]
    planRecords.push({
      record_id: `recPlanY${i + 1}`,
      '计划 ID': `PLAN-Y-${i + 1}`,
      '原飞书记录 ID': `oldY${i + 1}`,
      日期: '2026-09-01T00:00:00.000+08:00',
      数量: b,
      规格转化系数: '16',
      'Folio 参考净重（kg/箱）': '16',
      '每箱净重（kg）': '16',
      '计划重量（吨）': String(Number(((b * 16) / 1000).toFixed(3))),
      同步产品: '黄维艺起酥油',
      同步客户: '塔斯汀',
      同步仓库: '重庆仓',
      'Folio 产品': [{ id: 'recP1' }],
      客户: [{ id: 'recC1' }],
      'Folio 仓库': [{ id: 'recW1' }],
    })
  }
  for (let i = 0; i < 24; i++) {
    const b = purpleBoxes[i]
    planRecords.push({
      record_id: `recPlanP${i + 1}`,
      '计划 ID': `PLAN-P-${i + 1}`,
      '原飞书记录 ID': `oldP${i + 1}`,
      日期: '2026-10-01T00:00:00.000+08:00',
      数量: b,
      规格转化系数: '16',
      'Folio 参考净重（kg/箱）': '16',
      '每箱净重（kg）': '16',
      '计划重量（吨）': String(Number(((b * 16) / 1000).toFixed(3))),
      同步产品: '紫维艺起酥油',
      同步客户: '正新集团',
      同步仓库: '上海仓',
      'Folio 产品': [{ id: 'recP3' }],
      客户: [{ id: 'recC2' }],
      'Folio 仓库': [{ id: 'recW2' }],
    })
  }
  void boxesPerYellow

  return {
    base_token: TRADA_BASE_TOKEN,
    tables: {
      [TRADA_TABLES.products]: { name: 'Folio｜产品', fields: productsFields, views: [], records: productRecords },
      [TRADA_TABLES.skus]: { name: 'Folio｜产品规格', fields: skusFields, views: [], records: skuRecords },
      [TRADA_TABLES.plans]: { name: 'Stoka｜计划', fields: plansFields, views: [], records: planRecords },
      [TRADA_TABLES.orders]: { name: 'Stoka｜订单履约明细', fields: ordersFields, views: [], records: [] },
      [TRADA_TABLES.contracts]: { name: 'Richer｜合同资料', fields: contractsFields, views: [], records: [] },
    },
  }
}

function pCodeFor(s) { return s }

function applyOperationsInMemory(state, operations) {
  const next = structuredClone(state)
  let seq = 100
  for (const op of operations) {
    const tbl = next.tables[op.tableId]
    if (op.kind === 'field_create') {
      for (const fld of op.fields) {
        seq += 1
        tbl.fields.push({
          field_id: `fldNew${seq}`,
          field_name: fld.name,
          type: fld.type,
          expression: fld.expression,
          link_table: fld.link_table,
          property: fld.options ? { options: fld.options } : fld.link_table ? { table_id: fld.link_table } : null,
        })
      }
    } else if (op.kind === 'field_update') {
      const target = tbl.fields.find((f) => (f.field_id ?? f.id) === op.fieldId)
      target.field_name = op.payload.name
      if (op.payload.options) target.property = { ...(target.property ?? {}), options: op.payload.options }
      if (op.payload.expression) target.expression = op.payload.expression
    } else if (op.kind === 'record_update') {
      const rec = tbl.records.find((r) => r.record_id === op.recordId)
      const encoded = encodeRecordCellPatch(op.fields)
      for (const [k, v] of Object.entries(encoded)) {
        rec[k] = v === null ? (['计量单位', '包装单位', '净重单位', '资料状态'].includes(k) ? [] : null) : v
      }
      for (const selectCol of ['计量单位', '包装单位', '净重单位', '资料状态']) {
        if (rec[selectCol] === undefined) rec[selectCol] = []
      }
    }
  }
  // Simulate Feishu formula recalculation on products & plans
  const productsById = new Map(next.tables[TRADA_TABLES.products].records.map((r) => [r.record_id, r]))
  const linkNameField = next.tables[TRADA_TABLES.products].fields.find((f) => f.field_name === '关联名称')
  for (const prod of productsById.values()) {
    prod['关联名称'] = linkNameField.expression.includes('产品全名')
      ? (prod['产品全名'] || prod['产品名称'])
      : prod['产品名称']
  }
  const hasSyncCode = next.tables[TRADA_TABLES.plans].fields.some((f) => f.field_name === '同步产品编号')
  for (const plan of next.tables[TRADA_TABLES.plans].records) {
    const prod = productsById.get(plan['Folio 产品'][0].id)
    if (hasSyncCode) plan['同步产品编号'] = prod['Folio编号']
    plan['Folio 参考净重（kg/箱）'] = String(prod['每包装净重'] ?? '')
  }
  return next
}

test('baseline pairing & summary captures 8 pairs, 1 archived, 2 missing package units, and 42 plans totaling 18987.488 tons', () => {
  const baseline = makeRealisticFixture()
  const summary = buildBaselineSummary(baseline)
  assert.equal(summary.productsCount, 8)
  assert.equal(summary.skusCount, 8)
  assert.equal(summary.pairedCount, 8)
  assert.equal(summary.archivedCount, 1)
  assert.equal(summary.missingPackageUnitCount, 2)
  assert.equal(summary.plansCount, 42)
  assert.equal(summary.plansTotalBoxes, 1186718)
  assert.equal(summary.plansTotalTons, 18987.488)
})

test('pairProductsAndSkus fails closed on missing/duplicate SKU links and mismatched back-links', () => {
  const baseline = makeRealisticFixture()
  const products = structuredClone(baseline.tables[TRADA_TABLES.products].records)
  const skus = structuredClone(baseline.tables[TRADA_TABLES.skus].records)

  products[0]['产品规格'] = []
  assert.throws(() => pairProductsAndSkus(products, skus), /关联规格数量为 0/)

  const baseline2 = makeRealisticFixture()
  const products2 = structuredClone(baseline2.tables[TRADA_TABLES.products].records)
  const skus2 = structuredClone(baseline2.tables[TRADA_TABLES.skus].records)
  skus2[0]['所属产品'] = [{ id: products2[1].record_id }]
  assert.throws(() => pairProductsAndSkus(products2, skus2), /所属产品反向关联不一致/)
})

test('migration is idempotent, preserves 2 null package units & 42 plan weights, and passes post-migration verification', () => {
  const baseline = makeRealisticFixture()
  const plan = buildMigrationOperations(baseline, baseline)
  assert.ok(plan.operations.length > 0)
  const orderFormulas = plan.operations.filter(op => op.tableId === TRADA_TABLES.orders && op.kind === 'field_create')
    .flatMap(op => op.fields.map(field => field.name))
  assert.ok(!orderFormulas.includes('同步 Folio 产品编号'))
  assert.ok(!orderFormulas.includes('同步产品'))
  assert.ok(!orderFormulas.includes('同步产品编号'))


  const migrated = applyOperationsInMemory(baseline, plan.operations)
  const verification = verifyMigratedBase(migrated, baseline)
  assert.equal(verification.ok, true, verification.errors.join('; '))
  assert.deepEqual(verification.verified, {
    products: 8,
    plans: 42,
    plansTotalBoxes: 1186718,
    plansTotalTons: 18987.488,
    orders: 0,
    contracts: 0,
  })

  // Missing package units must remain empty (never guessed as 箱)
  const potato1 = migrated.tables[TRADA_TABLES.products].records.find((r) => r['Folio编号'] === 'FOL-P-000002')
  assert.deepEqual(potato1['包装单位'], [])
  assert.equal(potato1['产品全名'], '1/4细薯 12KG')
  assert.equal(potato1['关联名称'], '1/4细薯 12KG')

  // Archived product has 归档 status
  const archived = migrated.tables[TRADA_TABLES.products].records.find((r) => r['Folio编号'] === 'FOL-P-000006')
  assert.deepEqual(archived['资料状态'], ['归档'])

  // Re-running migration on already-migrated base produces zero operations
  const rerun = buildMigrationOperations(migrated, baseline)
  assert.equal(rerun.operations.length, 0)
})

test('verifyMigratedBase fails closed if plan weights drift, legacy SKU link remains in formula, or package unit is guessed', () => {
  const baseline = makeRealisticFixture()
  const plan = buildMigrationOperations(baseline, baseline)
  const migrated = applyOperationsInMemory(baseline, plan.operations)

  const brokenFormula = structuredClone(migrated)
  brokenFormula.tables[TRADA_TABLES.plans].fields.find((f) => f.field_name === 'Folio 参考净重（kg/箱）').expression = LEGACY_PLAN_NET_WEIGHT_EXPRESSION
  assert.equal(verifyMigratedBase(brokenFormula, baseline).ok, false)

  const guessedUnit = structuredClone(migrated)
  guessedUnit.tables[TRADA_TABLES.products].records.find((r) => r['Folio编号'] === 'FOL-P-000002')['包装单位'] = ['箱']
  assert.equal(verifyMigratedBase(guessedUnit, baseline).ok, false)

  const driftedPlan = structuredClone(migrated)
  driftedPlan.tables[TRADA_TABLES.plans].records[0]['计划重量（吨）'] = '999.999'
  assert.equal(verifyMigratedBase(driftedPlan, baseline).ok, false)
})

test('rollback restores legacy link-name and plan-net-weight formulas idempotently without losing records', () => {
  const baseline = makeRealisticFixture()
  const plan = buildMigrationOperations(baseline, baseline)
  const migrated = applyOperationsInMemory(baseline, plan.operations)

  const rollbackOps = buildRollbackOperations(migrated, baseline)
  assert.equal(rollbackOps.length, 2)
  assert.equal(rollbackOps[0].payload.expression, LEGACY_PRIMARY_LINK_NAME_EXPRESSION)
  assert.equal(rollbackOps[1].payload.expression, LEGACY_PLAN_NET_WEIGHT_EXPRESSION)

  const rolledBack = applyOperationsInMemory(migrated, rollbackOps)
  assert.equal(rolledBack.tables[TRADA_TABLES.products].records[0]['关联名称'], '黄维艺起酥油')
  assert.equal(rolledBack.tables[TRADA_TABLES.plans].records.length, 42)
  assert.equal(buildRollbackOperations(rolledBack, baseline).length, 0)

  // Can also re-apply cleanly after rollback
  const reapply = buildMigrationOperations(rolledBack, baseline)
  assert.equal(reapply.operations.length, 2)
  assert.equal(reapply.operations[0].payload.expression, UNIFIED_PRIMARY_LINK_NAME_EXPRESSION)
  assert.equal(reapply.operations[1].payload.expression, UNIFIED_PLAN_NET_WEIGHT_EXPRESSION)
})

test('encodeRecordCellPatch, catalog overrides, Folio Feishu config, and Stoka code mapping behave deterministically', () => {
  assert.deepEqual(encodeRecordCellPatch({ 产品全名: '黄维艺起酥油 16 kg/箱', 每包装净重: 16, 计量单位: 'kg', 包装单位: null }), {
    产品全名: '黄维艺起酥油 16 kg/箱',
    每包装净重: 16,
    计量单位: ['kg'],
    包装单位: null,
  })
  assert.equal(formatProductFullName('黄维艺起酥油', { contentAmount: 16, contentUnit: 'kg', packageUnit: '箱' }), '黄维艺起酥油 16KG/箱')
  assert.equal(formatProductFullName('待补产品', { specification: '待完善规格' }), '待补产品')

  const baseline = makeRealisticFixture()
  const catalogOverride = {
    records: [
      { id: 'id-p1', fields: { 产品全名: '黄维艺起酥油 16KG/箱', 规格名称: '16 kg/箱' } },
    ],
  }
  const pairs = pairProductsAndSkus(
    baseline.tables[TRADA_TABLES.products].records,
    baseline.tables[TRADA_TABLES.skus].records,
    catalogOverride,
  )
  assert.equal(pairs[0].mergedFields['产品全名'], '黄维艺起酥油 16KG/箱')

  const stokaMap = buildStokaProductCodeMapping(pairs, { 黄维艺起酥油: 'SKU-001', 紫维艺起酥油: 'SKU-002' })
  assert.deepEqual(stokaMap, { 'FOL-P-000001': 'SKU-001', 'FOL-P-000003': 'SKU-002' })
  assert.throws(() => buildStokaProductCodeMapping(pairs, { 未知产品: 'SKU-999' }), /无对应记录/)

  const plan = buildMigrationOperations(baseline, baseline)
  const migrated = applyOperationsInMemory(baseline, plan.operations)
  const updatedConfig = buildUpdatedFolioFeishuConfig({
    appToken: TRADA_BASE_TOKEN,
    tables: {
      groups: { tableId: 'tblG', codeFieldId: 'fld1', fields: {} },
      entities: { tableId: 'tblE', codeFieldId: 'fld2', fields: {} },
      products: { tableId: TRADA_TABLES.products, codeFieldId: 'fldSzG3QFE', fields: { 产品名称: 'fldQTZR2d5' } },
      skus: { tableId: TRADA_TABLES.skus, codeFieldId: 'fld2E7HKtb', fields: {} },
      locations: { tableId: 'tblL', codeFieldId: 'fld3', fields: {} },
    },
  }, migrated.tables[TRADA_TABLES.products].fields, { dropSkus: true })
  assert.equal(updatedConfig.tables.skus, undefined)
  assert.ok(updatedConfig.tables.products.fields['产品全名'])
  assert.ok(updatedConfig.tables.products.fields['净重单位'])
})
