import { createBlankDraftValues, syncDraftFromLineItems } from '../shared/draftModel.js'
import type { BootstrapPayload, DraftFormValues } from '../shared/types.js'

export interface AcceptanceVehicle {
  additionalCargo?: {
    batch: string
    deliveryQuantity: string
    loadedQuantity: string
  }
  deliveryQuantity: string
  destinationName: string
  driverIdCard: string
  driverName: string
  driverPhone: string
  loadedQuantity: string
  notes: string
  rawInput: string
  receiverAddress: string
  receiverName: string
  receiverPhone: string
  receiverWarehouseName: string
  batch: string
  vehicleNumber: string
  vehicleType: string
}

export interface MultiVehicleAcceptanceCase {
  date: string
  id: string
  label: string
  mode: 'multi' | 'single'
  originName: string
  rawInput: string
  vehicles: AcceptanceVehicle[]
}

const caseVehicleCounts = [5, 5, 4, 4, 3, 3, 2, 2, 1, 1] as const
const origins = ['天津港', '青岛港', '上海港', '宁波港', '厦门港', '广州港', '重庆', '成都', '武汉', '南京'] as const
const destinations = [
  '北京', '廊坊', '石家庄', '济南', '徐州',
  '南京', '苏州', '杭州', '宁波', '合肥',
  '武汉', '长沙', '南昌', '郑州', '西安',
  '成都', '重庆', '昆明', '贵阳', '南宁',
  '广州', '深圳', '厦门', '福州', '泉州',
  '太原', '呼和浩特', '沈阳', '长春', '哈尔滨',
] as const
const driverNames = [
  '赵晨阳', '钱宇航', '孙嘉诚', '李文博', '周浩然',
  '吴泽凯', '郑明轩', '王俊驰', '冯景程', '陈启航',
  '褚思远', '卫嘉树', '蒋云帆', '沈知行', '韩星野',
  '杨安澜', '朱承宇', '秦亦辰', '尤慕川', '许清和',
  '何远洲', '吕明哲', '施景铄', '张云舟', '孔怀瑾',
  '曹瑞霖', '严书航', '华逸飞', '金致远', '魏景行',
] as const
const vehicleTypes = ['9.6米厢式车', '12.5米冷藏车', '13米高栏车', '13.5米箱车', '17.5米平板车'] as const
const provincePrefixes = ['京A', '冀B', '鲁C', '苏D', '浙E', '皖F', '鄂G', '湘H', '豫J', '陕K'] as const

function compactDate(caseIndex: number): string {
  return `2026-08-${String(caseIndex + 1).padStart(2, '0')}`
}

function displayDate(value: string): string {
  return value.replaceAll('-', '/')
}

function makeVehicle(caseIndex: number, vehicleIndex: number, globalIndex: number): AcceptanceVehicle {
  const destinationName = destinations[globalIndex - 1]
  const loadedQuantity = String(720 + caseIndex * 137 + vehicleIndex * 43)
  const deliveryQuantity = String(Number(loadedQuantity) + 17 + vehicleIndex)
  const vehicleNumber = `${provincePrefixes[caseIndex]}${String(10000 + globalIndex)}`
  const driverName = driverNames[globalIndex - 1]
  const driverPhone = `1391${String(globalIndex).padStart(7, '0')}`
  const driverIdCard = `11010119900101${String(globalIndex).padStart(4, '0')}`
  const vehicleType = vehicleTypes[(caseIndex + vehicleIndex) % vehicleTypes.length]
  const batchDate = `2026${String(caseIndex + 1).padStart(2, '0')}${String(vehicleIndex + 1).padStart(2, '0')}`
  const batch = `${batchDate} ${loadedQuantity} 袋\n${batchDate}-B ${17 + vehicleIndex} 袋`
  const notes = `验收样本${String(caseIndex + 1).padStart(2, '0')}-第${vehicleIndex + 1}车-随货COA-温区${2 + vehicleIndex}℃`
  const receiverWarehouseName = `${destinationName}验收冷链仓`
  const receiverName = `${destinationName}收货员`
  const receiverPhone = `1362${String(globalIndex).padStart(7, '0')}`
  const receiverAddress = `${destinationName}测试物流园${globalIndex}号库`
  const rawInput = `提货日期：${displayDate(compactDate(caseIndex))}
起止地：${origins[caseIndex]}-${destinationName}
车号：${vehicleNumber}
车型：${vehicleType}
装运数量：${deliveryQuantity}件
司机姓名：${driverName}
电话：${driverPhone}
身份证：${driverIdCard}
批次：${batch.replace('\n', '；')}
备注：${notes}
本车实装${loadedQuantity}件，需要换纸箱${17 + vehicleIndex}个`
  const additionalCargo = caseIndex >= 6 && vehicleIndex === 0
    ? {
        batch: `${batchDate}-C ${23 + caseIndex} 袋\n${batchDate}-D ${31 + vehicleIndex} 袋`,
        deliveryQuantity: String(180 + caseIndex * 10),
        loadedQuantity: String(170 + caseIndex * 10),
      }
    : undefined

  return {
    additionalCargo,
    deliveryQuantity,
    destinationName,
    driverIdCard,
    driverName,
    driverPhone,
    loadedQuantity,
    notes,
    rawInput,
    receiverAddress,
    receiverName,
    receiverPhone,
    receiverWarehouseName,
    batch,
    vehicleNumber,
    vehicleType,
  }
}

export const multiVehicleAcceptanceCases: MultiVehicleAcceptanceCase[] = (() => {
  let globalIndex = 0

  return caseVehicleCounts.map((vehicleCount, caseIndex) => {
    const vehicles = Array.from({ length: vehicleCount }, (_, vehicleIndex) => {
      globalIndex += 1
      return makeVehicle(caseIndex, vehicleIndex, globalIndex)
    })
    const mode = vehicleCount === 1 ? 'single' : 'multi'
    const rawInput = mode === 'multi'
      ? vehicles.map((vehicle, index) => `第${index + 1}车：\n${vehicle.rawInput}`).join('\n\n')
      : vehicles[0].rawInput

    return {
      date: compactDate(caseIndex),
      id: `case-${String(caseIndex + 1).padStart(2, '0')}`,
      label: `${vehicleCount}车${mode === 'single' ? '单车回归' : '多车'}样本${String(caseIndex + 1).padStart(2, '0')}`,
      mode,
      originName: origins[caseIndex],
      rawInput,
      vehicles,
    }
  })
})()

export const multiVehicleAcceptanceBootstrap: BootstrapPayload = {
  currentUser: {
    id: 'acceptance-user',
    username: 'acceptance',
    role: 'admin',
    name: '验收制单员',
    phone: '13800000000',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
  },
  customerHeaderDefaults: { 'acceptance-customer': { pickupServiceCompanyId: 'acceptance-service', deliveryServiceCompanyId: 'acceptance-service' } },
  masterData: {
    customers: [{
      id: 'acceptance-customer',
      name: '多车验收测试客户有限公司',
      shortName: '验收测试客户',
      pickupServiceCompanyId: 'acceptance-service',
      deliveryServiceCompanyId: 'acceptance-service',
    }],
    upstreamCompanies: [{
      id: 'acceptance-upstream',
      name: '多车验收测试供应链有限公司',
      shortName: '验收供应链',
    }],
    serviceCompanies: [{
      id: 'acceptance-service',
      name: '多车验收测试物流有限公司',
      shortName: '验收物流',
    }],
    products: [{
      id: 'acceptance-product',
      officialName: '验收专用起酥油',
      aliasName: '验收起酥油-16kg',
      specification: '16kg/箱',
      unit: '箱',
      requiresContract: true,
    }],
    contracts: [{
      id: 'acceptance-contract',
      customerId: 'acceptance-customer',
      contractNumber: 'UP-ACCEPT-2026-001',
      contractType: 'upstream',
      addedDate: '2026-08-01',
      description: '多车验收测试合同',
    }],
    warehouses: multiVehicleAcceptanceCases.flatMap((acceptanceCase) =>
      acceptanceCase.vehicles.map((vehicle) => ({
        id: `warehouse-${vehicle.destinationName}`,
        customerId: 'acceptance-customer',
        destinationName: vehicle.destinationName,
        warehouseName: vehicle.receiverWarehouseName,
        receiverName: vehicle.receiverName,
        receiverPhone: vehicle.receiverPhone,
        receiverAddress: vehicle.receiverAddress,
      })),
    ),
  },
  documentDefaults: {
    operatorName: '验收制单员',
    operatorPhone: '13800000000',
  },
  signingPresets: [],
}

export function addAcceptanceCargoes(
  draft: DraftFormValues,
  acceptanceCase: MultiVehicleAcceptanceCase,
): DraftFormValues {
  const nextLineItems = [...draft.lineItems]
  let nextAvailableIndex = acceptanceCase.vehicles.length

  for (const [index, vehicle] of acceptanceCase.vehicles.entries()) {
    const additionalCargo = vehicle.additionalCargo
    const vehicleLine = nextLineItems[index]

    if (!additionalCargo || !vehicleLine) {
      continue
    }

    nextLineItems[nextAvailableIndex] = {
      ...vehicleLine,
      batch: additionalCargo.batch,
      deliveryQuantity: additionalCargo.deliveryQuantity,
      isDeliveryQuantityManual: true,
      isPickupQuantityManual: true,
      pickupQuantity: additionalCargo.loadedQuantity,
      shipmentQuantity: additionalCargo.loadedQuantity,
    }
    nextAvailableIndex += 1
  }

  return syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, multiVehicleAcceptanceBootstrap)
}

export function createAcceptanceBaseDraft(acceptanceCase: MultiVehicleAcceptanceCase): DraftFormValues {
  const draft = createBlankDraftValues(
    multiVehicleAcceptanceBootstrap,
    new Date(`${acceptanceCase.date}T12:00:00+08:00`),
  )

  return {
    ...draft,
    customerId: 'acceptance-customer',
    pickupServiceCompanyId: 'acceptance-service',
    deliveryServiceCompanyId: 'acceptance-service',
    serviceCompanyId: 'acceptance-service',
    productId: 'acceptance-product',
    upstreamCompanyName: '多车验收测试供应链有限公司',
    upstreamContractNumber: 'UP-ACCEPT-2026-001',
    pickupWarehouseName: acceptanceCase.originName,
    originName: acceptanceCase.originName,
    lineItems: draft.lineItems.map((lineItem, index) => ({
      ...lineItem,
      productId: acceptanceCase.mode === 'multi' || index === 0 ? 'acceptance-product' : '',
    })),
  }
}
