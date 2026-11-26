import {
  applyCustomerServiceCompanyDefaults,
  calculateArrivalDate,
  createEmptyLineItem,
  findReceiverWarehouseMatch,
  syncDraftFromLineItems,
  syncReceiverFields,
  receiverFields,
  syncReceiverWarehouseFromMasterData,
} from './draftModel.js'
import { parseRawInput, type ParsedRawLineItem } from './intake.js'
import type {
  ContractRecord,
  DocumentBootstrapLike,
  DraftFormValues,
  DraftLineItem,
  UpstreamCompanyRecord,
} from './documentTypes.js'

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

function findProduct(
  products: DocumentBootstrapLike['masterData']['products'],
  text: string,
): DocumentBootstrapLike['masterData']['products'][number] | null {
  const normalizeProduct = (value: string) => normalize(value.normalize('NFKC')).toLowerCase().replace(/(?<=\d)(?:千克|公斤)/g, 'kg')
  const source = normalizeProduct(text)
  if (!source) return null

  const candidates = products.map(product => {
    const names = [product.officialName, product.aliasName].map(normalizeProduct).filter(Boolean)
    const specification = normalizeProduct(product.specification)
    return { product, names, qualifiedNames: specification ? names.map(name => `${name}${specification}`) : [] }
  })
  const exactQualified = candidates.filter(({ qualifiedNames }) => qualifiedNames.includes(source))
  if (exactQualified.length) return exactQualified.length === 1 ? exactQualified[0].product : null

  const exactName = candidates.filter(({ names }) => names.includes(source))
  if (exactName.length) return exactName.length === 1 ? exactName[0].product : null

  const qualified = candidates.filter(({ qualifiedNames }) => qualifiedNames.some(name => source.includes(name)))
  if (qualified.length) return qualified.length === 1 ? qualified[0].product : null

  // An explicit package quantity is evidence. An unrecognized specification
  // must stay unresolved instead of falling back to the base product name.
  if (/\d+(?:\.\d+)?(?:kg|mg|g|克|t|吨)/.test(source)) return null

  const partialName = candidates.filter(({ names }) => names.some(name => source.includes(name) || name.includes(source)))
  return partialName.length === 1 ? partialName[0].product : null
}

function hasParsedLineItemContent(lineItem: ParsedRawLineItem): boolean {
  return Object.entries(lineItem).some(
    ([key, value]) => key !== 'vehicleKey' && typeof value === 'string' && value.trim().length > 0,
  )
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

function applyReceiverDetailsToLineItem(
  bootstrap: DocumentBootstrapLike,
  customerId: string,
  lineItem: DraftLineItem,
): DraftLineItem {
  const warehouse = findReceiverWarehouseMatch(
    bootstrap,
    customerId,
    lineItem.receiverWarehouseName || lineItem.destinationName || '',
  )

  return { ...syncReceiverFields(lineItem, warehouse), receiverWarehouseId: warehouse?.id }
}

function applyQuantitiesToLineItem(
  lineItem: DraftLineItem,
  shipmentQuantity: string,
  loadedQuantity: string,
): DraftLineItem {
  if (!shipmentQuantity && !loadedQuantity) {
    return lineItem
  }

  const pickupQuantity = loadedQuantity || shipmentQuantity
  const deliveryQuantity = loadedQuantity && shipmentQuantity
    ? shipmentQuantity
    : pickupQuantity

  return {
    ...lineItem,
    pickupQuantity,
    deliveryQuantity,
    shipmentQuantity: pickupQuantity,
    isPickupQuantityManual: !!loadedQuantity,
    isDeliveryQuantityManual: !!loadedQuantity && !!shipmentQuantity,
  }
}

export interface RecognizeDraftOptions {
  /** Match explicit `产品：...` labels against masterData.products. Default true. */
  recognizeProductLabels?: boolean
  /** Assign a default `'vehicle-1'` key to line 0 for single-vehicle inputs. Default false. */
  defaultSingleVehicleKey?: boolean
}

export function recognizeDraftFromRawInput(
  bootstrap: DocumentBootstrapLike,
  currentDraft: DraftFormValues,
  rawInput: string,
  options: RecognizeDraftOptions = {},
): RecognitionResult {
  const recognizeProductLabels = options.recognizeProductLabels ?? true
  const defaultSingleVehicleKey = options.defaultSingleVehicleKey ?? false
  const parsed = parseRawInput(rawInput)
  const warnings: string[] = []
  let next: DraftFormValues = { ...currentDraft, lineItems: [...currentDraft.lineItems] }
  const hasMultiVehicleLines = parsed.lineItems.length > 0
  const groupNames = [...new Set(bootstrap.receivingRelations?.flatMap(row => row.groupNames) ?? [])].filter(name => name && normalize(rawInput).includes(normalize(name)))
  next.recognizedGroupName = groupNames.length === 1 ? groupNames[0] : ''
  if (groupNames.length > 1) warnings.push('识别到多个集团，请确认具体客户公司。')

  if (recognizeProductLabels && !hasMultiVehicleLines && parsed.product) {
    const product = findProduct(bootstrap.masterData.products, parsed.product)

    if (product) {
      next.productId = product.id
      next.lineItems[0] = { ...next.lineItems[0], productId: product.id }
    } else {
      warnings.push(formatUnrecognizedLabeledValue('产品', parsed.product))
    }
  }

  const customerMatches =
    bootstrap.masterData.customers.filter((record) => {
      if (bootstrap.receivingRelations && !bootstrap.receivingRelations.some(row => row.customerId === record.id)) return false
      const source = normalize(rawInput)
      return [record.name, record.shortName].map(normalize).some((name) => name && source.includes(name))
    })
  const customer = customerMatches.length === 1 ? customerMatches[0] : null
  if (customerMatches.length > 1) warnings.push('识别到多个客户，请选择具体客户公司。')

  if (customer) {
    next.customerId = customer.id
    if (customer.id !== currentDraft.customerId) next = applyCustomerServiceCompanyDefaults(next, bootstrap)
  } else if (parsed.customer) {
    warnings.push(formatUnrecognizedLabeledValue('客户', parsed.customer))
  }

  const upstreamCompany = findUpstreamCompany(bootstrap.masterData.upstreamCompanies, rawInput)

  if (upstreamCompany) {
    next.upstreamCompanyName = upstreamCompany.name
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

  if (parsed.pickupWarehouse) {
    next.pickupWarehouseName = parsed.pickupWarehouse
    next.originName = parsed.pickupWarehouse
  }

  if (!hasMultiVehicleLines && (parsed.shipmentQuantity || parsed.loadedQuantity)) {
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

  if (defaultSingleVehicleKey && !hasMultiVehicleLines) {
    next.lineItems[0] = {
      ...next.lineItems[0],
      vehicleKey: next.lineItems[0]?.vehicleKey?.trim() || 'vehicle-1',
    }
  }

  if (hasMultiVehicleLines) {
    next.lineItems = next.lineItems.map((existingLineItem, index) => {
      const parsedLine = parsed.lineItems[index]

      if (!parsedLine) {
        return createEmptyLineItem()
      }

      if (!hasParsedLineItemContent(parsedLine)) {
        return {
          ...existingLineItem,
          vehicleKey: parsedLine.vehicleKey || existingLineItem.vehicleKey,
        }
      }

      const matchedProduct =
        recognizeProductLabels && parsedLine.product
          ? findProduct(bootstrap.masterData.products, parsedLine.product)
          : null

      if (recognizeProductLabels && parsedLine.product && !matchedProduct) {
        warnings.push(formatUnrecognizedLabeledValue('产品', parsedLine.product))
      }

      const existingProductId = existingLineItem.productId || next.productId

      const lineItem = applyReceiverDetailsToLineItem(
        bootstrap,
        next.customerId,
        applyQuantitiesToLineItem(
          {
            ...createEmptyLineItem(),
            vehicleKey: parsedLine.vehicleKey,
            productId: matchedProduct?.id || (parsedLine.product ? existingProductId : next.productId),
            destinationName: parsedLine.destinationName,
            receiverWarehouseName: parsedLine.receiverWarehouseName || parsedLine.destinationName,
            receiverName: parsedLine.receiverName,
            receiverPhone: parsedLine.receiverPhone,
            receiverAddress: parsedLine.receiverAddress,
            customerReceivingTime: parsedLine.customerReceivingTime,
            vehicleNumber: parsedLine.vehicleNumber,
            vehicleType: parsedLine.vehicleType,
            driverName: parsedLine.driverName,
            driverPhone: parsedLine.phone,
            driverIdCard: parsedLine.idCard,
            batch: parsedLine.batch,
            pickupNotes: parsedLine.notes,
            deliveryNotes: parsedLine.notes,
          },
          parsedLine.shipmentQuantity,
          parsedLine.loadedQuantity,
        ),
      )

      return lineItem
    })

    const firstVehicleProductId = next.lineItems[0]?.productId || next.productId
    if (firstVehicleProductId) {
      next.lineItems = next.lineItems.map((item, index) => {
        const parsedLine = parsed.lineItems[index]
        if (
          index > 0 &&
          parsedLine &&
          hasParsedLineItemContent(parsedLine) &&
          !parsedLine.product &&
          !item.productId
        ) {
          return { ...item, productId: firstVehicleProductId }
        }
        return item
      })
    }

    const firstDeliveryLine = next.lineItems.find(
      (item) => item.destinationName || item.receiverWarehouseName || item.receiverName,
    )

    if (firstDeliveryLine) {
      next.destinationName = next.destinationName || firstDeliveryLine.destinationName || ''
      next.receiverWarehouseName =
        next.receiverWarehouseName || firstDeliveryLine.receiverWarehouseName || firstDeliveryLine.destinationName || ''
      next.receiverName = next.receiverName || firstDeliveryLine.receiverName || ''
      next.receiverPhone = next.receiverPhone || firstDeliveryLine.receiverPhone || ''
      next.receiverAddress = next.receiverAddress || firstDeliveryLine.receiverAddress || ''
      next.customerReceivingTime = next.customerReceivingTime || firstDeliveryLine.customerReceivingTime || ''
    }
  }

  if (!hasMultiVehicleLines && parsed.vehicleNumber) {
    next.vehicleNumber = parsed.vehicleNumber
    next.lineItems[0] = { ...next.lineItems[0], vehicleNumber: parsed.vehicleNumber }
  }

  if (!hasMultiVehicleLines && parsed.vehicleType) {
    next.vehicleType = parsed.vehicleType
    next.lineItems[0] = { ...next.lineItems[0], vehicleType: parsed.vehicleType }
  }

  if (!hasMultiVehicleLines && parsed.driverName) {
    next.driverName = parsed.driverName
    next.lineItems[0] = { ...next.lineItems[0], driverName: parsed.driverName }
  }

  if (!hasMultiVehicleLines && parsed.phone) {
    next.driverPhone = parsed.phone
    next.lineItems[0] = { ...next.lineItems[0], driverPhone: parsed.phone }
  }

  if (!hasMultiVehicleLines && parsed.idCard) {
    next.driverIdCard = parsed.idCard
    next.lineItems[0] = { ...next.lineItems[0], driverIdCard: parsed.idCard }
  }

  if (!hasMultiVehicleLines && parsed.batch) {
    next.batch = parsed.batch
    next.lineItems[0] = { ...next.lineItems[0], batch: parsed.batch }
  }

  if (!hasMultiVehicleLines && parsed.notes) {
    next.deliveryNotes = parsed.notes
    next.pickupNotes = parsed.notes
    next.lineItems[0] = {
      ...next.lineItems[0],
      pickupNotes: parsed.notes,
      deliveryNotes: parsed.notes,
    }
  }

  const recognizedItems = [
    customer,
    upstreamCompany,
    parsed.contractNumber,
    recognizeProductLabels && !hasMultiVehicleLines && parsed.product,
    parsed.date,
    parsed.pickupWarehouse,
    parsed.route,
    parsed.shipmentQuantity,
    parsed.loadedQuantity,
    parsed.vehicleNumber,
    parsed.vehicleType,
    parsed.driverName,
    parsed.phone,
    parsed.idCard,
    parsed.batch,
    parsed.notes,
    ...parsed.lineItems.flatMap((item) => [
      item.destinationName,
      item.product,
      item.receiverWarehouseName,
      item.receiverName,
      item.receiverPhone,
      item.receiverAddress,
      item.customerReceivingTime,
      item.vehicleNumber,
      item.vehicleType,
      item.shipmentQuantity,
      item.loadedQuantity,
      item.driverName,
      item.phone,
      item.idCard,
      item.batch,
      item.notes,
    ]),
  ].filter(Boolean)
  const filledItems = [
    customer ? next.customerId : '',
    upstreamCompany ? next.upstreamCompanyName : '',
    parsed.contractNumber ? next.upstreamContractNumber || next.downstreamContractNumber : '',
    recognizeProductLabels && !hasMultiVehicleLines && parsed.product ? next.productId : '',
    parsed.date ? next.pickupDate : '',
    parsed.pickupWarehouse ? next.pickupWarehouseName : '',
    parsed.route ? next.pickupWarehouseName && next.receiverWarehouseName : '',
    parsed.shipmentQuantity && !hasMultiVehicleLines ? next.shipmentQuantity : '',
    parsed.loadedQuantity && !hasMultiVehicleLines ? next.pickupQuantity : '',
    parsed.vehicleNumber && !hasMultiVehicleLines ? next.vehicleNumber : '',
    parsed.vehicleType && !hasMultiVehicleLines ? next.vehicleType : '',
    parsed.driverName && !hasMultiVehicleLines ? next.driverName : '',
    parsed.phone && !hasMultiVehicleLines ? next.driverPhone : '',
    parsed.idCard && !hasMultiVehicleLines ? next.driverIdCard : '',
    parsed.batch && !hasMultiVehicleLines ? next.batch : '',
    parsed.notes && !hasMultiVehicleLines ? next.deliveryNotes : '',
    ...parsed.lineItems.flatMap((item, index) => {
      const lineItem = next.lineItems[index]

      return [
        item.product ? lineItem?.productId : '',
        item.destinationName ? lineItem?.destinationName : '',
        item.receiverWarehouseName ? lineItem?.receiverWarehouseName : '',
        item.receiverName ? lineItem?.receiverName : '',
        item.receiverPhone ? lineItem?.receiverPhone : '',
        item.receiverAddress ? lineItem?.receiverAddress : '',
        item.customerReceivingTime ? lineItem?.customerReceivingTime : '',
        item.vehicleNumber ? lineItem?.vehicleNumber : '',
        item.vehicleType ? lineItem?.vehicleType : '',
        item.shipmentQuantity ? lineItem?.shipmentQuantity : '',
        item.loadedQuantity ? lineItem?.pickupQuantity : '',
        item.driverName ? lineItem?.driverName : '',
        item.phone ? lineItem?.driverPhone : '',
        item.idCard ? lineItem?.driverIdCard : '',
        item.batch ? lineItem?.batch : '',
        item.notes ? lineItem?.pickupNotes : '',
      ]
    }),
  ].filter(Boolean)

  for (const key of currentDraft.receiverManualFields ?? []) next[key] = currentDraft[key]
  next.receiverManualFields = currentDraft.receiverManualFields
  next.lineItems = next.lineItems.map((item, index) => {
    const prior = currentDraft.lineItems.find(row => row.vehicleKey && row.vehicleKey === item.vehicleKey) ?? currentDraft.lineItems[index]
    if (!prior) return item
    const preserved = { ...item, receiverManualFields: prior.receiverManualFields }
    for (const key of receiverFields) if (prior.receiverManualFields?.includes(key)) preserved[key] = prior[key]
    return preserved
  })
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
