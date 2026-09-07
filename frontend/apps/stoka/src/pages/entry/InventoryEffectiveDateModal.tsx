import { useState } from 'react'
import { requestErrorStatus, requestJson } from '../../api/client'
import { Button, DateInput, FormActions, FormGrid, FormSummary, Modal } from '../../components/Primitives'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { displayDate } from '../../utils/format'

export type InventoryDateSelection = {
  id: string
  warehouse_name: string
  product_name: string
  balance_date: string | null
  update_time: string
}

export function InventoryEffectiveDateModal({ rows, onClose, onCompleted, reload }: {
  rows: InventoryDateSelection[]
  onClose: () => void
  onCompleted: (message: string) => void
  reload: () => Promise<void>
}) {
  const [balanceDate, setBalanceDate] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()

  async function refreshAfterSave() {
    try {
      await reload()
      onCompleted(`已将 ${rows.length} 条库存的有效日期修改为 ${balanceDate}`)
      onClose()
    } catch {
      setError('库存有效日期已保存，但页面刷新失败。请重试刷新。')
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (busy || saved || conflict) return
    if (!balanceDate || !reason.trim()) {
      setError('请选择库存有效日期并填写修改原因')
      return
    }
    const confirmed = await confirm({
      title: '确认修改库存有效日期',
      message: `将所选 ${rows.length} 条库存的有效日期统一修改为 ${balanceDate}？`,
      impact: [`库存有效日期表示 ${balanceDate} 当天结束时。库存数量保持不变；日期会影响在途供给截止判断，保存后重新计算。`, `修改原因：${reason.trim()}`],
      confirmLabel: '确认修改日期',
    })
    if (!confirmed) return
    setBusy(true)
    setError('')
    try {
      await requestJson('/api/inventories/bulk-effective-date', {
        method: 'POST',
        body: JSON.stringify({
          ids: rows.map((row) => row.id), balanceDate, reason: reason.trim(),
          expectedRows: rows.map((row) => ({ id: row.id, updateTime: row.update_time, balanceDate: row.balance_date })),
        }),
      })
      setSaved(true)
      await refreshAfterSave()
    } catch (failure) {
      setConflict(requestErrorStatus(failure) === 409)
      setError(failure instanceof Error ? failure.message : '库存有效日期修改失败')
    } finally {
      setBusy(false)
    }
  }

  async function refreshConflict() {
    setBusy(true)
    try {
      await reload()
      onClose()
    } catch {
      setError('刷新库存失败，请重试刷新后重新选择记录。')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Modal title="批量修改库存有效日期" open onClose={() => { if (!busy) onClose() }}>
      <FormGrid onSubmit={(event) => void save(event)}>
        <FormSummary>库存有效日期指该日结束时的盘点库存。例如，9 月 2 日晚的库存填写 9 月 2 日。每批最多修改 200 条。</FormSummary>
        <details className="field field--wide">
          <summary>已选 {rows.length} 条库存（查看原日期）</summary>
          <ul>{rows.map((row) => <li key={row.id}>{row.warehouse_name} / {row.product_name}：{displayDate(row.balance_date)}</li>)}</ul>
        </details>
        <label className="field"><span>库存有效日期</span><DateInput ariaLabel="库存有效日期" value={balanceDate} onChange={setBalanceDate} required disabled={busy || saved || conflict} /></label>
        <label className="field"><span>修改原因</span><input aria-label="修改原因" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy || saved || conflict} placeholder="例如：原文件为 9 月 2 日库存，纠正误填日期" /></label>
        {error ? <FormSummary tone="errors">{error}</FormSummary> : null}
        <FormActions>
          {conflict
            ? <Button variant="primary" disabled={busy} onClick={() => void refreshConflict()}>刷新后重选</Button>
            : saved
            ? <Button variant="primary" disabled={busy} onClick={() => void refreshAfterSave()}>重试刷新</Button>
            : <Button variant="primary" type="submit" disabled={busy || !balanceDate || !reason.trim()}>{busy ? '正在保存' : '保存有效日期'}</Button>}
          <Button disabled={busy} onClick={onClose}>关闭</Button>
        </FormActions>
      </FormGrid>
    </Modal>
    {confirmDialog}
  </>
}
