// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { DOCUMENT_DETAIL_LINE_COUNT } from '../../../shared/documentLines'
import { createEmptyLineItem } from '../../../shared/draftModel'
import type { DraftFormValues, DraftLineItem } from '../../../shared/types'
import {
  CARGO_RAW_INPUT_TEMPLATE,
  VEHICLE_RAW_INPUT_TEMPLATE,
  RAW_INPUT_TEMPLATES,
  applyMultiLineRawInputTemplates,
  applyVehicleKeys,
  buildRawInputForRecognition,
  combineVehicleAndCargoRawInput,
  compactRecognizedRawInputs,
  createEmptyRawInputs,
  groupHasRecognitionContent,
  lineHasCargoContent,
  meaningfulRawInput,
  mergeRawInputsFromMultiLine,
  rawInputTextForCopy,
  separateRawInputsForMultiLine,
  splitVehicleAndCargoRawInput,
  syncProductLineInRawInput,
  vehicleKeyForLine,
  type DraftVehicleGroup,
} from './rawInput'

function group(key: string, ...lineIndexes: number[]): DraftVehicleGroup {
  return { key, lineIndexes }
}

function line(overrides: Partial<DraftLineItem> = {}): DraftLineItem {
  return { ...createEmptyLineItem(), ...overrides }
}

function draft(lineItems: DraftLineItem[]): DraftFormValues {
  return {
    ...createEmptyLineItem(),
    serviceCompanyId: 'service-1',
    customerId: 'customer-1',
    upstreamCompanyName: '',
    pickupWarehouseName: '',
    originName: '',
    destinationName: '徐州',
    receiverWarehouseName: '徐州仓',
    receiverName: '收货人',
    receiverPhone: '13900000001',
    receiverAddress: '仓库地址',
    customerReceivingTime: '上午',
    pickupDate: '2026-10-22',
    shippingDate: '2026-10-22',
    arrivalDate: '2026-10-23',
    fillDate: '2026-10-22',
    upstreamContractNumber: '',
    downstreamContractNumber: '',
    deliveryNotes: '',
    lineItems,
  }
}

describe('raw input templates', () => {
  it('creates independent empty slots up to the document limit', () => {
    const first = createEmptyRawInputs()
    const second = createEmptyRawInputs()
    expect(first).toEqual(Array(DOCUMENT_DETAIL_LINE_COUNT).fill(''))
    first[0] = '产品：黄油'
    expect(second[0]).toBe('')
  })

  it.each(['', ' \t\r\n', CARGO_RAW_INPUT_TEMPLATE, `\n${CARGO_RAW_INPUT_TEMPLATE}\n`])(
    'ignores empty or unfilled cargo input: %j', (value) => {
      expect(meaningfulRawInput(value, CARGO_RAW_INPUT_TEMPLATE)).toBe('')
    },
  )

  it('preserves meaningful whitespace and uses the selected template for comparison', () => {
    const value = '  产品：黄油\r\n'
    expect(meaningfulRawInput(value, CARGO_RAW_INPUT_TEMPLATE)).toBe(value)
    expect(meaningfulRawInput(VEHICLE_RAW_INPUT_TEMPLATE, CARGO_RAW_INPUT_TEMPLATE))
      .toBe(VEHICLE_RAW_INPUT_TEMPLATE)
    expect(meaningfulRawInput(RAW_INPUT_TEMPLATES.single, RAW_INPUT_TEMPLATES.single)).toBe('')
    expect(RAW_INPUT_TEMPLATES.multi).toBe(RAW_INPUT_TEMPLATES.single)
  })

  it.each(['', ' \n\t'])('copies the template for blank input: %j', (value) => {
    expect(rawInputTextForCopy(value, VEHICLE_RAW_INPUT_TEMPLATE)).toBe(VEHICLE_RAW_INPUT_TEMPLATE)
  })

  it('copies entered text verbatim', () => {
    expect(rawInputTextForCopy('  车号：京A12345\r\n', VEHICLE_RAW_INPUT_TEMPLATE))
      .toBe('  车号：京A12345\r\n')
  })

  it('fills only grouped empty slots and primary vehicle slots without mutating inputs', () => {
    const rawInputs = ['', ' 产品：黄油 ', '保留未分组内容', ' \n']
    const vehicleRawInputs = ['车号：京A12345']
    const groups = [group('empty'), group('a', 0, 1), group('b', 3, 4)]
    Object.freeze(rawInputs)
    Object.freeze(vehicleRawInputs)
    const result = applyMultiLineRawInputTemplates(rawInputs, vehicleRawInputs, groups)
    expect(result.rawInputs).toEqual([
      CARGO_RAW_INPUT_TEMPLATE, ' 产品：黄油 ', '保留未分组内容',
      CARGO_RAW_INPUT_TEMPLATE, CARGO_RAW_INPUT_TEMPLATE,
    ])
    expect(result.vehicleRawInputs[0]).toBe('车号：京A12345')
    expect(result.vehicleRawInputs[1]).toBeUndefined()
    expect(result.vehicleRawInputs[3]).toBe(VEHICLE_RAW_INPUT_TEMPLATE)
    expect(result.vehicleRawInputs[4]).toBeUndefined()
  })
})

describe('vehicle and cargo splitting', () => {
  it.each(['', '\n \t\r\n'])('splits blank input into empty sections: %j', (value) => {
    expect(splitVehicleAndCargoRawInput(value)).toEqual({ vehicle: '', cargo: '' })
  })

  it('keeps repeated lines, indentation and continuation order while normalizing CRLF', () => {
    const raw = '\r\n车号：京A12345\r\n未知车辆续行\r\n\r\n 产品:黄油\r\n产品：黄油\r\n\r\n批次：A；\r\n批次续行\r\n备注：随货 COA\r\n备注续行\r\n本车装10件\r\n \r\n'
    expect(splitVehicleAndCargoRawInput(raw)).toEqual({
      vehicle: '车号：京A12345\n未知车辆续行\n\n备注：随货 COA\n备注续行',
      cargo: ' 产品:黄油\n产品：黄油\n\n批次：A；\n批次续行\n本车装10件',
    })
  })

  it.each(['装运数量', '发运数量', '运输数量', '提货数量', '送货数量', '提货件数', '送货件数', '提货吨数', '送货吨数', '吨数', '重量', '件数', '箱数', '数量', '批次'])(
    'recognizes the existing cargo label %s', (label) => {
      expect(splitVehicleAndCargoRawInput(`${label}:10\n司机姓名：张三`)).toEqual({
        cargo: `${label}:10`, vehicle: '司机姓名：张三',
      })
    },
  )

  it('keeps unknown leading text with the vehicle and recognizes the loading sentence', () => {
    expect(splitVehicleAndCargoRawInput('说明\n本车实装10件，需要换纸箱2个\n补充货物')).toEqual({
      vehicle: '说明', cargo: '本车实装10件，需要换纸箱2个\n补充货物',
    })
  })

  it.each([
    ['', '', ''],
    ['车号：A', ' \n', '车号：A'],
    [' \n', '产品：黄油', '产品：黄油'],
    ['  车号：A\n', '\n产品：黄油\n\n批次：A  ', '车号：A\n\n产品：黄油\n\n批次：A'],
  ])('combines boundary-trimmed sections: %j and %j', (vehicle, cargo, expected) => {
    expect(combineVehicleAndCargoRawInput(vehicle, cargo)).toBe(expected)
  })

  it('separates and merges only each group primary line, preserving other cargo lines', () => {
    const rawInputs = ['车号：A\n产品：黄油', '产品：奶油', '车号：B\n产品：起酥油', '未分组']
    const groups = [group('b', 2), group('empty'), group('a', 0, 1), group('missing', 4)]
    Object.freeze(rawInputs)
    const separated = separateRawInputsForMultiLine(rawInputs, groups)
    expect(separated.rawInputs).toEqual(['产品：黄油', '产品：奶油', '产品：起酥油', '未分组', ''])
    expect(separated.vehicleRawInputs).toEqual(['车号：A', '', '车号：B', '', ''])
    Object.freeze(separated.rawInputs)
    Object.freeze(separated.vehicleRawInputs)
    expect(mergeRawInputsFromMultiLine(separated.rawInputs, separated.vehicleRawInputs, groups))
      .toEqual(['车号：A\n\n产品：黄油', '产品：奶油', '车号：B\n\n产品：起酥油', '未分组', ''])
  })

  it('omits unfilled templates when merging and tolerates missing input slots', () => {
    expect(mergeRawInputsFromMultiLine(
      [CARGO_RAW_INPUT_TEMPLATE, '产品：黄油'], [VEHICLE_RAW_INPUT_TEMPLATE],
      [group('a', 0, 1), group('missing', 2), group('empty')],
    )).toEqual(['', '产品：黄油', ''])
  })
})

describe('vehicle identity', () => {
  it.each(['productId', 'pickupQuantity', 'deliveryQuantity', 'shipmentQuantity', 'batch'] as const)(
    'treats %s as cargo content without trimming it', (field) => {
      expect(lineHasCargoContent(line({ [field]: ' ' }))).toBe(true)
    },
  )

  it('does not count vehicle details or tonnage alone as cargo', () => {
    expect(lineHasCargoContent(line())).toBe(false)
    expect(lineHasCargoContent(line({ vehicleNumber: 'A', driverName: '张三', pickupTonnage: '1' }))).toBe(false)
  })

  it('preserves explicit keys verbatim and retains single/multi fallback rules', () => {
    expect(vehicleKeyForLine(line({ vehicleKey: ' vehicle-2 ' }), 3, 'single')).toBe(' vehicle-2 ')
    expect(vehicleKeyForLine(line(), 0, 'single')).toBe('vehicle-1')
    expect(vehicleKeyForLine(line(), 0, 'multi')).toBe('vehicle-1')
    expect(vehicleKeyForLine(line({ productId: 'p1' }), 1, 'single')).toBe('')
    expect(vehicleKeyForLine(line({ vehicleKey: ' ', productId: 'p1' }), 1, 'multi')).toBe('legacy-vehicle-2')
    expect(vehicleKeyForLine(line({ vehicleNumber: 'A' }), 2, 'multi')).toBe('legacy-vehicle-3')
    expect(vehicleKeyForLine(line({ driverName: '张三' }), 3, 'multi')).toBe('legacy-vehicle-4')
    expect(vehicleKeyForLine(line(), 4, 'multi')).toBe('')
  })

  it('preserves an empty draft and gives the first blank line a vehicle key', () => {
    const empty = draft([])
    expect(applyVehicleKeys(empty, 'multi')).toEqual(empty)
    expect(applyVehicleKeys(draft([line(), line()]), 'multi').lineItems.map(item => item.vehicleKey))
      .toEqual(['vehicle-1', ''])
  })

  it('assigns unkeyed cargo to one vehicle in single mode and preserves unrelated draft fields', () => {
    const source = draft([line(), line({ productId: 'p1' }), line(), line({ vehicleKey: 'existing' })])
    source.lineItems.forEach(item => Object.freeze(item))
    Object.freeze(source.lineItems)
    Object.freeze(source)
    const result = applyVehicleKeys(source, 'single')
    expect(result.lineItems.map(item => item.vehicleKey)).toEqual(['vehicle-1', 'vehicle-1', '', 'existing'])
    expect(result.lineItems[1].receiverName).toBe('收货人')
    expect(result.lineItems[3]).toBe(source.lineItems[3])
    expect({ ...result, lineItems: source.lineItems }).toEqual(source)
  })

  it('skips reserved keys, preserves duplicate keys and fills only the first vehicle defaults', () => {
    const source = draft([
      line({ vehicleKey: ' vehicle-2 ', receiverName: '手工姓名' }),
      line({ productId: 'p1' }),
      line({ vehicleKey: ' vehicle-2 ', receiverAddress: '手工地址' }),
      line({ driverName: '司机' }),
      line(),
    ])
    source.lineItems.forEach(item => Object.freeze(item))
    Object.freeze(source.lineItems)
    Object.freeze(source)
    const result = applyVehicleKeys(source, 'multi')
    expect(result.lineItems.map(item => item.vehicleKey)).toEqual([' vehicle-2 ', 'vehicle-1', ' vehicle-2 ', 'vehicle-3', ''])
    expect(result.lineItems[0]).toMatchObject({
      destinationName: '徐州', receiverWarehouseName: '徐州仓', receiverName: '手工姓名',
      receiverPhone: '13900000001', receiverAddress: '仓库地址', customerReceivingTime: '上午',
    })
    expect(result.lineItems[2]).toMatchObject({ receiverName: '收货人', receiverAddress: '手工地址' })
    expect(result.lineItems[1].receiverName).toBe('')
    expect(result.lineItems[3].receiverName).toBe('')
  })
})

describe('recognition text and compaction', () => {
  it('distinguishes empty/template groups from vehicle-only and cargo-only input', () => {
    expect(groupHasRecognitionContent([], group('missing', 3))).toBe(false)
    expect(groupHasRecognitionContent([CARGO_RAW_INPUT_TEMPLATE], group('a', 0), [VEHICLE_RAW_INPUT_TEMPLATE])).toBe(false)
    expect(groupHasRecognitionContent([], group('empty'), ['车号：A'])).toBe(true)
    expect(groupHasRecognitionContent(['', '产品：黄油'], group('a', 0, 1))).toBe(true)
  })

  it('returns single-line input verbatim, including blank whitespace and unfilled templates', () => {
    for (const value of ['', ' \n', '  产品：黄油\r\n', RAW_INPUT_TEMPLATES.single]) {
      expect(buildRawInputForRecognition([value], [], [group('a', 0)], 'single', false)).toBe(value)
    }
    expect(buildRawInputForRecognition([], [], [group('missing', 4)], 'single', false)).toBe('')
  })

  it('returns no text for empty groups and unfilled multi-line templates', () => {
    expect(buildRawInputForRecognition([], [], [], 'multi', true)).toBe('')
    expect(buildRawInputForRecognition(
      [CARGO_RAW_INPUT_TEMPLATE], [VEHICLE_RAW_INPUT_TEMPLATE], [group('a', 0)], 'multi', true,
    )).toBe('')
  })

  it('retains group order and numbering gaps for omitted vehicles and cargoes', () => {
    expect(buildRawInputForRecognition(
      [CARGO_RAW_INPUT_TEMPLATE, ' 产品：黄油 ', '', '产品：奶油', '产品：黄油'],
      ['', '车号：A', '', '', '车号：B'],
      [group('blank', 0), group('b', 4), group('a', 1, 2, 3)], 'multi', true,
    )).toBe('第2车：\n\n车号：B\n\n货物1：\n产品：黄油\n\n第3车：\n\n车号：A\n\n货物1：\n 产品：黄油 \n\n货物3：\n产品：奶油')
  })

  it('formats single-vehicle multiple cargoes and multi-vehicle unsplit input', () => {
    expect(buildRawInputForRecognition([' 产品：黄油 ', '产品：奶油'], [], [group('a', 0, 1)], 'single', false))
      .toBe('第1车：\n\n货物1：\n产品：黄油\n\n货物2：\n产品：奶油')
    expect(buildRawInputForRecognition([' 车号：A\n产品：黄油 ', '车号：B\n产品：奶油'], [], [group('a', 0), group('b', 1)], 'multi', false))
      .toBe('第1车：\n\n车号：A\n产品：黄油\n\n第2车：\n\n车号：B\n产品：奶油')
  })

  it('keeps duplicate cargo references and the empty-group primary-index fallback', () => {
    expect(buildRawInputForRecognition(['产品：黄油'], [], [group('a', 0, 0)], 'single', true))
      .toBe('第1车：\n\n货物1：\n产品：黄油\n\n货物2：\n产品：黄油')
    expect(buildRawInputForRecognition([], ['车号：A'], [group('empty')], 'multi', true))
      .toBe('第1车：\n\n车号：A')
  })

  it('compacts content groups in supplied order and moves vehicle text only to the primary slot', () => {
    const rawInputs = [CARGO_RAW_INPUT_TEMPLATE, '产品：黄油', '', '产品：奶油', '产品：黄油']
    const vehicleRawInputs = [VEHICLE_RAW_INPUT_TEMPLATE, '车号：A', '', '', '车号：B']
    Object.freeze(rawInputs)
    Object.freeze(vehicleRawInputs)
    expect(compactRecognizedRawInputs(rawInputs, vehicleRawInputs, [group('blank', 0), group('b', 4), group('a', 1, 2, 3)]))
      .toEqual({ rawInputs: ['产品：黄油', '产品：黄油', '', '产品：奶油', ''], vehicleRawInputs: ['车号：B', '车号：A', '', '', ''] })
  })

  it('preserves duplicates up to the line limit and discards later groups', () => {
    const repeatedIndexes = Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT + 2 }, () => 0)
    expect(compactRecognizedRawInputs(['产品：黄油', '产品：奶油'], ['车号：A', '车号：B'], [group('a', ...repeatedIndexes), group('b', 1)]))
      .toEqual({ rawInputs: Array(DOCUMENT_DETAIL_LINE_COUNT).fill('产品：黄油'), vehicleRawInputs: ['车号：A', '', '', '', ''] })
  })

  it('keeps empty and vehicle-only compaction behavior', () => {
    expect(compactRecognizedRawInputs([], [], [group('empty'), group('missing', 4)]))
      .toEqual({ rawInputs: ['', '', '', '', ''], vehicleRawInputs: ['', '', '', '', ''] })
    expect(compactRecognizedRawInputs([], ['车号：A'], [group('empty')]))
      .toEqual({ rawInputs: ['', '', '', '', ''], vehicleRawInputs: ['车号：A', '', '', '', ''] })
  })
})

describe('product line synchronization', () => {
  it('replaces only the first product line and preserves indentation, CRLF and duplicates', () => {
    expect(syncProductLineInRawInput('车号：A\r\n \t产品 :旧产品\r\n产品：重复\r\n', '黄油'))
      .toBe('车号：A\r\n \t产品：黄油\r\n产品：重复\r\n')
  })

  it('clears an existing product without removing the label or altering the following line', () => {
    expect(syncProductLineInRawInput('产品：黄油\n批次：A', '')).toBe('产品：\n批次：A')
    expect(syncProductLineInRawInput('车号：A', '')).toBe('车号：A')
  })

  it.each([
    ['', '产品：黄油'],
    ['车号：A', '车号：A\n产品：黄油'],
    ['车号：A\n', '车号：A\n产品：黄油'],
    ['车号：A\r\n', '车号：A\r\n产品：黄油'],
    ['备注：产品：保留', '备注：产品：保留\n产品：黄油'],
  ])('appends a missing product line with the existing newline rule: %j', (rawInput, expected) => {
    expect(syncProductLineInRawInput(rawInput, '黄油')).toBe(expected)
  })
})
