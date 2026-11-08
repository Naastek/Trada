import { expect, it } from 'vitest'
import { createBootstrap } from '../tests/fixtures/appTestFixtures'
import { createBlankDraftValues, syncReceiverWarehouseFromMasterData, receiverWarehouseCandidates, applyCustomerServiceCompanyDefaults } from './draftModel'
import { recognizeDraftFromRawInput } from './autoFill'

function fixture() {
  const b = createBootstrap()
  const w = { id: 'group-warehouse', customerId: 'legacy-group', destinationName: '南昌', warehouseName: '南昌', receiverName: '示例收货人', receiverPhone: '示例电话', receiverAddress: '示例地址' }
  b.masterData.warehouses = [w]
  b.receivingRelations = [{ customerId: 'customer-tastient', groupNames: ['示例集团'], warehouseIds: [w.id] }, { customerId: 'customer-fresh', groupNames: [], warehouseIds: [] }]
  return { b, w }
}
it('recognizes transport before choosing customer and headers, then fills a group warehouse', () => {
  const { b } = fixture()
  const blank = { ...createBlankDraftValues(b), customerId: '', serviceCompanyId: '', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }
  const parsed = recognizeDraftFromRawInput(b, blank, '日期：11月8日\n起止：武汉-南昌\n件数：1100').draftValues
  expect(parsed.receiverWarehouseName).toBe('南昌')
  expect(parsed.receiverName).toBe('')
  const filled = syncReceiverWarehouseFromMasterData({ ...parsed, customerId: 'customer-tastient' }, b)
  expect(filled.receiverName).toBe('示例收货人')
  const headers = applyCustomerServiceCompanyDefaults(filled, b)
  expect(headers.receiverPhone).toBe('示例电话')
  expect(headers.pickupServiceCompanyId).toBe('service-giverny')
  const manual = { ...filled, pickupServiceCompanyId: 'manual', manualHeaderFields: ['pickupServiceCompanyId'] }
  expect(applyCustomerServiceCompanyDefaults(manual, b).pickupServiceCompanyId).toBe('manual')
})
it('clears stale automatic values on customer switch but preserves manual blanks and corrections', () => {
  const { b } = fixture()
  const filled = syncReceiverWarehouseFromMasterData({ ...createBlankDraftValues(b), customerId: 'customer-tastient', receiverWarehouseName: '南昌' }, b)
  const changed = syncReceiverWarehouseFromMasterData({ ...filled, customerId: 'customer-fresh', receiverName: '手工收货人', receiverPhone: '', receiverManualFields: ['receiverName', 'receiverPhone'] }, b)
  expect(changed.receiverName).toBe('手工收货人')
  expect(changed.receiverPhone).toBe('')
  expect(changed.receiverAddress).toBe('')
  expect(changed.lineItems[0].receiverAddress).toBe('')
})
it('does not choose the first ambiguous warehouse or a hidden warehouse', () => {
  const { b, w } = fixture()
  b.masterData.warehouses.push({ ...w, id: 'second', receiverAddress: '第二地址' })
  b.receivingRelations![0].warehouseIds.push('second')
  const draft = { ...createBlankDraftValues(b), customerId: 'customer-tastient', receiverWarehouseName: '南昌' }
  expect(receiverWarehouseCandidates(b, draft.customerId, '南昌')).toHaveLength(2)
  expect(syncReceiverWarehouseFromMasterData(draft, b).receiverName).toBe('')
  expect(syncReceiverWarehouseFromMasterData({ ...draft, receiverWarehouseId: 'second' }, b).receiverAddress).toBe('第二地址')
  b.hiddenWarehouseIds = ['second']
  expect(receiverWarehouseCandidates(b, draft.customerId, '南昌').map(row => row.id)).toEqual([w.id])
  b.receivingRelationsError = '连接失败'
  expect(syncReceiverWarehouseFromMasterData(draft, b).receiverName).toBe('')
})
it('reconciles every vehicle separately and never spreads a manual receiver to other vehicles', () => {
  const { b, w } = fixture()
  b.masterData.warehouses.push({ ...w, id: 'xuzhou', destinationName: '徐州', warehouseName: '徐州', receiverName: '徐州仓管' })
  b.receivingRelations![0].warehouseIds.push('xuzhou')
  const draft = { ...createBlankDraftValues(b), customerId: 'customer-tastient', receiverWarehouseName: '南昌' }
  draft.lineItems = [draft.lineItems[0], { ...draft.lineItems[0], vehicleKey: 'vehicle-2', receiverWarehouseName: '徐州', destinationName: '徐州' }]
  const filled = syncReceiverWarehouseFromMasterData(draft, b)
  expect(filled.lineItems.map(row => row.receiverName)).toEqual(['示例收货人', '徐州仓管'])
  filled.lineItems[1] = { ...filled.lineItems[1], receiverName: '第二车手工收货人', receiverManualFields: ['receiverName'] }
  const changed = syncReceiverWarehouseFromMasterData({ ...filled, customerId: 'customer-fresh' }, b)
  expect(changed.lineItems.map(row => row.receiverName)).toEqual(['', '第二车手工收货人'])
  expect(changed.lineItems.map(row => row.receiverAddress)).toEqual(['', ''])
})
it('uses a group mention as a hint rather than a customer identity', () => {
  const { b } = fixture()
  const parsed = recognizeDraftFromRawInput(b, createBlankDraftValues(b), '客户：示例集团\n起止：武汉-南昌').draftValues
  expect(parsed.customerId).toBe('')
  expect(parsed.recognizedGroupName).toBe('示例集团')
  expect(parsed.receiverName).toBe('')
})

it('保留具体仓名线索，换客户不退化为同城默认仓匹配', () => {
  const { b, w } = fixture()
  b.masterData.warehouses = [
    { ...w, id:'first-east', warehouseName:'南昌东', customerId:'customer-tastient' },
    { ...w, id:'second-east', warehouseName:'南昌东', customerId:'customer-fresh', receiverName:'第二客户东仓', receiverAddress:'第二东仓地址' },
    { ...w, id:'second-west', warehouseName:'南昌西', customerId:'customer-fresh', receiverName:'不能误带西仓' },
  ]
  b.receivingRelations = [{ customerId:'customer-tastient',groupNames:[],warehouseIds:[] },{customerId:'customer-fresh',groupNames:[],warehouseIds:[]}]
  const raw = { ...createBlankDraftValues(b), customerId:'customer-tastient', destinationName:'南昌', receiverWarehouseName:'南昌东仓' }
  const first = syncReceiverWarehouseFromMasterData(raw,b)
  expect(first.receiverWarehouseName).toBe('南昌东仓')
  const second = syncReceiverWarehouseFromMasterData({...first,customerId:'customer-fresh',receiverWarehouseId:undefined},b)
  expect(second.receiverWarehouseName).toBe('南昌东仓')
  expect(second.receiverName).toBe('第二客户东仓')
  expect(second.receiverAddress).toBe('第二东仓地址')
  const missing=syncReceiverWarehouseFromMasterData({...second,receiverWarehouseName:'不存在的仓库'},b)
  expect(missing.receiverName).toBe('')
  expect(missing.receiverAddress).toBe('')
  b.masterData.warehouses.push({...b.masterData.warehouses[1],id:'duplicate-east'})
  const ambiguous=syncReceiverWarehouseFromMasterData({...second,receiverWarehouseId:undefined},b)
  expect(ambiguous.receiverName).toBe('')
  expect(ambiguous.receiverWarehouseId).toBeUndefined()
})

it('南昌库与南昌仓按相同仓名匹配，仍限定客户范围并保留原线索', () => {
  const { b } = fixture()
  for (const name of ['南昌库', '南昌仓', '南昌仓库']) {
    const draft = {...createBlankDraftValues(b),customerId:'customer-tastient',receiverWarehouseName:name}
    const matched = syncReceiverWarehouseFromMasterData(draft,b)
    expect(matched.receiverWarehouseId).toBe('group-warehouse')
    expect(matched.receiverName).toBe('示例收货人')
    expect(matched.receiverWarehouseName).toBe(name)
    expect(syncReceiverWarehouseFromMasterData({...matched,customerId:'customer-fresh',receiverWarehouseId:undefined},b).receiverWarehouseId).toBeUndefined()
  }
})
