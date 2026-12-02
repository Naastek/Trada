import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Check, ExternalLink, Pencil, Plus, Receipt, Trash2, Truck, Unlink } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SelectField } from '@trada/ui/form'
import { PageActions, Stack, TableActions } from '@trada/ui/layout'
import { EmptyState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Page, Panel } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import { api, ApiError, toast } from '../api'
import type { OrderEntryLaunch } from '../draftLaunch'
import type {
  PactaActor,
  PactaCatalog,
  PactaDealSummary,
  PactaGroupedContract,
} from '../types'

export function dealDirectionPill(contract: Pick<PactaGroupedContract, 'direction' | 'folioContractKind'>): {
  short: string
  tone: string
} {
  if (contract.direction === 'purchase') return { short: '采', tone: 'purchase' }
  if (contract.direction === 'sale') return { short: '销', tone: 'sale' }
  if (contract.folioContractKind === 'transport') return { short: '运', tone: 'other' }
  if (contract.folioContractKind === 'tripartite') return { short: '三', tone: 'other' }
  return { short: '他', tone: 'other' }
}

export function summarizeDealProgress(deal: PactaDealSummary): string {
  let ordered = 0
  let inTransit = 0
  let received = 0
  for (const c of deal.contracts) {
    if (!c.fulfillment) continue
    ordered += c.fulfillment.orderedPendingPickupBoxQty
    inTransit += c.fulfillment.pickedUpInTransitBoxQty
    received += c.fulfillment.receivedBoxQty
  }
  if (ordered === 0 && inTransit === 0 && received === 0) return '暂无履约记录'
  return `待提 ${ordered} · 在途 ${inTransit} · 实收 ${received} 箱`
}

function summarizeContractFulfillment(contract: PactaGroupedContract): string {
  const f = contract.fulfillment
  if (!f) return '暂无履约记录'
  if (f.orderedPendingPickupBoxQty === 0 && f.pickedUpInTransitBoxQty === 0 && f.receivedBoxQty === 0) {
    return '暂无履约记录'
  }
  return `待提 ${f.orderedPendingPickupBoxQty} · 在途 ${f.pickedUpInTransitBoxQty} · 实收 ${f.receivedBoxQty} 箱`
}

function launchOrderFromContract(
  contract: PactaGroupedContract,
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void,
) {
  if (!contract.folioContractId) return
  if (contract.direction === 'purchase') {
    onLaunchOrderEntry({
      mode: 'from_purchase',
      purchaseContractId: contract.folioContractId,
      primaryAction: 'dispatch',
    })
  } else if (contract.direction === 'sale') {
    onLaunchOrderEntry({
      mode: 'from_sale',
      saleContractId: contract.folioContractId,
      primaryAction: 'dispatch',
    })
  }
}

export function launchOrderFromDeal(
  deal: PactaDealSummary,
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void,
) {
  const activePurchase = deal.contracts.find(
    (c) => c.direction === 'purchase' && c.folioContractId && c.status !== 'archived' && c.status !== 'terminated',
  )
  const activeSale = deal.contracts.find(
    (c) => c.direction === 'sale' && c.folioContractId && c.status !== 'archived' && c.status !== 'terminated',
  )
  if (activePurchase && activeSale) {
    onLaunchOrderEntry({
      mode: 'direct',
      purchaseContractId: activePurchase.folioContractId!,
      saleContractId: activeSale.folioContractId!,
      primaryAction: 'dispatch',
    })
  } else if (activePurchase) {
    onLaunchOrderEntry({
      mode: 'from_purchase',
      purchaseContractId: activePurchase.folioContractId!,
      primaryAction: 'dispatch',
    })
  } else if (activeSale) {
    onLaunchOrderEntry({
      mode: 'from_sale',
      saleContractId: activeSale.folioContractId!,
      primaryAction: 'dispatch',
    })
  }
}

export function DealDetailTabPanel({
  active = true,
  actionsSlot = null,
  deal,
  loading,
  actor,
  catalog,
  owners,
  tradeTypes,
  ungroupedContracts,
  initialEditMode = false,
  onConsumeInitialEditMode,
  readOnly = false,
  movingContractId,
  onDirtyChange,
  onOpenContract,
  onLaunchOrderEntry,
  onOpenOtherCostsForDeal,
  onArchiveDeal,
  onDeleteDeal,
  onMoveContract,
  onSaved,
}: {
  active?: boolean
  actionsSlot?: HTMLElement | null
  deal: PactaDealSummary | null
  loading: boolean
  actor: PactaActor
  catalog: PactaCatalog
  owners: Array<{ authUserId: string; displayName: string }>
  tradeTypes: string[]
  ungroupedContracts: PactaGroupedContract[]
  initialEditMode?: boolean
  onConsumeInitialEditMode?: () => void
  readOnly?: boolean
  movingContractId: string | null
  onDirtyChange: (dirty: boolean) => void
  onOpenContract: (folioContractId: string) => void
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenOtherCostsForDeal: (dealId: string) => void
  onArchiveDeal: (deal: PactaDealSummary) => Promise<void>
  onDeleteDeal: (deal: PactaDealSummary) => Promise<void>
  onMoveContract: (contract: PactaGroupedContract, targetDealId: string | null) => Promise<void>
  onSaved: () => Promise<void>
}) {
  const isAdmin = actor.isPlatformAdmin || actor.role === 'admin'
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [tradeType, setTradeType] = useState('')
  const [customerGroupId, setCustomerGroupId] = useState('')
  const [ownerAuthUserId, setOwnerAuthUserId] = useState(actor.authUserId)
  const [saving, setSaving] = useState(false)
  const [addContractId, setAddContractId] = useState('')

  const startEdit = (target: PactaDealSummary) => {
    setName(target.name)
    setTradeType(target.tradeType ?? '')
    setCustomerGroupId(target.customerGroupId ?? '')
    setOwnerAuthUserId(target.ownerAuthUserId)
    setEditing(true)
  }

  useEffect(() => {
    if (!initialEditMode || !deal || readOnly || deal.status !== 'active') return
    startEdit(deal)
    onConsumeInitialEditMode?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditMode, deal?.id, readOnly])

  const isDirty = Boolean(
    editing &&
      deal &&
      (name.trim() !== deal.name ||
        (tradeType.trim() || null) !== (deal.tradeType ?? null) ||
        (customerGroupId || null) !== (deal.customerGroupId ?? null) ||
        (isAdmin && ownerAuthUserId !== deal.ownerAuthUserId)),
  )

  const onDirtyChangeRef = useRef(onDirtyChange)
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])

  useEffect(() => {
    onDirtyChangeRef.current(isDirty)
  }, [isDirty])

  useEffect(() => () => onDirtyChangeRef.current(false), [])

  if (!deal) {
    return (
      <Page title="合同归组">
        {loading ? (
          <LoadingState message="正在加载合同归组..." />
        ) : (
          <EmptyState title="未找到该合同归组" message="该合同归组可能已被删除或当前账号无权限查看。" />
        )}
      </Page>
    )
  }

  const isActive = deal.status === 'active'
  const canLaunchDispatch =
    isActive &&
    deal.contracts.some(
      (c) =>
        (c.direction === 'purchase' || c.direction === 'sale') &&
        c.folioContractId &&
        c.status !== 'archived' &&
        c.status !== 'terminated',
    )

  const handleSave = async () => {
    if (!name.trim()) {
      toast('请填写归组名称', 'error')
      return
    }
    setSaving(true)
    try {
      await api.updateDeal(deal.id, {
        name: name.trim(),
        tradeType: tradeType.trim() || null,
        customerGroupId: customerGroupId || null,
        ...(isAdmin ? { ownerAuthUserId } : {}),
      })
      toast('合同归组已更新')
      setEditing(false)
      await onSaved()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存合同归组失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleAssignUngrouped = async () => {
    const target = ungroupedContracts.find((c) => c.legalContractId === addContractId)
    if (!target) return
    await onMoveContract(target, deal.id)
    setAddContractId('')
  }

  const headerActions = (
    <PageActions>
      {canLaunchDispatch ? (
        <Button
          variant="primary"
          icon={<Truck size={14} aria-hidden="true" />}
          onClick={() => launchOrderFromDeal(deal, onLaunchOrderEntry)}
        >
          排车制单
        </Button>
      ) : null}
      <Button
        icon={<Receipt size={14} aria-hidden="true" />}
        onClick={() => onOpenOtherCostsForDeal(deal.id)}
      >
        杂费{deal.otherCostCount > 0 ? `（${deal.otherCostCount}）` : ''}
      </Button>
      {isActive && !readOnly && !editing ? (
        <Button icon={<Pencil size={14} aria-hidden="true" />} onClick={() => startEdit(deal)}>
          编辑
        </Button>
      ) : null}
      {isActive && !readOnly ? (
        <Button icon={<Archive size={14} aria-hidden="true" />} onClick={() => void onArchiveDeal(deal)}>
          归档
        </Button>
      ) : null}
      {isActive && !readOnly && deal.canDelete ? (
        <Button variant="danger" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => void onDeleteDeal(deal)}>
          删除
        </Button>
      ) : null}
    </PageActions>
  )

  return (
    <>
      {active && actionsSlot ? createPortal(headerActions, actionsSlot) : null}
      <Page
        title={deal.name || deal.code}
        action={actionsSlot ? undefined : headerActions}
      >
      <Stack>
        <Panel
          title="归组信息"
          titleHint={`归组编号 ${deal.code}`}
          actions={
            editing ? (
              <div className="pacta-inline-actions">
                <Button onClick={() => setEditing(false)}>取消</Button>
                <Button
                  variant="primary"
                  icon={<Check size={14} aria-hidden="true" />}
                  loading={saving}
                  onClick={() => void handleSave()}
                >
                  保存修改
                </Button>
              </div>
            ) : (
              <MicroStatus tone={isActive ? 'ok' : 'neutral'}>{isActive ? '进行中' : '已归档只读'}</MicroStatus>
            )
          }
        >
          {editing ? (
            <FormGrid>
              <Field
                label="归组名称"
                required
                value={name}
                onChange={setName}
                placeholder="如：正新集团 · 薯条业务"
              />
              <SelectField
                label="贸易类型"
                value={tradeType}
                onChange={setTradeType}
                options={tradeTypes.map((t) => ({ value: t, label: t }))}
                emptyLabel="未分类"
              />
              <SelectField
                label="往来集团"
                value={customerGroupId}
                onChange={setCustomerGroupId}
                options={catalog.groups.map((g) => ({ value: g.id, label: g.name }))}
                emptyLabel="不绑定集团"
              />
              {isAdmin ? (
                <SelectField
                  label="负责人"
                  value={ownerAuthUserId}
                  onChange={setOwnerAuthUserId}
                  options={owners.map((o) => ({ value: o.authUserId, label: o.displayName }))}
                  showEmptyOption={false}
                />
              ) : null}
            </FormGrid>
          ) : (
            <dl className="pacta-contract-detail__grid">
              <div>
                <dt>归组编号</dt>
                <dd>{deal.code}</dd>
              </div>
              <div>
                <dt>贸易类型</dt>
                <dd>{deal.tradeType || '未分类'}</dd>
              </div>
              <div>
                <dt>往来集团</dt>
                <dd>{deal.customerGroupName || '未绑定集团'}</dd>
              </div>
              <div>
                <dt>负责人</dt>
                <dd>{deal.ownerDisplayName}</dd>
              </div>
              <div>
                <dt>上下游合同</dt>
                <dd>
                  采 {deal.purchaseCount} / 销 {deal.saleCount}
                  {deal.otherCount > 0 ? ` / 他 ${deal.otherCount}` : ''}
                </dd>
              </div>
              <div>
                <dt>货物执行进度</dt>
                <dd>{summarizeDealProgress(deal)}</dd>
              </div>
              <div>
                <dt>挂接杂费</dt>
                <dd>{deal.otherCostCount} 笔</dd>
              </div>
            </dl>
          )}
        </Panel>

        <Panel
          title={`组内合同（${deal.contracts.length}）`}
          actions={
            isActive && !readOnly && ungroupedContracts.length > 0 ? (
              <div className="pacta-inline-actions">
                <ChoiceSelectControl
                  label="待归组合同"
                  ariaLabel="选择待归组合同"
                  selectedValues={addContractId ? [addContractId] : []}
                  onSelectedValuesChange={(values) => setAddContractId(values[0] ?? '')}
                  options={ungroupedContracts.map((c) => ({
                    value: c.legalContractId,
                    label: `${dealDirectionPill(c).short} · ${c.contractNumber}${c.title && c.title !== c.contractNumber ? ` (${c.title})` : ''}`,
                  }))}
                  allLabel="选择待归组合同…"
                />
                <Button
                  icon={<Plus size={14} aria-hidden="true" />}
                  disabled={!addContractId || Boolean(movingContractId)}
                  onClick={() => void handleAssignUngrouped()}
                >
                  归入此组
                </Button>
              </div>
            ) : undefined
          }
        >
          <DataTable<PactaGroupedContract>
            tableId="pacta.deal_contracts"
            viewMode="compact"
            ariaLabel={`${deal.name || deal.code} 组内合同列表`}
            rows={deal.contracts}
            rowKey={(c) => c.legalContractId}
            stickyFirstColumn
            emptyTitle="该归组暂无关联合同"
            emptyMessage={isActive ? '可在上方选择待归组合同直接归入，或在合同台账拖拽合同行到左侧归组目录。' : '当前已归档归组为只读状态，不可增减合同。'}
            columns={[
              {
                key: 'contract',
                title: '合同名称 / 编号',
                width: 'wide-content',
                minWidth: 220,
                required: true,
                getValue: (c) => `${c.title} ${c.contractNumber}`,
                render: (c) => {
                  const pill = dealDirectionPill(c)
                  return (
                    <div className="pacta-deal-tree-card__main">
                      <span className={`pacta-dir-badge pacta-dir-badge--${pill.tone}`}>{pill.short}</span>
                      <div className="pacta-cell-stack">
                        {c.folioContractId ? (
                          <TextAction onClick={() => onOpenContract(c.folioContractId!)}>
                            <strong>{c.title}</strong>
                          </TextAction>
                        ) : (
                          <strong>{c.title}</strong>
                        )}
                        <span className="pacta-row-code">{c.contractNumber}</span>
                      </div>
                    </div>
                  )
                },
              },
              {
                key: 'party',
                title: '往来主体',
                width: 'content',
                minWidth: 140,
                getValue: (c) => c.partyName || '',
                render: (c) => c.partyName || '—',
              },
              {
                key: 'ownEntity',
                title: '我方主体',
                width: 'content',
                minWidth: 140,
                getValue: (c) => c.ownEntityName || '',
                render: (c) => c.ownEntityName || '—',
              },
              {
                key: 'progress',
                title: '货物执行进度',
                width: 'content',
                minWidth: 170,
                getValue: (c) => summarizeContractFulfillment(c),
                render: (c) => <span className="pacta-cell-secondary">{summarizeContractFulfillment(c)}</span>,
              },
              {
                key: 'actions',
                title: '操作',
                width: 'wide-actions',
                minWidth: 180,
                align: 'right',
                pinnedEnd: true,
                resizable: false,
                render: (c) => {
                  const canDispatch =
                    isActive &&
                    (c.direction === 'purchase' || c.direction === 'sale') &&
                    Boolean(c.folioContractId) &&
                    c.status !== 'archived' &&
                    c.status !== 'terminated'
                  const canUnlink =
                    isActive &&
                    !readOnly &&
                    c.status !== 'archived' &&
                    c.status !== 'terminated' &&
                    movingContractId !== c.legalContractId
                  return (
                    <TableActions>
                      {c.folioContractId ? (
                        <TextAction
                          icon={<ExternalLink size={13} aria-hidden="true" />}
                          onClick={() => onOpenContract(c.folioContractId!)}
                        >
                          查看合同
                        </TextAction>
                      ) : null}
                      {canDispatch ? (
                        <TextAction
                          icon={<Truck size={13} aria-hidden="true" />}
                          onClick={() => launchOrderFromContract(c, onLaunchOrderEntry)}
                        >
                          排车制单
                        </TextAction>
                      ) : null}
                      {canUnlink ? (
                        <TextAction
                          muted
                          icon={<Unlink size={13} aria-hidden="true" />}
                          onClick={() => void onMoveContract(c, null)}
                        >
                          移出
                        </TextAction>
                      ) : null}
                    </TableActions>
                  )
                },
              },
            ] satisfies DataTableColumn<PactaGroupedContract>[]}
          />
        </Panel>
      </Stack>
    </Page>
    </>
  )
}

export function NewDealTabPanel({
  active = true,
  actionsSlot = null,
  actor,
  catalog,
  owners,
  tradeTypes,
  ungroupedContracts,
  initialContractIds,
  onTitleChange,
  onDirtyChange,
  onCreated,
  onCancel,
}: {
  active?: boolean
  actionsSlot?: HTMLElement | null
  actor: PactaActor
  catalog: PactaCatalog
  owners: Array<{ authUserId: string; displayName: string }>
  tradeTypes: string[]
  ungroupedContracts: PactaGroupedContract[]
  initialContractIds?: string[]
  onTitleChange: (name: string) => void
  onDirtyChange: (dirty: boolean) => void
  onCreated: (deal: PactaDealSummary) => Promise<void>
  onCancel: () => void
}) {
  const isAdmin = actor.isPlatformAdmin || actor.role === 'admin'
  const defaultGroupId = catalog.groups[0]?.id ?? ''
  const [name, setName] = useState('')
  const [tradeType, setTradeType] = useState('内贸')
  const [customerGroupId, setCustomerGroupId] = useState(defaultGroupId)
  const [ownerAuthUserId, setOwnerAuthUserId] = useState(actor.authUserId)
  const [selectedContractIds, setSelectedContractIds] = useState<string[]>(() => initialContractIds ?? [])
  const [saving, setSaving] = useState(false)

  const onTitleChangeRef = useRef(onTitleChange)
  useEffect(() => {
    onTitleChangeRef.current = onTitleChange
  }, [onTitleChange])

  useEffect(() => {
    onTitleChangeRef.current(name.trim())
  }, [name])

  const isDirty = Boolean(
    name.trim() !== '' ||
      tradeType !== '内贸' ||
      customerGroupId !== defaultGroupId ||
      (isAdmin && ownerAuthUserId !== actor.authUserId) ||
      selectedContractIds.length > 0,
  )

  const onDirtyChangeRef = useRef(onDirtyChange)
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])

  useEffect(() => {
    onDirtyChangeRef.current(isDirty)
  }, [isDirty])

  useEffect(() => () => onDirtyChangeRef.current(false), [])

  const toggleContract = (id: string) => {
    setSelectedContractIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const handleSubmit = async () => {
    if (!name.trim()) {
      toast('请填写归组名称', 'error')
      return
    }
    setSaving(true)
    try {
      const res = await api.createDeal({
        name: name.trim(),
        tradeType: tradeType.trim() || null,
        customerGroupId: customerGroupId || null,
        ...(isAdmin ? { ownerAuthUserId } : {}),
        ...(selectedContractIds.length > 0 ? { initialContractIds: selectedContractIds } : {}),
      })
      toast('合同归组已创建')
      onDirtyChange(false)
      await onCreated(res.deal)
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '创建合同归组失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const headerActions = (
    <PageActions>
      <Button onClick={onCancel}>取消</Button>
      <Button
        variant="primary"
        icon={<Plus size={14} aria-hidden="true" />}
        loading={saving}
        onClick={() => void handleSubmit()}
      >
        创建合同归组
      </Button>
    </PageActions>
  )

  return (
    <>
      {active && actionsSlot ? createPortal(headerActions, actionsSlot) : null}
      <Page
        title={name.trim() || '新建合同归组'}
        action={actionsSlot ? undefined : headerActions}
      >
      <Stack>
        <Panel title="基本信息">
          <FormGrid>
            <Field
              label="归组名称"
              required
              value={name}
              onChange={setName}
              placeholder="如：正新集团 · 薯条业务"
            />
            <SelectField
              label="贸易类型"
              value={tradeType}
              onChange={setTradeType}
              options={tradeTypes.map((t) => ({ value: t, label: t }))}
              emptyLabel="未分类"
            />
            <SelectField
              label="往来集团"
              value={customerGroupId}
              onChange={setCustomerGroupId}
              options={catalog.groups.map((g) => ({ value: g.id, label: g.name }))}
              emptyLabel="不绑定集团"
            />
            {isAdmin ? (
              <SelectField
                label="负责人"
                value={ownerAuthUserId}
                onChange={setOwnerAuthUserId}
                options={owners.map((o) => ({ value: o.authUserId, label: o.displayName }))}
                showEmptyOption={false}
              />
            ) : null}
          </FormGrid>
        </Panel>

        {ungroupedContracts.length > 0 ? (
          <Panel title={`可选：同时归入待归组合同（已选 ${selectedContractIds.length} 份）`}>
            <ul className="pacta-deal-tree-list">
              {ungroupedContracts.map((contract) => {
                const pill = dealDirectionPill(contract)
                const checked = selectedContractIds.includes(contract.legalContractId)
                return (
                  <li key={contract.legalContractId} className="pacta-deal-tree-card">
                    <div className="pacta-deal-tree-card__main" style={{ flex: 1 }}>
                      <Checkbox
                        checked={checked}
                        ariaLabel={`选择待归组合同 ${contract.title}`}
                        onCheckedChange={() => toggleContract(contract.legalContractId)}
                      >
                        <span className={`pacta-dir-badge pacta-dir-badge--${pill.tone}`}>{pill.short}</span>
                        <div className="pacta-cell-stack">
                          <strong>{contract.title}</strong>
                          <span className="pacta-cell-secondary">
                            {contract.contractNumber}
                            {contract.partyName ? ` · ${contract.partyName}` : ''}
                          </span>
                        </div>
                      </Checkbox>
                    </div>
                  </li>
                )
              })}
            </ul>
          </Panel>
        ) : null}
      </Stack>
    </Page>
    </>
  )
}
