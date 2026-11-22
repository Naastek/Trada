import { describe, expect, it } from 'vitest'

import { FOLIO_KINDS, type ExternalField, type FeishuConfig } from './feishuClient.js'
import { convertDeletionSnapshot } from './deletionSnapshot.js'

const config: FeishuConfig = {
  appId: 'cli_abcdefgh', appSecret: 'synthetic-secret', appToken: 'bascatalog001',
  tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, { tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}_code`, fields: kind === 'groups' ? { '集团名称': 'fld_group_name', '集团类型': 'fld_group_type', '简称': 'fld_group_short', '往来角色': 'fld_group_roles', '资料状态': 'fld_group_status' } : {} }])) as FeishuConfig['tables'],
}
const fields: ExternalField[] = [
  { field_id: 'fld_group_name', field_name: '集团名称', type: 1 }, { field_id: 'fld_group_type', field_name: '集团类型', type: 3 }, { field_id: 'fld_group_short', field_name: '简称', type: 1 }, { field_id: 'fld_group_roles', field_name: '往来角色', type: 4 }, { field_id: 'fld_group_status', field_name: '资料状态', type: 3 }, { field_id: 'fld_groups_code', field_name: '编号', type: 1005 },
  { field_id: 'fld_note', field_name: '删除前备注', type: 1 }, { field_id: 'fld_count', field_name: '数量', type: 2 }, { field_id: 'fld_single', field_name: '单选', type: 3 }, { field_id: 'fld_multi', field_name: '多选', type: 4 }, { field_id: 'fld_date', field_name: '日期', type: 5 }, { field_id: 'fld_checked', field_name: '已确认', type: 7 }, { field_id: 'fld_phone', field_name: '电话', type: 13 }, { field_id: 'fld_url', field_name: '链接', type: 15 },
]
const snapshot = (fieldId: string, fieldValue: unknown) => ({ fieldId, fieldValue: JSON.stringify(fieldValue) })

describe('deletion snapshot conversion', () => {
  it('keeps only supported non-Folio fields in Bitable write format', () => {
    const converted = convertDeletionSnapshot(config, 'groups', [
      snapshot('fld_group_name', '集团原名'), snapshot('fld_note', [{ type: 'text', text: '删除前' }, { type: 'text', text: '备注' }]), snapshot('fld_count', 12.5), snapshot('fld_single', 'A'), snapshot('fld_multi', ['A', 'B']), snapshot('fld_date', 1_726_000_000_000), snapshot('fld_checked', true), snapshot('fld_phone', '+86 13800000000'), snapshot('fld_url', { text: '官网', link: 'https://example.test' }),
    ], fields)
    expect(converted).toEqual({ beforeFields: { '删除前备注': '删除前备注', 数量: 12.5, 单选: 'A', 多选: ['A', 'B'], 日期: 1_726_000_000_000, 已确认: true, 电话: '+86 13800000000', 链接: { text: '官网', link: 'https://example.test' } }, restoreBlockReason: null })
  })

  it.each([true, false])('skips the retired group type in historical snapshots (column present: %s)', (present) => {
    const live = present ? fields : fields.filter(field => field.field_id !== 'fld_group_type')
    expect(convertDeletionSnapshot(config, 'groups', [snapshot('fld_group_type', '集团')], live))
      .toEqual({ beforeFields: {}, restoreBlockReason: null })
  })

  it('does not pretend an event without a field snapshot can restore extra fields', () => {
    expect(convertDeletionSnapshot(config, 'groups', null, fields)).toEqual({ beforeFields: null, restoreBlockReason: null })
  })

  it('blocks unsupported values, relationships, attachments, and malformed rich text instead of dropping them', () => {
    const cases: Array<[ExternalField, unknown]> = [
      [{ field_id: 'fld_user', field_name: '负责人', type: 11 }, [{ id: 'ou_x' }]],
      [{ field_id: 'fld_attachment', field_name: '附件', type: 17 }, [{ file_token: 'box_x' }]],
      [{ field_id: 'fld_link', field_name: '关联', type: 18 }, ['rec_x']],
      [{ field_id: 'fld_rich', field_name: '复杂文本', type: 1 }, [{ type: 'url', text: 'https://example.test' }]],
    ]
    for (const [field, value] of cases) {
      const result = convertDeletionSnapshot(config, 'groups', [snapshot(field.field_id, value)], [...fields, field])
      expect(result.beforeFields).toBeNull()
      expect(result.restoreBlockReason).toContain('人工核对')
    }
  })

  it('skips computed and automatic fields but blocks deleted IDs, type drift, mapping drift, collisions, and malformed values', () => {
    expect(convertDeletionSnapshot(config, 'groups', [snapshot('fld_formula', 'computed'), snapshot('fld_lookup', 'derived'), snapshot('fld_groups_code', 1)], [...fields, { field_id: 'fld_formula', field_name: '计算值', type: 20 }, { field_id: 'fld_lookup', field_name: '查找值', type: 19 }])).toEqual({ beforeFields: {}, restoreBlockReason: null })
    const failures: Array<{ live: ExternalField[]; before: ReturnType<typeof snapshot>[] }> = [
      { live: fields, before: [snapshot('fld_deleted', 'value')] },
      { live: fields.map((field) => field.field_id === 'fld_group_name' ? { ...field, type: 13 } : field), before: [] },
      { live: fields.map((field) => field.field_id === 'fld_group_name' ? { ...field, field_name: '改名' } : field), before: [] },
      { live: [...fields, { field_id: 'fld_duplicate', field_name: '删除前备注', type: 1 }], before: [] },
      { live: fields, before: [{ fieldId: 'fld_count', fieldValue: '"not-a-number"' }] },
    ]
    for (const failure of failures) {
      const result = convertDeletionSnapshot(config, 'groups', failure.before, failure.live)
      expect(result.beforeFields).toBeNull()
      expect(result.restoreBlockReason).toContain('人工核对')
    }
  })
})
