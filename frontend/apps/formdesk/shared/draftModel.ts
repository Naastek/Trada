import type { BootstrapPayload, DraftFormValues, DraftLineItem, ProductRecord, WarehouseRecord } from './types.js'
import { DOCUMENT_DETAIL_LINE_COUNT } from './documentLines.js'

export const DEFAULT_ARRIVAL_OFFSET_DAYS = 1
const MS_PER_DAY = 24 * 60 * 60 * 1000

export function todayInputValue(now = new Date()): string {
  const year = now.getFullYear()
  const month = `${now.getMonth() + 1}`.padStart(2, '0')
  const day = `${now.getDate()}`.padStart(2, '0')

  return `${year}-${month}-${day}`
}

function parseInputDate(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)

  if (!match) {
    return null
  }

  const [, yearText, monthText, dayText] = match
  const year = Number.parseInt(yearText, 10)
  const month = Number.parseInt(monthText, 10)
  const day = Number.parseInt(dayText, 10)
  const date = new Date(Date.UTC(year, month - 1, day))

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }

  return date
}

function formatInputDate(date: Date): string {
  const year = date.getUTCFullYear()
  const month = `${date.getUTCMonth() + 1}`.padStart(2, '0')
  const day = `${date.getUTCDate()}`.padStart(2, '0')

  return `${year}-${month}-${day}`
}

export function addDaysToInputDate(value: string, days: number): string {
  const date = parseInputDate(value)

  if (!date || !Number.isFinite(days)) {
    return value
  }

  date.setUTCDate(date.getUTCDate() + Math.trunc(days))

  return formatInputDate(date)
}

export function calculateArrivalDate(
  pickupDate: string,
  offsetDays = DEFAULT_ARRIVAL_OFFSET_DAYS,
): string {
  return pickupDate ? addDaysToInputDate(pickupDate, offsetDays) : ''
}

export function calculateDateOffsetDays(startDate: string, endDate: string): number | null {
  const start = parseInputDate(startDate)
  const end = parseInputDate(endDate)

  if (!start || !end) {
    return null
  }

  return Math.round((end.getTime() - start.getTime()) / MS_PER_DAY)
}

export function readArrivalOffsetDays(
  pickupDate: string,
  arrivalDate: string,
  fallback = DEFAULT_ARRIVAL_OFFSET_DAYS,
): number {
  return calculateDateOffsetDays(pickupDate, arrivalDate) ?? fallback
}

export function createEmptyLineItem(): DraftLineItem {
  return {
    vehicleKey: '',
    productId: '',
    destinationName: '',
    receiverWarehouseName: '',
    receiverName: '',
    receiverPhone: '',
    receiverAddress: '',
    customerReceivingTime: '',
    vehicleNumber: '',
    vehicleType: '',
    driverName: '',
    driverPhone: '',
    driverIdCard: '',
    pickupTonnage: '',
    deliveryTonnage: '',
    pickupQuantity: '',
    deliveryQuantity: '',
    shipmentQuantity: '',
    batch: '',
    pickupNotes: '',
    deliveryNotes: '',
  }
}

export function parseKilogramsPerUnit(specification: string): number | null {
  const match = specification.replace(/\s+/g, '').match(/(\d+(?:\.\d+)?)(?:kg|千克|公斤)/i)

  if (!match) {
    return null
  }

  const value = Number.parseFloat(match[1])

  return Number.isFinite(value) && value > 0 ? value : null
}

function parseShipmentQuantity(value: string): number | null {
  const match = value.replace(/,/g, '').match(/\d+(?:\.\d+)?/)

  if (!match) {
    return null
  }

  const quantity = Number.parseFloat(match[0])

  return Number.isFinite(quantity) && quantity > 0 ? quantity : null
}

function formatTons(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  const text = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')

  return `${text}吨`
}

export function calculatePickupTonnage(
  product: ProductRecord | null | undefined,
  shipmentQuantity: string,
): string {
  const kilogramsPerUnit = product ? parseKilogramsPerUnit(product.specification) : null
  const quantity = parseShipmentQuantity(shipmentQuantity)

  if (!kilogramsPerUnit || !quantity) {
    return ''
  }

  return formatTons((quantity * kilogramsPerUnit) / 1000)
}

function isManualFlag(value: unknown): boolean {
  return value === true
}

function hasOwnString<T extends object>(source: T, key: keyof T): boolean {
  return typeof source[key] === 'string'
}

function shouldTreatAsManual(value: string, fallback: string, flag: unknown): boolean {
  return isManualFlag(flag) || (value.trim() !== '' && value !== fallback)
}

function pickExistingId<T extends { id: string }>(records: T[], current: string): string {
  return records.some((record) => record.id === current) ? current : ''
}

function matchesKeyword(record: { name: string; shortName?: string }, keyword: string): boolean {
  return record.name.includes(keyword) || Boolean(record.shortName?.includes(keyword))
}

function findDefaultServiceCompanyId(bootstrap: BootstrapPayload): string {
  const username = bootstrap.currentUser.username
  const keyword = username === 'lizizhao' ? '恒伟实创' : username === 'jessie' ? '吉维尼' : ''

  if (keyword) {
    const matched = bootstrap.masterData.serviceCompanies.find((company) =>
      matchesKeyword(company, keyword),
    )

    if (matched) {
      return matched.id
    }
  }

  return bootstrap.masterData.serviceCompanies[0]?.id ?? ''
}

function findPermittedCustomerId(bootstrap: BootstrapPayload): string {
  return bootstrap.currentUser.customerIds?.find((customerId) =>
    bootstrap.masterData.customers.some((customer) => customer.id === customerId) && (!bootstrap.receivingRelations || bootstrap.receivingRelations.some(row => row.customerId === customerId)),
  ) ?? ''
}

function findDefaultCustomerId(bootstrap: BootstrapPayload): string {
  if (bootstrap.receivingRelations) return ''
  const username = bootstrap.currentUser.username
  const keyword = username === 'lizizhao' ? '正新' : username === 'jessie' ? '塔斯汀' : ''

  if (!keyword) {
    return findPermittedCustomerId(bootstrap)
  }

  return bootstrap.masterData.customers.find((customer) => (!bootstrap.receivingRelations || bootstrap.receivingRelations.some(row => row.customerId === customer.id)) && matchesKeyword(customer, keyword))?.id ??
    findPermittedCustomerId(bootstrap)
}

function pickServiceCompanyId(bootstrap: BootstrapPayload, serviceCompanyId: string | undefined): string {
  return !bootstrap.hiddenServiceCompanyIds?.includes(serviceCompanyId ?? '') && bootstrap.masterData.serviceCompanies.some((company) => company.id === serviceCompanyId)
    ? serviceCompanyId ?? ''
    : ''
}

export function applyCustomerServiceCompanyDefaults(
  values: DraftFormValues,
  bootstrap: BootstrapPayload,
): DraftFormValues {
  const defaults = bootstrap.customerHeaderDefaults?.[values.customerId]
  const pickupServiceCompanyId = values.manualHeaderFields?.includes('pickupServiceCompanyId') ? values.pickupServiceCompanyId ?? '' : pickServiceCompanyId(bootstrap, defaults?.pickupServiceCompanyId)
  const deliveryServiceCompanyId = values.manualHeaderFields?.includes('deliveryServiceCompanyId') ? values.deliveryServiceCompanyId ?? '' : pickServiceCompanyId(bootstrap, defaults?.deliveryServiceCompanyId)
  const serviceCompanyId = pickupServiceCompanyId && deliveryServiceCompanyId ? deliveryServiceCompanyId : ''

  return {
    ...values,
    pickupServiceCompanyId,
    deliveryServiceCompanyId,
    serviceCompanyId: values.manualHeaderFields?.includes('serviceCompanyId') ? values.serviceCompanyId : serviceCompanyId,
  }
}

function normalizeWarehouseKey(value: string): string {
  return value
    .replace(/[（）()]/g, '')
    .replace(/\s+/g, '')
    .replace(/(?:仓库?|库)$/, '')
    .trim()
}

export function receiverWarehouseCandidates(
  bootstrap: BootstrapPayload, customerId: string, warehouseName: string,
): WarehouseRecord[] {
  const source = normalizeWarehouseKey(warehouseName)
  if (!customerId || !source || bootstrap.receivingRelationsError) return []
  const relation = bootstrap.receivingRelations?.find(row => row.customerId === customerId)
  if (bootstrap.receivingRelations && !relation) return []
  const matches = bootstrap.masterData.warehouses.filter(warehouse =>
    !bootstrap.hiddenWarehouseIds?.includes(warehouse.id) &&
    [warehouse.destinationName, warehouse.warehouseName].map(normalizeWarehouseKey).includes(source))
  const direct = matches.filter(warehouse => warehouse.customerId === customerId)
  const candidates = direct.length ? direct : matches.filter(warehouse => relation?.warehouseIds.includes(warehouse.id))
  return [...new Map(candidates.map(row => [row.id, row])).values()]
}

export function findReceiverWarehouseMatch(bootstrap: BootstrapPayload, customerId: string, warehouseName: string, selectedId?: string): WarehouseRecord | null {
  const candidates = receiverWarehouseCandidates(bootstrap, customerId, warehouseName)
  return candidates.find(row => row.id === selectedId) ?? (candidates.length === 1 ? candidates[0] : null)
}

export const receiverFields = ['receiverName', 'receiverPhone', 'receiverAddress'] as const

export function syncReceiverFields<T extends {
  receiverName?: string; receiverPhone?: string; receiverAddress?: string
  receiverAutoValues?: Partial<Record<typeof receiverFields[number], string>>
  receiverManualFields?: Array<typeof receiverFields[number]>
}>(values: T, warehouse: WarehouseRecord | null): T {
  const next = { ...values, receiverAutoValues: { ...values.receiverAutoValues } }
  for (const key of receiverFields) {
    const current = values[key] ?? ''
    const prior = values.receiverAutoValues?.[key]
    if (values.receiverManualFields?.includes(key) || (current && current !== prior)) {
      delete next.receiverAutoValues[key]
      continue
    }
    const value = warehouse?.[key] ?? ''
    Object.assign(next, { [key]: value })
    next.receiverAutoValues[key] = value
  }
  return next
}

export function syncReceiverWarehouseFromMasterData(values: DraftFormValues, bootstrap: BootstrapPayload): DraftFormValues {
  const warehouse = findReceiverWarehouseMatch(bootstrap, values.customerId, values.receiverWarehouseName || values.destinationName, values.receiverWarehouseId)
  const next = syncReceiverFields(values, warehouse)
  return {
    ...next,
    receiverWarehouseId: warehouse?.id,
    // 匹配结果只补充收货资料，不以规范仓名或城市覆盖识别/手填的仓库线索。
    ...(warehouse ? { destinationName: values.destinationName || warehouse.destinationName } : {}),
    lineItems: values.lineItems.map((item, index) => {
      const name = index === 0 ? values.receiverWarehouseName || values.destinationName : item.receiverWarehouseName || item.destinationName || ''
      const match = findReceiverWarehouseMatch(bootstrap, values.customerId, name, index === 0 ? warehouse?.id : item.receiverWarehouseId)
      const source = index === 0 ? { ...item, ...Object.fromEntries(receiverFields.map(key => [key, next[key]])), receiverAutoValues: next.receiverAutoValues, receiverManualFields: next.receiverManualFields, destinationName: next.destinationName, receiverWarehouseName: next.receiverWarehouseName } : item
      return { ...syncReceiverFields(source, match), receiverWarehouseId: match?.id }
    }),
  }
}

export function normalizeLineItems(
  bootstrap: BootstrapPayload,
  current?: Partial<DraftFormValues>,
): DraftLineItem[] {
  const source =
    current?.lineItems && current.lineItems.length > 0
      ? current.lineItems
      : [
          {
            productId: current?.productId ?? '',
            destinationName: '',
            receiverWarehouseName: '',
            receiverName: '',
            receiverPhone: '',
            receiverAddress: '',
            customerReceivingTime: '',
            vehicleNumber: current?.vehicleNumber ?? '',
            vehicleType: current?.vehicleType ?? '',
            driverName: current?.driverName ?? '',
            driverPhone: current?.driverPhone ?? '',
            driverIdCard: current?.driverIdCard ?? '',
            pickupTonnage: current?.pickupTonnage ?? '',
            deliveryTonnage: current?.deliveryTonnage ?? '',
            pickupQuantity: current?.pickupQuantity ?? '',
            deliveryQuantity: current?.deliveryQuantity ?? '',
            shipmentQuantity: current?.shipmentQuantity ?? '',
            batch: current?.batch ?? '',
            pickupNotes: current?.pickupNotes ?? '',
            deliveryNotes: current?.deliveryNotes ?? '',
          },
        ]

  const normalized: DraftLineItem[] = source.slice(0, DOCUMENT_DETAIL_LINE_COUNT).map((item, index) => {
    const shipmentQuantity = item.shipmentQuantity ?? ''
    const pickupQuantity = item.pickupQuantity ?? shipmentQuantity
    const deliveryQuantity = (item.deliveryQuantity ?? shipmentQuantity) || pickupQuantity
    const pickupTonnage = item.pickupTonnage ?? ''
    const deliveryTonnage = item.deliveryTonnage ?? pickupTonnage

    return {
      receiverWarehouseId: item.receiverWarehouseId,
      receiverAutoValues: item.receiverAutoValues,
      receiverManualFields: item.receiverManualFields,
      vehicleKey: item.vehicleKey ?? '',
      productId: pickExistingId(bootstrap.masterData.products, item.productId ?? ''),
      destinationName: item.destinationName ?? '',
      receiverWarehouseName: item.receiverWarehouseName ?? '',
      receiverName: item.receiverName ?? '',
      receiverPhone: item.receiverPhone ?? '',
      receiverAddress: item.receiverAddress ?? '',
      customerReceivingTime: item.customerReceivingTime ?? '',
      vehicleNumber: item.vehicleNumber ?? '',
      vehicleType: item.vehicleType ?? '',
      driverName: item.driverName ?? '',
      driverPhone: item.driverPhone ?? '',
      driverIdCard: item.driverIdCard ?? '',
      pickupTonnage,
      deliveryTonnage,
      pickupQuantity,
      deliveryQuantity,
      shipmentQuantity: pickupQuantity || shipmentQuantity,
      batch: item.batch ?? '',
      pickupNotes: item.pickupNotes ?? '',
      deliveryNotes:
        typeof item.deliveryNotes === 'string'
          ? item.deliveryNotes
          : index === 0
            ? current?.deliveryNotes ?? ''
            : '',
      isPickupTonnageManual: isManualFlag(item.isPickupTonnageManual),
      isDeliveryTonnageManual: shouldTreatAsManual(
        deliveryTonnage,
        pickupTonnage,
        item.isDeliveryTonnageManual,
      ),
      isPickupQuantityManual: isManualFlag(item.isPickupQuantityManual),
      isDeliveryQuantityManual: shouldTreatAsManual(
        deliveryQuantity,
        pickupQuantity,
        item.isDeliveryQuantityManual,
      ),
    }
  })

  while (normalized.length < DOCUMENT_DETAIL_LINE_COUNT) {
    normalized.push(createEmptyLineItem())
  }

  return normalized
}

export function syncDraftFromLineItems(
  values: DraftFormValues,
  bootstrap?: BootstrapPayload,
): DraftFormValues {
  const lineItems = values.lineItems.map((item, index) => {
    const productId = item.productId || (index === 0 ? values.productId : '')
    const product = bootstrap?.masterData.products.find((record) => record.id === productId) ?? null
    const itemHasPickupQuantity = hasOwnString(item, 'pickupQuantity')
    const itemHasDeliveryQuantity = hasOwnString(item, 'deliveryQuantity')
    const legacyQuantity = item.shipmentQuantity || (index === 0 ? values.shipmentQuantity : '')
    const pickupQuantity =
      itemHasPickupQuantity && item.pickupQuantity.trim()
        ? item.pickupQuantity
        : legacyQuantity || (index === 0 ? values.pickupQuantity : '')
    const deliveryQuantityManual =
      isManualFlag(item.isDeliveryQuantityManual) && itemHasDeliveryQuantity
    const deliveryQuantity = deliveryQuantityManual ? item.deliveryQuantity : pickupQuantity
    const calculatedPickupTonnage = calculatePickupTonnage(product, pickupQuantity)
    const calculatedDeliveryTonnage = calculatePickupTonnage(product, deliveryQuantity)
    const pickupTonnageManual =
      isManualFlag(item.isPickupTonnageManual) && item.pickupTonnage.trim() !== ''
    const pickupTonnage = pickupTonnageManual
      ? item.pickupTonnage
      : calculatedPickupTonnage || item.pickupTonnage
    const deliveryTonnageManual =
      isManualFlag(item.isDeliveryTonnageManual) &&
      typeof item.deliveryTonnage === 'string'
    const deliveryTonnage = deliveryTonnageManual
      ? item.deliveryTonnage
      : deliveryQuantityManual
        ? calculatedDeliveryTonnage || item.deliveryTonnage || pickupTonnage
        : pickupTonnage

    return {
      ...item,
      vehicleKey: item.vehicleKey ?? '',
      productId,
      pickupTonnage,
      deliveryTonnage,
      pickupQuantity,
      deliveryQuantity,
      shipmentQuantity: pickupQuantity || legacyQuantity,
      batch: item.batch || (index === 0 ? values.batch : ''),
      pickupNotes: item.pickupNotes || (index === 0 ? values.pickupNotes : ''),
      deliveryNotes:
        typeof item.deliveryNotes === 'string'
          ? item.deliveryNotes
          : index === 0
            ? values.deliveryNotes
            : '',
      isPickupTonnageManual: pickupTonnageManual,
      isDeliveryTonnageManual: deliveryTonnageManual,
      isPickupQuantityManual: isManualFlag(item.isPickupQuantityManual) && pickupQuantity.trim() !== '',
      isDeliveryQuantityManual: deliveryQuantityManual,
    }
  })
  const primary =
    lineItems.find((item) =>
      item.productId.trim() ||
      item.vehicleNumber.trim() ||
      item.pickupQuantity.trim() ||
      item.shipmentQuantity.trim()
    ) ??
    lineItems[0] ??
    createEmptyLineItem()
  const primaryProduct =
    bootstrap?.masterData.products.find((record) => record.id === (primary.productId || values.productId)) ??
    null
  const primaryPickupQuantity = primary.pickupQuantity || primary.shipmentQuantity || values.pickupQuantity || values.shipmentQuantity
  const primaryPickupTonnage =
    primary.pickupTonnage ||
    calculatePickupTonnage(primaryProduct, primaryPickupQuantity) ||
    values.pickupTonnage
  const primaryDeliveryQuantity = primary.deliveryQuantity || primaryPickupQuantity || values.deliveryQuantity
  const primaryDeliveryTonnage = primary.deliveryTonnage || primaryPickupTonnage || values.deliveryTonnage

  return {
    ...values,
    lineItems,
    productId: primary.productId || values.productId,
    destinationName: values.destinationName || primary.destinationName || values.destinationName,
    receiverWarehouseName:
      values.receiverWarehouseName || primary.receiverWarehouseName || primary.destinationName || values.receiverWarehouseName,
    receiverName: values.receiverName || primary.receiverName || values.receiverName,
    receiverPhone: values.receiverPhone || primary.receiverPhone || values.receiverPhone,
    receiverAddress: values.receiverAddress || primary.receiverAddress || values.receiverAddress,
    customerReceivingTime:
      values.customerReceivingTime || primary.customerReceivingTime || values.customerReceivingTime,
    vehicleNumber: primary.vehicleNumber || values.vehicleNumber,
    vehicleType: primary.vehicleType || values.vehicleType,
    driverName: primary.driverName || values.driverName,
    driverPhone: primary.driverPhone || values.driverPhone,
    driverIdCard: primary.driverIdCard || values.driverIdCard,
    pickupTonnage: primaryPickupTonnage,
    deliveryTonnage: primaryDeliveryTonnage,
    pickupQuantity: primaryPickupQuantity,
    deliveryQuantity: primaryDeliveryQuantity,
    shipmentQuantity: primaryPickupQuantity || values.shipmentQuantity,
    batch: primary.batch || values.batch,
    pickupNotes: primary.pickupNotes || values.pickupNotes,
    deliveryNotes: primary.deliveryNotes || values.deliveryNotes,
  }
}

export function createBlankDraftValues(
  bootstrap: BootstrapPayload,
  now = new Date(),
): DraftFormValues {
  const today = todayInputValue(now)
  const values: DraftFormValues = {
    serviceCompanyId: findDefaultServiceCompanyId(bootstrap),
    pickupStampEnabled: true,
    deliveryStampEnabled: true,
    customerId: findDefaultCustomerId(bootstrap),
    productId: '',
    upstreamCompanyName: bootstrap.masterData.upstreamCompanies[0]?.name ?? '',
    pickupWarehouseName: '',
    originName: '',
    destinationName: '',
    receiverWarehouseName: '',
    receiverName: '',
    receiverPhone: '',
    receiverAddress: '',
    vehicleNumber: '',
    vehicleType: '',
    driverName: '',
    driverPhone: '',
    driverIdCard: '',
    pickupDate: today,
    shippingDate: today,
    arrivalDate: calculateArrivalDate(today),
    fillDate: today,
    pickupTonnage: '',
    deliveryTonnage: '',
    pickupQuantity: '',
    deliveryQuantity: '',
    shipmentQuantity: '',
    batch: '',
    upstreamContractNumber: '',
    downstreamContractNumber: '',
    customerReceivingTime: '',
    pickupNotes: '',
    deliveryNotes: '',
    lineItems: normalizeLineItems(bootstrap),
  }

  return syncDraftFromLineItems(applyCustomerServiceCompanyDefaults(values, bootstrap), bootstrap)
}

const DRAFT_BUSINESS_CONTENT_FIELDS = [
  'productId',
  'pickupWarehouseName',
  'originName',
  'destinationName',
  'receiverWarehouseName',
  'receiverName',
  'receiverPhone',
  'receiverAddress',
  'vehicleNumber',
  'vehicleType',
  'driverName',
  'driverPhone',
  'driverIdCard',
  'pickupTonnage',
  'deliveryTonnage',
  'pickupQuantity',
  'deliveryQuantity',
  'shipmentQuantity',
  'batch',
  'upstreamContractNumber',
  'downstreamContractNumber',
  'customerReceivingTime',
  'pickupNotes',
  'deliveryNotes',
] as const

const LINE_ITEM_BUSINESS_CONTENT_FIELDS = [
  'productId',
  'destinationName',
  'receiverWarehouseName',
  'receiverName',
  'receiverPhone',
  'receiverAddress',
  'customerReceivingTime',
  'vehicleNumber',
  'vehicleType',
  'driverName',
  'driverPhone',
  'driverIdCard',
  'pickupTonnage',
  'deliveryTonnage',
  'pickupQuantity',
  'deliveryQuantity',
  'shipmentQuantity',
  'batch',
  'pickupNotes',
  'deliveryNotes',
] as const

export function hasDraftBusinessContent(values: DraftFormValues | null | undefined): boolean {
  if (!values) {
    return false
  }

  for (const field of DRAFT_BUSINESS_CONTENT_FIELDS) {
    if (values[field].trim() !== '') {
      return true
    }
  }

  return values.lineItems.some((item) =>
    LINE_ITEM_BUSINESS_CONTENT_FIELDS.some((field) => (item[field] ?? '').trim() !== ''),
  )
}

export function draftRequiresContract(
  values: DraftFormValues,
  products?: ProductRecord[],
): boolean {
  if (!products) {
    return true
  }

  const selectedProductIds = new Set(
    [values.productId, ...values.lineItems.map((lineItem) => lineItem.productId)].filter(Boolean),
  )

  if (selectedProductIds.size === 0) {
    return true
  }

  return [...selectedProductIds].some((productId) => {
    const product = products.find((record) => record.id === productId)
    return product?.requiresContract !== false
  })
}

export function getDraftExportMissingFields(
  values: DraftFormValues,
  products?: ProductRecord[],
): string[] {
  const missing: string[] = []

  if (!(values.pickupServiceCompanyId || values.serviceCompanyId).trim()) missing.push('提货抬头')
  if (!(values.deliveryServiceCompanyId || values.serviceCompanyId).trim()) missing.push('送货抬头')
  if (!values.customerId.trim()) missing.push('客户')
  if (!values.productId.trim()) missing.push('产品')
  if (!values.upstreamCompanyName.trim()) missing.push('上游公司')
  if (!values.pickupWarehouseName.trim()) missing.push('提货仓')
  if (!values.receiverWarehouseName.trim()) missing.push('收货仓')
  if (!values.receiverName.trim()) missing.push('收货人')
  if (draftRequiresContract(values, products) && !values.upstreamContractNumber.trim()) missing.push('合同编号')
  if (!values.vehicleNumber.trim()) missing.push('车牌号')
  if (!values.driverName.trim()) missing.push('司机')

  return missing
}

export function getDraftAttentionMissingFields(values: DraftFormValues, products?: ProductRecord[]): string[] {
  const missing = new Set(getDraftExportMissingFields(values, products))

  if (!values.pickupDate.trim()) missing.add('提货日期')
  if (!values.receiverPhone.trim()) missing.add('收货电话')
  if (!values.receiverAddress.trim()) missing.add('收货地址')
  if (!values.arrivalDate.trim()) missing.add('到货日期')
  if (!values.customerReceivingTime.trim()) missing.add('客户收货时间')
  if (!values.vehicleType.trim()) missing.add('车型')
  if (!values.driverPhone.trim()) missing.add('司机电话')
  if (!values.driverIdCard.trim()) missing.add('司机身份证')
  if (!values.batch.trim()) missing.add('批次')
  if (!values.fillDate.trim()) missing.add('填表日期')

  return Array.from(missing)
}

/** Start a new document with only currently available counterparty selections. */
export function createNextDraftValues(bootstrap: BootstrapPayload, previous: DraftFormValues | null): DraftFormValues {
  let next = createBlankDraftValues(bootstrap)
  if (!previous) return next
  if (bootstrap.masterData.customers.some(row => row.id === previous.customerId)) {
    next.customerId = previous.customerId
    next = applyCustomerServiceCompanyDefaults(next, bootstrap)
  }
  next.serviceCompanyId = pickServiceCompanyId(bootstrap, previous.serviceCompanyId) || next.serviceCompanyId
  next.pickupServiceCompanyId = pickServiceCompanyId(bootstrap, previous.pickupServiceCompanyId) || next.pickupServiceCompanyId
  next.deliveryServiceCompanyId = pickServiceCompanyId(bootstrap, previous.deliveryServiceCompanyId) || next.deliveryServiceCompanyId
  if (bootstrap.masterData.upstreamCompanies.some(row => row.name === previous.upstreamCompanyName)) {
    next.upstreamCompanyName = previous.upstreamCompanyName
  }
  if (previous.upstreamContractNumber.trim()) {
    next.upstreamContractNumber = previous.upstreamContractNumber
  }
  if (previous.downstreamContractNumber.trim()) {
    next.downstreamContractNumber = previous.downstreamContractNumber
  }
  return next
}
