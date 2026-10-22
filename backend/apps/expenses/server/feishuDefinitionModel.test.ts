import { describe, expect, it } from 'vitest'
import { activeWorkflowFields, approvalDefinitionName, categoryOptionMap, definitionFormWidgets,
  definitionObjects, text, uniqueWidgets, widgetDisplayCondition, widgetOptionChoices,
  workflowFields } from './feishuDefinitionModel.js'
import type { FeishuFieldMapping } from './feishuIntegration.js'

const fields: FeishuFieldMapping = {
  reason: 'reason', details: 'details', detailType: 'type', detailContent: 'content',
  detailDate: 'date', detailAmount: 'amount', account: 'account', attachments: 'attachments',
}

describe('Feishu definition display and widget mapping', () => {
  it('keeps recursive discovery order and the first duplicate widget ID', () => {
    const definition = { form: [{ id: 'a', type: 'input', name: '先' },
      { id: 'a', type: 'input', name: '重复' }, { children: [{ id: 'b', type: 'input', name: '后' }] }] }
    expect(definitionObjects(definition).filter((entry) => entry.id).map((entry) => entry.id)).toEqual(['a', 'a', 'b'])
    expect(uniqueWidgets(definition).map((entry) => entry.name)).toEqual(['先', '后'])
  })

  it('accepts only an array form and handles empty, malformed, and CRLF input', () => {
    expect(definitionFormWidgets('{"form":[{"id":"x"}]}')).toEqual([])
    expect(definitionFormWidgets({ form: '[{"id":"x"}]' }).map((entry) => entry.id)).toEqual(['x'])
    expect(definitionFormWidgets('[{"id":"x"}]').map((entry) => entry.id)).toEqual(['x'])
    expect(definitionFormWidgets({ form: [{ id: 'x' }, null, 'not-a-widget'] })).toEqual([{ id: 'x' }])
    expect(definitionFormWidgets(null)).toEqual([])
    expect(definitionFormWidgets(undefined)).toEqual([])
    expect(definitionFormWidgets({ form: null })).toEqual([])
    expect(definitionFormWidgets('{bad json')).toEqual([])
    expect(definitionObjects(null)).toEqual([])
    expect(definitionObjects('[\r\n{"id":"x"}\r\n]').map((entry) => entry.id)).toEqual(['x'])
    expect(text('\r\n  测试 \r\n')).toBe('测试')
    expect(text(null)).toBe('')
    expect(approvalDefinitionName({ approval_name: '\r\n  审批 \r\n', name: '备用' })).toBe('审批')
  })

  it('retains option position when a repeated ID updates its label', () => {
    const widget = { id: 'root', children: [{ id: 'x', name: '旧标签' }, { id: 'y', name: '第二项' }, { id: 'x', name: '新标签' }] }
    expect(widgetOptionChoices(widget)).toEqual([{ value: 'x', label: '新标签' }, { value: 'y', label: '第二项' }])
    expect(widgetOptionChoices(undefined)).toEqual([])
  })

  it('maps categories in supplied order and lets an existing valid choice win', () => {
    expect(categoryOptionMap(['交通', '住宿', '餐饮'], [{ value: 'O-1', label: '交通' }, { value: 'O-2', label: '住宿' }],
      { 交通: 'O-2' })).toEqual({ 交通: 'O-2', 住宿: 'O-2' })
    expect(Object.keys(categoryOptionMap(['住宿', '交通'], [{ value: 'O-1', label: '交通' }, { value: 'O-2', label: '住宿' }], {})))
      .toEqual(['住宿', '交通'])
    expect(categoryOptionMap([], [], {})).toEqual({})
  })

  it('derives visible top-level workflow fields without reordering the definition', () => {
    const definition = { form: [
      { id: 'first', type: 'input', name: '先填', required: true },
      { id: 'reason', type: 'input', name: '事由', required: true },
      { id: 'choice', type: 'radio', name: '选择', required: true, children: [{ id: 'yes', name: '是' }] },
      { id: 'conditional', type: 'input', name: '后填', required: true, display_condition: {
        source_widget: { id: 'choice' }, compare_type: 'is', standard_value: ['yes'],
      } },
    ] }
    const mapped = workflowFields(definition, fields, [], {})
    expect(mapped.map((item) => item.widgetId)).toEqual(['first', 'choice', 'conditional'])
    expect(mapped[2]?.visibleWhen).toEqual({ selectionKey: 'choice', values: ['yes'] })
    expect(activeWorkflowFields(mapped, { choice: 'yes' }).map((item) => item.widgetId)).toEqual(['first', 'choice', 'conditional'])
    expect(activeWorkflowFields(mapped, { choice: 'no' }).map((item) => item.widgetId)).toEqual(['first', 'choice'])
  })

  it('keeps detail-row order and applies category and row-local display conditions', () => {
    const definition = { form: [
      { id: 'top', type: 'input', name: '顶层', required: true },
      { id: 'details', type: 'fieldList', children: [
        { id: 'type', type: 'radioV2', name: '类型', required: true },
        { id: 'vat', type: 'radioV2', name: '专票', required: true },
        { id: 'travel-only', type: 'input', name: '出差', required: true, display_condition: {
          expressions: [{ source_widget: { id: 'type' }, compare_type: 'is', standard_value: 'travel-option' }],
        } },
        { id: 'tax', type: 'number', name: '税额', required: true, display_condition: {
          expressions: [{ source_widget: { id: 'vat' }, compare_type: 'is', standard_value: ['yes'] }],
        } },
      ] },
    ] }
    const before = JSON.stringify(definition)
    const previewDetails = [{ category: '差旅费' }, { category: '交通费' }]
    const categoryOptions = { 差旅费: 'travel-option', 交通费: 'transport-option' }
    const mapped = workflowFields(definition, fields, previewDetails, categoryOptions)
    expect(mapped.map((item) => item.selectionKey)).toEqual([
      'top', 'vat:travel-option', 'travel-only:travel-option', 'tax:travel-option',
      'vat:transport-option', 'tax:transport-option',
    ])
    expect(mapped.find((item) => item.widgetId === 'travel-only')).toMatchObject({
      placement: 'detailRow', categories: ['差旅费'],
    })
    expect(mapped.find((item) => item.selectionKey === 'tax:transport-option')?.visibleWhen)
      .toEqual({ selectionKey: 'vat:transport-option', values: ['yes'] })
    expect(activeWorkflowFields(mapped, { 'vat:travel-option': 'yes', 'vat:transport-option': 'no' })
      .map((item) => item.selectionKey)).toEqual([
        'top', 'vat:travel-option', 'travel-only:travel-option', 'tax:travel-option', 'vat:transport-option',
      ])
    expect(widgetDisplayCondition({})).toBeUndefined()
    expect(JSON.stringify(definition)).toBe(before)
    expect(previewDetails).toEqual([{ category: '差旅费' }, { category: '交通费' }])
    expect(categoryOptions).toEqual({ 差旅费: 'travel-option', 交通费: 'transport-option' })
  })
})
