import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { requestJson } from '../../api/client'
import { Button, DataTable, FormActions, FormSummary, Modal, Stack } from '../../components/Primitives'
import type { FeishuInventoryPreview, FeishuInventorySettings } from '../../feishuInventory'
import { displayDate, ton } from '../../utils/format'
import './FeishuInventorySyncModal.css'

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function rowPosition(sheetName: string, rowNumber?: number) {
  return rowNumber && rowNumber > 0 ? `${sheetName} 第 ${rowNumber} 行` : sheetName
}

export function FeishuInventorySyncModal({ open, onClose, reload, onCompleted, onOpenSettings, headerContent, syncPending = false, onStatusChanged }: {
  open: boolean
  onClose: () => void
  reload: () => Promise<void>
  onCompleted: (message: string) => void
  onOpenSettings?: () => void
  headerContent?: ReactNode
  syncPending?: boolean
  onStatusChanged?: () => void
}) {
  const [settings, setSettings] = useState<FeishuInventorySettings | null>(null)
  const [preview, setPreview] = useState<FeishuInventoryPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const requestRef = useRef(0)
  const { confirm, confirmDialog } = useConfirmDialog()

  async function readPreview() {
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setPreview(null)
    setError('')
    setLoading(true)
    try {
      const latestSettings = await requestJson<FeishuInventorySettings>('/api/feishu-inventory/settings')
      if (requestId !== requestRef.current) return
      setSettings(latestSettings)
      if (!latestSettings.configured || !latestSettings.credentialsConfigured) return
      const next = await requestJson<FeishuInventoryPreview>('/api/feishu-inventory/preview', { method: 'POST', body: JSON.stringify({}) })
      if (requestId !== requestRef.current) return
      setPreview(next)
    } catch (caught) {
      if (requestId === requestRef.current) setError(errorMessage(caught, '读取飞书库存与在途失败，请重新读取。'))
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false)
        onStatusChanged?.()
      }
    }
  }

  useEffect(() => {
    if (!open) {
      requestRef.current += 1
      setPreview(null)
      setSettings(null)
      setError('')
      return
    }
    void readPreview()
    return () => { requestRef.current += 1 }
  // The read is intentionally tied to opening the modal; retry calls the current handler.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function confirmSync() {
    if (!preview?.confirmationToken || preview.summary.errorCount > 0 || confirming || syncPending) return
    const previewRequestId = requestRef.current
    const impact = [
      `${preview.summary.inventoryChangedRows} 条库存将按来源表更新，其中 ${preview.summary.inventoryZeroRows} 条清零。`,
      ...(preview.summary.removedInventoryRows ? [`${preview.summary.removedInventoryRows} 条库存来源已无记录，将从当前库存中移除。`] : []),
      `${preview.summary.transitRows} 条在途将写入，${preview.summary.removedTransitRows} 条旧在途将移除。`,
      '确认后以本次读取结果为准；来源表变更或预览过期时必须重新读取。',
    ]
    const approved = await confirm({ title: '确认同步飞书库存与在途', message: '本次同步会覆盖对应库存，并替换本期在途快照。', impact, confirmLabel: '确认同步' })
    if (!approved || !preview.confirmationToken) return
    const token = preview.confirmationToken
    if (previewRequestId !== requestRef.current) {
      setError('预览已被新的读取结果替换，请核对后再确认。')
      return
    }
    setConfirming(true)
    setError('')
    try {
      const result = await requestJson<{ summary: FeishuInventoryPreview['summary']; snapshotId: string }>('/api/feishu-inventory/confirm', { method: 'POST', headers: { 'X-Import-Preview-Token': token }, body: JSON.stringify({}) })
      if (previewRequestId !== requestRef.current) return
      onStatusChanged?.()
      setPreview((current) => current?.confirmationToken === token ? { ...current, confirmationToken: undefined } : current)
      try {
        await reload()
        if (previewRequestId !== requestRef.current) return
        onCompleted(`已同步飞书库存与在途：库存 ${result.summary.inventoryRows} 条，在途 ${result.summary.transitRows} 条。`)
      } catch {
        if (previewRequestId !== requestRef.current) return
        onCompleted('已同步飞书库存与在途，但当前页面刷新失败。请刷新页面确认最新数据。')
      }
      onClose()
    } catch (caught) {
      if (previewRequestId !== requestRef.current) return
      onStatusChanged?.()
      setPreview((current) => current?.confirmationToken === token ? { ...current, confirmationToken: undefined } : current)
      setError(errorMessage(caught, '同步失败，请重新读取后再确认。'))
    } finally { if (previewRequestId === requestRef.current) setConfirming(false) }
  }

  const cannotConfirm = !preview?.confirmationToken || Boolean(preview?.summary.errorCount) || confirming || syncPending
  const safeClose = () => { if (!confirming) onClose() }

  return <>
    <Modal title="同步飞书" open={open} onClose={safeClose} hideCloseButton={confirming}>
      <div className="feishu-inventory-sync-modal"><Stack>
        {headerContent}
        <strong>库存与在途 · 核对后确认更新</strong>
        {loading ? <LoadingState message="正在读取飞书电子表格…" /> : null}
        {error ? <ErrorState message={error} action={<Button icon={<RefreshCw size={15} />} onClick={() => void readPreview()} disabled={confirming}>重新读取</Button>} /> : null}
        {!loading && !error && settings && !settings.configured ? <EmptyState title="尚未完成库存与在途飞书连接" message="请先在系统设置中保存来源链接并完成映射。" action={onOpenSettings ? <Button icon={<ExternalLink size={15} />} onClick={onOpenSettings}>前往系统设置</Button> : undefined} /> : null}
        {!loading && !error && settings && !settings.credentialsConfigured ? <ErrorState message="当前 Stoka 飞书应用凭据不可用，请联系系统管理员处理。" /> : null}
        {preview ? <PreviewContent preview={preview} confirming={confirming} hasError={Boolean(error)} onReadAgain={() => void readPreview()} onConfirm={() => void confirmSync()} cannotConfirm={cannotConfirm} /> : null}
      </Stack></div>
    </Modal>
    {confirmDialog}
  </>
}

function PreviewContent({ preview, confirming, hasError, onReadAgain, onConfirm, cannotConfirm }: { preview: FeishuInventoryPreview; confirming: boolean; hasError: boolean; onReadAgain: () => void; onConfirm: () => void; cannotConfirm: boolean }) {
  return <>
    <div className="feishu-inventory-preview-summary">
      <strong>{preview.sourceTitle}</strong><span>{preview.templateName}</span>
      <span>读取于 {new Date(preview.readAt).toLocaleString('zh-CN', { hour12: false })}</span>
    </div>
    <DataTable ariaLabel="按工作表汇总" empty="来源表没有可同步的数据。" rows={preview.sheets} columns={[
      { key: 'sheet', title: '工作表', width: 'identity', render: (raw) => (raw as unknown as FeishuInventoryPreview['sheets'][number]).sheetName },
      { key: 'dates', title: '识别日期', width: 'content', render: (raw) => { const row = raw as unknown as FeishuInventoryPreview['sheets'][number]; return `库存 ${row.inventoryDate ? displayDate(row.inventoryDate) : '未识别'}；船期 ${row.transitDate ? displayDate(row.transitDate) : '未识别'}` } },
      { key: 'inventory', title: '库存', width: 'quantity', render: (raw) => { const row = raw as unknown as FeishuInventoryPreview['sheets'][number]; return `${row.inventoryRows} 条 / ${ton(row.inventoryTotalTon)} 吨` } },
      { key: 'transit', title: '在途', width: 'quantity', render: (raw) => { const row = raw as unknown as FeishuInventoryPreview['sheets'][number]; return `${row.transitRows} 条 / ${ton(row.transitTotalTon)} 吨` } },
      ...(preview.sheets.some((sheet) => sheet.transitReconciliation) ? [{ key: 'reconciliation', title: '在途复核', width: 'content' as const, render: (raw: unknown) => {
        const control = (raw as FeishuInventoryPreview['sheets'][number]).transitReconciliation
        return control ? `源表 ${control.sourceTotalTon === null ? '无效' : `${ton(control.sourceTotalTon)} 吨`} · ${control.matches ? '一致' : '未通过'}` : '未提供'
      } }] : []),
    ]} />
    <div className="feishu-inventory-change-summary" aria-label="同步影响">
      <span>库存变化 {preview.summary.inventoryChangedRows} 条</span>
      <span>库存清零 {preview.summary.inventoryZeroRows} 条</span>
      <span>来源已无记录 {preview.summary.removedInventoryRows ?? 0} 条</span>
      <span>移除旧在途 {preview.summary.removedTransitRows ?? 0} 条</span>
    </div>
    {preview.errors.length ? <FormSummary tone="errors"><strong>请先处理以下问题</strong>{preview.errors.map((issue, index) => <span key={`${issue.sheetName}:${issue.rowNumber ?? 0}:${index}`}>{rowPosition(issue.sheetName, issue.rowNumber)}：{issue.message}</span>)}</FormSummary> : null}
    <details className="feishu-inventory-preview-details"><summary>查看库存变化和在途变化</summary>
      <DataTable ariaLabel="库存变化" empty="没有库存变化。" rows={preview.inventoryRows.filter((row) => row.status !== 'unchanged')} columns={[
        { key: 'source', title: '来源', width: 'identity', render: (raw) => { const row = raw as unknown as FeishuInventoryPreview['inventoryRows'][number]; return rowPosition(row.sheetName, row.rowNumber) } },
        { key: 'warehouse', title: '仓库', width: 'identity', render: (raw) => (raw as unknown as FeishuInventoryPreview['inventoryRows'][number]).warehouseName },
        { key: 'product', title: 'SKU', width: 'identity', render: (raw) => (raw as unknown as FeishuInventoryPreview['inventoryRows'][number]).productName },
        { key: 'amount', title: '库存变化（吨）', width: 'quantity', render: (raw) => { const row = raw as unknown as FeishuInventoryPreview['inventoryRows'][number]; return `${row.previousQuantityTon ?? '—'} → ${row.quantityTon}` } },
      ]} />
      <DataTable ariaLabel="来源已无记录的库存" empty="没有需要退出的旧库存。" rows={preview.removedInventoryRows ?? []} columns={[
        { key: 'warehouse', title: '仓库', width: 'identity', render: (raw) => (raw as unknown as NonNullable<FeishuInventoryPreview['removedInventoryRows']>[number]).warehouseName },
        { key: 'product', title: 'SKU', width: 'identity', render: (raw) => (raw as unknown as NonNullable<FeishuInventoryPreview['removedInventoryRows']>[number]).productName },
        { key: 'amount', title: '退出库存（吨）', width: 'quantity', render: (raw) => (raw as unknown as NonNullable<FeishuInventoryPreview['removedInventoryRows']>[number]).previousQuantityTon },
        { key: 'date', title: '原库存日期', width: 'date', render: (raw) => displayDate((raw as unknown as NonNullable<FeishuInventoryPreview['removedInventoryRows']>[number]).previousBalanceDate) },
        { key: 'outcome', title: '操作后果', width: 'wide-content', render: () => '来源已无记录，确认后移除' },
      ]} />
      <DataTable ariaLabel="在途变化" empty="没有在途变化。" rows={[...preview.transitRows.filter((row) => row.status !== 'unchanged'), ...(preview.removedTransitRows ?? [])]} columns={[
        { key: 'source', title: '来源', width: 'identity', render: (raw) => { const row = raw as unknown as FeishuInventoryPreview['transitRows'][number]; return row.rowNumber ? rowPosition(row.sheetName, row.rowNumber) : `${row.sheetName}（移除）` } },
        { key: 'warehouse', title: '仓库', width: 'identity', render: (raw) => (raw as unknown as FeishuInventoryPreview['transitRows'][number]).warehouseName },
        { key: 'available', title: '可用日', width: 'date', render: (raw) => displayDate((raw as unknown as FeishuInventoryPreview['transitRows'][number]).availableDate) },
        { key: 'amount', title: '在途（吨）', width: 'quantity', render: (raw) => (raw as unknown as FeishuInventoryPreview['transitRows'][number]).quantityTon },
      ]} />
    </details>
    {!confirming && !hasError && !preview.confirmationToken && !preview.errors.length ? <ErrorState message="本次预览已过期或无法确认，请重新读取。" /> : null}
    <FormActions><Button icon={<RefreshCw size={15} />} onClick={onReadAgain} disabled={confirming}>重新读取</Button><Button variant="primary" onClick={onConfirm} disabled={cannotConfirm}>{confirming ? '正在同步' : '确认同步'}</Button></FormActions>
  </>
}
