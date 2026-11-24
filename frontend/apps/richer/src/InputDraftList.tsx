import { errorMessage } from './errorMessage'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Archive, CheckCircle2, FilePenLine, RefreshCw } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { PageActions } from '@trada/ui/layout'
import { ErrorState, EmptyState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'

import type { Bootstrap } from './api'
import { inputDraftApi, type InputDraft, type InputDraftFormKind } from './inputDraftApi'
import './inputDraft.css'

const formKindLabel: Record<InputDraftFormKind, string> = {
  trade_deal: '新建业务', legal_contract: '合同与价格', execution_basis: '执行依据', execution: '订单登记', freight: '运费登记', other_cost: '其他直接费用', settlement: '对账', attachment_note: '附件说明',
}

function labelForDraft(draft: InputDraft, boot?: Pick<Bootstrap, 'deals'>) {
  const contractNumber = draft.formKind === 'legal_contract' && typeof draft.fields.contractNumber === 'string' ? draft.fields.contractNumber : ''
  if (!draft.dealId) return [contractNumber, '未关联具体业务'].filter(Boolean).join(' · ')
  const deal = boot?.deals.find((item) => item.id === draft.dealId)
  return deal ? [contractNumber, deal.customerGroupName, deal.businessPortfolioName, deal.code, deal.productName].filter(Boolean).join('，') : `业务 ${draft.dealId}`
}

function formatEditedAt(value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(parsed)
}

export function InputDraftList({
  open,
  boot,
  onClose,
  onResume,
  onViewCompleted,
}: {
  open: boolean
  boot?: Pick<Bootstrap, 'deals'>
  onClose: () => void
  onResume: (draft: InputDraft) => void
  onViewCompleted: (draft: InputDraft) => void
}) {
  const [drafts, setDrafts] = useState<InputDraft[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [archivingId, setArchivingId] = useState<string | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const editableDrafts = useMemo(() => drafts.filter((draft) => draft.status === 'editing' || draft.status === 'submitting'), [drafts])
  const completedDrafts = useMemo(() => drafts.filter((draft) => draft.status === 'completed' && draft.completedResourceType && draft.completedResourceId), [drafts])

  const load = useCallback((signal?: AbortSignal) => {
    setLoading(true)
    setError(null)
    return inputDraftApi.list({ includeCompleted: true }, signal).then((next) => {
      setDrafts(next.filter((draft) => draft.status === 'editing' || draft.status === 'submitting' || draft.status === 'completed'))
    }).catch((cause) => {
      if (signal?.aborted) return
      setError(errorMessage(cause, '草稿列表加载失败。'))
    }).finally(() => { if (!signal?.aborted) setLoading(false) })
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load, open])

  const archive = async (draft: InputDraft) => {
    const accepted = await confirm({ title: '移除这份草稿？', message: '将停止显示这份未完成草稿。它不会删除任何正式业务或附件历史。', impact: [formKindLabel[draft.formKind], labelForDraft(draft, boot)], confirmLabel: '移除草稿' })
    if (!accepted) return
    setArchivingId(draft.id)
    setError(null)
    try {
      await inputDraftApi.archive(draft.id, { expectedVersion: draft.version })
      setDrafts((current) => current.filter((item) => item.id !== draft.id))
    } catch (cause) {
      setError(errorMessage(cause, '移除草稿失败。'))
    } finally {
      setArchivingId((current) => current === draft.id ? null : current)
    }
  }

  return <>
    <Modal open={open} title="我的草稿" onClose={onClose} className="richer-input-draft-list">
      <p className="richer-input-draft-list__intro">显示当前账号可继续填写的草稿，以及最近 50 条已完成录入的提交结果。</p>
      {loading ? <LoadingState message="正在加载草稿..." /> : null}
      {error ? <ErrorState message={error} action={<Button icon={<RefreshCw size={16} />} onClick={() => void load()}>重试</Button>} /> : null}
      {!loading && !error && !editableDrafts.length ? <EmptyState title="没有可继续填写的草稿" message="填写或选择附件后保存的录入会显示在这里。" /> : null}
      <div className="richer-input-draft-list__rows">
        {editableDrafts.map((draft) => <article className="richer-input-draft-row" key={draft.id}>
          <div><strong>{formKindLabel[draft.formKind]}</strong><span>{labelForDraft(draft, boot)}</span><small>最近编辑：{formatEditedAt(draft.updatedAt)}</small></div>
          {draft.status === 'submitting' ? <p className="richer-input-draft-row__submitting">正在提交，正在查询结果，暂不能继续编辑。</p> : <PageActions><Button icon={<FilePenLine size={16} />} onClick={() => { onResume(draft); onClose() }}>继续填写</Button><Button variant="danger" disabled={archivingId === draft.id} icon={<Archive size={16} />} onClick={() => void archive(draft)}>移除</Button></PageActions>}
        </article>)}
        {completedDrafts.map((draft) => <article className="richer-input-draft-row richer-input-draft-row--completed" key={draft.id}>
          <div><strong>{formKindLabel[draft.formKind]}</strong><span>{labelForDraft(draft, boot)}</span><small>已完成：{formatEditedAt(draft.updatedAt)}</small></div>
          <PageActions><Button icon={<CheckCircle2 size={16} />} onClick={() => { onViewCompleted(draft); onClose() }}>查看提交结果</Button></PageActions>
        </article>)}
      </div>
      <ModalActions align="end"><Button onClick={onClose}>关闭</Button></ModalActions>
    </Modal>
    {confirmDialog}
  </>
}

export function InputDraftSaveStatus({ state, savedAt, error, pendingAttachmentCount = 0 }: {
  state: 'idle' | 'loading' | 'saving' | 'saved' | 'unsynced' | 'failed' | 'conflict'
  savedAt?: string | null
  error?: string | null
  pendingAttachmentCount?: number
}) {
  if (state === 'loading') return <p className="richer-input-draft-status" aria-live="polite">正在恢复已保存草稿...</p>
  if (state === 'saving') return <p className="richer-input-draft-status" aria-live="polite">正在保存字段...</p>
  if (state === 'unsynced') return <p className="richer-input-draft-status richer-input-draft-status--pending" role="status">字段尚未同步。</p>
  if (state === 'conflict') return <p className="richer-input-draft-status richer-input-draft-status--error" role="alert">草稿版本发生冲突，请重新加载后比较修改。</p>
  if (state === 'failed') return <p className="richer-input-draft-status richer-input-draft-status--error" role="alert">{error ?? '字段保存失败，请重试。'}</p>
  if (state === 'saved') return <p className="richer-input-draft-status" aria-live="polite">字段已保存{savedAt ? `：${formatEditedAt(savedAt)}` : ''}{pendingAttachmentCount ? `，另有 ${pendingAttachmentCount} 个附件未完成。` : ''}</p>
  return null
}
