import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, FilePenLine, Pencil, Plus, RefreshCw, Truck } from 'lucide-react'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { PageActions, TableActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Page, useConfirmDialog } from '@trada/ui/surfaces'
import {
  DataTable,
  TableColumnFilter,
  TableFilterOptions,
  TableToolbar,
  type DataTableColumn,
  type TableActiveFilter,
} from '@trada/ui/table'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import type { ContractEditorContract } from '../../../../integrations/contractEntry'
import { api, ApiError, toast } from '../api'
import { getContractsCache } from '../dataCache'
import type { OrderEntryLaunch } from '../draftLaunch'
import type {
  PactaContractProductProgress,
  PactaContractSummary,
} from '../types'
import { ContractDetailTabPanel } from './ContractDetailTabPanel'
import { NewContractTabPanel } from './NewContractTabPanel'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type QuotaStatusKey = 'normal' | 'low' | 'over' | 'framework'

interface ContractProductRow {
  contract: PactaContractSummary
  product: PactaContractProductProgress
  quotaStatus: QuotaStatusKey
  rowKey: string
}

type OpenContractTab =
  | {
      tabId: string
      kind: 'detail'
      contractId: string
      label: string
      dirty: boolean
      enterEditMode: boolean
    }
  | {
      tabId: string
      kind: 'new'
      sequence: number
      initialKind: 'sale' | 'purchase'
      label: string
      dirty: boolean
    }

export interface OpenContractRequest {
  contractId: string
  editMode?: boolean
  nonce: number
}

function classifyQuotaStatus(p: PactaContractProductProgress): QuotaStatusKey {
  if (p.isFrameworkUnlimited || p.agreedQuantity == null) return 'framework'
  if ((p.remainingAvailableQty ?? 0) < 0) return 'over'
  if (p.agreedQuantity > 0 && (p.remainingAvailableQty ?? 0) / p.agreedQuantity <= 0.15) return 'low'
  return 'normal'
}

function formatQtyPair(boxes: number | null, tons: number | null, unit = '箱'): string {
  if (boxes == null && tons == null) return '—'
  const b = boxes != null ? `${boxes.toLocaleString('zh-CN')} ${unit}` : ''
  const t = tons != null ? `${tons.toLocaleString('zh-CN')} 吨` : ''
  if (b && t) return `${b} / ${t}`
  return b || t || '—'
}

function contractDirectionShort(kind: string | undefined): string {
  if (kind === 'sale') return '销'
  if (kind === 'purchase') return '采'
  if (kind === 'transport') return '运'
  if (kind === 'tripartite') return '三'
  return '合'
}

function formatContractTabLabel(
  contract: Pick<PactaContractSummary, 'contractKind' | 'originalContractNumber' | 'code' | 'title'> | null,
  fallbackId: string,
): string {
  if (!contract) return `合同 · ${fallbackId.slice(0, 8)}`
  const ref = contract.originalContractNumber || contract.code || contract.title || fallbackId.slice(0, 8)
  return `${contractDirectionShort(contract.contractKind)} · ${ref}`
}

const QUOTA_STATUS_LABELS: Record<QuotaStatusKey, string> = {
  normal: '余量正常',
  low: '尾量预警',
  over: '已超发',
  framework: '框架不限量',
}

export function ContractsOrdersPage({
  kindFilter,
  refreshKey = 0,
  initialActiveContractId = null,
  openContractRequest = null,
  onClearOpenContractRequest,
  onActiveContractIdChange,
  onKindFilterChange,
  onOpenDeal,
  onOpenDispatchBatch,
  onLaunchOrderEntry,
  onOpenContractEntry,
  onDataChanged,
}: {
  kindFilter: ContractKindFilter
  refreshKey?: number
  initialActiveContractId?: string | null
  openContractRequest?: OpenContractRequest | null
  onClearOpenContractRequest?: () => void
  onActiveContractIdChange?: (contractId: string | null) => void
  onKindFilterChange: (next: ContractKindFilter) => void
  onOpenDeal?: (dealId: string) => void
  onOpenDispatchBatch: (batchId: string) => void
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenContractEntry?: () => void
  onDataChanged: () => void
}) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const [contracts, setContracts] = useState<PactaContractSummary[]>(() => getContractsCache(kindFilter, 'active').read()?.contracts ?? [])
  const [loading, setLoading] = useState(() => !getContractsCache(kindFilter, 'active').read())
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState<string[]>([])
  const [counterpartyFilter, setCounterpartyFilter] = useState<string[]>([])
  const [productFilter, setProductFilter] = useState<string[]>([])
  const [quotaFilter, setQuotaFilter] = useState<string[]>([])

  const newTabSeqRef = useRef(0)
  const [openTabs, setOpenTabs] = useState<OpenContractTab[]>(() =>
    initialActiveContractId
      ? [
          {
            tabId: initialActiveContractId,
            kind: 'detail',
            contractId: initialActiveContractId,
            label: formatContractTabLabel(
              getContractsCache(kindFilter, 'active')
                .read()
                ?.contracts.find((c) => c.contractId === initialActiveContractId) ?? null,
              initialActiveContractId,
            ),
            dirty: false,
            enterEditMode: false,
          },
        ]
      : [],
  )
  const [activeTab, setActiveTab] = useState<string>(() => initialActiveContractId || 'list')

  const loadContracts = useCallback(async (options?: { background?: boolean }) => {
    const cache = getContractsCache(kindFilter, 'active')
    const cached = cache.read()
    const background = Boolean(options?.background && cached)
    if (cached && !background) {
      setContracts(cached.contracts)
    }
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await api.listContracts({ kind: kindFilter, status: 'active' })
      cache.write(data)
      setContracts(data.contracts)
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载合同履约进度失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }, [kindFilter])

  useEffect(() => {
    const cached = getContractsCache(kindFilter, 'active').read()
    if (cached) {
      setContracts(cached.contracts)
      setLoading(false)
    }
    void loadContracts({ background: Boolean(cached) })
  }, [kindFilter, refreshKey, loadContracts])

  const contractsById = useMemo(() => {
    const map = new Map<string, PactaContractSummary>()
    for (const c of contracts) map.set(c.contractId, c)
    return map
  }, [contracts])

  // Keep open tab labels fresh once contract summaries arrive
  useEffect(() => {
    if (contracts.length === 0) return
    setOpenTabs((prev) => {
      let changed = false
      const next = prev.map((tab) => {
        if (tab.kind !== 'detail') return tab
        const summary = contractsById.get(tab.contractId)
        if (!summary) return tab
        const nextLabel = formatContractTabLabel(summary, tab.contractId)
        if (nextLabel === tab.label) return tab
        changed = true
        return { ...tab, label: nextLabel }
      })
      return changed ? next : prev
    })
  }, [contracts, contractsById])

  const openContractTab = useCallback(
    (contractId: string, options?: { editMode?: boolean }) => {
      const summary = contractsById.get(contractId) ?? null
      const label = formatContractTabLabel(summary, contractId)
      setOpenTabs((prev) => {
        const existing = prev.find((t) => t.kind === 'detail' && t.contractId === contractId)
        if (existing && existing.kind === 'detail') {
          if (options?.editMode && !existing.enterEditMode) {
            return prev.map((t) =>
              t.kind === 'detail' && t.contractId === contractId ? { ...t, enterEditMode: true } : t,
            )
          }
          return prev
        }
        return [
          ...prev,
          {
            tabId: contractId,
            kind: 'detail',
            contractId,
            label,
            dirty: false,
            enterEditMode: Boolean(options?.editMode),
          },
        ]
      })
      setActiveTab(contractId)
    },
    [contractsById],
  )

  const openNewContractTab = useCallback(() => {
    newTabSeqRef.current += 1
    const tabId = `new-contract-${newTabSeqRef.current}-${Date.now()}`
    const initialKind: 'sale' | 'purchase' = kindFilter === 'sale' ? 'sale' : 'purchase'
    setOpenTabs((prev) => {
      let maxSeq = 0
      for (const tab of prev) {
        if (tab.kind === 'new' && tab.sequence > maxSeq) maxSeq = tab.sequence
      }
      const seq = maxSeq + 1
      const label = seq > 1 ? `新录入合同 #${seq}` : '新录入合同'
      return [
        ...prev,
        {
          tabId,
          kind: 'new',
          sequence: seq,
          initialKind,
          label,
          dirty: false,
        },
      ]
    })
    setActiveTab(tabId)
  }, [kindFilter])

  const handleNewContractCreated = useCallback(
    (tempTabId: string, saved: ContractEditorContract) => {
      const nextLabel = formatContractTabLabel(saved, saved.id)
      setOpenTabs((prev) => {
        const alreadyOpen = prev.some((t) => t.kind === 'detail' && t.contractId === saved.id)
        if (alreadyOpen) {
          return prev.filter((t) => t.tabId !== tempTabId)
        }
        return prev.map((t) =>
          t.tabId === tempTabId
            ? {
                tabId: saved.id,
                kind: 'detail',
                contractId: saved.id,
                label: nextLabel,
                dirty: false,
                enterEditMode: false,
              }
            : t,
        )
      })
      setActiveTab((cur) => (cur === tempTabId ? saved.id : cur))
      void import('../../../../integrations/folioCatalog').then((m) => m.clearFolioCatalogWorkspaceCache())
      void loadContracts()
      onDataChanged()
    },
    [loadContracts, onDataChanged],
  )

  useEffect(() => {
    if (!openContractRequest) return
    openContractTab(openContractRequest.contractId, { editMode: openContractRequest.editMode })
    onClearOpenContractRequest?.()
  }, [openContractRequest, openContractTab, onClearOpenContractRequest])

  useEffect(() => {
    const current = openTabs.find((t) => t.tabId === activeTab)
    onActiveContractIdChange?.(current?.kind === 'detail' ? current.contractId : null)
  }, [activeTab, openTabs, onActiveContractIdChange])

  const handleCloseTab = async (tabId: string) => {
    const target = openTabs.find((t) => t.tabId === tabId)
    if (target?.dirty) {
      const ok = await confirm(
        target.kind === 'new'
          ? {
              title: '关闭未保存的新录入合同？',
              message: '该新录入合同标签内有尚未保存的内容，关闭标签将丢弃已填写的数据。',
              impact: [target.label],
              confirmLabel: '放弃内容并关闭',
            }
          : {
              title: '关闭未保存的合同编辑？',
              message: '该合同详情标签内有未保存的修改，关闭标签将丢弃这些改动。',
              impact: [target.label],
              confirmLabel: '放弃修改并关闭',
            },
      )
      if (!ok) return
    }
    const idx = openTabs.findIndex((t) => t.tabId === tabId)
    const remaining = openTabs.filter((t) => t.tabId !== tabId)
    setOpenTabs(remaining)
    if (activeTab === tabId) {
      if (remaining.length > 0) {
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!
        setActiveTab(fallback.tabId)
      } else {
        setActiveTab('list')
      }
    }
  }

  const handleContractMetadataLoaded = useCallback((contract: ContractEditorContract) => {
    const nextLabel = formatContractTabLabel(contract, contract.id)
    setOpenTabs((prev) =>
      prev.map((t) =>
        t.kind === 'detail' && t.contractId === contract.id && t.label !== nextLabel ? { ...t, label: nextLabel } : t,
      ),
    )
  }, [])

  const rows = useMemo<ContractProductRow[]>(() => {
    const out: ContractProductRow[] = []
    for (const contract of contracts) {
      if (contract.productProgress.length === 0) {
        out.push({
          contract,
          product: {
            quotaId: `${contract.contractId}:empty`,
            productId: '',
            productCode: null,
            productName: '未登记产品',
            productSpec: '',
            packageUnit: '箱',
            unitWeightKg: null,
            agreedQuantity: null,
            agreedUnit: null,
            agreedQtyTon: null,
            isFrameworkUnlimited: contract.documentNature === 'framework',
            quotaDeductionBasis: 'auto_direction',
            orderedPendingPickupBoxQty: 0,
            orderedPendingPickupTon: 0,
            pickedUpInTransitBoxQty: 0,
            pickedUpInTransitTon: 0,
            inTransitPendingBoxQty: 0,
            inTransitPendingTon: 0,
            actualPickedUpBoxQty: 0,
            actualPickedUpTon: 0,
            receivedBoxQty: 0,
            receivedTon: 0,
            closedVarianceBoxQty: 0,
            closedVarianceTon: 0,
            remainingAvailableQty: null,
            remainingAvailableTon: null,
          },
          quotaStatus: contract.documentNature === 'framework' ? 'framework' : 'normal',
          rowKey: `${contract.contractId}:empty`,
        })
      } else {
        for (const product of contract.productProgress) {
          out.push({
            contract,
            product,
            quotaStatus: classifyQuotaStatus(product),
            rowKey: `${contract.contractId}:${product.productId}`,
          })
        }
      }
    }
    return out
  }, [contracts])

  const filterOptions = useMemo(() => {
    const groups = new Map<string, string>()
    const parties = new Map<string, string>()
    const products = new Map<string, string>()
    for (const r of rows) {
      if (r.contract.customerGroupId && r.contract.customerGroupName) {
        groups.set(r.contract.customerGroupId, r.contract.customerGroupName)
      }
      for (const name of r.contract.counterpartyEntityNames) {
        if (name) parties.set(name, name)
      }
      if (r.product.productId) {
        products.set(r.product.productId, `${r.product.productName}${r.product.productSpec ? ` (${r.product.productSpec})` : ''}`)
      }
    }
    return {
      groups: [...groups.entries()].map(([value, label]) => ({ value, label })),
      parties: [...parties.entries()].map(([value, label]) => ({ value, label })),
      products: [...products.entries()].map(([value, label]) => ({ value, label })),
      quotas: (Object.keys(QUOTA_STATUS_LABELS) as QuotaStatusKey[]).map((k) => ({
        value: k,
        label: QUOTA_STATUS_LABELS[k],
      })),
    }
  }, [rows])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((row) => {
      if (groupFilter.length && (!row.contract.customerGroupId || !groupFilter.includes(row.contract.customerGroupId))) {
        return false
      }
      if (counterpartyFilter.length && !row.contract.counterpartyEntityNames.some((n) => counterpartyFilter.includes(n))) {
        return false
      }
      if (productFilter.length && !productFilter.includes(row.product.productId)) {
        return false
      }
      if (quotaFilter.length && !quotaFilter.includes(row.quotaStatus)) {
        return false
      }
      if (q) {
        const hay = [
          row.contract.code,
          row.contract.originalContractNumber,
          row.contract.title,
          row.contract.customerGroupName,
          ...row.contract.counterpartyEntityNames,
          row.product.productName,
          row.product.productSpec,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rows, groupFilter, counterpartyFilter, productFilter, quotaFilter, search])

  const activeFilters = useMemo<TableActiveFilter[]>(() => {
    const list: TableActiveFilter[] = []
    if (groupFilter.length) {
      list.push({
        key: 'group',
        label: '集团',
        value: groupFilter.map((v) => filterOptions.groups.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setGroupFilter([]),
      })
    }
    if (counterpartyFilter.length) {
      list.push({
        key: 'counterparty',
        label: '往来主体',
        value: counterpartyFilter.join('、'),
        onRemove: () => setCounterpartyFilter([]),
      })
    }
    if (productFilter.length) {
      list.push({
        key: 'product',
        label: '产品',
        value: productFilter.map((v) => filterOptions.products.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setProductFilter([]),
      })
    }
    if (quotaFilter.length) {
      list.push({
        key: 'quota',
        label: '余量状态',
        value: quotaFilter.map((v) => QUOTA_STATUS_LABELS[v as QuotaStatusKey] ?? v).join('、'),
        onRemove: () => setQuotaFilter([]),
      })
    }
    return list
  }, [groupFilter, counterpartyFilter, productFilter, quotaFilter, filterOptions])

  const handleLaunchFromContract = (
    contract: PactaContractSummary,
    product: PactaContractProductProgress,
    primaryAction: 'order' | 'dispatch',
  ) => {
    if (contract.contractKind === 'purchase') {
      onLaunchOrderEntry({
        mode: 'from_purchase',
        purchaseContractId: contract.contractId,
        productId: product.productId || undefined,
        primaryAction,
      })
    } else {
      onLaunchOrderEntry({
        mode: 'from_sale',
        saleContractId: contract.contractId,
        productId: product.productId || undefined,
        primaryAction,
      })
    }
  }

  const handleCancelBatch = useCallback(
    async (batchId: string, batchCode: string) => {
      const ok = await confirm({
        title: '确认作废发运批次',
        message: `确定作废批次 ${batchCode} 吗？`,
        impact: ['作废后该批次下的履约扣减将回滚，操作不可撤销。'],
        confirmLabel: '按住作废批次',
        confirmMode: 'hold',
        confirmVariant: 'danger',
      })
      if (!ok) return
      try {
        await api.cancelBatch(batchId, '从合同与订单页作废')
        toast(`已作废批次 ${batchCode}`)
        await loadContracts()
        onDataChanged()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '作废失败', 'error')
      }
    },
    [confirm, loadContracts, onDataChanged],
  )

  const resetAllFilters = () => {
    setSearch('')
    setGroupFilter([])
    setCounterpartyFilter([])
    setProductFilter([])
    setQuotaFilter([])
  }

  const tabOptions: WorkspaceTab<string>[] = [
    { value: 'list', label: '合同台账', pinned: true },
    ...openTabs.map<WorkspaceTab<string>>((tab) => ({
      value: tab.tabId,
      label: tab.label,
      closable: true,
      dirty: tab.dirty,
    })),
  ]

  return (
    <>
      <DocumentTabsBar
        label="合同台账标签"
        options={tabOptions}
        value={activeTab}
        onChange={setActiveTab}
        onCloseTab={(tabId) => void handleCloseTab(tabId)}
        onAddTab={openNewContractTab}
        addTabLabel="新录入合同"
      />

      <div hidden={activeTab !== 'list'} style={activeTab === 'list' ? undefined : { display: 'none' }}>
        <Page
          title="合同台账"
          action={
            <PageActions>
              <Button
                variant="primary"
                icon={<FilePenLine size={14} aria-hidden="true" />}
                onClick={onOpenContractEntry ?? openNewContractTab}
              >
                录入合同
              </Button>
              <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadContracts()}>
                刷新
              </Button>
            </PageActions>
          }
        >
          <section className="panel">
            <TableToolbar
              label="筛选合同"
              activeFilters={activeFilters}
              onReset={activeFilters.length || search ? resetAllFilters : undefined}
              summary={`共 ${filteredRows.length} 项合同产品`}
            >
              <SegmentedControl
                ariaLabel="合同方向"
                value={kindFilter}
                onChange={(v) => onKindFilterChange(v as ContractKindFilter)}
                options={[
                  { value: 'all', label: '全部采销' },
                  { value: 'sale', label: '销售合同' },
                  { value: 'purchase', label: '采购合同' },
                ]}
              />
              <SearchField
                ariaLabel="搜索合同号、FC 编码、产品或主体"
                className="pacta-toolbar-search"
                placeholder="搜索合同号、FC 码、产品、主体..."
                value={search}
                onValueChange={setSearch}
              />
            </TableToolbar>

            {error ? (
              <ErrorState message={error} action={<Button onClick={() => void loadContracts()}>重试</Button>} />
            ) : null}
            {loading ? (
              <LoadingState message="正在加载合同履约台账..." />
            ) : (
              <DataTable<ContractProductRow>
                ariaLabel="合同履约台账"
                rows={filteredRows}
                rowKey={(row) => row.rowKey}
                stickyFirstColumn
                emptyTitle="暂无匹配的采销合同"
                emptyAction={
                  activeFilters.length || search ? (
                    <Button onClick={resetAllFilters}>清除筛选</Button>
                  ) : undefined
                }
                onRowClick={(row) => openContractTab(row.contract.contractId)}
                columns={[
                  {
                    key: 'contract',
                    title: '合同编号',
                    width: 'identity',
                    pixelWidth: 210,
                    minWidth: 196,
                    render: (row) => (
                      <div className="pacta-contract-cell">
                        <button
                          type="button"
                          className="pacta-expand-toggle"
                          aria-label="查看合同详情"
                          onClick={(event) => {
                            event.stopPropagation()
                            openContractTab(row.contract.contractId)
                          }}
                        >
                          <ChevronRight size={15} />
                        </button>
                        <div className="pacta-cell-stack">
                          <span className="pacta-code-inline">
                            <span className="pacta-cell-primary">
                              {row.contract.originalContractNumber || row.contract.title}
                            </span>
                            {row.contract.originalContractNumber ? (
                              <CopyButton
                                iconOnly
                                label={`复制原合同号 ${row.contract.originalContractNumber}`}
                                value={row.contract.originalContractNumber}
                              />
                            ) : null}
                          </span>
                          <span className="pacta-code-inline">
                            <span className="pacta-row-code">{row.contract.code}</span>
                            <CopyButton
                              iconOnly
                              label={`复制合同号 ${row.contract.code}`}
                              value={row.contract.code}
                            />
                          </span>
                        </div>
                      </div>
                    ),
                  },
                  {
                    key: 'kind',
                    title: '方向',
                    width: 'status',
                    pixelWidth: 72,
                    minWidth: 72,
                    render: (row) => (
                      <span
                        className={`pacta-kind-label ${
                          row.contract.contractKind === 'sale'
                            ? 'pacta-kind-label--sale'
                            : 'pacta-kind-label--purchase'
                        }`}
                      >
                        {row.contract.contractKind === 'sale' ? '销售' : '采购'}
                      </span>
                    ),
                  },
                  {
                    key: 'counterparty',
                    title: '往来主体 / 集团',
                    width: 'wide-content',
                    pixelWidth: 204,
                    minWidth: 180,
                    filterActive: groupFilter.length > 0,
                    filterAriaLabel: '集团',
                    filterControl: ({ close }) => (
                      <TableFilterOptions
                        label="集团"
                        options={filterOptions.groups}
                        value={groupFilter}
                        onChange={setGroupFilter}
                        allowMultiSelect
                        onRequestClose={close}
                      />
                    ),
                    headerMenu: (
                      <TableColumnFilter active={counterpartyFilter.length > 0} label="往来主体">
                        {({ close }) => (
                          <TableFilterOptions
                            label="往来主体"
                            options={filterOptions.parties}
                            value={counterpartyFilter}
                            onChange={setCounterpartyFilter}
                            allowMultiSelect
                            onRequestClose={close}
                          />
                        )}
                      </TableColumnFilter>
                    ),
                    render: (row) => (
                      <div className="pacta-cell-stack">
                        <span>{row.contract.counterpartyEntityNames.join('、') || '—'}</span>
                        {row.contract.customerGroupName ? (
                          <span className="pacta-cell-secondary">{row.contract.customerGroupName}</span>
                        ) : null}
                      </div>
                    ),
                  },
                  {
                    key: 'product',
                    title: '产品与规格',
                    width: 'content',
                    pixelWidth: 184,
                    minWidth: 164,
                    filterActive: productFilter.length > 0,
                    filterAriaLabel: '产品',
                    filterControl: ({ close }) => (
                      <TableFilterOptions
                        label="产品"
                        options={filterOptions.products}
                        value={productFilter}
                        onChange={setProductFilter}
                        allowMultiSelect
                        onRequestClose={close}
                      />
                    ),
                    render: (row) => (
                      <div className="pacta-cell-stack">
                        <span>{row.product.productName}</span>
                        {row.product.productSpec ? (
                          <span className="pacta-cell-secondary">{row.product.productSpec}</span>
                        ) : null}
                      </div>
                    ),
                  },
                  {
                    key: 'validity',
                    title: '有效期',
                    width: 'date',
                    pixelWidth: 164,
                    minWidth: 148,
                    render: (row) => (
                      <span className="pacta-cell-secondary">
                        {row.contract.effectiveDate || '—'} ~ {row.contract.expiryDate || '长期'}
                      </span>
                    ),
                  },
                  {
                    key: 'agreed',
                    title: '约定总量',
                    width: 'quantity',
                    pixelWidth: 136,
                    minWidth: 120,
                    numeric: true,
                    render: (row) => {
                      const unit = row.product.agreedUnit || row.product.packageUnit || '箱'
                      if (row.product.isFrameworkUnlimited || row.product.agreedQuantity == null) {
                        return <MicroStatus tone="neutral" indicator="none">框架不限量</MicroStatus>
                      }
                      return (
                        <div className="pacta-cell-stack">
                          <span>
                            {row.product.agreedQuantity.toLocaleString('zh-CN')} {unit}
                          </span>
                          {row.product.agreedQtyTon != null ? (
                            <span className="pacta-cell-secondary">{row.product.agreedQtyTon} 吨</span>
                          ) : null}
                        </div>
                      )
                    },
                  },
                  {
                    key: 'inTransit',
                    title: '在途待收',
                    width: 'quantity',
                    pixelWidth: 184,
                    minWidth: 168,
                    numeric: true,
                    render: (row) => {
                      const unit = row.product.agreedUnit || row.product.packageUnit || '箱'
                      return (
                        <div className="pacta-cell-stack">
                          <span>{formatQtyPair(row.product.inTransitPendingBoxQty, row.product.inTransitPendingTon, unit)}</span>
                          <span className="pacta-cell-secondary">
                            待排 {row.product.orderedPendingPickupBoxQty} · 在途 {row.product.pickedUpInTransitBoxQty}
                          </span>
                        </div>
                      )
                    },
                  },
                  {
                    key: 'received',
                    title: '已实收',
                    width: 'quantity',
                    pixelWidth: 152,
                    minWidth: 136,
                    numeric: true,
                    render: (row) => {
                      const unit = row.product.agreedUnit || row.product.packageUnit || '箱'
                      return formatQtyPair(row.product.receivedBoxQty, row.product.receivedTon, unit)
                    },
                  },
                  {
                    key: 'remaining',
                    title: '剩余可用',
                    width: 'content',
                    pixelWidth: 172,
                    minWidth: 156,
                    numeric: true,
                    filterActive: quotaFilter.length > 0,
                    filterAriaLabel: '余量状态',
                    filterControl: ({ close }) => (
                      <TableFilterOptions
                        label="余量状态"
                        options={filterOptions.quotas}
                        value={quotaFilter}
                        onChange={setQuotaFilter}
                        allowMultiSelect
                        onRequestClose={close}
                      />
                    ),
                    render: (row) => {
                      const { product, quotaStatus } = row
                      const unit = product.agreedUnit || product.packageUnit || '箱'
                      const committed = product.inTransitPendingBoxQty + product.receivedBoxQty + product.closedVarianceBoxQty
                      const ratio =
                        product.agreedQuantity && product.agreedQuantity > 0
                          ? Math.min(100, Math.round((committed / product.agreedQuantity) * 100))
                          : 0
                      if (product.isFrameworkUnlimited || product.remainingAvailableQty == null) {
                        return (
                          <span className="pacta-cell-secondary">
                            已执行 {committed.toLocaleString('zh-CN')} {unit}
                          </span>
                        )
                      }
                      return (
                        <div className="pacta-quota-bar">
                          <span
                            className={
                              quotaStatus === 'over'
                                ? 'pacta-remaining-over'
                                : quotaStatus === 'low'
                                  ? 'pacta-remaining-warn'
                                  : undefined
                            }
                          >
                            {product.remainingAvailableQty < 0
                              ? `超发 ${Math.abs(product.remainingAvailableQty)} ${unit}`
                              : `${product.remainingAvailableQty.toLocaleString('zh-CN')} ${unit}`}
                            {product.remainingAvailableTon != null
                              ? ` (${product.remainingAvailableTon}t)`
                              : ''}
                          </span>
                          <div className="pacta-quota-track" aria-hidden="true">
                            <div
                              className={`pacta-quota-fill${
                                quotaStatus === 'over'
                                  ? ' pacta-quota-fill--over'
                                  : quotaStatus === 'low'
                                    ? ' pacta-quota-fill--warn'
                                    : ''
                              }`}
                              style={{ width: `${ratio}%` }}
                            />
                          </div>
                        </div>
                      )
                    },
                  },
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'wide-actions',
                    pixelWidth: 264,
                    minWidth: 252,
                    align: 'right',
                    resizable: false,
                    render: (row) => (
                      <TableActions>
                        <TextAction
                          icon={<Truck size={13} aria-hidden="true" />}
                          onClick={() => handleLaunchFromContract(row.contract, row.product, 'dispatch')}
                        >
                          排车制单
                        </TextAction>
                        <TextAction
                          muted
                          icon={<Plus size={13} aria-hidden="true" />}
                          onClick={() => handleLaunchFromContract(row.contract, row.product, 'order')}
                        >
                          录入订单
                        </TextAction>
                        <TextAction
                          muted
                          icon={<Pencil size={13} aria-hidden="true" />}
                          onClick={() => openContractTab(row.contract.contractId, { editMode: true })}
                        >
                          编辑合同
                        </TextAction>
                      </TableActions>
                    ),
                  },
                ] satisfies DataTableColumn<ContractProductRow>[]}
              />
            )}
          </section>
        </Page>
      </div>

      {openTabs.map((tab) => {
        const isCurrent = activeTab === tab.tabId
        if (tab.kind === 'new') {
          return (
            <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
              <NewContractTabPanel
                initialKind={tab.initialKind}
                sequence={tab.sequence}
                onOpenContractTab={(targetId) => openContractTab(targetId)}
                onLabelChange={(nextLabel) =>
                  setOpenTabs((prev) =>
                    prev.map((t) => (t.tabId === tab.tabId && t.label !== nextLabel ? { ...t, label: nextLabel } : t)),
                  )
                }
                onDirtyChange={(dirty) =>
                  setOpenTabs((prev) =>
                    prev.map((t) => (t.tabId === tab.tabId && t.dirty !== dirty ? { ...t, dirty } : t)),
                  )
                }
                onContractCreated={(saved) => handleNewContractCreated(tab.tabId, saved)}
              />
            </div>
          )
        }
        return (
          <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
            <ContractDetailTabPanel
              contractId={tab.contractId}
              summary={contractsById.get(tab.contractId) ?? null}
              initialEditMode={tab.enterEditMode}
              onConsumeInitialEditMode={() =>
                setOpenTabs((prev) =>
                  prev.map((t) =>
                    t.tabId === tab.tabId && t.kind === 'detail' && t.enterEditMode ? { ...t, enterEditMode: false } : t,
                  ),
                )
              }
              onOpenDeal={onOpenDeal}
              onOpenDispatchBatch={onOpenDispatchBatch}
              onLaunchOrderEntry={onLaunchOrderEntry}
              onOpenContractTab={(targetId) => openContractTab(targetId)}
              onCancelBatch={handleCancelBatch}
              onContractMetadataLoaded={handleContractMetadataLoaded}
              onDirtyChange={(dirty) =>
                setOpenTabs((prev) =>
                  prev.map((t) => (t.tabId === tab.tabId && t.dirty !== dirty ? { ...t, dirty } : t)),
                )
              }
              onDataChanged={() => {
                void loadContracts()
                onDataChanged()
              }}
            />
          </div>
        )
      })}

      {confirmDialog}
    </>
  )
}
