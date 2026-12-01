import { describe, expect, it } from 'vitest'
import { normalizeInvoiceText } from './invoiceTextNormalizer.js'
import { builtInRuleSet, classify, effectiveItemTypes, effectiveRules, extractInvoiceLineItems, MAX_CLASSIFICATION_TEXT_CHARS, REVIEW_DIR, UNREADABLE_DIR } from './ruleEngine.js'

const rules = builtInRuleSet()
const testClassify = (text: string, filename = 'invoice.pdf') => classify(text, filename, filename, rules)
const financialPolicyCategories = ['差旅费', '交通费', '招待费', '团建费', '通讯费', '快递费', '固定资产', '产品测试', '车辆费', '其他']

describe('invoice classification engine', () => {
  it('uses the current financial policy categories in the required order', () => {
    expect(rules.categories.map((category) => category.name)).toEqual(financialPolicyCategories)
    expect(new Set(rules.item_types.flatMap((itemType) => [itemType.default_category, ...(itemType.context_categories ?? [])]))).toEqual(new Set(financialPolicyCategories))
    expect(new Set(rules.context_resolvers.map((resolver) => resolver.category))).toEqual(new Set(['差旅费', '交通费', '招待费', '团建费', '产品测试']))
  })

  it('classifies the newly explicit communications and product testing categories', () => {
    expect(testClassify('手机话费')).toMatchObject({ category: '通讯费', status: '已分类' })
    expect(testClassify('产品测试 样品采购')).toMatchObject({ category: '产品测试', status: '已分类' })
  })

  it('recognizes a railway electronic ticket from stable OCR fields when its title is corrupted', () => {
    const railwayOcrText = '电子发票硐荣略了宣票 发票号码26449123471000331072 广州北 G6102 郴州西 02车04D号 一等座 票价芳261.00 电子客票号2347173086071697756502026 买票请到12306'
    expect(testClassify(railwayOcrText)).toMatchObject({
      category: '差旅费',
      status: '已分类',
      matched_keywords: ['铁路电子客票'],
    })
    expect(testClassify('12306 客服提醒 票价 261.00')).not.toMatchObject({ category: '差旅费', status: '已分类' })
    expect(testClassify('12306 出行提醒 G6102 票价 261.00')).not.toMatchObject({ category: '差旅费', status: '已分类' })
    expect(testClassify('铁路行程单 电子客票号2347173086071697756502026 12306 G6102 02车04D号 一等座 票价261.00')).not.toMatchObject({ matched_keywords: ['铁路电子客票'] })
    expect(testClassify('发票号码26449123471000331072 电子客票号2347173086071697756502026 g6102 02车04d号 票价261.00')).toMatchObject({
      category: '差旅费',
      status: '已分类',
      matched_keywords: ['铁路电子客票'],
    })
    expect(testClassify(
      `12306 G6102 ${'铁路购票服务说明'.repeat(12)}`,
      '26449123471000331072-电子发票.pdf',
    )).not.toMatchObject({ matched_keywords: ['铁路电子客票'] })
    expect(testClassify(
      '12306 G6102 02车04D号 票价261.00',
      '电子发票.pdf',
    )).not.toMatchObject({ matched_keywords: ['铁路电子客票'] })
    expect(testClassify(
      '电子发票 发票号码26449123471000331072 铁路行程单 电子客票号2347173086071697756502026 12306 G6102 02车04D号 一等座 票价261.00',
      '26449123471000331072-电子发票.pdf',
    )).not.toMatchObject({ matched_keywords: ['铁路电子客票'] })
  })

  it('classifies a sparse 12306 text layer as travel without a descriptive filename', () => {
    const sparseRailwayText = '12306 95306 :26319166100009690312 Shanghaihongqiao G1822 Shangqiu 2026 07 18 15:32 16 05C :373.00 5001021995****4073 :6610074086071995850862026 :91310112MACXFTQ993 :2026 07 25'

    expect(testClassify(sparseRailwayText, '26319166100009690312.pdf')).toMatchObject({
      category: '差旅费',
      status: '已分类',
      matched_keywords: ['铁路电子客票'],
    })
  })

  it.each([
    ['26000000000000000001.pdf', '12306 95306 :26000000000000000001 Shanghaihongqiao G1822 Shangqiu 16 05C :373.00 :6600000000000000000000001'],
    ['26000000000000000002.pdf', '12306 95306 :26000000000000000002 Shangqiu G861 Zhengzhoudong 03 09C :89.00 :6600000000000000000000002'],
    ['26000000000000000003.pdf', '12306 95306 :26000000000000000003 Changshanan G232 Nanchangxi 03 03C :37.50 :6600000000000000000000003'],
    ['26000000000000000004.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000004 汉口 G1042 长沙南 06车16C号 二等座 票价: 电子客票号6600000000000000000000004 买票请到12306 发货请到95306 212.00'],
    ['26000000000000000005.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000005 郑州东 G317 长沙南 16车12B号 二等座 票价: 电子客票号6600000000000000000000005 买票请到12306 发货请到95306 448.00'],
    ['26000000000000000006 2.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000006 长沙南 G1370 上海虹桥 15车08D号 二等座 票价: 电子客票号6600000000000000000000006 买票请到12306 发货请到95306 570.00'],
    ['26000000000000000007.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000007 长沙南 G1156 汉口 14车16D号 二等座 票价: 电子客票号6600000000000000000000007 买票请到12306 发货请到95306 202.00'],
  ])('classifies downloaded railway variant %s as travel', (filename, text) => {
    expect(testClassify(text, filename)).toMatchObject({ category: '差旅费', status: '已分类', matched_keywords: ['铁路电子客票'] })
  })

  it('classifies a non-context-sensitive item type to its default category', () => {
    const result = testClassify('快递服务')
    expect(result).toMatchObject({ category: '快递费', status: '已分类', confidence: '中', matched_keywords: ['快递服务'], candidates: ['快递费'], reason: '命中开票项目默认规则' })
  })

  it('uses a context-sensitive item type default when no resolver matches', () => {
    expect(testClassify('住宿').category).toBe('差旅费')
  })

  it('uses one matching business-purpose resolver to override a context-sensitive item type', () => {
    const result = testClassify('客户接待 住宿')
    expect(result.category).toBe('招待费')
    expect(result.reason).toBe('业务用途关键词已确定分类：客户、接待')
  })

  it('applies only the context categories allowed by the matched item type', () => {
    expect(testClassify('餐饮服务 外出单')).toMatchObject({ category: '招待费', reason: '命中开票项目默认规则' })
    expect(testClassify('餐饮服务 出差')).toMatchObject({ category: '差旅费', reason: '业务用途关键词已确定分类：出差' })
  })

  it('classifies meal allowance wording as travel expenses', () => {
    expect(testClassify('餐补')).toMatchObject({ category: '差旅费', status: '已分类', matched_keywords: ['餐补'] })
    expect(testClassify('餐 补')).toMatchObject({ category: '差旅费', status: '已分类', matched_keywords: ['餐补'] })
    expect(testClassify('餐补 餐饮服务')).toMatchObject({ category: '差旅费', status: '已分类' })
    for (const conflictingText of ['餐补 团建', '餐补 产品测试', '餐补 快递服务', '餐补 招待', '餐补 行程单']) {
      expect(testClassify(conflictingText)).toMatchObject({ category: '差旅费', status: '已分类', reason: '餐补字样优先确定分类：差旅费' })
    }
    expect(classify('餐补 产品测试', 'invoice.pdf', 'invoice.pdf', rules, ['产品测试'])).toMatchObject({ category: '差旅费', status: '已分类' })
  })

  it('keeps meal allowance as a financial-policy priority signal when a custom item claims the keyword', () => {
    const customRules = builtInRuleSet()
    customRules.item_types = effectiveItemTypes([{
      original_key: '自定义餐补',
      key: '自定义餐补',
      default_category: '招待费',
      context_sensitive: false,
      context_categories: [],
      keywords: ['餐补'],
      note: '',
    }])

    expect(classify('餐补', 'invoice.pdf', 'test', customRules)).toMatchObject({ category: '差旅费', status: '已分类', reason: '餐补字样优先确定分类：差旅费' })
  })

  it('produces the same classification for identical content regardless of filename', () => {
    const text = '餐饮服务 物流辅助服务'
    const misleadingName = classify(text, '餐补2.pdf', 'test', rules)
    const neutralName = classify(text, '普通发票.pdf', 'test', rules)
    expect(misleadingName).toMatchObject({
      category: neutralName.category,
      status: neutralName.status,
      confidence: neutralName.confidence,
      matched_keywords: neutralName.matched_keywords,
      candidates: neutralName.candidates,
      reason: neutralName.reason,
    })
  })

  it('sends a multi-match context override to review instead of falling back to the default category', () => {
    expect(testClassify('活动费 产品测试 员工活动')).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      confidence: '低',
      candidates: expect.arrayContaining(['产品测试', '团建费']),
      reason: '业务用途关键词命中多个允许分类，需要人工确认',
    })
  })

  it('uses explicit context targets saved on a custom item type', () => {
    const customRules = { ...rules, item_types: effectiveItemTypes([{
      key: '自定义上下文项目',
      default_category: '招待费',
      context_sensitive: true,
      context_categories: ['产品测试'],
      keywords: ['自定义上下文关键词'],
    }]) }
    expect(classify('自定义上下文关键词 产品测试', 'invoice.pdf', 'invoice.pdf', customRules)).toMatchObject({
      category: '产品测试',
      reason: '业务用途关键词已确定分类：产品测试',
    })
  })

  it('remaps context resolver categories through built-in category renames', () => {
    const renamedRules = effectiveRules([{ original_name: '招待费', name: '商务接待', form: '费用报销', required_attachments: [] }])
    expect(classify('客户接待 住宿', 'invoice.pdf', 'invoice.pdf', renamedRules)).toMatchObject({ category: '商务接待' })
  })

  it('routes an equivalent built-in result into a user-created category folder', () => {
    expect(classify('客户接待 住宿', 'invoice.pdf', 'invoice.pdf', rules, ['招待费'])).toMatchObject({
      category: '招待费',
      status: '已分类',
      candidates: ['招待费'],
      reason: '匹配用户创建的分类文件夹：招待费',
    })
  })

  it('uses a user-created category folder name as a direct classification signal', () => {
    expect(classify('云服务费', 'invoice.pdf', 'invoice.pdf', rules, ['云服务费'])).toMatchObject({
      category: '云服务费',
      status: '已分类',
      matched_keywords: ['云服务费'],
      candidates: ['云服务费'],
      reason: '匹配用户创建的分类文件夹：云服务费',
    })
  })

  it('does not classify an unreadable invoice from its filename alone', () => {
    expect(classify('', 'hospitality.pdf', 'hospitality.pdf', rules, ['hospitality'])).toMatchObject({
      category: UNREADABLE_DIR,
      status: '待确认',
      confidence: '无',
    })
  })

  it('never uses a misleading filename as invoice classification evidence', () => {
    expect(classify('增值税电子普通发票', '餐饮服务.pdf', '餐饮服务.pdf', rules)).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      matched_keywords: [],
    })
  })

  it('does not let short or generic folder names override stronger invoice rules', () => {
    expect(classify('增值税电子普通发票 餐饮服务', 'invoice.pdf', 'invoice.pdf', rules, ['发票'])).toMatchObject({ category: '招待费' })
    expect(classify('交通银行 手续费', 'invoice.pdf', 'invoice.pdf', rules, ['交通费'])).not.toMatchObject({ category: '交通费', status: '已分类' })
    expect(classify('增值税电子普通发票', 'invoice.pdf', 'invoice.pdf', rules, ['税费'])).not.toMatchObject({ category: '税费', status: '已分类' })
  })

  it('does not treat the standard taxpayer identity label as a tax-expense signal', () => {
    expect(testClassify('购买方 统一社会信用代码/纳税人识别号 销售方 统一社会信用代码/纳税人识别号 *交通运输服务*客运服务费')).toMatchObject({
      category: '交通费',
      status: '已分类',
      matched_keywords: ['客运服务费'],
    })
  })

  it('requires review when multiple user-created category folders match', () => {
    expect(classify('客户接待 住宿', 'invoice.pdf', 'invoice.pdf', rules, ['招待费', '客户招待费'])).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      confidence: '低',
      candidates: ['客户招待费', '招待费'],
      reason: '多个用户分类文件夹同时匹配，需要人工确认',
    })
  })

  it('requires review when item types tie across effective categories', () => {
    const result = testClassify('培训费 快递费')
    expect(result).toMatchObject({ category: REVIEW_DIR, status: '待确认', confidence: '低', matched_keywords: ['培训费', '快递费'], candidates: ['其他', '快递费'], reason: '多个费用类别得分相同，需要结合业务用途确认' })
  })

  it('lets a custom item type take ownership of a bundled keyword', () => {
    const customRules = builtInRuleSet()
    customRules.item_types = effectiveItemTypes([{
      original_key: '车辆相关费用',
      key: '车辆相关费用',
      default_category: '车辆费',
      context_sensitive: false,
      context_categories: [],
      keywords: ['通行费', '停车费'],
      note: '用户调整过的制度项目',
    }, {
      original_key: '高速费',
      key: '高速费',
      default_category: '交通费',
      context_sensitive: false,
      context_categories: [],
      keywords: ['通行费'],
      note: '',
    }])

    expect(customRules.item_types.find((itemType) => itemType.key === '车辆相关费用')?.keywords).not.toContain('通行费')
    expect(customRules.item_types.find((itemType) => itemType.key === '车辆相关费用')?.keywords).toContain('停车费')
    expect(classify('收费公路通行费电子发票', '通行费.pdf', 'test', customRules)).toMatchObject({
      category: '交通费',
      status: '已分类',
      matched_keywords: ['通行费'],
      candidates: ['交通费'],
    })
    expect(classify('增值税电子普通发票 车牌号 粤A12345 车辆类型 小型车 通行日期起 2026-07-01 通行日期止 2026-07-01', 'invoice.pdf', 'test', customRules)).toMatchObject({
      category: '交通费',
      status: '已分类',
      matched_keywords: ['通行费'],
      candidates: ['交通费'],
    })
    expect(classify('增值税电子普通发票 车牌号 粤A12345 车辆类型 小型车 通行日期起 2026-07-01', 'invoice.pdf', 'test', customRules)).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      matched_keywords: [],
    })
  })

  it('follows the active toll keyword owner when rules are deleted or reset', () => {
    const tollStructure = '增值税电子普通发票 车牌号 粤A12345 车辆类型 小型车 通行日期起 2026-07-01 通行日期止 2026-07-01'
    const deletedBuiltInRules = { ...rules, item_types: effectiveItemTypes([{
      original_key: '车辆相关费用',
      key: '车辆相关费用',
      default_category: '车辆费',
      context_sensitive: false,
      context_categories: [],
      keywords: [],
      note: '已删除',
    }]) }
    expect(classify(tollStructure, 'invoice.pdf', 'test', deletedBuiltInRules)).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      matched_keywords: [],
    })

    const customOwnerRules = { ...rules, item_types: effectiveItemTypes([{
      original_key: '高速费',
      key: '高速费',
      default_category: '交通费',
      context_sensitive: false,
      context_categories: [],
      keywords: ['通行费'],
      note: '',
    }]) }
    expect(classify(tollStructure, 'invoice.pdf', 'test', customOwnerRules)).toMatchObject({ category: '交通费', status: '已分类' })

    const resetOrCustomDeletedRules = { ...rules, item_types: effectiveItemTypes([]) }
    expect(classify(tollStructure, 'invoice.pdf', 'test', resetOrCustomDeletedRules)).toMatchObject({ category: '车辆费', status: '已分类' })
  })

  it('keeps unrelated equal-score keywords in manual review regardless of keyword length', () => {
    expect(testClassify('培训费 快递服务')).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      confidence: '低',
      matched_keywords: ['培训费', '快递服务'],
      candidates: ['其他', '快递费'],
      reason: '多个费用类别得分相同，需要结合业务用途确认',
    })
  })

  it('suppresses nested keyword hits before scoring while retaining standalone shorter hits', () => {
    expect(testClassify('机动车保险 出差')).toMatchObject({ category: '车辆费', status: '已分类', matched_keywords: ['机动车保险'], candidates: ['车辆费'] })
    expect(testClassify('机动车保险 动车')).toMatchObject({ category: REVIEW_DIR, status: '待确认', matched_keywords: ['动车', '机动车保险'], candidates: ['差旅费', '车辆费'] })
    expect(testClassify('机动车保险 动车 出差')).toMatchObject({ category: '差旅费', status: '已分类', matched_keywords: ['出差', '动车'], candidates: ['差旅费'] })
  })

  it('bounds repeated-keyword classification while preserving its result', () => {
    const text = '快递服务'.repeat(262_144)
    const startedAt = performance.now()
    const result = testClassify(text)
    expect(performance.now() - startedAt).toBeLessThan(2_000)
    expect(result).toMatchObject({ category: '快递费', status: '已分类', matched_keywords: ['快递服务'], text_chars: text.length })
    expect(text.length).toBeGreaterThan(MAX_CLASSIFICATION_TEXT_CHARS)
  })

  it('classifies bare travel wording through the traffic-ticket item type', () => {
    expect(testClassify('出差')).toMatchObject({ category: '差旅费', status: '已分类', matched_keywords: ['出差'] })
  })

  it('keeps the itinerary special case unchanged', () => {
    expect(testClassify('航空运输电子客票行程单')).toMatchObject({ category: REVIEW_DIR, status: '待确认', confidence: '低', matched_keywords: ['行程单'], candidates: ['差旅费'], reason: '新制度未规定行程单一律不上传；请确认它是有效航空运输凭证还是仅作佐证' })
  })

  it('keeps the unreadable empty-text branch unchanged', () => {
    expect(testClassify('')).toMatchObject({ category: UNREADABLE_DIR, status: '待确认', confidence: '无', matched_keywords: [], candidates: [], reason: '未提取到票面文本（扫描件/OFD 需 OCR 或转换），无法按票面内容自动分类' })
  })

  it('prefers matched VAT line-item names over seller company names while keeping context resolvers and true line-item conflicts', () => {
    const customRules = {
      ...builtInRuleSet(),
      item_types: effectiveItemTypes([{
        original_key: '高速费',
        key: '高速费',
        default_category: '交通费',
        context_sensitive: false,
        context_categories: [],
        keywords: ['通行费'],
        note: '',
      }]),
    }

    expect(classify(
      '电子发票（普通发票） 销售方：上海沪宁高速公路（上海段）发展有限公司 项目名称 *生产生活服务*通行费 沪ACM5892 5.25',
      'toll.pdf',
      'test',
      customRules,
    )).toMatchObject({
      category: '交通费',
      status: '已分类',
      matched_keywords: ['通行费'],
      candidates: ['交通费'],
    })

    expect(testClassify('销售方：上海某某大酒店有限公司 项目名称 *餐饮服务*餐费 200.00')).toMatchObject({
      category: '招待费',
      status: '已分类',
      matched_keywords: ['餐费', '餐饮服务'],
    })

    expect(testClassify('销售方：上海某某大酒店有限公司 项目名称 *餐饮服务*餐费 备注：出差用餐 200.00')).toMatchObject({
      category: '差旅费',
      status: '已分类',
      reason: '业务用途关键词已确定分类：出差',
    })

    expect(testClassify('项目名称 *餐饮服务*餐费 200.00 *住宿服务*住宿费 500.00')).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      candidates: ['差旅费', '招待费'],
    })

    expect(testClassify('销售方：顺丰速运有限公司 项目名称 *现代服务*服务费 20.00')).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      matched_keywords: [],
      reason: '开票项目未命中任何分类规则，请人工确认',
    })
  })

  it('normalizes Kangxi radicals and CJK radical supplements into standard Han characters', () => {
    expect(normalizeInvoiceText('2026年07⽉10⽇ *⽣产⽣活服务*通⾏费 客⻋ ⻝品 ⻔票')).toBe('2026年07月10日 *生产生活服务*通行费 客车 食品 门票')
    expect(testClassify('项目名称\n*⽣产⽣活服务*通⾏费 \t客⻋ \t次 \t32.04 \t3% \t0.96')).toMatchObject({
      category: '车辆费',
      status: '已分类',
      matched_keywords: ['通行费'],
    })
  })

  it('reconstructs wrapped multi-line VAT line items and strips glued table columns', () => {
    expect(extractInvoiceLineItems([
      '项目名称 单 价 数 量 金 额 税率/征收率 税 额',
      '*交通运输服务*客运服 61.84 1 61.84 3% 1.86',
      '务费',
      '合 计 61.84 ¥ 1.86',
    ].join('\n'))).toEqual([
      { taxCategory: '交通运输服务', itemName: '客运服务费', raw: '*交通运输服务*客运服务费' },
    ])

    expect(extractInvoiceLineItems([
      '*生产生活服务*代收通行 ***           ***           1        24.0     24.00      不征税',
      '费',
      '合计 ¥24.00',
    ].join('\n'))).toEqual([
      { taxCategory: '生产生活服务', itemName: '代收通行费', raw: '*生产生活服务*代收通行费' },
    ])

    expect(extractInvoiceLineItems([
      '*生产生活服务*停车无平方米                1   22.94     22.94     9%                2.06',
      '费',
      '合计 ¥22.94',
    ].join('\n'))).toEqual([
      { taxCategory: '生产生活服务', itemName: '停车费', raw: '*生产生活服务*停车费' },
    ])

    expect(extractInvoiceLineItems([
      '*金融服务*航空旅客人身 ** 单 1 37.74 37.74 6% 2.26',
      '意外伤害保险（互联网）',
      '¥37.74 ¥2.26',
    ].join('\n'))).toEqual([
      { taxCategory: '金融服务', itemName: '航空旅客人身意外伤害保险(互联网)', raw: '*金融服务*航空旅客人身意外伤害保险(互联网)' },
    ])

    expect(extractInvoiceLineItems([
      '*供电*扫码换电-电费',
      '度',
      '67.5',
    ].join('\n'))).toEqual([
      { taxCategory: '供电', itemName: '扫码换电-电费', raw: '*供电*扫码换电-电费' },
    ])
  })

  it('routes unmatched structured line items to manual review instead of falling back to seller names', () => {
    expect(testClassify('销售方：某某大酒店有限公司\n*纸制品*一次性纸杯 10.00')).toMatchObject({
      category: REVIEW_DIR,
      status: '待确认',
      matched_keywords: [],
      reason: '开票项目未命中任何分类规则，请人工确认',
    })
  })

  it('classifies EV battery swap invoices with fuel/charging under vehicle expenses instead of utilities', () => {
    expect(testClassify('销售方：武汉蔚来能源有限公司\n*供电*扫码换电-电费\n度\n67.5')).toMatchObject({
      category: '车辆费',
      status: '已分类',
      matched_keywords: ['扫码换电-电费'],
    })
    expect(testClassify('销售方：武汉蔚来能源有限公司\n*供电*扫码换电-服务费\n度\n67.5')).toMatchObject({
      category: '车辆费',
      status: '已分类',
      matched_keywords: ['扫码换电-服务费'],
    })
  })

  it('classifies high-purity tax categories and wrapped travel/logistics line items accurately', () => {
    expect(testClassify('*酒*口子窖五年型兼香 300.00')).toMatchObject({ category: '招待费', status: '已分类' })
    expect(testClassify('*烟草制品*烟 200.00')).toMatchObject({ category: '招待费', status: '已分类' })
    expect(testClassify('*预付卡销售*京东E卡 500.00')).toMatchObject({ category: '招待费', status: '已分类' })
    expect(testClassify('*电信服务*通信服务费 100.00')).toMatchObject({ category: '通讯费', status: '已分类' })
    expect(testClassify('*交通运输服务*运输费 50.00')).toMatchObject({ category: '快递费', status: '已分类' })
    expect(testClassify('*生产生活服务*配送服务 18.00')).toMatchObject({ category: '快递费', status: '已分类' })
    expect(testClassify('*金融服务*航空旅客人身 ** 单 1 37.74 37.74 6% 2.26\n意外伤害保险（互联网）')).toMatchObject({
      category: '差旅费',
      status: '已分类',
    })
  })
})
