import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, RefreshCw, Save, Upload } from 'lucide-react'
import type { Product, WarehouseRow } from '../../types'
import { putJson, requestJson } from '../../api/client'
import {
  Button,
  ChoiceSelectControl,
  DataTable,
  FileInput,
  FormActions,
  FormSummary,
  type DataTableColumn,
} from '../../components/Primitives'
import { formatWarehouseName } from '../../utils/format'

type ImportSummary = {
  totalRows: number
  importRows: number
  createRows: number
  updateRows: number
  skippedRows: number
  errorRows: number
}

type ImportIssue = {
  rowNumber?: number
  sourceRow?: number
  message: string
  code?: string
}

type MappingKind = 'product' | 'port'
type MappingResolution = 'mapped' | 'ignored' | 'unresolved' | 'stale'

type MappingCandidate = {
  kind: MappingKind
  sourceValue: string
  normalizedValue?: string
  count: number
  resolution: MappingResolution
  targetId?: string | null
  targetLabel?: string | null
}

type StoredMapping = {
  kind: MappingKind
  sourceValue: string
  normalizedValue?: string
  resolution: 'mapped' | 'ignored' | 'stale'
  targetId?: string | null
  targetLabel?: string | null
  updatedAt?: string
}

type XsyPreview = {
  kind: 'xsy'
  sheetName: string
  mappingRevision: string | number
  businessDate?: string
  formula?: { recalculatedRows: number; validRows: number; missingRows: number }
  scope?: { todayOrFutureRows: number; historicalRows: number; invalidEtaRows: number; blockingRows?: number }
  productMappings?: MappingCandidate[]
  portMappings?: MappingCandidate[]
}

export type ShipmentImportPreview = {
  summary: ImportSummary
  blockingRows?: number
  warningCount?: number
  errors: ImportIssue[]
  warnings?: ImportIssue[]
  source?: XsyPreview | { kind?: string }
  rows?: Array<Record<string, unknown>>
}

type MappingDraft = {
  resolution: 'mapped' | 'ignored' | 'unresolved'
  targetId: string
}

type SavableMapping = {
  kind: MappingKind
  sourceValue: string
  resolution: 'mapped' | 'ignored'
  targetId?: string
}

function mappingKey(kind: MappingKind, sourceValue: string) {
  return `${kind}:${sourceValue}`
}

function numericValue(value: unknown) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function sourceRowValue(row: Record<string, unknown>, aliases: string[]) {
  for (const alias of aliases) {
    const value = row[alias]
    if (value !== undefined && value !== null && value !== '') return String(value)
  }
  return '-'
}

function tableText(value: string) {
  return <span className="shipment-import-workspace__table-text">{value}</span>
}

function dispositionLabel(value: string) {
  return {
    create: '新增',
    update: '更新',
    import: '导入',
    out_of_scope: '范围外',
    ignored: '不导入',
    historical: '历史跳过',
    invalid: '无效跳过',
    invalid_eta: 'ETA 无效',
    blocked: '阻断',
    skipped: '跳过',
  }[value] ?? '待核对'
}

function dispositionReasonLabel(row: Record<string, unknown>, businessDate?: string) {
  const reason = sourceRowValue(row, ['reason', 'dispositionReason'])
  const eta = sourceRowValue(row, ['eta', 'etaPod', 'ETA POD'])
  const labels: Record<string, string> = {
    product_and_port_mapping_ignored: '产品和港口均已设置为不导入',
    product_mapping_ignored: '产品已设置为不导入',
    port_mapping_ignored: '港口已设置为不导入',
    invalid_eta: 'ETA POD 为空或日期无效，不在同步范围内',
    row_validation_failed: '本行校验未通过，请核对错误信息',
    matched_existing_import: '已匹配到此前导入的船期，将更新原记录',
    new_import_row: '未匹配到已有导入记录，将新增船期',
  }
  if (reason === 'historical_eta') {
    return businessDate
      ? `ETA POD ${eta} 早于业务日 ${businessDate}；当前选择“仅同步今天及未来”，本行不导入`
      : `ETA POD ${eta} 早于业务日；当前选择“仅同步今天及未来”，本行不导入`
  }
  if (reason === '-') return '-'
  return labels[reason] ?? (reason.includes('_') ? '请核对本行的日期、映射和校验信息' : reason)
}

function PreviewIssueList({
  issues,
  title,
  tone,
  total = issues.length,
}: {
  issues: ImportIssue[]
  title: string
  tone: 'error' | 'warning'
  total?: number
}) {
  if (issues.length === 0) return null
  const visibleIssues = issues.slice(0, 6)
  const remaining = Math.max(total - visibleIssues.length, 0)
  return (
    <section className={`shipment-import-workspace__issue-list shipment-import-workspace__issue-list--${tone}`} aria-label={title}>
      <div className="shipment-import-workspace__issue-heading">
        <AlertTriangle aria-hidden="true" size={16} />
        <strong>{title}</strong>
        <span>显示 {visibleIssues.length} / {total} 条</span>
      </div>
      <ul>
        {visibleIssues.map((issue, index) => (
          <li key={`${issue.rowNumber ?? issue.sourceRow ?? index}-${issue.message}`}>
            <strong>第 {issue.sourceRow ?? issue.rowNumber ?? '-'} 行</strong>
            <span>{issue.message}</span>
          </li>
        ))}
      </ul>
      {remaining > 0 ? <p>另有 {remaining} 条{tone === 'warning' ? '提醒' : '问题'}，请在“跳过与异常队列”中继续核对。</p> : null}
    </section>
  )
}

function isExceptionDisposition(value: string) {
  return Boolean(value && value !== '-' && !['create', 'update', 'import'].includes(value))
}

function isXsyPreview(preview: ShipmentImportPreview | null): preview is ShipmentImportPreview & { source: XsyPreview } {
  return preview?.source?.kind === 'xsy'
}

export function ShipmentImportWorkspace({
  products,
  warehouses,
  onClose,
  onDownloadTemplate,
  onConfirm,
}: {
  products: Product[]
  warehouses: WarehouseRow[]
  onClose: () => void
  onDownloadTemplate: () => void
  onConfirm: (input: { file: File; preview: ShipmentImportPreview; scope: 'today_and_future' | 'all'; mappingRevision?: string | number }) => Promise<{ ok: boolean; message?: string }>
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ShipmentImportPreview | null>(null)
  const [mappings, setMappings] = useState<StoredMapping[]>([])
  const [mappingRevision, setMappingRevision] = useState<string | number>(0)
  const [drafts, setDrafts] = useState<Record<string, MappingDraft>>({})
  const [scope, setScope] = useState<'today_and_future' | 'all'>('today_and_future')
  const [mappingQuery, setMappingQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [mappingBusy, setMappingBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [previewFailed, setPreviewFailed] = useState(false)
  const previewRequestIdRef = useRef(0)
  const fileRef = useRef<File | null>(null)
  const scopeRef = useRef(scope)
  const mappingRevisionRef = useRef(mappingRevision)
  scopeRef.current = scope
  mappingRevisionRef.current = mappingRevision

  const productOptions = useMemo(
    () => products.filter((product) => product.status === 'active' && product.storage_state !== 'pending').map((product) => ({ value: product.id, label: `${product.product_name} · ${product.product_code}` })),
    [products],
  )
  const warehouseOptions = useMemo(
    () => warehouses.filter((warehouse) => warehouse.status === 'active').map((warehouse) => ({ value: warehouse.id, label: formatWarehouseName(warehouse) })),
    [warehouses],
  )

  useEffect(() => {
    let active = true
    void requestJson<{ mappingRevision?: string | number; mappings?: StoredMapping[] }>('/api/shipments/import/mappings?sourceKey=xsy')
      .then((response) => {
        if (!active) return
        setMappingRevision(response.mappingRevision ?? 0)
        setMappings(response.mappings ?? [])
      })
      .catch((error) => {
        if (active) setMessage(error instanceof Error ? error.message : '读取 XSY 映射失败')
      })
    return () => { active = false }
  }, [])

  const candidateMappings = useMemo(() => {
    if (!isXsyPreview(preview)) return []
    return [...(preview.source.productMappings ?? []), ...(preview.source.portMappings ?? [])]
  }, [preview])
  const storedMappingByKey = useMemo(
    () => new Map(mappings.map((mapping) => [mappingKey(mapping.kind, mapping.sourceValue), mapping])),
    [mappings],
  )
  const previewIsStale = isXsyPreview(preview) && String(preview.source.mappingRevision) !== String(mappingRevision)

  function effectiveDraft(candidate: MappingCandidate): MappingDraft {
    const key = mappingKey(candidate.kind, candidate.sourceValue)
    const existing = drafts[key]
    if (existing) return existing
    const stored = storedMappingByKey.get(key)
    const resolution = stored?.resolution === 'stale'
      ? 'unresolved'
      : stored?.resolution ?? (candidate.resolution === 'ignored' ? 'ignored' : candidate.resolution === 'mapped' ? 'mapped' : 'unresolved')
    return { resolution, targetId: stored?.targetId ?? candidate.targetId ?? '' }
  }

  function selectFile(next: File | null) {
    fileRef.current = next
    previewRequestIdRef.current += 1
    setFile(next)
    setPreview(null)
    setDrafts({})
    setPreviewFailed(false)
    if (next) {
      void runPreview(next)
    } else {
      setMessage('')
    }
  }

  async function runPreview(nextFile = fileRef.current, event?: React.FormEvent) {
    event?.preventDefault()
    const previewFile = nextFile
    if (!previewFile) {
      setMessage('请先选择 Excel 文件。')
      return
    }
    const requestId = previewRequestIdRef.current + 1
    previewRequestIdRef.current = requestId
    setBusy(true)
    setPreview(null)
    setPreviewFailed(false)
    setMessage('正在核对文件…')
    try {
      const body = new FormData()
      body.append('file', previewFile)
      body.append('scope', scopeRef.current)
      body.append('mappingRevision', String(mappingRevisionRef.current))
      const nextPreview = await requestJson<ShipmentImportPreview>('/api/shipments/import/preview', { method: 'POST', body })
      if (fileRef.current !== previewFile || previewRequestIdRef.current !== requestId) return
      setPreview(nextPreview)
      if (isXsyPreview(nextPreview)) {
        setMappingRevision(nextPreview.source.mappingRevision)
        setMessage('已识别为星双耀日常船期表。请处理待匹配项后即可同步。')
      } else {
        setMessage('已按 Stoka 船期模板完成核对。')
      }
    } catch (error) {
      if (fileRef.current !== previewFile || previewRequestIdRef.current !== requestId) return
      setPreviewFailed(true)
      setMessage(error instanceof Error ? error.message : '船期安排数据预检失败')
    } finally {
      if (fileRef.current === previewFile && previewRequestIdRef.current === requestId) {
        setBusy(false)
      }
    }
  }

  function updateDraft(candidate: MappingCandidate, patch: Partial<MappingDraft>) {
    const key = mappingKey(candidate.kind, candidate.sourceValue)
    const current = effectiveDraft(candidate)
    setDrafts((currentDrafts) => ({ ...currentDrafts, [key]: { ...current, ...patch } }))
  }

  async function saveMappings() {
    if (!isXsyPreview(preview) || candidateMappings.length === 0) return
    const savableMappings = candidateMappings.reduce<SavableMapping[]>((result, candidate) => {
      const draft = effectiveDraft(candidate)
      if (draft.resolution === 'ignored') {
        result.push({ kind: candidate.kind, sourceValue: candidate.sourceValue, resolution: 'ignored' })
      }
      if (draft.resolution === 'mapped' && draft.targetId) {
        result.push({ kind: candidate.kind, sourceValue: candidate.sourceValue, resolution: 'mapped', targetId: draft.targetId })
      }
      return result
    }, [])
    if (savableMappings.length === 0) {
      setMessage('请至少为一个待匹配项选择 Stoka 目标或明确标记为不导入；待匹配项不能保存为空目标。')
      return
    }
    setMappingBusy(true)
    setMessage('正在保存 XSY 映射…')
    try {
      const response = await putJson<{ mappingRevision?: string | number; mappings?: StoredMapping[] }>('/api/shipments/import/mappings', {
        sourceKey: 'xsy',
        mappings: savableMappings,
      })
      setMappings(response.mappings ?? [])
      const nextRevision = response.mappingRevision ?? mappingRevision
      setMappingRevision(nextRevision)
      mappingRevisionRef.current = nextRevision
      setDrafts({})
      setMessage('映射已保存，正在按最新映射重新核对。')
      if (fileRef.current) void runPreview(fileRef.current)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存 XSY 映射失败')
    } finally {
      setMappingBusy(false)
    }
  }

  const unresolvedCandidates = candidateMappings.filter((candidate) => {
    const draft = effectiveDraft(candidate)
    return candidate.resolution === 'stale' || draft.resolution === 'unresolved' || (draft.resolution === 'mapped' && !draft.targetId)
  })
  const formulaMissingRows = isXsyPreview(preview) ? numericValue(preview.source.formula?.missingRows) : 0
  const sourceRows = preview?.rows ?? []
  const blockingErrors = isXsyPreview(preview)
    ? numericValue(preview.blockingRows ?? preview.source.scope?.blockingRows ?? preview.summary.errorRows)
    : numericValue(preview?.summary.errorRows)
  const hasDirtyMappings = Object.keys(drafts).length > 0
  const canConfirm = Boolean(
    file && preview && preview.summary.importRows > 0 && blockingErrors === 0 && (!isXsyPreview(preview) || (!previewIsStale && !hasDirtyMappings)),
  )

  async function confirm() {
    if (!file || !preview || !canConfirm) {
      setMessage('请先完成核对，保存映射更改，并处理本次同步范围内的过期映射和阻断行。')
      return
    }
    setBusy(true)
    try {
      const result = await onConfirm({ file, preview, scope, mappingRevision: isXsyPreview(preview) ? mappingRevision : undefined })
      if (!result.ok && result.message) setMessage(result.message)
    } finally {
      setBusy(false)
    }
  }

  const visibleCandidates = candidateMappings.filter((candidate) => candidate.sourceValue.toLocaleLowerCase().includes(mappingQuery.trim().toLocaleLowerCase()))
  const mappingRows = visibleCandidates.map((candidate) => ({
    id: mappingKey(candidate.kind, candidate.sourceValue),
    candidate,
  }))
  const mappingColumns = [
    {
      key: 'kind',
      title: '字段',
      width: 'identity' as const,
      render: (row) => (row.candidate as MappingCandidate).kind === 'product' ? 'PRODUCT' : 'Port of Discharge',
    },
    {
      key: 'source',
      title: '源值',
      width: 'identity' as const,
      render: (row) => (row.candidate as MappingCandidate).sourceValue,
    },
    {
      key: 'count',
      title: '出现行数',
      width: 'quantity' as const,
      render: (row) => (row.candidate as MappingCandidate).count,
    },
    {
      key: 'status',
      title: '状态',
      width: 'status' as const,
      render: (row) => {
        const candidate = row.candidate as MappingCandidate
        const draft = effectiveDraft(candidate)
        const stale = candidate.resolution === 'stale'
          || storedMappingByKey.get(mappingKey(candidate.kind, candidate.sourceValue))?.resolution === 'stale'
        const status = stale ? '已过期' : draft.resolution === 'ignored' ? '不导入' : draft.resolution === 'mapped' && draft.targetId ? '已匹配' : '待匹配'
        const tone = draft.resolution === 'mapped' && draft.targetId && !stale ? 'mapped' : draft.resolution === 'ignored' ? 'ignored' : 'unresolved'
        return <span className={`shipment-import-workspace__mapping-status shipment-import-workspace__mapping-status--${tone}`}>{status}</span>
      },
    },
    {
      key: 'target',
      title: 'Stoka 目标',
      width: 'wide-content' as const,
      render: (row) => {
        const candidate = row.candidate as MappingCandidate
        const draft = effectiveDraft(candidate)
        const options = candidate.kind === 'product' ? productOptions : warehouseOptions
        return (
          <div className="shipment-import-workspace__mapping-controls">
            <ChoiceSelectControl
              allLabel="待匹配"
              ariaLabel={`${candidate.sourceValue} 映射状态`}
              label={`${candidate.sourceValue} 映射状态`}
              options={[
                { value: 'mapped', label: '映射到 Stoka' },
                { value: 'ignored', label: '不导入' },
              ]}
              selectedValues={draft.resolution === 'unresolved' ? [] : [draft.resolution]}
              triggerClassName="choice-select-trigger shipment-import-workspace__choice-trigger"
              onSelectedValuesChange={(values) => {
                const resolution = values[0] === 'mapped' || values[0] === 'ignored' ? values[0] : 'unresolved'
                updateDraft(candidate, { resolution, targetId: resolution === 'ignored' ? '' : draft.targetId })
              }}
            />
            {draft.resolution === 'mapped' ? (
              <ChoiceSelectControl
                allLabel={`请选择${candidate.kind === 'product' ? '产品' : '目标仓库'}`}
                ariaLabel={`${candidate.sourceValue} Stoka 目标`}
                label={`${candidate.sourceValue} Stoka 目标`}
                options={options}
                selectedValues={draft.targetId ? [draft.targetId] : []}
                triggerClassName="choice-select-trigger shipment-import-workspace__choice-trigger"
                wrapOptionLabels
                onSelectedValuesChange={(values) => updateDraft(candidate, { targetId: values[0] ?? '' })}
              />
            ) : <span className="shipment-import-workspace__mapping-target">{draft.resolution === 'ignored' ? '此源值不会写入 Stoka' : '请选择目标或不导入'}</span>}
          </div>
        )
      },
    },
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>
  const primarySourceRows = sourceRows.filter((row) => !isExceptionDisposition(sourceRowValue(row, ['disposition'])))
  const exceptionSourceRows = sourceRows.filter((row) => isExceptionDisposition(sourceRowValue(row, ['disposition'])))
  const previewRows = (primarySourceRows.length > 0 ? primarySourceRows : sourceRows).slice(0, 12).map((row, index) => ({
    ...row,
    id: `${sourceRowValue(row, ['sourceRow', 'rowNumber', 'row'])}-${index}`,
  }))
  const previewColumns = [
    { key: 'sourceRow', title: '源行', width: 'quantity' as const, render: (row) => sourceRowValue(row, ['sourceRow', 'rowNumber', 'row']) },
    { key: 'bookingNo', title: 'BC NO', width: 'identity' as const, render: (row) => sourceRowValue(row, ['bookingNo', 'bcNo', 'BC NO']) },
    { key: 'product', title: 'PRODUCT', width: 'wide-content' as const, render: (row) => tableText(sourceRowValue(row, ['productName', 'productValue', 'product', 'PRODUCT'])) },
    { key: 'port', title: 'Port of Discharge', width: 'identity' as const, render: (row) => sourceRowValue(row, ['warehouseName', 'portOfDischarge', 'Port of Discharge']) },
    { key: 'etd', title: 'ETD POL', width: 'date' as const, render: (row) => sourceRowValue(row, ['etd', 'etdPol', 'ETD POL']) },
    { key: 'eta', title: 'ETA POD', width: 'date' as const, render: (row) => sourceRowValue(row, ['eta', 'etaPod', 'ETA POD']) },
    { key: 'quantity', title: 'Quantity (MT)', width: 'quantity' as const, render: (row) => sourceRowValue(row, ['quantityTon', 'quantityMt', 'Quantity (MT)']) },
    { key: 'vessel', title: 'Vessel Name', width: 'wide-content' as const, render: (row) => tableText(sourceRowValue(row, ['vesselName', 'Vessel Name'])) },
    { key: 'disposition', title: '处理', width: 'status' as const, render: (row) => dispositionLabel(sourceRowValue(row, ['disposition', 'mode'])) },
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>
  const exceptionRows = exceptionSourceRows.slice(0, 50).map((row, index) => ({
    ...row,
    id: `exception-${sourceRowValue(row, ['sourceRow', 'rowNumber', 'row'])}-${index}`,
  }))
  const exceptionColumns = [
    { key: 'sourceRow', title: '源行', width: 'quantity' as const, render: (row) => sourceRowValue(row, ['sourceRow', 'rowNumber', 'row']) },
    { key: 'bookingNo', title: 'BC NO', width: 'identity' as const, render: (row) => sourceRowValue(row, ['bookingNo', 'bcNo', 'BC NO']) },
    { key: 'product', title: 'PRODUCT', width: 'wide-content' as const, render: (row) => tableText(sourceRowValue(row, ['productName', 'productValue', 'product', 'PRODUCT'])) },
    { key: 'eta', title: 'ETA POD', width: 'date' as const, render: (row) => sourceRowValue(row, ['eta', 'etaPod', 'ETA POD']) },
    { key: 'disposition', title: '处理', width: 'status' as const, render: (row) => dispositionLabel(sourceRowValue(row, ['disposition', 'mode'])) },
    { key: 'reason', title: '原因', width: 'wide-content' as const, render: (row) => tableText(dispositionReasonLabel(row, isXsyPreview(preview) ? preview.source.businessDate : undefined)) },
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>

  return (
    <form className="shipment-import-workspace" onSubmit={(event) => { event.preventDefault(); if (previewFailed) void runPreview() }}>
      <div className="shipment-import-workspace__body">
      {message ? <div className="shipment-import-workspace__feedback" role="status">{message}</div> : null}
      <div className="shipment-import-workspace__toolbar">
        <div>
          <h3>船期导入工作台</h3>
          <p>上传日常维护的 XLSX；系统会识别 <strong>XSY 2026</strong> 明细页，读取 <strong>ETD POL</strong>（不是 ETA POL）。</p>
        </div>
        <Button icon={<Download size={15} />} type="button" onClick={onDownloadTemplate}>下载模板</Button>
      </div>

      <FileInput
        accept=".xlsx"
        file={file}
        label="已填写船期安排数据文件"
        placeholder="选择星双耀日常维护表，或按 Stoka 旧模板填写的 XLSX 文件"
        instruction="选择、拖拽或粘贴 XLSX 文件"
        onFileSelect={selectFile}
      />

      <fieldset className="shipment-import-workspace__scope" disabled={busy}>
        <legend>同步范围</legend>
        <label><input checked={scope === 'today_and_future'} name="shipment-import-scope" type="radio" value="today_and_future" onChange={() => { scopeRef.current = 'today_and_future'; setScope('today_and_future'); setPreview(null); if (fileRef.current) void runPreview(fileRef.current) }} /> 仅同步今天及未来</label>
        <label><input checked={scope === 'all'} name="shipment-import-scope" type="radio" value="all" onChange={() => { scopeRef.current = 'all'; setScope('all'); setPreview(null); if (fileRef.current) void runPreview(fileRef.current) }} /> 同步全部有效记录</label>
      </fieldset>

      {preview ? (
        <FormSummary tone="stats">
          <span>总行数：<strong>{preview.summary.totalRows}</strong></span>
          <span>导入：<strong>{preview.summary.importRows}</strong></span>
          <span>新增：<strong>{preview.summary.createRows}</strong></span>
          <span>更新：<strong>{preview.summary.updateRows}</strong></span>
          <span>跳过：<strong>{preview.summary.skippedRows}</strong></span>
          <span>错误：<strong>{preview.summary.errorRows}</strong></span>
        </FormSummary>
      ) : null}

      {isXsyPreview(preview) ? (
        <>
          <section className="shipment-import-workspace__source-summary" aria-label="XSY 来源与公式完整性">
            <div><FileSpreadsheet aria-hidden="true" size={17} /><span>来源工作表</span><strong>{preview.source.sheetName}</strong></div>
            <div><span>映射版本</span><strong>{preview.source.mappingRevision}</strong></div>
            <div><span>数量公式</span><strong>{numericValue(preview.source.formula?.validRows)} 有效</strong><small>服务端重算 {numericValue(preview.source.formula?.recalculatedRows)} 行</small></div>
            <div className={formulaMissingRows > 0 ? 'shipment-import-workspace__source-summary--error' : ''}><span>缺失数量</span><strong>{formulaMissingRows} 行</strong></div>
          </section>
          {preview.source.scope ? (
            <FormSummary>
              本次范围：今天及未来 {preview.source.scope.todayOrFutureRows} 行；历史 {preview.source.scope.historicalRows} 行；ETA 无效 {preview.source.scope.invalidEtaRows} 行。{preview.source.businessDate ? ` 业务日：${preview.source.businessDate}。` : ''}
            </FormSummary>
          ) : null}
          {formulaMissingRows > 0 ? (
            <FormSummary tone="errors"><AlertTriangle aria-hidden="true" size={16} /> 源表仍有 {formulaMissingRows} 行 Quantity (MT) 无法从 Directory (2) 回算；只有本次同步范围内受影响的行会阻断同步。</FormSummary>
          ) : (
            <FormSummary><CheckCircle2 aria-hidden="true" size={16} /> Quantity (MT) 的公式缓存异常已由服务端重新计算；仅实际缺失数量会阻断同步。</FormSummary>
          )}
          <section className="shipment-import-workspace__mapping" aria-label="XSY 映射">
            <div className="shipment-import-workspace__section-heading">
              <div><h4>产品与港口映射</h4><p>外部 PRODUCT 可对应同一 Stoka 产品；港口必须对应具体目标仓库。“不导入”是明确状态，不等于留空。</p></div>
              <div className="shipment-import-workspace__mapping-actions">
                <label><span className="sr-only">筛选源值</span><input aria-label="筛选映射源值" placeholder="筛选 PRODUCT / 港口" type="search" value={mappingQuery} onChange={(event) => setMappingQuery(event.target.value)} /></label>
                <Button disabled={mappingBusy || candidateMappings.length === 0} icon={<Save size={15} />} type="button" onClick={() => void saveMappings()}>保存映射</Button>
              </div>
            </div>
            {previewIsStale ? <FormSummary tone="errors"><AlertTriangle aria-hidden="true" size={16} /> 映射已更新，正在按新版本重新核对。</FormSummary> : null}
            {hasDirtyMappings ? <FormSummary tone="errors"><AlertTriangle aria-hidden="true" size={16} /> 映射有未保存更改。请先保存映射，保存后会自动重新核对。</FormSummary> : null}
            <div className="shipment-import-workspace__table-region">
              <DataTable
                ariaLabel="XSY 产品与港口映射"
                columns={mappingColumns}
                empty="没有符合筛选条件的映射源值"
                rows={mappingRows}
              />
            </div>
          </section>
          {sourceRows.length ? (
            <section className="shipment-import-workspace__rows" aria-label="XSY 行预览">
              <h4>本次处理行预览</h4>
              <div className="shipment-import-workspace__table-region">
                <DataTable ariaLabel="XSY 船期行预览" columns={previewColumns} rows={previewRows} />
              </div>
            </section>
          ) : null}
          {exceptionRows.length > 0 ? (
            <section className="shipment-import-workspace__rows" aria-label="XSY 跳过与异常队列">
              <div className="shipment-import-workspace__section-heading">
                <div><h4>跳过与异常队列</h4><p>共 {exceptionSourceRows.length} 行；当前展示前 {exceptionRows.length} 行。历史、无效 ETA、明确不导入和阻断原因都保留在这里供核对。</p></div>
              </div>
              <div className="shipment-import-workspace__table-region">
                <DataTable ariaLabel="XSY 跳过与异常队列" columns={exceptionColumns} rows={exceptionRows} />
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      <PreviewIssueList issues={preview?.errors ?? []} title="阻断问题" tone="error" />
      <PreviewIssueList issues={preview?.warnings ?? []} title="预检提醒" tone="warning" total={numericValue(preview?.warningCount) || preview?.warnings?.length} />
      {isXsyPreview(preview) && blockingErrors > 0 ? <FormSummary tone="errors"><AlertTriangle aria-hidden="true" size={16} /> 同步已锁定：本次范围内有 {blockingErrors} 个阻断行；当前文件有 {unresolvedCandidates.length} 个待匹配源值。</FormSummary> : null}
      {isXsyPreview(preview) && blockingErrors === 0 && unresolvedCandidates.length > 0 ? <FormSummary>当前文件另有 {unresolvedCandidates.length} 个待匹配源值，但不在本次同步范围，不会阻断本次同步。</FormSummary> : null}
      </div>
      <FormActions>
        {previewFailed ? <Button disabled={!file || busy} icon={<RefreshCw size={15} />} type="submit">重新预检</Button> : null}
        <Button disabled={!canConfirm || busy} icon={<Upload size={15} />} type="button" variant="primary" onClick={() => void confirm()}>确认同步</Button>
        <Button type="button" onClick={onClose}>取消</Button>
      </FormActions>
    </form>
  )
}
