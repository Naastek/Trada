import { DOCUMENT_DETAIL_LINE_COUNT } from "../../../shared/documentLines"
import type { DraftFormValues, DraftLineItem } from "../../../shared/types"

export type RecognitionMode = 'single' | 'multi'
export type DraftVehicleGroup = { key: string; lineIndexes: number[] }

const SINGLE_VEHICLE_RAW_INPUT_TEMPLATE = `提货日期：
起止地：
车号：
车型：
产品：
装运数量：
司机姓名：
电话：
身份证：
批次：；

备注：随货 COA
本车实装*件，需要换纸箱*个`

export const RAW_INPUT_EXAMPLE_PLACEHOLDER = `提货日期：2026/09/01
起止地：青岛-徐州
车号：京A12345
车型：9.6米厢式车
产品：维艺起酥油
装运数量：194件
司机姓名：张三
电话：13900000001
身份证：110101199001010012
批次：20260101 100袋；20260102 94袋

备注：随货 COA
本车实装194件，需要换纸箱2个`

export const CARGO_RAW_INPUT_TEMPLATE = `产品：
装运数量：
批次：；

本车实装*件，需要换纸箱*个`

export const VEHICLE_RAW_INPUT_TEMPLATE = `提货日期：
起止地：
车号：
车型：
司机姓名：
电话：
身份证：

备注：随货 COA`

const CARGO_RAW_INPUT_LINE_PATTERN = /^(?:产品|装运数量|发运数量|运输数量|提货数量|送货数量|提货件数|送货件数|提货吨数|送货吨数|吨数|重量|件数|箱数|数量|批次)\s*[：:]/

const CARGO_RAW_INPUT_SENTENCE_PATTERN = /^(?:本车实装|本车装)/

const VEHICLE_RAW_INPUT_LINE_PATTERN = /^(?:客户|合同编号|合同号|合同|日期|提货日期|提货仓|发货仓|起止地|起止|路线|线路|送达仓|收货仓|目的地|接收人|收货人|收货电话|接收电话|收货地址|客户收货时间|车牌号|汽车号|车号|车牌|车辆|车型|驾驶员姓名|司机姓名|驾驶员|司机|驾驶员电话|司机电话|电话|司机身份证号码|司机身份证号|身份证号码|身份证号|身份证|备注)\s*[：:]/

const MULTI_VEHICLE_RAW_INPUT_TEMPLATE = SINGLE_VEHICLE_RAW_INPUT_TEMPLATE

export const RAW_INPUT_TEMPLATES: Record<RecognitionMode, string> = {
  single: SINGLE_VEHICLE_RAW_INPUT_TEMPLATE,
  multi: MULTI_VEHICLE_RAW_INPUT_TEMPLATE,
}

export function createEmptyRawInputs(): string[] {
  return Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, () => '')
}

function isUnfilledRawInputTemplate(value: string, template: string): boolean {
  const normalized = value.trim()
  return !normalized || normalized === template.trim()
}

export function meaningfulRawInput(value: string, template: string): string {
  return isUnfilledRawInputTemplate(value, template) ? '' : value
}

function withDefaultRawInputTemplate(value: string, template: string): string {
  return value.trim() ? value : template
}

export function rawInputTextForCopy(value: string, template: string): string {
  return value.trim() ? value : template
}

export function applyMultiLineRawInputTemplates(
  rawInputs: string[],
  vehicleRawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
): { rawInputs: string[]; vehicleRawInputs: string[] } {
  const nextRawInputs = [...rawInputs]
  const nextVehicleRawInputs = [...vehicleRawInputs]

  vehicleGroups.forEach((group) => {
    const primaryLineIndex = group.lineIndexes[0]

    if (primaryLineIndex === undefined) {
      return
    }

    nextVehicleRawInputs[primaryLineIndex] = withDefaultRawInputTemplate(
      nextVehicleRawInputs[primaryLineIndex] ?? '',
      VEHICLE_RAW_INPUT_TEMPLATE,
    )
    group.lineIndexes.forEach((lineIndex) => {
      nextRawInputs[lineIndex] = withDefaultRawInputTemplate(
        nextRawInputs[lineIndex] ?? '',
        CARGO_RAW_INPUT_TEMPLATE,
      )
    })
  })

  return { rawInputs: nextRawInputs, vehicleRawInputs: nextVehicleRawInputs }
}

function trimRawInputBoundaryLines(lines: string[]): string {
  let start = 0
  let end = lines.length

  while (start < end && !lines[start]?.trim()) start += 1
  while (end > start && !lines[end - 1]?.trim()) end -= 1

  return lines.slice(start, end).join('\n')
}

export function splitVehicleAndCargoRawInput(rawInput: string): { vehicle: string; cargo: string } {
  const vehicleLines: string[] = []
  const cargoLines: string[] = []
  let activeSection: 'vehicle' | 'cargo' = 'vehicle'

  rawInput.split(/\r?\n/).forEach((line) => {
    const normalizedLine = line.trim()

    if (CARGO_RAW_INPUT_LINE_PATTERN.test(normalizedLine) || CARGO_RAW_INPUT_SENTENCE_PATTERN.test(normalizedLine)) {
      activeSection = 'cargo'
    } else if (VEHICLE_RAW_INPUT_LINE_PATTERN.test(normalizedLine)) {
      activeSection = 'vehicle'
    }

    if (activeSection === 'cargo') {
      cargoLines.push(line)
    } else {
      vehicleLines.push(line)
    }
  })

  return {
    vehicle: trimRawInputBoundaryLines(vehicleLines),
    cargo: trimRawInputBoundaryLines(cargoLines),
  }
}

export function combineVehicleAndCargoRawInput(vehicleRawInput: string, cargoRawInput: string): string {
  return [vehicleRawInput.trim(), cargoRawInput.trim()].filter(Boolean).join('\n\n')
}

export function separateRawInputsForMultiLine(
  rawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
): { rawInputs: string[]; vehicleRawInputs: string[] } {
  const nextRawInputs = [...rawInputs]
  const nextVehicleRawInputs = createEmptyRawInputs()

  vehicleGroups.forEach((group) => {
    const primaryLineIndex = group.lineIndexes[0]

    if (primaryLineIndex === undefined) {
      return
    }

    const separated = splitVehicleAndCargoRawInput(rawInputs[primaryLineIndex] ?? '')
    nextRawInputs[primaryLineIndex] = separated.cargo
    nextVehicleRawInputs[primaryLineIndex] = separated.vehicle
  })

  return { rawInputs: nextRawInputs, vehicleRawInputs: nextVehicleRawInputs }
}

export function mergeRawInputsFromMultiLine(
  rawInputs: string[],
  vehicleRawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
): string[] {
  const nextRawInputs = [...rawInputs]

  vehicleGroups.forEach((group) => {
    const primaryLineIndex = group.lineIndexes[0]

    if (primaryLineIndex === undefined) {
      return
    }

    nextRawInputs[primaryLineIndex] = combineVehicleAndCargoRawInput(
      meaningfulRawInput(vehicleRawInputs[primaryLineIndex] ?? '', VEHICLE_RAW_INPUT_TEMPLATE),
      meaningfulRawInput(rawInputs[primaryLineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE),
    )
  })

  return nextRawInputs
}

export function lineHasCargoContent(item: DraftLineItem): boolean {
  return Boolean(item.productId || item.pickupQuantity || item.deliveryQuantity || item.shipmentQuantity || item.batch)
}

export function vehicleKeyForLine(item: DraftLineItem, index: number, mode: RecognitionMode): string {
  if (item.vehicleKey?.trim()) return item.vehicleKey
  if (mode === 'single') return index === 0 ? 'vehicle-1' : ''
  if (index === 0) return 'vehicle-1'
  return lineHasCargoContent(item) || item.vehicleNumber || item.driverName ? `legacy-vehicle-${index + 1}` : ''
}

export function applyVehicleKeys(values: DraftFormValues, mode: RecognitionMode): DraftFormValues {
  const usedKeys = new Set(
    values.lineItems
      .map((item) => item.vehicleKey?.trim())
      .filter((key): key is string => Boolean(key)),
  )
  let nextVehicleNumber = 1
  const nextKey = () => {
    while (usedKeys.has(`vehicle-${nextVehicleNumber}`)) nextVehicleNumber += 1
    const key = `vehicle-${nextVehicleNumber}`
    usedKeys.add(key)
    nextVehicleNumber += 1
    return key
  }

  const lineItemsWithVehicleKeys = values.lineItems.map((item, index) => {
      if (item.vehicleKey?.trim()) return item
      if (!lineHasCargoContent(item) && !item.vehicleNumber && !item.driverName) {
        return { ...item, vehicleKey: index === 0 ? (mode === 'single' ? 'vehicle-1' : nextKey()) : '' }
      }
      return { ...item, vehicleKey: mode === 'single' ? 'vehicle-1' : nextKey() }
    })
  const firstVehicleKey = lineItemsWithVehicleKeys.find((item) => item.vehicleKey?.trim())?.vehicleKey
  const lineItems = lineItemsWithVehicleKeys.map((item) => {
    if (!firstVehicleKey || item.vehicleKey !== firstVehicleKey) {
      return item
    }

    // A single-document draft carries these fields at the draft level. When it
    // enters the multi-vehicle workspace, materialise them on the first
    // vehicle only, retaining any line-level recognition or manual override.
    return {
      ...item,
      destinationName: item.destinationName || values.destinationName,
      receiverWarehouseName: item.receiverWarehouseName || values.receiverWarehouseName,
      receiverName: item.receiverName || values.receiverName,
      receiverPhone: item.receiverPhone || values.receiverPhone,
      receiverAddress: item.receiverAddress || values.receiverAddress,
      customerReceivingTime: item.customerReceivingTime || values.customerReceivingTime,
    }
  })

  return {
    ...values,
    lineItems,
  }
}

export function buildRawInputForRecognition(
  rawInputs: string[],
  vehicleRawInputs: string[],
  vehicleGroups: DraftVehicleGroup[],
  mode: RecognitionMode,
  isMultiLineMode: boolean,
): string {
  if (!isMultiLineMode && mode === 'single' && vehicleGroups.length === 1 && vehicleGroups[0]?.lineIndexes.length === 1) {
    return rawInputs[vehicleGroups[0].lineIndexes[0] ?? 0] ?? ''
  }

  return vehicleGroups
    .map((group, vehicleIndex) => {
      const [primaryLineIndex, ...cargoLineIndexes] = group.lineIndexes
      const storedPrimaryRawInput = rawInputs[primaryLineIndex ?? 0] ?? ''
      const primaryRawInput = isMultiLineMode
        ? meaningfulRawInput(storedPrimaryRawInput, CARGO_RAW_INPUT_TEMPLATE)
        : storedPrimaryRawInput.trim()
      const hasMultipleCargoes = cargoLineIndexes.length > 0
      const vehicleRawInput = meaningfulRawInput(
        vehicleRawInputs[primaryLineIndex ?? 0] ?? '',
        VEHICLE_RAW_INPUT_TEMPLATE,
      )
      const hasRecognitionContent = groupHasRecognitionContent(rawInputs, group, vehicleRawInputs)
      const cargoBlocks = cargoLineIndexes
        .map((lineIndex, cargoIndex) => {
          const cargoRawInput = meaningfulRawInput(rawInputs[lineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE)

          if (!cargoRawInput) {
            return ''
          }

          return [`货物${cargoIndex + 2}：`, cargoRawInput].join('\n')
        })
        .filter(Boolean)

      if (!hasRecognitionContent) {
        return ''
      }

      const primaryCargoBlock = primaryRawInput ? ['货物1：', primaryRawInput].join('\n') : ''
      const primaryBlock = isMultiLineMode
        ? [vehicleRawInput, primaryCargoBlock].filter(Boolean).join('\n\n')
        : hasMultipleCargoes
          ? primaryCargoBlock || primaryRawInput
          : primaryRawInput

      return [`第${vehicleIndex + 1}车：`, primaryBlock, ...cargoBlocks].filter(Boolean).join('\n\n')
    })
    .filter(Boolean)
    .join('\n\n')
}

export function syncProductLineInRawInput(rawInput: string, productName: string): string {
  const productLinePattern = /^([ \t]*)产品[ \t]*[：:][^\r\n]*(?=\r?$)/m

  if (productLinePattern.test(rawInput)) {
    return rawInput.replace(productLinePattern, (_match, indentation: string) => (
      `${indentation}产品：${productName}`
    ))
  }

  if (!productName) {
    return rawInput
  }

  return `${rawInput}${rawInput && !rawInput.endsWith('\n') ? '\n' : ''}产品：${productName}`
}

export function groupHasRecognitionContent(
  rawInputs: string[],
  group: DraftVehicleGroup,
  vehicleRawInputs: string[] = [],
): boolean {
  const primaryLineIndex = group.lineIndexes[0] ?? 0

  return Boolean(meaningfulRawInput(vehicleRawInputs[primaryLineIndex] ?? '', VEHICLE_RAW_INPUT_TEMPLATE))
    || group.lineIndexes.some((lineIndex) => (
      Boolean(meaningfulRawInput(rawInputs[lineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE))
    ))
}

export function compactRecognizedRawInputs(
  rawInputs: string[],
  vehicleRawInputs: string[],
  recognitionVehicleGroups: DraftVehicleGroup[],
): { rawInputs: string[]; vehicleRawInputs: string[] } {
  const nextRawInputs = createEmptyRawInputs()
  const nextVehicleRawInputs = createEmptyRawInputs()
  let nextLineIndex = 0

  recognitionVehicleGroups.forEach((group) => {
    if (
      nextLineIndex >= DOCUMENT_DETAIL_LINE_COUNT ||
      !groupHasRecognitionContent(rawInputs, group, vehicleRawInputs)
    ) {
      return
    }

    const primaryLineIndex = group.lineIndexes[0] ?? 0
    nextVehicleRawInputs[nextLineIndex] = vehicleRawInputs[primaryLineIndex] ?? ''

    group.lineIndexes.forEach((lineIndex) => {
      if (nextLineIndex >= DOCUMENT_DETAIL_LINE_COUNT) {
        return
      }

      nextRawInputs[nextLineIndex] = rawInputs[lineIndex] ?? ''
      nextLineIndex += 1
    })
  })

  return { rawInputs: nextRawInputs, vehicleRawInputs: nextVehicleRawInputs }
}
