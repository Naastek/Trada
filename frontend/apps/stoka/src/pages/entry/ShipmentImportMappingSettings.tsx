import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, Save } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import type { Product, WarehouseRow } from '../../types'
import { putJson, requestErrorMessage, requestJson } from '../../api/client'
import {
  Button,
  ChoiceSelectControl,
  DataTable,
  FormSummary,
  Message,
  Modal,
  Stack,
  TextAction,
  type DataTableColumn,
} from '../../components/Primitives'
import { compactDateTime, formatWarehouseName } from '../../utils/format'

type MappingKind = 'product' | 'port'
type StoredMappingResolution = 'mapped' | 'ignored' | 'stale'

type StoredMapping = {
  kind: MappingKind
  sourceValue: string
  normalizedValue?: string
  resolution: StoredMappingResolution
  targetId?: string | null
  targetLabel?: string | null
  updatedAt?: string | null
}

type MappingDraft = {
  resolution: 'mapped' | 'ignored' | 'unresolved'
  targetId: string
}

type MappingResponse = {
  mappingRevision?: string | number
  mappings?: StoredMapping[]
}

function mappingKey(mapping: Pick<StoredMapping, 'kind' | 'sourceValue'>) {
  return `${mapping.kind}:${mapping.sourceValue}`
}

function initialDraft(mapping: StoredMapping): MappingDraft {
  if (mapping.resolution === 'stale') return { resolution: 'unresolved', targetId: '' }
  return {
    resolution: mapping.resolution,
    targetId: mapping.resolution === 'mapped' ? mapping.targetId ?? '' : '',
  }
}

function mappingStatus(mapping: StoredMapping, dirty: boolean) {
  if (dirty) return { label: '待保存', tone: 'unresolved' }
  if (mapping.resolution === 'stale') return { label: '需更新', tone: 'unresolved' }
  if (mapping.resolution === 'ignored') return { label: '不导入', tone: 'ignored' }
  return { label: '正常', tone: 'mapped' }
}

export function ShipmentImportMappingSettings({
  onClose,
  open,
  products,
  warehouses,
}: {
  onClose: () => void
  open: boolean
  products: Product[]
  warehouses: WarehouseRow[]
}) {
  const [mappings, setMappings] = useState<StoredMapping[]>([])
  const [mappingRevision, setMappingRevision] = useState<string | number>(0)
  const [drafts, setDrafts] = useState<Record<string, MappingDraft>>({})
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const productOptions = useMemo(
    () => products
      .filter((product) => product.status === 'active' && product.storage_state !== 'pending')
      .map((product) => ({ value: product.id, label: `${product.product_name} · ${product.product_code}` })),
    [products],
  )
  const warehouseOptions = useMemo(
    () => warehouses
      .filter((warehouse) => warehouse.status === 'active')
      .map((warehouse) => ({ value: warehouse.id, label: formatWarehouseName(warehouse) })),
    [warehouses],
  )

  const loadMappings = useCallback(async () => {
    setLoading(true)
    setError('')
    setMessage('')
    try {
      const response = await requestJson<MappingResponse>('/api/shipments/import/mappings?sourceKey=xsy')
      setMappings(response.mappings ?? [])
      setMappingRevision(response.mappingRevision ?? 0)
      setDrafts({})
    } catch (nextError) {
      setError(requestErrorMessage(nextError, '读取 XSY 映射失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setQuery('')
    void loadMappings()
  }, [loadMappings, open])

  function effectiveDraft(mapping: StoredMapping) {
    return drafts[mappingKey(mapping)] ?? initialDraft(mapping)
  }

  function updateDraft(mapping: StoredMapping, patch: Partial<MappingDraft>) {
    const key = mappingKey(mapping)
    setDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] ?? initialDraft(mapping)), ...patch },
    }))
    setMessage('')
  }

  async function saveMapping(mapping: StoredMapping) {
    const key = mappingKey(mapping)
    const draft = effectiveDraft(mapping)
    if (draft.resolution === 'unresolved') {
      setMessage(`请先设置「${mapping.sourceValue}」是映射到 Stoka，还是不导入。`)
      return
    }
    if (draft.resolution === 'mapped' && !draft.targetId) {
      setMessage(`请为「${mapping.sourceValue}」选择有效的 Stoka 目标。`)
      return
    }
    setSavingKey(key)
    setError('')
    setMessage('')
    try {
      const response = await putJson<MappingResponse>('/api/shipments/import/mappings', {
        sourceKey: 'xsy',
        mappings: [{
          kind: mapping.kind,
          sourceValue: mapping.sourceValue,
          resolution: draft.resolution,
          ...(draft.resolution === 'mapped' ? { targetId: draft.targetId } : {}),
        }],
      })
      setMappings(response.mappings ?? [])
      setMappingRevision(response.mappingRevision ?? mappingRevision)
      setDrafts((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
      setMessage('映射已更新并重新检查。')
    } catch (nextError) {
      setError(requestErrorMessage(nextError, '保存 XSY 映射失败'))
    } finally {
      setSavingKey(null)
    }
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleMappings = mappings.filter((mapping) => (
    !normalizedQuery
    || mapping.sourceValue.toLocaleLowerCase().includes(normalizedQuery)
    || String(mapping.targetLabel ?? '').toLocaleLowerCase().includes(normalizedQuery)
  ))
  const mappingRows = visibleMappings.map((mapping) => ({ id: mappingKey(mapping), mapping }))
  const normalCount = mappings.filter((mapping) => mapping.resolution === 'mapped').length
  const ignoredCount = mappings.filter((mapping) => mapping.resolution === 'ignored').length
  const staleCount = mappings.filter((mapping) => mapping.resolution === 'stale').length
  const dirtyCount = Object.keys(drafts).length

  const columns = [
    {
      key: 'kind',
      title: '字段',
      width: 'identity' as const,
      render: (row) => (row.mapping as StoredMapping).kind === 'product' ? 'PRODUCT' : 'Port of Discharge',
    },
    {
      key: 'source',
      title: '源值',
      width: 'identity' as const,
      render: (row) => (row.mapping as StoredMapping).sourceValue,
    },
    {
      key: 'status',
      title: '检查结果',
      width: 'status' as const,
      render: (row) => {
        const mapping = row.mapping as StoredMapping
        const status = mappingStatus(mapping, Boolean(drafts[mappingKey(mapping)]))
        return (
          <span className={`shipment-import-workspace__mapping-status shipment-import-workspace__mapping-status--${status.tone}`}>
            {status.label}
          </span>
        )
      },
    },
    {
      key: 'target',
      title: '匹配设置',
      width: 'wide-content' as const,
      render: (row) => {
        const mapping = row.mapping as StoredMapping
        const draft = effectiveDraft(mapping)
        const options = mapping.kind === 'product' ? productOptions : warehouseOptions
        return (
          <div className="shipment-import-workspace__mapping-controls">
            <ChoiceSelectControl
              allLabel="请选择处理方式"
              ariaLabel={`${mapping.sourceValue} 映射状态`}
              label={`${mapping.sourceValue} 映射状态`}
              options={[
                { value: 'mapped', label: '映射到 Stoka' },
                { value: 'ignored', label: '不导入' },
              ]}
              selectedValues={draft.resolution === 'unresolved' ? [] : [draft.resolution]}
              triggerClassName="choice-select-trigger shipment-import-workspace__choice-trigger"
              onSelectedValuesChange={(values) => {
                const resolution = values[0] === 'mapped' || values[0] === 'ignored' ? values[0] : 'unresolved'
                updateDraft(mapping, { resolution, targetId: resolution === 'ignored' ? '' : draft.targetId })
              }}
            />
            {draft.resolution === 'mapped' ? (
              <ChoiceSelectControl
                allLabel={`请选择${mapping.kind === 'product' ? '产品' : '目标仓库'}`}
                ariaLabel={`${mapping.sourceValue} Stoka 目标`}
                label={`${mapping.sourceValue} Stoka 目标`}
                options={options}
                selectedValues={draft.targetId ? [draft.targetId] : []}
                triggerClassName="choice-select-trigger shipment-import-workspace__choice-trigger"
                wrapOptionLabels
                onSelectedValuesChange={(values) => updateDraft(mapping, { targetId: values[0] ?? '' })}
              />
            ) : (
              <span className="shipment-import-workspace__mapping-target">
                {draft.resolution === 'ignored' ? '此源值不会写入 Stoka' : '旧目标已停用或不存在，请重新设置'}
              </span>
            )}
          </div>
        )
      },
    },
    {
      key: 'updatedAt',
      title: '上次更新',
      width: 'date' as const,
      render: (row) => compactDateTime(String((row.mapping as StoredMapping).updatedAt ?? '')),
    },
    {
      key: 'action',
      title: '操作',
      width: 'actions' as const,
      render: (row) => {
        const mapping = row.mapping as StoredMapping
        const key = mappingKey(mapping)
        return (
          <TextAction
            aria-label={`保存 ${mapping.sourceValue} 映射`}
            disabled={!drafts[key] || savingKey !== null}
            icon={<Save size={13} />}
            onClick={() => void saveMapping(mapping)}
          >
            保存
          </TextAction>
        )
      },
    },
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>

  return (
    <Modal className="shipment-mapping-settings-modal" title="XSY 产品与港口映射" open={open} onClose={onClose}>
      <Stack compact>
        <div className="shipment-mapping-settings__heading">
          <p className="muted">
            每次打开或重新检查时，系统都会按当前启用的产品和仓库核验全部已保存映射。“需更新”表示原目标已停用或不存在。
          </p>
          <Button
            aria-label="重新检查映射"
            disabled={loading || savingKey !== null || dirtyCount > 0}
            icon={<RefreshCw size={15} />}
            onClick={() => void loadMappings()}
          >
            重新检查
          </Button>
        </div>
        <Message value={message} />
        {dirtyCount > 0 ? (
          <FormSummary tone="errors">
            有 {dirtyCount} 项映射尚未保存。请先逐项保存，或关闭弹窗放弃修改后再重新检查。
          </FormSummary>
        ) : null}
        {error ? (
          <ErrorState
            message={error}
            action={dirtyCount === 0 ? <Button onClick={() => void loadMappings()}>重试</Button> : undefined}
          />
        ) : null}
        {loading ? <LoadingState message="正在检查 XSY 映射" /> : null}
        {!loading && !error ? (
          <>
            <FormSummary tone={staleCount > 0 ? 'errors' : 'stats'}>
              <span>映射版本 <strong>{mappingRevision}</strong></span>
              <span>总数 <strong>{mappings.length}</strong></span>
              <span>正常 <strong>{normalCount}</strong></span>
              <span>不导入 <strong>{ignoredCount}</strong></span>
              <span>需更新 <strong>{staleCount}</strong></span>
            </FormSummary>
            {mappings.length > 0 ? (
              <>
                <label className="shipment-mapping-settings__search">
                  <span className="sr-only">筛选 XSY 映射</span>
                  <input
                    aria-label="筛选 XSY 映射"
                    placeholder="筛选 PRODUCT、港口或 Stoka 目标"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <DataTable
                  ariaLabel="已保存的 XSY 产品与港口映射"
                  columns={columns}
                  empty="没有符合筛选条件的映射"
                  rows={mappingRows}
                />
              </>
            ) : (
              <EmptyState
                title="还没有已保存的 XSY 映射"
                message="上传 XSY 船期表并完成首次预检后，可在这里长期检查和更新映射。"
              />
            )}
          </>
        ) : null}
      </Stack>
    </Modal>
  )
}
