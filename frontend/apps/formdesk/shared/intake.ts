export interface ParsedRawInput {
  product: string
  customer: string
  contractNumber: string
  date: string
  pickupWarehouse: string
  route: string
  shipmentQuantity: string
  loadedQuantity: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  phone: string
  idCard: string
  sealNumber: string
  notes: string
  lineItems: ParsedRawLineItem[]
}

export interface ParsedRawLineItem {
  product: string
  destinationName: string
  receiverWarehouseName: string
  receiverName: string
  receiverPhone: string
  receiverAddress: string
  customerReceivingTime: string
  shipmentQuantity: string
  loadedQuantity: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  phone: string
  idCard: string
  sealNumber: string
  notes: string
}

function matchValue(source: string, pattern: RegExp): string {
  return source.match(pattern)?.[1]?.trim() ?? ''
}

function compactFieldValue(value: string): string {
  return value.replace(/\s+/g, '').trim()
}

const knownFieldLabels = [
  '客户',
  '产品',
  '合同编号',
  '合同号',
  '合同',
  '日期',
  '提货日期',
  '提货仓',
  '发货仓',
  '起止地',
  '起止',
  '送达仓',
  '收货仓',
  '目的地',
  '接收人',
  '收货人',
  '收货电话',
  '接收电话',
  '收货地址',
  '客户收货时间',
  '车牌',
  '车辆',
  '汽车号',
  '车号',
  '车型',
  '装运数量',
  '件数',
  '司机姓名',
  '驾驶员',
  '司机',
  '电话',
  '身份证',
  '身份证号',
  '身份证号码',
  '签封号',
  '铅封号',
  '签封',
  '铅封',
  '封号',
  '本车实装',
  '本车装',
  '运价',
  '备注',
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchLabeledField(source: string, labels: string[]): string | null {
  const labelPattern = [...labels].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')
  const boundaryPattern = [...knownFieldLabels]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|')
  const match = source.match(
    new RegExp(
      `(?:^|[^\\u4e00-\\u9fa5A-Za-z0-9])(?:${labelPattern})\\s*[:：]\\s*([\\s\\S]*?)(?=\\s*(?:${boundaryPattern})\\s*[:：]|$)`,
    ),
  )

  return match ? match[1].trim() : null
}

function normalizeSealQuantity(value: string): string {
  const normalized = value.replace(/[（）()\s]/g, '').replace(/个$/, '').trim()
  const arabic = normalized.match(/^\d+$/) ? Number.parseInt(normalized, 10) : null
  const chineseByNumber = new Map<number, string>([
    [1, '一'],
    [2, '两'],
    [3, '三'],
    [4, '四'],
    [5, '五'],
    [6, '六'],
    [7, '七'],
    [8, '八'],
    [9, '九'],
    [10, '十'],
  ])

  if (arabic !== null) {
    const chinese = chineseByNumber.get(arabic)
    return chinese ? `${chinese}个` : `${arabic}个`
  }

  if (normalized === '二') {
    return '两个'
  }

  if (/^[一两三四五六七八九十]+$/.test(normalized)) {
    return `${normalized}个`
  }

  return ''
}

const loadedQuantityPattern =
  /本车\s*(?:实装|装)\s*(\d+(?:\.\d+)?)\s*(?:箱|件)\s*[，,、；;\s]*(?:需要|需)\s*换纸箱\s*(\d+(?:\.\d+)?)\s*个?/g
const loadedQuantityTextPattern =
  /本车\s*(?:实装|装)\s*(?:\d+(?:\.\d+)?|\*)\s*(?:箱|件)\s*[，,、；;\s]*(?:需要|需)\s*换纸箱\s*(?:\d+(?:\.\d+)?|\*)\s*个?/g

function matchLoadedQuantity(source: string): string {
  loadedQuantityPattern.lastIndex = 0
  return loadedQuantityPattern.exec(source)?.[1] ?? ''
}

function stripLoadedQuantityText(source: string): string {
  loadedQuantityTextPattern.lastIndex = 0
  return source.replace(loadedQuantityTextPattern, '').trim()
}

function parseVehicleNumber(source: string, compact: string): string {
  const labeledVehicleNumber = matchLabeledField(source, ['车号', '车牌', '车辆', '汽车号'])
  const vehicleNumberSource = compactFieldValue(labeledVehicleNumber ?? compact).toUpperCase()

  return matchValue(
    vehicleNumberSource,
    /(?:车号|车牌|车辆|汽车号)[:：]?\s*([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领A-Z][A-Z0-9挂学警港澳]{5,7})/,
  ) || (
    labeledVehicleNumber !== null
      ? matchValue(vehicleNumberSource, /([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领A-Z][A-Z0-9挂学警港澳]{5,7})/)
      : ''
  )
}

function parseRouteDestination(value: string): string {
  const match = value.match(/[\u4e00-\u9fa5A-Za-z0-9]+\s*(?:->|→|—|–|-|~|至|到)\s*([\u4e00-\u9fa5A-Za-z0-9]+)/)

  return match?.[1]?.trim() ?? ''
}

function parseLineItemFields(source: string): ParsedRawLineItem {
  const compact = source.replace(/\s+/g, ' ').trim()
  const labeledProduct = matchLabeledField(source, ['产品'])
  const labeledDestination = matchLabeledField(source, ['送达仓', '收货仓', '目的地'])
  const labeledRoute = matchLabeledField(source, ['起止地', '起止'])
  const labeledReceiverName = matchLabeledField(source, ['接收人', '收货人'])
  const labeledReceiverPhone = matchLabeledField(source, ['收货电话', '接收电话'])
  const labeledReceiverAddress = matchLabeledField(source, ['收货地址'])
  const labeledCustomerReceivingTime = matchLabeledField(source, ['客户收货时间'])
  const labeledShipmentQuantity = matchLabeledField(source, ['装运数量', '件数'])
  const labeledVehicleType = matchLabeledField(source, ['车型'])
  const labeledDriverName = matchLabeledField(source, ['司机姓名', '司机', '驾驶员'])
  const labeledPhone = matchLabeledField(source, ['电话'])
  const labeledIdCard = matchLabeledField(source, ['身份证号码', '身份证号', '身份证'])
  const labeledSealNumber = matchLabeledField(source, ['签封号', '铅封号', '签封', '铅封', '封号'])
  const labeledNotes = matchLabeledField(source, ['备注'])

  const destinationName = labeledDestination?.trim() || parseRouteDestination(labeledRoute ?? '')

  return {
    product: labeledProduct?.trim() ?? '',
    destinationName,
    receiverWarehouseName: destinationName,
    receiverName: labeledReceiverName?.trim() ?? '',
    receiverPhone:
      labeledReceiverPhone !== null
        ? matchValue(compactFieldValue(labeledReceiverPhone), /(1[3-9]\d{9})/)
        : '',
    receiverAddress: labeledReceiverAddress?.trim() ?? '',
    customerReceivingTime: labeledCustomerReceivingTime?.trim() ?? '',
    shipmentQuantity:
      labeledShipmentQuantity !== null
        ? matchValue(compactFieldValue(labeledShipmentQuantity), /(\d+(?:\.\d+)?)\s*(?:箱|件|吨|kg|KG)/)
        : matchValue(compactFieldValue(compact), /(\d+(?:\.\d+)?)\s*(?:箱|件|吨|kg|KG)/),
    loadedQuantity: matchLoadedQuantity(source),
    vehicleNumber: parseVehicleNumber(source, compact),
    vehicleType: labeledVehicleType !== null ? labeledVehicleType : matchValue(compact, /(?:车型)[:：]?\s*([^\s]+)/),
    driverName:
      labeledDriverName !== null
        ? matchValue(compactFieldValue(labeledDriverName), /([\u4e00-\u9fa5]{2,4})/)
        : matchValue(compact, /(?:司机姓名|司机|驾驶员)[:：]?\s*([\u4e00-\u9fa5]{2,4})/),
    phone:
      labeledPhone !== null
        ? matchValue(compactFieldValue(labeledPhone), /(1[3-9]\d{9})/)
        : matchValue(compactFieldValue(compact), /(1[3-9]\d{9})/),
    idCard:
      labeledIdCard !== null
        ? matchValue(compactFieldValue(labeledIdCard), /(\d{17}[\dXx])/)
        : matchValue(compactFieldValue(compact), /(\d{17}[\dXx])/),
    sealNumber: normalizeSealQuantity(
      labeledSealNumber !== null
        ? matchValue(labeledSealNumber, /[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/)
        : matchValue(
            compact,
            /(?:签封号|铅封号|签封|铅封|封号)[:：]?\s*[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/,
          ),
    ),
    notes: labeledNotes !== null ? stripLoadedQuantityText(labeledNotes) : '',
  }
}

function hasLineItemContent(item: ParsedRawLineItem): boolean {
  return Object.values(item).some((value) => value.trim())
}

function parseMultiVehicleLineItems(rawInput: string): ParsedRawLineItem[] {
  const markerPattern = /(?:^|\n)\s*第\s*([一二两三四五六七八九十\d]+)\s*车\s*[:：]?\s*/g
  const markers = Array.from(rawInput.matchAll(markerPattern))

  return markers
    .map((marker, index) => {
      const start = (marker.index ?? 0) + marker[0].length
      const end = markers[index + 1]?.index ?? rawInput.length

      return parseLineItemFields(rawInput.slice(start, end))
    })
    .filter(hasLineItemContent)
}

export function parseRawInput(rawInput: string): ParsedRawInput {
  const compact = rawInput.replace(/\s+/g, ' ').trim()
  const labeledDate = matchLabeledField(rawInput, ['日期'])
  const labeledPickupDate = matchLabeledField(rawInput, ['提货日期'])
  const labeledPickupWarehouse = matchLabeledField(rawInput, ['提货仓', '发货仓'])
  const labeledCustomer = matchLabeledField(rawInput, ['客户'])
  const labeledProduct = matchLabeledField(rawInput, ['产品'])
  const labeledRoute = matchLabeledField(rawInput, ['起止地', '起止'])
  const labeledShipmentQuantity = matchLabeledField(rawInput, ['装运数量', '件数'])
  const labeledVehicleType = matchLabeledField(rawInput, ['车型'])
  const labeledDriverName = matchLabeledField(rawInput, ['司机姓名', '司机', '驾驶员'])
  const labeledPhone = matchLabeledField(rawInput, ['电话'])
  const labeledIdCard = matchLabeledField(rawInput, ['身份证号码', '身份证号', '身份证'])
  const labeledSealNumber = matchLabeledField(rawInput, ['签封号', '铅封号', '签封', '铅封', '封号'])
  const labeledContractNumber = matchLabeledField(rawInput, ['合同', '合同号', '合同编号'])
  const labeledNotes = matchLabeledField(rawInput, ['备注'])
  const loadedQuantity = matchLoadedQuantity(rawInput)
  const dateSource = compactFieldValue(labeledDate ?? labeledPickupDate ?? compact)
  const date =
    matchValue(dateSource, /(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)/) ||
    matchValue(dateSource, /(\d{1,2}月\d{1,2}日)/)
  const phone =
    labeledPhone !== null
      ? matchValue(compactFieldValue(labeledPhone), /(1[3-9]\d{9})/)
      : matchValue(compactFieldValue(compact), /(1[3-9]\d{9})/)
  const idCard =
    labeledIdCard !== null
      ? matchValue(compactFieldValue(labeledIdCard), /(\d{17}[\dXx])/)
      : matchValue(compactFieldValue(compact), /(\d{17}[\dXx])/)
  const vehicleNumber = parseVehicleNumber(rawInput, compact)
  const vehicleType = labeledVehicleType !== null ? labeledVehicleType : matchValue(compact, /(?:车型)[:：]?\s*([^\s]+)/)
  const driverName =
    labeledDriverName !== null
      ? matchValue(compactFieldValue(labeledDriverName), /([\u4e00-\u9fa5]{2,4})/)
      : matchValue(compact, /(?:司机姓名|司机|驾驶员)[:：]?\s*([\u4e00-\u9fa5]{2,4})/)
  const sealNumber = normalizeSealQuantity(
    labeledSealNumber !== null
      ? matchValue(labeledSealNumber, /[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/)
      : matchValue(
          compact,
          /(?:签封号|铅封号|签封|铅封|封号)[:：]?\s*[（(]?\s*([一二两三四五六七八九十\d]+)\s*(?:个|只|枚)?/,
        ),
  )
  const shipmentQuantity =
    labeledShipmentQuantity !== null
      ? matchValue(compactFieldValue(labeledShipmentQuantity), /(\d+(?:\.\d+)?)\s*(?:箱|件|吨|kg|KG)/)
      : matchValue(compactFieldValue(compact), /(\d+(?:\.\d+)?)\s*(?:箱|件|吨|kg|KG)/)
  const routeSource = labeledRoute !== null ? compactFieldValue(labeledRoute) : compact
  const route = matchValue(
    routeSource,
    /([\u4e00-\u9fa5A-Za-z0-9]+)\s*(?:->|→|—|–|-|~|至|到)\s*([\u4e00-\u9fa5A-Za-z0-9]+)/,
  )

  return {
    product: labeledProduct?.trim() ?? '',
    customer: labeledCustomer?.trim() ?? '',
    contractNumber:
      labeledContractNumber !== null
        ? matchValue(compactFieldValue(labeledContractNumber), /([A-Za-z0-9-]+)/)
        : matchValue(compactFieldValue(compact), /(?:合同|合同号|合同编号)[:：]?\s*([A-Za-z0-9-]+)/),
    date,
    pickupWarehouse: labeledPickupWarehouse?.trim() ?? '',
    route: route
      ? routeSource.match(/([\u4e00-\u9fa5A-Za-z0-9]+)\s*(?:->|→|—|–|-|~|至|到)\s*([\u4e00-\u9fa5A-Za-z0-9]+)/)?.[0] ?? ''
      : '',
    shipmentQuantity,
    loadedQuantity,
    vehicleNumber,
    vehicleType,
    driverName,
    phone,
    idCard,
    sealNumber,
    notes: labeledNotes !== null ? stripLoadedQuantityText(labeledNotes) : '',
    lineItems: parseMultiVehicleLineItems(rawInput),
  }
}
