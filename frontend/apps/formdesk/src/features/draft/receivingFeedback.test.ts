import { expect, it } from 'vitest'
import { createBootstrap } from '../../../tests/fixtures/appTestFixtures'
import { receivingFeedback } from './receivingFeedback'

it('按真实选择给出仓名、客户、无匹配和加载失败引导', () => {
  const b = createBootstrap()
  expect(receivingFeedback(b, '', {}).description).toBeUndefined()
  expect(receivingFeedback(b, 'customer', {}).description).toBeUndefined()
  expect(receivingFeedback(b, '', {}, false, true).description).toContain('未识别到目的地')
  expect(receivingFeedback(b, '', {receiverWarehouseName:'南昌'}).description).toContain('选择具体客户公司')
  expect(receivingFeedback(b, 'unknown', {receiverWarehouseName:'未知仓'}).description).toContain('未找到匹配仓库')
  b.receivingRelationsError = 'unavailable'
  expect(receivingFeedback(b, '', {}).error).toContain('加载失败')
})
it('完整成功不报空缺，缺项只检查收货三字段，保留多候选及手工提示', () => {
  const b = createBootstrap()
  const w = b.masterData.warehouses[0]
  const values = {receiverWarehouseName:w.warehouseName,receiverName:'示例',receiverPhone:'示例',receiverAddress:'示例'}
  expect(receivingFeedback(b,w.customerId,values).description).toBeUndefined()
  const missing = receivingFeedback(b,w.customerId,{...values,receiverPhone:' ',receiverManualFields:['receiverName']}).description
  expect(missing).toContain('请补充收货电话')
  expect(missing).not.toContain('客户收货时间')
  expect(missing).toContain('手工填写已保留')
  b.masterData.warehouses.push({...w,id:'second'})
  expect(receivingFeedback(b,w.customerId,values).description).toContain('多个同名仓库')
  expect(receivingFeedback(b,w.customerId,{...values,receiverWarehouseId:'second'}).description).toBeUndefined()
})
