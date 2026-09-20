import { describe, expect, it } from 'vitest'
import { operationLogActionLabel, operationLogActorDisplay, operationLogChangeSummary, operationLogModuleLabel, operationLogObjectSummary, operationLogReason } from './operationLogPresentation'
import type { OperationLogRow } from './types'

function log(overrides: Partial<OperationLogRow> = {}): OperationLogRow {
  return {
    id: 'LOG-001',
    username: 'jessie',
    display_name: '金洁华',
    action_type: 'update',
    object_type: 'inventory',
    object_id: 'INV-001',
    reason: null,
    created_at: '2026-09-04T09:00:00.000Z',
    ...overrides,
  }
}

describe('operation-log presentation', () => {
  it('shows reference reselection as a business change without exposing internal revision payloads', () => {
    const entry = log({ action_type: 'reselect', object_type: 'folio_business_reference', old_value: { fields: { warehouseName: '旧仓' }, references: [{ secret: 'internal' }] }, new_value: { fields: { warehouseName: '新仓' }, references: [] } })
    expect(operationLogModuleLabel(entry.object_type)).toBe('业务资料引用')
    expect(operationLogActionLabel(entry.action_type)).toBe('重新选用资料')
    expect(operationLogChangeSummary(entry)).toContain('旧仓 → 新仓')
    expect(operationLogChangeSummary(entry)).not.toContain('internal')
  })
  it('uses known Chinese module and action labels without inventing labels for unknown values', () => {
    expect(operationLogModuleLabel('customer_plan')).toBe('客户计划')
    expect(operationLogModuleLabel('feishu_bitable_settings')).toBe('飞书多维表格设置')
    expect(operationLogModuleLabel('user_permission_overrides')).toBe('用户权限')
    expect(operationLogActionLabel('inventory_manual_alignment')).toBe('人工校准库存')
    expect(operationLogActionLabel('platform_role_update')).toBe('更新用户角色')
    expect(operationLogActionLabel('hard_delete')).toBe('彻底删除')
    expect(operationLogActionLabel('automatic_backup_retention_post_delete_evidence_uncertain')).toBe('自动备份保留清理删除后证据不确定')
    expect(operationLogModuleLabel('unrecognized_module')).toBe('其他记录')
    expect(operationLogActionLabel('unrecognized_action')).toBe('已记录')
  })

  it('compares snake-case old values to camel-case new values and only exposes safe field summaries', () => {
    const summary = operationLogChangeSummary(log({
      old_value: {
        on_hand_qty_ton: '12',
        status: 'normal',
        unit_price: '18.2',
      },
      new_value: {
        onHandQtyTon: '15',
        status: 'locked',
        unitPrice: '20.5',
      },
    }))

    expect(summary).toBe('状态：正常 → 锁定；账面库存：12 吨 → 15 吨')
    expect(summary).not.toContain('18.2')
    expect(summary).not.toContain('20.5')
  })

  it('summarizes safe collection additions and removals by count, including null snapshots', () => {
    expect(operationLogChangeSummary(log({ action_type: 'create', old_value: null, new_value: null }))).toBe('已新增记录')
    expect(operationLogChangeSummary(log({
      action_type: 'replace_accepted_products',
      old_value: { acceptedProducts: [{ productId: 'P-1' }, { productId: 'P-2' }] },
      new_value: { acceptedProducts: [{ productId: 'P-2' }, { productId: 'P-3' }] },
    }))).toBe('供应产品：新增 1 项；移除 1 项')
    expect(operationLogChangeSummary(log({
      action_type: 'update',
      old_value: { acceptedProducts: [{ productId: 'P-1', substituteProductIds: ['P-2', 'P-3'] }] },
      new_value: { acceptedProducts: [{ productId: 'P-1', substituteProductIds: ['P-3', 'P-2'] }] },
    }))).toBe('供应产品：调整备选产品顺序')
    const customerScopeSummary = operationLogChangeSummary(log({
      action_type: 'replace_customer_scope',
      old_value: { customerIds: ['C-1'] },
      new_value: { customerIds: ['C-1', 'C-2'] },
    }))
    expect(customerScopeSummary).toBe('客户范围：新增 1 项')
    expect(customerScopeSummary).not.toContain('备选产品')
  })

  it('keeps safe object identity and packaging details while ignoring omitted update fields', () => {
    const row = log({
      old_value: { customer_name: '客户甲', package_quantity: '12', package_unit: '箱', measure_unit: 'kg', shelf_life_days: 30, status: 'active' },
      new_value: { customerName: '客户甲', packageQuantity: 16, packageUnit: '箱', measureUnit: 'kg', shelfLifeDays: 45, status: 'inactive' },
    })

    expect(operationLogObjectSummary(row)).toBe('客户：客户甲')
    expect(operationLogChangeSummary(row)).toBe('状态：启用 → 停用；每包装数值：12 → 16；保质期：30 天 → 45 天')
  })

  it('distinguishes new substitutes from changes to existing substitute order', () => {
    expect(operationLogChangeSummary(log({ old_value: { substituteProductIds: [] }, new_value: { substituteProductIds: ['P-2'] } }))).toBe('备选产品：新增 1 项')
    expect(operationLogChangeSummary(log({
      old_value: { acceptedProducts: [{ productId: 'P-1', substituteProductIds: [] }] },
      new_value: { acceptedProducts: [{ productId: 'P-1', substituteProductIds: ['P-2'] }] },
    }))).toBe('供应产品：更新备选产品')
    expect(operationLogChangeSummary(log({ old_value: { substituteProductIds: ['P-2', 'P-3'] }, new_value: { substituteProductIds: ['P-3', 'P-2'] } }))).toBe('备选产品：调整顺序')
    expect(operationLogObjectSummary(log())).toBe('库存与在途记录')
  })

  it('uses a readable actor fallback without exposing a platform identity id', () => {
    expect(operationLogActorDisplay(log({ username: null, display_name: null, new_value: undefined }))).toBe('系统')
    expect(operationLogActorDisplay(log({
      username: null,
      display_name: null,
      new_value: { platformActor: { actorAuthUserId: 'AUTH-PRIVATE-1' } },
    }))).toBe('未知负责人')
  })

  it('retains ordinary business reasons while suppressing platform identity and protected details', () => {
    expect(operationLogReason('人工复核后调整库存')).toBe('人工复核后调整库存')
    expect(operationLogReason('PassAuth adapter role update by AUTH-PRIVATE-1')).toBe('由 PassAuth 同步')
    expect(operationLogReason('价格复核')).toBe('原因包含受保护信息，未展示')
  })
})
