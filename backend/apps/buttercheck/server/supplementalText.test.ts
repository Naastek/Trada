import {describe,expect,it} from 'vitest'
import {normalizeDriverField,parseSupplementalText} from './supplementalText.js'

describe('supplemental driver text',()=>{
 it('keeps duplicate driver fields in source order with stable semantic fields',()=>{
  const text='司机：张 三\n司机姓名: 李四\n司机电话：+86 138-0013-8000\n车牌号=沪A-12345\n车号  沪A12346\n路线：上海至苏州'
  const parsed=parseSupplementalText(text)
  expect(parsed.kind).toBe('driver')
  expect(parsed.textContent).toBe(text)
  expect(parsed.supplementalFields).toEqual([
   {label:'司机',field:'driverName',value:'张 三'},
   {label:'司机',field:'driverName',value:'李四'},
   {label:'电话',field:'driverPhone',value:'+86 138-0013-8000'},
   {label:'车牌号',field:'vehiclePlate',value:'沪A-12345'},
   {label:'车牌号',field:'vehiclePlate',value:'沪A12346'},
   {label:'路线',value:'上海至苏州'}
  ])
 })

 it('classifies any explicit driver field while rejecting unrelated phone labels',()=>{
  expect(parseSupplementalText('驾驶员：王五').kind).toBe('driver')
  expect(parseSupplementalText('车牌：粤B12345').kind).toBe('driver')
  expect(parseSupplementalText('司机电话：13800138000').kind).toBe('driver')
  expect(parseSupplementalText('联系电话：13800138000').kind).toBe('driver')
  expect(parseSupplementalText('收货电话：13800138000').supplementalFields).toEqual([])
 })

 it('separates adjacent labels in one line without swallowing them into the driver name',()=>{
  expect(parseSupplementalText('司机：发布测试员 电话：13800000000 车牌：沪A12345')).toMatchObject({
   kind:'driver',
   supplementalFields:[
    {label:'司机',field:'driverName',value:'发布测试员'},
    {label:'电话',field:'driverPhone',value:'13800000000'},
    {label:'车牌号',field:'vehiclePlate',value:'沪A12345'}
   ]
  })
 })

 it('does not invent missing fields and leaves unmatched original lines visible',()=>{
  const text='司机信息\n今天改走高速\n司机：\n备注：电话稍后补'
  const parsed=parseSupplementalText(text)
  expect(parsed.textContent).toBe(text)
  expect(parsed.supplementalFields).toEqual([])
  expect(parsed.kind).toBe('other')
 })

 it('normalizes comparable driver values without changing stored original text',()=>{
  expect(normalizeDriverField('driverName',' 张 三 ')).toBe('张三')
  expect(normalizeDriverField('driverPhone','(+86) 138-0013-8000')).toBe('+8613800138000')
  expect(normalizeDriverField('driverPhone','13800138000转123')).toBe('13800138000转123')
  expect(normalizeDriverField('driverPhone','13800138000错误')).toBe('13800138000错误')
  expect(normalizeDriverField('vehiclePlate','沪a-12345')).toBe('沪A12345')
 })

 it('rejects overlong pasted text',()=>{
  expect(()=>parseSupplementalText('字'.repeat(80_001))).toThrow('文字信息过长，请控制在 80000 字以内')
 })
})
