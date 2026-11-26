import { isObjectRecord, type OperationLogRow } from './types'

const moduleLabels: Record<string, string> = {
  inventory: '库存与在途',
  inventory_import_template: '库存导入模板',
  inventory_snapshot: '库存快照',
  customer_plan: '客户计划',
  folio_business_reference: '业务资料引用',
  customer_plan_split_template: '客户计划分摊模板',
  customer_order: '客户订单',
  shipment_schedule_snapshot: '船期安排',
  shipment_schedule_line: '到港延迟',
  product: '产品管理',
  product_unit: '产品管理',
  customer: '客户管理',
  warehouse: '仓库管理',
  product_customer_binding: '客户供应产品',
  parameter: 'Stoka 设置',
  business_calendar: '业务日历',
  calculation_run: '供需计算',
  shortage_worklist: '补货队列',
  backup: '备份与恢复',
  user_preferences: '用户偏好',
  user_customer_scope: '用户客户范围',
  user_default_managed_customers: '用户默认管理客户',
  user_customer_scopes: '用户客户范围',
  user_permission_overrides: '用户权限',
  user: 'Stoka 用户',
  business_calendar_day: '业务日历',
  feishu_bitable: '飞书多维表格同步',
  feishu_bitable_settings: '飞书多维表格设置',
  feishu_inventory: '飞书库存与在途同步',
  feishu_inventory_settings: '飞书库存与在途设置',
}

const actionLabels: Record<string, string> = {
  reselect: '重新选用资料',
  create: '新增',
  update: '修改',
  upsert: '保存',
  delete: '删除',
  hard_delete: '彻底删除',
  cancel: '取消',
  restore: '恢复',
  restore_failed: '恢复失败',
  restore_interrupted: '恢复中断',
  import: '导入',
  run: '执行',
  bind: '建立供应关系',
  promote: '补全产品规格',
  configure_accepted_products: '配置供应产品',
  replace_accepted_products: '更新供应产品',
  planning_products_update: '更新参与计划产品',
  planning_customers_update: '更新参与计划客户',
  inventory_effective_date_correction: '修改库存有效日期',
  inventory_manual_alignment: '人工校准库存',
  inventory_transit_import: '导入在途库存',
  inventory_xlsx_import: '导入库存表',
  inventory_matrix_save: '保存库存与船期矩阵',
  inventory_matrix_order: '调整库存矩阵仓库顺序',
  create_inventory_import_template: '新增库存导入模板',
  set_default_inventory_import_template: '设为默认导入模板',
  delete_inventory_import_template: '删除库存导入模板',
  customer_plan_split_template_import: '导入客户计划分摊模板',
  import_weekly_shipment_schedule: '导入船期安排',
  feishu_bitable_sync: '同步飞书计划与订单',
  feishu_scheduled_sync: '定时同步飞书',
  feishu_manual_sync: '手动同步飞书',
  feishu_inventory_replace: '同步飞书库存与在途',
  feishu_inventory_sync: '同步飞书库存与在途',
  create_connection: '新增飞书连接',
  update_connection: '修改飞书连接',
  shortage_worklist_update: '更新补货处置',
  replace_customer_scope: '更新客户范围',
  set_default_customer: '设置默认客户',
  set_default_managed_customers: '设置默认管理客户',
  set_customer_workspace: '设置客户分工与默认顺序',
  set_default_plan_model: '设置默认计算口径',
  platform_profile_provision: '同步用户档案',
  platform_role_update: '更新用户角色',
  platform_permission_overrides_update: '更新权限覆盖',
  platform_customer_scope_update: '更新客户范围',
  platform_default_managed_customers_update: '更新默认管理客户',
  backup_interrupted: '备份中断',
  automatic_backup_failed: '自动备份失败',
  retention_cleanup: '清理过期备份',
  automatic_backup_retention_failed: '自动清理过期备份失败',
  automatic_backup_cycle_aborted: '自动备份已停止',
  automatic_backup_outer_lease_release_failed: '自动备份释放锁失败',
  automatic_backup_retention_commit_outcome_unknown: '自动备份保留清理提交结果未知',
  automatic_backup_retention_durability_warning: '自动备份保留清理持久化警告',
  automatic_backup_retention_metadata_client_release_failed: '自动备份保留清理元数据连接释放失败',
  automatic_backup_retention_metadata_restore_client_release_failed: '自动备份保留清理元数据恢复连接释放失败',
  automatic_backup_retention_metadata_restore_commit_outcome_unknown: '自动备份保留清理元数据恢复提交结果未知',
  automatic_backup_retention_post_delete_evidence_uncertain: '自动备份保留清理删除后证据不确定',
  automatic_backup_retention_post_delete_identity_uncertain: '自动备份保留清理删除后身份不确定',
  automatic_backup_retention_success_audit_client_release_failed: '自动备份保留清理成功审计连接释放失败',
  automatic_backup_retention_success_audit_commit_outcome_unknown: '自动备份保留清理成功审计提交结果未知',
  backup_artifact_cleanup_identity_uncertain: '备份文件清理身份不确定',
  backup_artifact_delete_durability_warning: '备份文件删除持久化警告',
  backup_commit_outcome_unknown: '备份提交结果未知',
  backup_completion_client_release_failed: '备份完成连接释放失败',
  backup_snapshot_client_release_failed: '备份快照连接释放失败',
  import_backup_artifact_cleanup_identity_uncertain: '导入备份文件清理身份不确定',
  import_backup_artifact_durability_warning: '导入备份文件持久化警告',
  import_backup_client_release_failed: '导入备份连接释放失败',
  import_backup_commit_outcome_unknown: '导入备份提交结果未知',
  ordinary_writer_admission_release_failed: '普通写入准入锁释放失败',
  ordinary_writer_outer_lease_release_failed: '普通写入外层锁释放失败',
  restore_business_client_release_failed: '恢复业务连接释放失败',
  restore_commit_outcome_unknown: '恢复提交结果未知',
  restore_maintenance_release_failed: '恢复维护锁释放失败',
  restore_verification_infrastructure_failed: '恢复校验基础设施失败',
}

const safeFields = [
  { label: '客户', keys: ['customerName', 'customer_name'] },
  { label: '产品', keys: ['productName', 'product_name'] },
  { label: '仓库', keys: ['warehouseName', 'warehouse_name'] },
  { label: '产品系列', keys: ['productFamily', 'product_family'] },
  { label: '状态', keys: ['status'] },
  { label: '生命周期状态', keys: ['lifecycleStatus', 'lifecycle_status'] },
  { label: '来源', keys: ['source'] },
  { label: '更新来源', keys: ['updateSource', 'update_source'] },
  { label: '计划开始日', keys: ['planStartDate', 'plan_start_date'] },
  { label: '计划结束日', keys: ['planEndDate', 'plan_end_date'] },
  { label: '库存有效日期', keys: ['balanceDate', 'balance_date'] },
  { label: '延迟天数', keys: ['delayDays', 'delay_days'] },
  { label: '可用日期', keys: ['availableDate', 'available_date'] },
  { label: '计划数量', keys: ['totalQtyTon', 'total_qty_ton'] },
  { label: '数量', keys: ['quantityTon', 'quantity_ton', 'qtyTon', 'qty_ton'] },
  { label: '到货日期', keys: ['arrivalDate', 'arrival_date'] },
  { label: '出货日期', keys: ['outboundDate', 'outbound_date'] },
  { label: '包装数量', keys: ['boxQty', 'box_qty'] },
  { label: '计划包装数量', keys: ['totalBoxQty', 'total_box_qty'] },
  { label: '账面库存', keys: ['onHandQtyTon', 'on_hand_qty_ton'] },
  { label: '在途库存', keys: ['transitQtyTon', 'transit_qty_ton'] },
  { label: '已分配库存', keys: ['allocatedQtyTon', 'allocated_qty_ton'] },
  { label: '冻结库存', keys: ['frozenQtyTon', 'frozen_qty_ton'] },
  { label: '安全库存', keys: ['safetyStockQtyTon', 'safety_stock_qty_ton'] },
  { label: '拆分数量', keys: ['splitQtyTon', 'split_qty_ton'] },
  { label: '计划缓冲比例', keys: ['planningBufferPct', 'planning_buffer_pct'] },
  { label: '计划放大比例', keys: ['amplificationPct', 'amplification_pct'] },
  { label: '每包装数值', keys: ['packageQuantity', 'package_quantity'] },
  { label: '计量单位', keys: ['measureUnit', 'measure_unit'] },
  { label: '包装单位', keys: ['packageUnit', 'package_unit'] },
  { label: '保质期', keys: ['shelfLifeDays', 'shelf_life_days'] },
  { label: '规格说明', keys: ['specification'] },
] as const

const countOnlyArrayLabels: Record<string, string> = {
  acceptedProducts: '供应产品',
  substituteProductIds: '备选产品',
  customerIds: '客户范围',
  defaultManagedCustomerIds: '默认管理客户',
  responsibleCustomerIds: '负责客户',
  defaultCustomerIds: '默认客户',
}

function valuesEqual(left: unknown, right: unknown) {
  if (typeof left === 'string' || typeof left === 'number') {
    if (typeof right === 'string' || typeof right === 'number') {
      if (String(left).trim() === '' || String(right).trim() === '') return left === right
      const leftNumber = Number(left)
      const rightNumber = Number(right)
      if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber === rightNumber) return true
    }
  }
  return JSON.stringify(left) === JSON.stringify(right)
}

function safeValue(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return '已清空'
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return null
  const text = String(value).trim()
  if (!text) return '已清空'
  if (field === 'shelfLifeDays') return `${text} 天`
  if (/(?:quantityTon|qtyTon|QtyTon|_qty_ton)$/.test(field)) return `${text} 吨`
  if (/(?:Pct|_pct)$/.test(field)) return `${text}%`
  if (field === 'source' || field === 'updateSource') {
    if (text.startsWith('web_matrix')) return '网页矩阵录入';
    if (text.startsWith('feishu_bitable')) return '飞书计划与订单';
    if (text.startsWith('feishu_sheets')) return '历史飞书库存快照';
  }
  if (field === 'status') {
    return ({ success: '成功', partial: '部分完成', failed: '失败', posted: '已登记', confirmed: '已确认', cancelled: '已取消', active: '启用', inactive: '停用', normal: '正常', locked: '锁定', deleted: '已删除', pending: '待配置', ready: '已就绪' } as Record<string, string>)[text] ?? text
  }
  return text
}

function valueFor(record: Record<string, unknown> | null, keys: readonly string[]) {
  if (!record) return { present: false, value: undefined }
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) return { present: true, value: record[key] }
  }
  return { present: false, value: undefined }
}

function arrayItemKey(value: unknown) {
  if (isObjectRecord(value) && typeof value.productId === 'string') return `product:${value.productId}`
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return JSON.stringify(value)
}

function retainedOrderChanged(oldItems: unknown[], newItems: unknown[]) {
  const oldKeys = oldItems.map(arrayItemKey)
  const newKeys = newItems.map(arrayItemKey)
  return !valuesEqual(oldKeys.filter((key) => newKeys.includes(key)), newKeys.filter((key) => oldKeys.includes(key)))
}

function nestedSubstituteChanges(oldValue: unknown[], newValue: unknown[]) {
  const oldByProduct = new Map(oldValue.filter(isObjectRecord).map((value) => [value.productId, value]))
  const newByProduct = new Map(newValue.filter(isObjectRecord).map((value) => [value.productId, value]))
  let membershipChanged = false
  let orderChanged = false
  for (const [productId, oldProduct] of oldByProduct) {
    const newProduct = newByProduct.get(productId)
    if (!newProduct) continue
    const oldIds = oldProduct.substituteProductIds
    const newIds = newProduct.substituteProductIds
    if (Array.isArray(oldIds) && Array.isArray(newIds)) {
      membershipChanged ||= oldIds.some((id) => !newIds.includes(id)) || newIds.some((id) => !oldIds.includes(id))
      orderChanged ||= retainedOrderChanged(oldIds, newIds)
    }
  }
  return { membershipChanged, orderChanged }
}

function summarizeArrayChange(field: string, label: string, oldValue: unknown, newValue: unknown): string | null {
  if (!Array.isArray(oldValue) || !Array.isArray(newValue)) return null
  const oldItems = new Set(oldValue.map(arrayItemKey))
  const newItems = new Set(newValue.map(arrayItemKey))
  const additions = [...newItems].filter((value) => !oldItems.has(value)).length
  const removals = [...oldItems].filter((value) => !newItems.has(value)).length
  const changes = [additions > 0 ? `新增 ${additions} 项` : '', removals > 0 ? `移除 ${removals} 项` : '']
    .filter(Boolean)
  if (field === 'substituteProductIds' && retainedOrderChanged(oldValue, newValue)) {
    changes.push('调整顺序')
  }
  if (field === 'acceptedProducts') {
    const substitutions = nestedSubstituteChanges(oldValue, newValue)
    if (substitutions.membershipChanged) changes.push('更新备选产品')
    if (substitutions.orderChanged) changes.push('调整备选产品顺序')
  }
  return changes.length > 0 ? `${label}：${changes.join('；')}` : null
}

export function operationLogModuleLabel(objectType: string, actionType?: string): string {
  if (actionType === 'feishu_inventory_replace') return '飞书库存与在途同步'
  return moduleLabels[objectType] ?? '其他记录'
}

export function operationLogActionLabel(actionType: string): string {
  return actionLabels[actionType] ?? '已记录'
}

export function operationLogActorDisplay(row: OperationLogRow): string {
  const localActor = row.display_name?.trim() || row.username?.trim()
  if (localActor) return localActor
  const platformActor = isObjectRecord(row.new_value) && isObjectRecord(row.new_value.platformActor)
    ? row.new_value.platformActor
    : null
  if (!platformActor) return '系统'
  const platformLabel = platformActor.actorDisplayName ?? platformActor.actorUsername
  return typeof platformLabel === 'string' && platformLabel.trim() ? platformLabel.trim() : '未知负责人'
}

export function operationLogObjectSummary(row: OperationLogRow): string {
  const newValue = row.object_type === 'folio_business_reference' && isObjectRecord(row.new_value) && isObjectRecord(row.new_value.fields) ? row.new_value.fields : isObjectRecord(row.new_value) ? row.new_value : null
  const oldValue = row.object_type === 'folio_business_reference' && isObjectRecord(row.old_value) && isObjectRecord(row.old_value.fields) ? row.old_value.fields : isObjectRecord(row.old_value) ? row.old_value : null
  const identities = [
    { label: '客户', keys: ['customerName', 'customer_name'] },
    { label: '产品', keys: ['productName', 'product_name'] },
    { label: '仓库', keys: ['warehouseName', 'warehouse_name'] },
  ]
    .map(({ label, keys }) => {
      const field = valueFor(newValue, keys).present ? valueFor(newValue, keys) : valueFor(oldValue, keys)
      const text = safeValue(field.value, keys[0])
      return field.present && text && text !== '已清空' ? `${label}：${text}` : null
    })
    .filter((item): item is string => Boolean(item))
  return identities.length > 0 ? identities.join('；') : `${operationLogModuleLabel(row.object_type, row.action_type)}记录`
}

export function operationLogReason(reason: string | null): string {
  if (!reason) return '-'
  if (/^PassAuth adapter\b/i.test(reason)) return '由 PassAuth 同步'
  if (/(?:password|token|secret|price|cost|profit|密码|令牌|密钥|价格|成本|利润)/i.test(reason)) return '原因包含受保护信息，未展示'
  return reason
}

export function operationLogChangeSummary(row: OperationLogRow): string {
  const oldValue = row.object_type === 'folio_business_reference' && isObjectRecord(row.old_value) && isObjectRecord(row.old_value.fields) ? row.old_value.fields : isObjectRecord(row.old_value) ? row.old_value : null
  const newValue = row.object_type === 'folio_business_reference' && isObjectRecord(row.new_value) && isObjectRecord(row.new_value.fields) ? row.new_value.fields : isObjectRecord(row.new_value) ? row.new_value : null
  const syncSummary = operationLogSyncSummary(row)
  if (syncSummary) return syncSummary
  const fieldSummaries: string[] = []

  for (const field of safeFields) {
    const oldField = valueFor(oldValue, field.keys)
    const newField = valueFor(newValue, field.keys)
    if (valuesEqual(oldField.value, newField.value) || (!oldField.present && !newField.present)) continue
    if (oldField.present && !newField.present) continue
    const oldText = safeValue(oldField.value, field.keys[0])
    const newText = safeValue(newField.value, field.keys[0])
    if (!newText) continue
    fieldSummaries.push(oldText && oldField.present ? `${field.label}：${oldText} → ${newText}` : `${field.label}：${newText}`)
  }

  for (const [field, label] of Object.entries(countOnlyArrayLabels)) {
    const summary = summarizeArrayChange(field, label, oldValue?.[field], newValue?.[field])
    if (summary) fieldSummaries.push(summary)
  }

  if (Array.isArray(oldValue?.splits) && Array.isArray(newValue?.splits)) {
    for (const field of operationLogDetails(row).filter((field) => field.label.startsWith('仓库拆分：'))) {
      if (!valuesEqual(field.before, field.after)) fieldSummaries.push(`${field.label}：${field.before} → ${field.after}`)
    }
  }

  if (fieldSummaries.length > 0) return fieldSummaries.join('；')
  if (row.action_type === 'create') return '已新增记录'
  if (row.action_type === 'delete') return '已删除记录'
  if (row.action_type === 'cancel') return '已取消记录'
  if (row.action_type === 'reselect') return '已更换资料引用，历史记录已保留'
  return '未记录可核对的业务字段变更'
}


export function operationLogTime(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '时间不可用'
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(date)
}

export function operationLogSyncSummary(row: OperationLogRow): string | null {
  if (!['feishu_manual_sync', 'feishu_bitable_sync', 'feishu_scheduled_sync', 'feishu_inventory_replace', 'feishu_inventory_sync'].includes(row.action_type)) return null
  const value = isObjectRecord(row.new_value) ? row.new_value : {}
  const result = value.result ?? value.status
  const resultLabel = ({ success: '成功', partial: '部分完成', failed: '失败', skipped: '已跳过', unknown: '结果待核实' } as Record<string, string>)[String(result)]
    ?? (row.action_type === 'feishu_inventory_replace' ? '已写入' : '结果未记录')
  const trigger = value.trigger === 'scheduled' ? '定时同步' : value.trigger === 'manual' ? '手动同步' : '同步'
  const parts = [`${trigger}：${resultLabel}`]
  for (const [key, label] of Object.entries({ plansRead: '读取计划', plansUpserted: '写入计划', plansRemoved: '移除计划', ordersRead: '读取订单', ordersUpserted: '写入订单', ordersRemoved: '移除订单', issueCount: '异常记录', inventoryRows: '库存记录', transitRows: '在途记录' })) {
    if (typeof value[key] === 'number') parts.push(`${label} ${value[key]} 条`)
  }
  const reason = ({ not_configured: '尚未配置来源', source_validation_failed: '来源校验失败', restore_maintenance: '恢复维护中' } as Record<string, string>)[String(value.reason)]
  if (reason) parts.push(reason)
  return parts.join('；')
}

// Only expose explicitly approved business fields, never raw audit JSON.
export function operationLogDetails(row: OperationLogRow) {
  const unwrap = (value: unknown) => row.object_type === 'folio_business_reference' && isObjectRecord(value) && isObjectRecord(value.fields)
    ? value.fields : isObjectRecord(value) ? value : null
  const before = unwrap(row.old_value)
  const after = unwrap(row.new_value)
  const fields = [...safeFields,
    { label: '客户编号', keys: ['customerId', 'customer_id'] },
    { label: '产品编号', keys: ['productId', 'product_id'] },
    { label: '仓库编号', keys: ['warehouseId', 'warehouse_id'] },
    { label: '飞书记录编号', keys: ['feishuRecordId', 'feishu_record_id'] },
  ]
  const details = fields.flatMap((field) => {
    const oldField = valueFor(before, field.keys)
    const newField = valueFor(after, field.keys)
    if (!oldField.present && !newField.present) return []
    return [{ label: field.label, before: oldField.present ? safeValue(oldField.value, field.keys[0]) ?? '未记录' : '未记录', after: newField.present ? safeValue(newField.value, field.keys[0]) ?? '未记录' : '未记录' }]
  })
  const splitMap = (snapshot: Record<string, unknown> | null) => {
    const map = new Map<string, string>()
    if (!Array.isArray(snapshot?.splits)) return map
    for (const split of snapshot.splits) {
      if (!isObjectRecord(split)) continue
      const id = split.warehouseId ?? split.warehouse_id ?? split.mappedWarehouseId
      if (typeof id !== 'string' || !id) continue
      const quantity = split.splitQtyTon ?? split.split_qty_ton
      map.set(id, quantity === undefined ? '数量未记录' : safeValue(quantity, 'splitQtyTon') ?? '数量未记录')
    }
    return map
  }
  const oldSplits = splitMap(before)
  const newSplits = splitMap(after)
  for (const id of new Set([...oldSplits.keys(), ...newSplits.keys()])) {
    details.push({ label: `仓库拆分：${id}`,
      before: oldSplits.get(id) ?? (Array.isArray(before?.splits) ? '无此拆分' : '未记录'),
      after: newSplits.get(id) ?? (Array.isArray(after?.splits) ? '无此拆分' : '未记录'),
    })
  }
  return details
}
