import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { Download, FilePlus2, FileText, GripVertical, Link, Upload } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { createBatch, deleteBatch, downloadBatchExport, fetchBatch, fetchBatches, reorderItems, resolveException, uploadBatchItems, type BatchItem, type BatchSummary, type Exception } from '../api/client'
import { applyReclassificationResponse, persistBatchItemReclassification, type WorkbenchBatchPayload } from './workbenchMove'

type BatchPayload = WorkbenchBatchPayload
// Keep these in sync with the authoritative REVIEW_DIR and UNREADABLE_DIR exports in
// backend/apps/fapiaorule/server/ruleEngine.ts. They can be persisted on exception
// items, but are never valid user-selectable expense categories.
const RESERVED_WORKBENCH_CATEGORY_NAMES = new Set(['待人工确认', '无法读取-待处理'])
function errorMessage(value: unknown, fallback: string) { return value instanceof Error ? value.message : fallback }
function itemDragId(id: string) { return `batch-item:${id}` }
function categoryDropId(category: string) { return `batch-category:${category}` }
function ordered(items: BatchItem[]) { return [...items].sort((a, b) => a.sort_order - b.sort_order) }
function visibleItems(items: BatchItem[]) { const ids = new Set(items.map((item) => item.id)); return ordered(items).filter((item) => item.kind !== 'itinerary' || !item.paired_item_id || !ids.has(item.paired_item_id)) }
function pairedItineraries(item: BatchItem, items: BatchItem[]) { return items.filter((candidate) => candidate.kind === 'itinerary' && candidate.paired_item_id === item.id) }
function exportOrder(items: BatchItem[]) { return visibleItems(items).flatMap((item) => [item.id, ...pairedItineraries(item, items).map((itinerary) => itinerary.id)]) }
function withSortOrder(items: BatchItem[], order: string[]) { const rank = new Map(order.map((id, index) => [id, index])); return items.map((item) => rank.has(item.id) ? { ...item, sort_order: rank.get(item.id)! } : item) }
function mergeById<T extends { id: string }>(current: T[], additions: T[]) { const added = new Map(additions.map((entry) => [entry.id, entry])); return [...current.map((entry) => added.get(entry.id) ?? entry), ...additions.filter((entry) => !current.some((currentEntry) => currentEntry.id === entry.id))] }
function isSelectableCategory(category: string) { return !RESERVED_WORKBENCH_CATEGORY_NAMES.has(category) }
const EMPTY_ITEMS: BatchItem[] = []
const noop = () => {}
const noRefresh = async () => {}
function batchLabel(batch: BatchSummary) { return batch.title.trim() || `未命名批次（${batch.id.slice(0, 8)}）` }
function batchTimes(batch: BatchSummary) { return `创建 ${formatBatchTime(batch.created_at)}，更新 ${formatBatchTime(batch.updated_at)}` }
function formatBatchTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value || '-' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false }).format(date) }
function defaultBatchTitle(date = new Date()) { const pad = (value: number) => String(value).padStart(2, '0'); return `报销批次 ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}` }

function ReviewItemCard({ item, items, moving }: { item: BatchItem; items: BatchItem[]; moving: boolean }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: itemDragId(item.id), data: { itemId: item.id }, disabled: moving })
  const itineraries = pairedItineraries(item, items)
  return <article ref={setNodeRef} aria-busy={moving || undefined} className={isDragging ? 'workbench-item workbench-item--dragging' : moving ? 'workbench-item workbench-item--moving' : 'workbench-item'}><div className="workbench-item__handle" {...attributes} {...listeners} aria-label={moving ? `${item.original_filename} 正在保存分类` : `拖动 ${item.original_filename} 以调整分类`}><GripVertical aria-hidden="true" size={15} /><div><strong>{item.original_filename}</strong><span>{item.extracted_text_excerpt || '未提取到文字摘要'}</span></div></div>{itineraries.length > 0 ? <div className="workbench-item__paired"><Link aria-hidden="true" size={13} />已合并行程单：{itineraries.map((itinerary) => itinerary.original_filename).join('、')}</div> : null}</article>
}

function CategoryGroup({ category, items, allItems, movingIds, pending = false }: { category: string; items: BatchItem[]; allItems: BatchItem[]; movingIds: Set<string>; pending?: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: categoryDropId(category), data: { category }, disabled: pending })
  return <section ref={setNodeRef} aria-label={`${category} 分类`} className={isOver ? 'workbench-category workbench-category--over' : pending ? 'workbench-category workbench-category--pending' : 'workbench-category'}><header><strong>{category}</strong><span>{items.length} 项</span></header><div className="workbench-category__items">{items.map((item) => <ReviewItemCard item={item} items={allItems} key={item.id} moving={movingIds.has(item.id)} />)}{items.length === 0 ? <span className="workbench-category__empty">{pending ? '暂无待处理项目' : '拖到此处调整分类'}</span> : null}</div></section>
}

function ExceptionResolver({ exception, item, invoices, categories, onResolve, resolving }: { exception: Exception; item: BatchItem | undefined; invoices: BatchItem[]; categories: string[]; onResolve: (exception: Exception, input: { category?: string; pairWithItemId?: string; applyAsDefault?: boolean; itemTypeKey?: string }) => void; resolving: boolean }) {
  const isItinerary = item?.kind === 'itinerary' && !item.paired_item_id
  const options = isItinerary ? invoices.map((invoice) => ({ value: invoice.id, label: invoice.original_filename })) : [...new Set([...exception.candidates, ...categories].filter(isSelectableCategory))].map((category) => ({ value: category, label: category }))
  const itemTypeCandidates = exception.item_type_candidates
  const [value, setValue] = useState(options[0]?.value ?? '')
  const [applyAsDefault, setApplyAsDefault] = useState(false)
  const [itemTypeKey, setItemTypeKey] = useState(itemTypeCandidates[0]?.key ?? '')
  const defaultInput = applyAsDefault ? { applyAsDefault: true, itemTypeKey: itemTypeCandidates.length === 1 ? itemTypeCandidates[0]?.key : itemTypeKey } : { applyAsDefault: false }
  return <article className="workbench-exception"><div><strong>{item?.original_filename ?? '已删除项目'}</strong><p>{exception.reason}</p>{exception.matched_keywords.length ? <small>命中关键词：{exception.matched_keywords.join('、')}</small> : null}</div><div className="workbench-exception__actions"><label><span>{isItinerary ? '合并到发票' : '确认分类'}</span><select aria-label={`处理异常 ${item?.original_filename ?? exception.id}`} disabled={resolving || options.length === 0} value={value} onChange={(event) => setValue(event.target.value)}><option value="">请选择</option>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>{!isItinerary && itemTypeCandidates.length > 0 ? <label className="workbench-checkbox"><input checked={applyAsDefault} disabled={resolving} type="checkbox" onChange={(event) => setApplyAsDefault(event.target.checked)} />设为以后默认</label> : null}{!isItinerary && applyAsDefault && itemTypeCandidates.length > 1 ? <label className="workbench-item-type-select"><span>开票项目</span><select aria-label="为以后默认选择开票项目" disabled={resolving} value={itemTypeKey} onChange={(event) => setItemTypeKey(event.target.value)}>{itemTypeCandidates.map((candidate) => <option key={candidate.key} value={candidate.key}>{candidate.key}（当前默认：{candidate.default_category}）</option>)}</select></label> : null}<Button disabled={resolving || !value || (applyAsDefault && !itemTypeKey)} onClick={() => onResolve(exception, isItinerary ? { pairWithItemId: value } : { category: value, ...defaultInput })}>{resolving ? '正在处理…' : '解决异常'}</Button></div></article>
}

export function Workbench({ categories, activeBatchId = null, onActiveBatchChange = noop, onRefresh = noRefresh }: { categories: string[]; activeBatchId?: string | null; onActiveBatchChange?: (batchId: string | null) => void; onRefresh?: () => Promise<void> }) {
  const [data, setData] = useState<BatchPayload | null>(null)
  const [batches, setBatches] = useState<BatchSummary[]>([])
  const [batchesLoading, setBatchesLoading] = useState(true)
  const [batchesError, setBatchesError] = useState('')
  const [batchesLoaded, setBatchesLoaded] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [uploading, setUploading] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [uploadResult, setUploadResult] = useState('')
  const [movingIds, setMovingIds] = useState<Set<string>>(new Set())
  const movingIdsRef = useRef(new Set<string>())
  const [resolvingId, setResolvingId] = useState('')
  const [reordering, setReordering] = useState(false)
  const [downloading, setDownloading] = useState<'xlsx' | 'pdf' | null>(null)
  const [batchAuthoritative, setBatchAuthoritative] = useState(false)
  const [authoritativeFetchFailed, setAuthoritativeFetchFailed] = useState(false)
  const [deletingBatchId, setDeletingBatchId] = useState('')
  const refreshSequence = useRef(0)
  const activeBatchIdRef = useRef(activeBatchId)
  const { confirm, confirmDialog } = useConfirmDialog()
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor))
  const items = data ? data.items : EMPTY_ITEMS
  const openExceptions = useMemo(() => data?.exceptions.filter((exception) => exception.status === 'open') ?? [], [data])
  const reviewItems = useMemo(() => visibleItems(items), [items])
  const pendingItems = reviewItems.filter((item) => item.classification_status === 'exception')
  const categoryNames = useMemo(() => {
    const itemCategories = reviewItems.filter((item) => item.classification_status !== 'exception').map((item) => item.classification_category).filter((value): value is string => value !== null && isSelectableCategory(value))
    return [...new Set([...categories.filter(isSelectableCategory), ...itemCategories])]
  }, [categories, reviewItems])
  const exportItems = useMemo(() => visibleItems(items), [items])
  const exportBlocked = !batchAuthoritative || uploading || loading || reordering || movingIds.size > 0 || Boolean(resolvingId) || pendingItems.length > 0 || openExceptions.length > 0 || downloading !== null || exportItems.length === 0

  function setItems(update: SetStateAction<BatchItem[]>) { setData((current) => current ? { ...current, items: typeof update === 'function' ? update(current.items) : update } : current) }
  function clearFiles() { setFiles([]); if (fileInputRef.current) fileInputRef.current.value = '' }
  const loadBatches = useCallback(async () => {
    setBatchesLoading(true); setBatchesError('')
    try { setBatches([...(await fetchBatches()).batches].sort((left, right) => right.updated_at.localeCompare(left.updated_at) || right.id.localeCompare(left.id))) }
    catch (cause) { setBatches([]); setBatchesError(errorMessage(cause, '已有批次加载失败')) }
    finally { setBatchesLoading(false); setBatchesLoaded(true) }
  }, [])
  const refreshBatch = useCallback(async (batchId: string) => {
    const sequence = ++refreshSequence.current
    setLoading(true); setAuthoritativeFetchFailed(false); setError('')
    try {
      const latest = await fetchBatch(batchId)
      if (sequence !== refreshSequence.current) return false
      setData(latest)
      setBatchAuthoritative(true)
      return true
    } catch (cause) {
      if (sequence !== refreshSequence.current) return false
      setBatchAuthoritative(false)
      setAuthoritativeFetchFailed(true)
      setError(`${errorMessage(cause, '加载完整批次失败')}；文件已上传，导出保持禁用。`)
      return false
    } finally { if (sequence === refreshSequence.current) setLoading(false) }
  }, [])
  useEffect(() => { activeBatchIdRef.current = activeBatchId }, [activeBatchId])
  useEffect(() => { void loadBatches() }, [loadBatches])
  useEffect(() => {
    if (!batchesLoaded) return
    if (!activeBatchId) return
    if (batchesError) { if (data?.batch.id !== activeBatchId) void refreshBatch(activeBatchId); return }
    if (!batches.some((batch) => batch.id === activeBatchId)) {
      if (data?.batch.id === activeBatchId) return
      onActiveBatchChange(null); setData(null); setBatchAuthoritative(false); return
    }
    if (data?.batch.id !== activeBatchId) void refreshBatch(activeBatchId)
  }, [activeBatchId, batches, batchesError, batchesLoaded, data?.batch.id, onActiveBatchChange, refreshBatch])
  function openBatch(batchId: string) {
    setError(''); setUploadResult('')
    if (batchId === activeBatchId && data?.batch.id === batchId) { void refreshBatch(batchId); return }
    activeBatchIdRef.current = batchId
    refreshSequence.current += 1
    setData(null)
    setBatchAuthoritative(false)
    setAuthoritativeFetchFailed(false)
    setLoading(true)
    onActiveBatchChange(batchId)
  }
  function startNewBatch() {
    activeBatchIdRef.current = null
    refreshSequence.current += 1
    setData(null)
    clearFiles()
    setError('')
    setUploadResult('')
    setBatchAuthoritative(false)
    setAuthoritativeFetchFailed(false)
    onActiveBatchChange(null)
  }
  async function upload() {
    if (files.length === 0 || loading) return
    let batch = data?.batch
    setUploading(true); setError(''); setUploadResult('')
    try {
      if (!batch) {
        const createdBatch = (await createBatch(defaultBatchTitle())).batch
        batch = createdBatch
        activeBatchIdRef.current = createdBatch.id
        setData({ batch: createdBatch, items: [], exceptions: [] })
        setBatches((current) => [{ ...createdBatch, item_count: 0 }, ...current.filter((entry) => entry.id !== createdBatch.id)])
        onActiveBatchChange(createdBatch.id)
      }
      const originatingBatchId = batch.id
      const response = await uploadBatchItems(originatingBatchId, files)
      if (activeBatchIdRef.current !== originatingBatchId) return
      setData((current) => current?.batch.id === originatingBatchId ? { ...current, items: mergeById(current.items, response.items), exceptions: mergeById(current.exceptions, response.exceptions) } : current)
      setBatchAuthoritative(false)
      clearFiles()
      setUploadResult(`已添加 ${response.items.length} 个文件，正在加载分类结果。`)
      if (await refreshBatch(originatingBatchId)) setUploadResult(`已添加 ${response.items.length} 个文件。`)
      void loadBatches()
    } catch (cause) { if (!batch || activeBatchIdRef.current === batch.id) setError(errorMessage(cause, '上传文件失败')) }
    finally { setUploading(false) }
  }
  function onReviewDragEnd(event: DragEndEvent) {
    const itemId = event.active.data.current?.itemId
    const category = event.over?.data.current?.category
    const item = typeof itemId === 'string' ? items.find((candidate) => candidate.id === itemId) : undefined
    if (loading || !data || !item || typeof category !== 'string' || item.classification_category === category || movingIdsRef.current.has(item.id)) return
    movingIdsRef.current.add(item.id); setMovingIds(new Set(movingIdsRef.current))
    void persistBatchItemReclassification({ batchId: data.batch.id, itemId: item.id, previousItem: item, category, onChange: setItems, onError: setError, onSuccess: (response) => setData((current) => current ? applyReclassificationResponse(current, response) : current) }).finally(() => { movingIdsRef.current.delete(item.id); setMovingIds(new Set(movingIdsRef.current)) })
  }
  async function onResolve(exception: Exception, input: { category?: string; pairWithItemId?: string; applyAsDefault?: boolean; itemTypeKey?: string }) {
    if (loading || !data) return
    setResolvingId(exception.id); setError('')
    try {
      const response = await resolveException(data.batch.id, exception.id, input)
      setData((current) => current ? { ...current, items: current.items.map((item) => item.id === response.item.id ? response.item : item), exceptions: current.exceptions.map((entry) => entry.id === response.exception.id ? response.exception : entry) } : current)
      if (input.applyAsDefault) {
        try { await onRefresh() }
        catch { setError('默认规则已更新，但规则看板刷新失败，请稍后重试。') }
      }
    } catch (cause) { setError(errorMessage(cause, '处理异常失败')) }
    finally { setResolvingId('') }
  }
  async function removeBatch(batch: BatchSummary) {
    if (!(await confirm({ title: '删除报销批次', message: `确定删除“${batchLabel(batch)}”吗？`, impact: ['将永久删除批次中的全部文件和分类记录，并释放该账号的存储空间。'], confirmLabel: '删除批次' }))) return
    setDeletingBatchId(batch.id); setError(''); setUploadResult('')
    try {
      await deleteBatch(batch.id)
      refreshSequence.current += 1
      setBatches((current) => current.filter((entry) => entry.id !== batch.id))
      if (activeBatchId === batch.id || data?.batch.id === batch.id) {
        activeBatchIdRef.current = null
        setData(null); clearFiles(); setBatchAuthoritative(false); setAuthoritativeFetchFailed(false); onActiveBatchChange(null)
      }
      setUploadResult('批次已删除，已释放对应的文件存储空间。')
    } catch (cause) { setError(errorMessage(cause, '删除批次失败')) }
    finally { setDeletingBatchId('') }
  }
  async function moveExportItem(itemId: string, direction: -1 | 1) {
    if (loading || !data || reordering) return
    const batchId = data.batch.id
    const current = exportItems
    const index = current.findIndex((item) => item.id === itemId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= current.length) return
    const next = [...current]; [next[index], next[target]] = [next[target], next[index]]
    const previousItems = data.items; const nextOrder = exportOrder(withSortOrder(data.items, next.map((item) => item.id)))
    setReordering(true); setError(''); setItems(withSortOrder(data.items, nextOrder))
    try {
      const response = await reorderItems(batchId, nextOrder)
      setData((current) => current?.batch.id === batchId ? { ...current, items: response.items } : current)
    }
    catch (cause) {
      setData((current) => current?.batch.id === batchId ? { ...current, items: previousItems } : current)
      setError(errorMessage(cause, '调整导出顺序失败'))
    }
    finally { setReordering(false) }
  }
  async function download(kind: 'xlsx' | 'pdf') {
    if (!data || exportBlocked) return
    setDownloading(kind); setError('')
    try { const blob = await downloadBatchExport(data.batch.id, kind); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = kind === 'xlsx' ? '报销明细.xlsx' : '报销附件.pdf'; link.click(); URL.revokeObjectURL(url) }
    catch (cause) { setError(errorMessage(cause, '导出文件失败')) }
    finally { setDownloading(null) }
  }

  const unresolvedCount = Math.max(openExceptions.length, pendingItems.length)
  const exportHint = !batchAuthoritative ? '正在校验完整批次；校验完成前不能导出' : unresolvedCount ? `还有 ${unresolvedCount} 项异常未处理，暂不能导出` : '可在导出前调整明细顺序'

  return <div className="stack workbench">
    <Panel title="1. 上传发票与行程单" hint="可一次选择多个文件">
      <div className="workbench-upload"><label className="workbench-file-input"><span>选择报销文件</span><input aria-label="选择报销文件" disabled={loading || uploading} multiple ref={fileInputRef} type="file" onChange={(event) => setFiles(Array.from(event.target.files ?? []))} /><small>{files.length ? `已选择 ${files.length} 个文件：${files.map((file) => file.name).join('、')}` : '支持多选发票与行程单文件。'}</small></label><Button disabled={files.length === 0 || uploading || loading} icon={<Upload size={15} />} variant="primary" onClick={() => void upload()}>{uploading ? '正在上传…' : data ? '添加文件' : '创建批次并上传'}</Button>{data ? <Button disabled={uploading || loading} icon={<FilePlus2 size={15} />} onClick={startNewBatch}>新建批次</Button> : null}</div>
      {batchesLoading ? <LoadingState message="正在加载已有批次..." /> : batchesError ? <ErrorState message={batchesError} action={<Button onClick={() => void loadBatches()}>重试</Button>} /> : batches.length ? <div className="workbench-batches"><strong>继续已有批次</strong><div>{batches.map((batch) => <span className="workbench-batch" key={batch.id}><TextAction disabled={loading || Boolean(deletingBatchId)} onClick={() => openBatch(batch.id)}>{batch.id === activeBatchId ? `当前：${batchLabel(batch)}` : `打开：${batchLabel(batch)}`}（{batch.item_count} 个文件；{batchTimes(batch)}）</TextAction><TextAction aria-label={`删除批次：${batchLabel(batch)}`} danger disabled={loading || Boolean(deletingBatchId)} onClick={() => void removeBatch(batch)}>{deletingBatchId === batch.id ? '正在删除…' : '删除'}</TextAction></span>)}</div></div> : null}
      {uploadResult ? <p className="workbench-success">{uploadResult}</p> : null}
      {loading ? <LoadingState message="正在加载批次分类结果..." /> : null}
    </Panel>
    {error ? <ErrorState message={error} action={authoritativeFetchFailed && data ? <Button onClick={() => void refreshBatch(data.batch.id)}>重试加载</Button> : <Button onClick={() => setError('')}>关闭</Button>} /> : null}
    <Panel title="2. 分类审核" hint={data ? `当前批次共 ${items.length} 个文件` : '上传文件后开始审核'}>
      {!data ? <EmptyState message="请先上传发票或行程单文件。" /> : <>
        <p className="workbench-hint">拖动文件卡片到目标分类；聚焦卡片后可按空格键拾取，再用方向键选择分类。</p>
        {openExceptions.length ? <div className="workbench-exceptions"><strong>还有 {openExceptions.length} 项未处理</strong>{openExceptions.map((exception) => <ExceptionResolver categories={categoryNames} exception={exception} invoices={items.filter((item) => item.kind === 'invoice')} item={items.find((item) => item.id === exception.batch_item_id)} key={exception.id} resolving={loading || resolvingId === exception.id} onResolve={onResolve} />)}</div> : pendingItems.length ? <p className="workbench-exceptions">仍有待处理项目，正在等待完整批次数据。</p> : <p className="workbench-success">所有异常已处理，可以导出。</p>}
        <DndContext accessibility={{ screenReaderInstructions: { draggable: '按空格键拾取文件，再用方向键选择目标分类，按空格键放下。' } }} collisionDetection={closestCenter} sensors={sensors} onDragEnd={onReviewDragEnd}><div className="workbench-board"><CategoryGroup allItems={items} category="待处理" items={pendingItems} movingIds={movingIds} pending />{categoryNames.map((category) => <CategoryGroup allItems={items} category={category} items={reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === category)} key={category} movingIds={movingIds} />)}{categoryNames.length === 0 ? <EmptyState message="当前批次尚无可用分类。" /> : null}</div></DndContext>
      </>}
    </Panel>
    <Panel title="3. 导出" hint={exportHint}>
      {!data ? <EmptyState message="上传并完成分类审核后可导出。" /> : <>
        <div className="table-wrap"><table><thead><tr><th>顺序</th><th>文件</th><th>分类</th><th>合并附件</th><th aria-label="调整顺序" /></tr></thead><tbody>{exportItems.map((item, index) => { const itineraries = pairedItineraries(item, items); return <tr key={item.id}><td>{index + 1}</td><td>{item.original_filename}</td><td>{item.classification_status === 'exception' ? '待处理' : item.classification_category ?? '待处理'}</td><td>{itineraries.length ? itineraries.map((itinerary) => itinerary.original_filename).join('、') : '-'}</td><td><div className="row-actions"><TextAction disabled={loading || reordering || index === 0} onClick={() => void moveExportItem(item.id, -1)}>上移</TextAction><TextAction disabled={loading || reordering || index === exportItems.length - 1} onClick={() => void moveExportItem(item.id, 1)}>下移</TextAction></div></td></tr> })}</tbody></table></div>
        {exportItems.length === 0 ? <EmptyState message="当前批次没有可导出的文件。" /> : null}
        <div className="workbench-export-actions"><Button disabled={exportBlocked} icon={<Download size={15} />} variant="primary" onClick={() => void download('xlsx')}>{downloading === 'xlsx' ? '正在导出…' : '导出 Excel'}</Button><Button disabled={exportBlocked} icon={<FileText size={15} />} variant="primary" onClick={() => void download('pdf')}>{downloading === 'pdf' ? '正在导出…' : '导出合并 PDF'}</Button></div>
        {unresolvedCount ? <p className="workbench-export-note">请先在分类审核中处理全部异常，才能生成最终报销文件。</p> : null}
      </>}
    </Panel>
    {confirmDialog}
  </div>
}
