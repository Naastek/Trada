import { errorMessage } from './errorMessage'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Archive, CheckCircle2, FilePenLine, RefreshCw } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { PageActions } from '@trada/ui/layout'
import { ErrorState, EmptyState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'

import { richerApi, type Bootstrap } from './api'
import { inputDraftApi, type InputDraft, type InputDraftFormKind } from './inputDraftApi'
import './inputDraft.css'

const formKindLabel: Record<InputDraftFormKind, string> = {
  trade_deal: '新建业务', legal_contract: '合同与价格', execution_basis: '执行依据', execution: '订单登记', freight: '运费登记', other_cost: '其他直接费用', settlement: '对账', attachment_note: '附件说明',
}

function formatPreviewFcCode(seq: number) {
  return `FC-${String(Math.max(1, seq)).padStart(6, '0')}`
}

function fallbackNextFcSequence(boot?: Pick<Bootstrap, 'deals'> & Partial<Pick<Bootstrap, 'legalContracts'>>) {
  let maxSeq = 0
  for (const contract of boot?.legalContracts ?? []) {
    for (const candidate of [contract.folioCode, contract.contractNumber]) {
      const match = candidate ? /^FC-(\d+)$/.exec(candidate.trim()) : null
      if (match) maxSeq = Math.max(maxSeq, Number.parseInt(match[1]!, 10))
    }
  }
  return maxSeq + 1
}

function labelForDraft(draft: InputDraft, boot?: Pick<Bootstrap, 'deals'> & Partial<Pick<Bootstrap, 'legalContracts'>>, previewFolioCode?: string) {
  const contractTitle = draft.formKind === 'legal_contract' && typeof draft.fields.contractTitle === 'string' ? draft.fields.contractTitle.trim() : ''
  const contractNumber = draft.formKind === 'legal_contract' && typeof draft.fields.contractNumber === 'string' ? draft.fields.contractNumber.trim() : ''
  const targetContract = draft.formKind === 'legal_contract' && draft.targetId
    ? boot?.legalContracts?.find((item) => item.id === draft.targetId)
    : undefined
  const folioTag = targetContract?.folioCode
    ? targetContract.folioCode
    : previewFolioCode
      ? `${previewFolioCode}（预计）`
      : ''
  const head = [folioTag, contractTitle || contractNumber].filter(Boolean).join(' · ')
  if (!draft.dealId) return [head, '未关联具体业务'].filter(Boolean).join(' · ')
  const deal = boot?.deals.find((item) => item.id === draft.dealId)
  return deal ? [head, deal.customerGroupName, deal.businessPortfolioName, deal.code, deal.productName].filter(Boolean).join('，') : [head, `业务 ${draft.dealId}`].filter(Boolean).join(' · ')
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
  boot?: Pick<Bootstrap, 'deals'> & Partial<Pick<Bootstrap, 'legalContracts'>>
  onClose: () => void
  onResume: (draft: InputDraft) => void
  onViewCompleted: (draft: InputDraft) => void
}) {
  const [drafts, setDrafts] = useState<InputDraft[]>([])
  const [nextFcSequence, setNextFcSequence] = useState<number>(() => fallbackNextFcSequence(boot))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [archivingId, setArchivingId] = useState<string | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const editableDrafts = useMemo(() => drafts.filter((draft) => draft.status === 'editing' || draft.status === 'submitting'), [drafts])
  const completedDrafts = useMemo(() => drafts.filter((draft) => draft.status === 'completed' && draft.completedResourceType && draft.completedResourceId), [drafts])
  const previewFolioCodeByDraftId = useMemo(() => {
    const newContractDrafts = editableDrafts
      .filter((draft) => draft.formKind === 'legal_contract' && !draft.targetId && !(typeof draft.fields.folioContractId === 'string' && draft.fields.folioContractId))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
    const map = new Map<string, string>()
    newContractDrafts.forEach((draft, idx) => {
      map.set(draft.id, formatPreviewFcCode(nextFcSequence + idx))
    })
    return map
  }, [editableDrafts, nextFcSequence])

  const load = useCallback((signal?: AbortSignal) => {
    setLoading(true)
    setError(null)
    const fallbackSeq = fallbackNextFcSequence(boot)
    setNextFcSequence(fallbackSeq)
    void richerApi.nextFolioContractCode(signal)
      .then((res) => {
        if (!signal?.aborted && typeof res?.nextSequence === 'number' && res.nextSequence > 0) {
          setNextFcSequence(res.nextSequence)
        }
      })
      .catch(() => {
        // Keep local fallback when endpoint is unavailable in isolated tests.
      })
    return inputDraftApi.list({ includeCompleted: true }, signal).then((next) => {
      setDrafts(next.filter((draft) => draft.status === 'editing' || draft.status === 'submitting' || draft.status === 'completed'))
    }).catch((cause) => {
      if (signal?.aborted) return
      setError(errorMessage(cause, '草稿列表加载失败。'))
    }).finally(() => { if (!signal?.aborted) setLoading(false) })
  }, [boot])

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
    <Modal mobilePresentation="sheet" open={open} title="我的草稿" onClose={onClose} className="richer-input-draft-list">
      <p className="richer-input-draft-list__intro">显示当前账号可继续填写的草稿，以及最近 50 条已完成录入的提交结果。</p>
      {loading ? <LoadingState message="正在加载草稿..." /> : null}
      {error ? <ErrorState message={error} action={<Button icon={<RefreshCw size={16} />} onClick={() => void load()}>重试</Button>} /> : null}
      {!loading && !error && !editableDrafts.length ? <EmptyState title="没有可继续填写的草稿" message="填写或选择附件后保存的录入会显示在这里。" /> : null}
      <div className="richer-input-draft-list__rows">
        {editableDrafts.map((draft) => <article className="richer-input-draft-row" key={draft.id}>
          <div><strong>{formKindLabel[draft.formKind]}</strong><span>{labelForDraft(draft, boot, previewFolioCodeByDraftId.get(draft.id))}</span><small>最近编辑：{formatEditedAt(draft.updatedAt)}</small></div>
          {draft.status === 'submitting' ? <p className="richer-input-draft-row__submitting">正在提交，正在查询结果，暂不能继续编辑。</p> : <PageActions><Button icon={<FilePenLine size={16} />} onClick={() => { onResume(draft); onClose() }}>继续填写</Button><Button variant="danger-subtle" disabled={archivingId === draft.id} icon={<Archive size={16} />} onClick={() => void archive(draft)}>移除</Button></PageActions>}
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

export function InputDraftSaveStatus({ state, error, pendingAttachmentCount = 0 }: {
  state: 'idle' | 'loading' | 'saving' | 'saved' | 'unsynced' | 'failed' | 'conflict'
  savedAt?: string | null
  error?: string | null
  pendingAttachmentCount?: number
}) {
  if (state === 'loading') return <p className="richer-input-draft-status" aria-live="polite">正在恢复已保存草稿...</p>
  if (state === 'conflict') return <p className="richer-input-draft-status richer-input-draft-status--error" role="alert">草稿版本发生冲突，请重新加载后比较修改。</p>
  if (state === 'failed') return <p className="richer-input-draft-status richer-input-draft-status--error" role="alert">{error ?? '字段保存失败，请重试。'}</p>
  if (state === 'saved' && pendingAttachmentCount > 0) return <p className="richer-input-draft-status" aria-live="polite">另有 {pendingAttachmentCount} 个附件未完成。</p>
  return null
}
