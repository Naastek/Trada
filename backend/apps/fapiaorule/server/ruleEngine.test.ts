import { describe, expect, it } from 'vitest'
import { builtInRuleSet, classify, REVIEW_DIR } from './ruleEngine.js'

const rules = builtInRuleSet()
const testClassify = (text: string, filename = 'invoice.pdf') => classify(text, filename, filename, rules)

describe('invoice classification engine', () => {
  it('ports the reference classifier fixtures', () => {
    expect(testClassify('*教育服务*企业培训费').category).toBe('培训费')
    expect(testClassify('*现代服务*管理咨询服务 咨询费').category).toBe('聘请中介机构费用')
    expect(testClassify('客运服务费 滴滴出行 网约车').category).toBe(REVIEW_DIR)
    expect(testClassify('出差申请 客运服务费 滴滴出行').category).toBe('差旅费（境内）')
    expect(testClassify('外出单 客运服务费 滴滴出行').category).toBe('交通费')
    expect(testClassify('出差申请 住宿服务 酒店客房').category).toBe('差旅费（境内）')
    expect(testClassify('住宿服务 酒店客房').category).toBe(REVIEW_DIR)
    expect(testClassify('餐饮服务 餐费').candidates).toHaveLength(3)
    expect(testClassify('客户接待 餐饮服务').category).toBe('接待费')
    expect(testClassify('员工团建 活动服务').category).toBe('团建费用')
    expect(testClassify('车辆维修 汽车保养').category).toBe('汽车费用')
    expect(testClassify('购买笔记本电脑').category).toBe(REVIEW_DIR)
    expect(testClassify('航空运输电子客票行程单').category).toBe(REVIEW_DIR)
    expect(classify('餐饮服务', 'invoice.pdf', '客户资料/invoice.pdf', rules).category).toBe(REVIEW_DIR)
  })

  it('keeps whitespace normalization, case sensitivity, score confidence, and empty behavior exact', () => {
    expect(testClassify('  培训服务\n培训费 ').confidence).toBe('高')
    expect(testClassify('TRAINING SERVICE').category).toBe(REVIEW_DIR)
    expect(testClassify('').category).toBe('无法读取-待处理')
  })
})
