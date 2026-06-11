import {
  applyCustomerServiceCompanyDefaults,
  calculateArrivalDate,
  syncDraftFromLineItems,
  syncReceiverWarehouseFromMasterData,
} from './draftModel.js'
import { parseRawInput } from './intake.js'
import type {
  BootstrapPayload,
  ContractRecord,
  DraftFormValues,
  ProductRecord,
  UpstreamCompanyRecord,
} from './types.js'

export interface RecognitionResult {
  draftValues: DraftFormValues
  warnings: string[]
  stats: {
    recognizedCount: number
    matchedCount: number
    pendingCount: number
  }
}

function normalizeDate(value: string, baseDate = ''): string {
  const trimmed = value.trim()
  const dashedMatch = trimmed.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/)

  if (dashedMatch) {
    const [, year, month, day] = dashedMatch
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  }

  const shortChineseMatch = trimmed.match(/^(\d{1,2})月(\d{1,2})日$/)

  if (shortChineseMatch) {
    const [, month, day] = shortChineseMatch
    const baseYear = baseDate.match(/^(\d{4})-/)?.[1] ?? `${new Date().getFullYear()}`
    return `${baseYear}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  }

  return trimmed
}

function normalize(value: string): string {
  return value.replace(/[（）()]/g, '').replace(/\s+/g, '').trim()
}

function findProduct(products: ProductRecord[], text: string): ProductRecord | null {
  const source = normalize(text)

  return (
    products.find((product) =>
      [product.officialName, product.aliasName]
        .map(normalize)
        .filter(Boolean)
        .some((candidate) => source.includes(candidate) || candidate.includes(source)),
    ) ?? null
  )
}

function findUpstreamCompany(companies: UpstreamCompanyRecord[], text: string): UpstreamCompanyRecord | null {
  const source = normalize(text)

  return (
    companies.find((company) =>
      [company.name, company.shortName]
        .map(normalize)
        .filter(Boolean)
        .some((candidate) => source.includes(candidate)),
    ) ?? null
  )
}

function findContract(contracts: ContractRecord[], contractNumber: string): ContractRecord | null {
  const source = normalize(contractNumber)

  return contracts.find((contract) => normalize(contract.contractNumber) === source) ?? null
}

function splitRoute(value: string): { originName: string; destinationName: string } | null {
  const match = value.match(/([\u4e00-\u9fa5A-Za-z0-9]+)\s*(?:->|→|—|–|-|~|至|到)\s*([\u4e00-\u9fa5A-Za-z0-9]+)/)

  if (!match) {
    return null
  }

  return {
    originName: match[1],
    destinationName: match[2],
  }
}

function formatUnrecognizedLabeledValue(label: string, value: string): string {
  const trimmed = value.trim()

  return trimmed ? `${label}：${trimmed}` : ''
}

export function recognizeDraftFromRawInput(
  bootstrap: BootstrapPayload,
  currentDraft: DraftFormValues,
  rawInput: string,
): RecognitionResult {
  const parsed = parseRawInput(rawInput)
  const warnings: string[] = []
  let next: DraftFormValues = { ...currentDraft, lineItems: [...currentDraft.lineItems] }

  const customer =
    bootstrap.masterData.customers.find((record) => {
      const source = normalize(rawInput)
      return [record.name, record.shortName].map(normalize).some((name) => name && source.includes(name))
    }) ?? null

  if (customer) {
    next.customerId = customer.id
    next = applyCustomerServiceCompanyDefaults(next, bootstrap)
  } else if (parsed.customer) {
    warnings.push(formatUnrecognizedLabeledValue('客户', parsed.customer))
  }

  const upstreamCompany = findUpstreamCompany(bootstrap.masterData.upstreamCompanies, rawInput)

  if (upstreamCompany) {
    next.upstreamCompanyName = upstreamCompany.name
  }

  const product = findProduct(bootstrap.masterData.products, rawInput)

  if (product) {
    next.productId = product.id
    next.lineItems[0] = {
      ...next.lineItems[0],
      productId: product.id,
    }
  } else if (parsed.product) {
    warnings.push(formatUnrecognizedLabeledValue('产品', parsed.product))
  }

  const contract = parsed.contractNumber
    ? findContract(bootstrap.masterData.contracts, parsed.contractNumber)
    : null

  if (contract) {
    if (contract.contractType === 'downstream') {
      next.downstreamContractNumber = contract.contractNumber
    } else {
      next.upstreamContractNumber = contract.contractNumber
    }
  } else if (parsed.contractNumber) {
    next.upstreamContractNumber = parsed.contractNumber
  }

  if (parsed.date) {
    const normalizedDate = normalizeDate(parsed.date, currentDraft.fillDate)
    next.pickupDate = normalizedDate
    next.shippingDate = normalizedDate
    next.arrivalDate = calculateArrivalDate(normalizedDate)
  }

  if (parsed.shipmentQuantity || parsed.loadedQuantity) {
    const pickupQuantity = parsed.loadedQuantity || parsed.shipmentQuantity
    const deliveryQuantity = parsed.loadedQuantity && parsed.shipmentQuantity
      ? parsed.shipmentQuantity
      : pickupQuantity
    next.shipmentQuantity = pickupQuantity
    next.pickupQuantity = pickupQuantity
    next.deliveryQuantity = deliveryQuantity
    next.lineItems[0] = {
      ...next.lineItems[0],
      pickupQuantity,
      deliveryQuantity,
      shipmentQuantity: pickupQuantity,
      isPickupQuantityManual: !!parsed.loadedQuantity,
      isDeliveryQuantityManual: !!parsed.loadedQuantity && !!parsed.shipmentQuantity,
    }
  }

  const route = splitRoute(parsed.route)

  if (route) {
    next.pickupWarehouseName = route.originName
    next.originName = route.originName
    next.destinationName = route.destinationName
    next.receiverWarehouseName = route.destinationName
    next = syncReceiverWarehouseFromMasterData(next, bootstrap)
  } else {
    const labeledRoute = rawInput.match(/起止地\s*[:：]\s*([^\n\r]+)/)?.[1]?.trim() ?? ''

    if (labeledRoute) {
      warnings.push(formatUnrecognizedLabeledValue('起止地', labeledRoute))
    }
  }

  if (parsed.vehicleNumber) {
    next.vehicleNumber = parsed.vehicleNumber
    next.lineItems[0] = { ...next.lineItems[0], vehicleNumber: parsed.vehicleNumber }
  }

  if (parsed.vehicleType) {
    next.vehicleType = parsed.vehicleType
    next.lineItems[0] = { ...next.lineItems[0], vehicleType: parsed.vehicleType }
  }

  if (parsed.driverName) {
    next.driverName = parsed.driverName
    next.lineItems[0] = { ...next.lineItems[0], driverName: parsed.driverName }
  }

  if (parsed.phone) {
    next.driverPhone = parsed.phone
    next.lineItems[0] = { ...next.lineItems[0], driverPhone: parsed.phone }
  }

  if (parsed.idCard) {
    next.driverIdCard = parsed.idCard
    next.lineItems[0] = { ...next.lineItems[0], driverIdCard: parsed.idCard }
  }

  if (parsed.sealNumber) {
    next.sealNumber = parsed.sealNumber
  }

  if (parsed.notes) {
    next.deliveryNotes = parsed.notes
    next.pickupNotes = parsed.notes
    next.lineItems[0] = { ...next.lineItems[0], pickupNotes: parsed.notes }
  }

  const recognizedItems = [
    customer,
    upstreamCompany,
    product,
    parsed.contractNumber,
    parsed.date,
    parsed.route,
    parsed.shipmentQuantity,
    parsed.loadedQuantity,
    parsed.vehicleNumber,
    parsed.vehicleType,
    parsed.driverName,
    parsed.phone,
    parsed.idCard,
    parsed.sealNumber,
    parsed.notes,
  ].filter(Boolean)
  const filledItems = [
    customer ? next.customerId : '',
    upstreamCompany ? next.upstreamCompanyName : '',
    product ? next.productId : '',
    parsed.contractNumber ? next.upstreamContractNumber || next.downstreamContractNumber : '',
    parsed.date ? next.pickupDate : '',
    parsed.route ? next.pickupWarehouseName && next.receiverWarehouseName : '',
    parsed.shipmentQuantity ? next.shipmentQuantity : '',
    parsed.loadedQuantity ? next.pickupQuantity : '',
    parsed.vehicleNumber ? next.vehicleNumber : '',
    parsed.vehicleType ? next.vehicleType : '',
    parsed.driverName ? next.driverName : '',
    parsed.phone ? next.driverPhone : '',
    parsed.idCard ? next.driverIdCard : '',
    parsed.sealNumber ? next.sealNumber : '',
    parsed.notes ? next.deliveryNotes : '',
  ].filter(Boolean)

  return {
    draftValues: syncDraftFromLineItems(next, bootstrap),
    warnings: warnings.filter(Boolean),
    stats: {
      recognizedCount: recognizedItems.length,
      matchedCount: filledItems.length,
      pendingCount: 0,
    },
  }
}
