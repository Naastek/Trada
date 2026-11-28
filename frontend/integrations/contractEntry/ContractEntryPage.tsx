import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, CheckCircle2, FilePenLine, RefreshCw } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button } from '@trada/ui/controls'
import { PageActions } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import {
  createContractEditorApi,
  type ContractEditorBootstrap,
  type ContractEditorContract,
  type ContractEditorDraft,
} from './api'
import { ContractEntryForm } from './ContractEntryForm'
import {
  CONTRACT_KIND_OPTIONS,
  createEmptyContractForm,
  formStateFromDraftPayload,
  isContractFormMeaningful,
  type ContractFormState,
} from './model'

function formatEditedAt(value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime())
    ? value
    : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(parsed)
}

export interface ContractEntryPageProps {
  apiBasePath: string
  sessionExpiredEventName?: string
  onNotify?: (message: string, tone?: 'success' | 'error' | 'info') => void
  onContractSaved?: (contract: ContractEditorContract) => void
  onOpenExistingContract?: (contractId: string) => void
}

export function ContractEntryPage({
  apiBasePath,
  sessionExpiredEventName,
  onNotify,
  onContractSaved,
  onOpenExistingContract,
}: ContractEntryPageProps) {
  const api = useMemo(
    () => createContractEditorApi(apiBasePath, sessionExpiredEventName),
    [apiBasePath, sessionExpiredEventName],
  )
  const readOnlyPreview = isReadOnlyPreviewActive()
  const { confirm, confirmDialog } = useConfirmDialog()

  const [bootstrap, setBootstrap] = useState<ContractEditorBootstrap | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const [form, setForm] = useState<ContractFormState>(() => createEmptyContractForm('purchase'))
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null)
  const [sessionKey, setSessionKey] = useState(0)

  const [drafts, setDrafts] = useState<ContractEditorDraft[]>([])
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [draftsLoading, setDraftsLoading] = useState(false)
  const [archivingId, setArchivingId] = useState<string | null>(null)

  const lastSavedSnapshotRef = useRef<string>('')
  const savingDraftRef = useRef(false)

  const loadBootstrap = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const data = await api.bootstrap()
      setBootstrap(data)
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : '加载合同录入环境失败')
    } finally {
      setLoading(false)
    }
  }, [api])

  // Silent draft list refresh: never pop toast or inline error banners outside the drafts modal.
  const loadDraftsSilently = useCallback(async () => {
    if (readOnlyPreview) {
      setDrafts([])
      return
    }
    setDraftsLoading(true)
    try {
      const res = await api.listDrafts()
      setDrafts(res.drafts)
    } catch {
      // Intentionally silent per UX spec: do not interrupt form editing with draft refresh failures.
    } finally {
      setDraftsLoading(false)
    }
  }, [api, readOnlyPreview])

  useEffect(() => {
    void loadBootstrap()
    void loadDraftsSilently()
  }, [loadBootstrap, loadDraftsSilently])

  // Silent background autosave for meaningful unsaved drafts (no popup alerts on failure).
  useEffect(() => {
    if (readOnlyPreview || !bootstrap?.permissions.canCreate) return
    if (!isContractFormMeaningful(form)) return
    const snapshot = JSON.stringify(form)
    if (snapshot === lastSavedSnapshotRef.current) return

    const timer = window.setTimeout(() => {
      if (savingDraftRef.current) return
      savingDraftRef.current = true
      const draftTitle =
        form.title.trim() ||
        form.originalContractNumber.trim() ||
        bootstrap.entities.find((e) => e.id === form.counterpartyEntityId)?.name ||
        '未命名合同草稿'
      void api
        .saveDraft({
          id: activeDraftId,
          title: draftTitle,
          contractKind: form.contractKind,
          payload: form as unknown as Record<string, unknown>,
        })
        .then((res) => {
          lastSavedSnapshotRef.current = snapshot
          setActiveDraftId(res.draft.id)
          setDrafts((current) => [res.draft, ...current.filter((d) => d.id !== res.draft.id)])
        })
        .catch(() => {
          // Intentionally silent per UX spec.
        })
        .finally(() => {
          savingDraftRef.current = false
        })
    }, 1200)

    return () => window.clearTimeout(timer)
  }, [api, activeDraftId, bootstrap, form, readOnlyPreview])

  const editableDrafts = useMemo(() => drafts.filter((d) => d.status === 'editing'), [drafts])
  const completedDrafts = useMemo(() => drafts.filter((d) => d.status === 'completed').slice(0, 8), [drafts])

  const resetForm = useCallback(() => {
    setForm(createEmptyContractForm('purchase'))
    setActiveDraftId(null)
    lastSavedSnapshotRef.current = ''
    setSessionKey((k) => k + 1)
  }, [])

  const handleResumeDraft = (draft: ContractEditorDraft) => {
    const restored = formStateFromDraftPayload(draft.payload)
    lastSavedSnapshotRef.current = JSON.stringify(restored)
    setForm(restored)
    setActiveDraftId(draft.id)
    setSessionKey((k) => k + 1)
    setDraftsOpen(false)
  }

  const handleArchiveDraft = async (draft: ContractEditorDraft) => {
    const ok = await confirm({
      title: '移除这份草稿？',
      message: '将停止显示这份未完成草稿，不会影响任何已保存的正式合同。',
      impact: [draft.title || '未命名合同草稿'],
      confirmLabel: '移除草稿',
    })
    if (!ok) return
    setArchivingId(draft.id)
    try {
      await api.archiveDraft(draft.id)
      setDrafts((current) => current.filter((d) => d.id !== draft.id))
      if (activeDraftId === draft.id) resetForm()
    } catch {
      // Silent outside confirmation
    } finally {
      setArchivingId((cur) => (cur === draft.id ? null : cur))
    }
  }

  const headerActions = !readOnlyPreview ? (
    <PageActions>
      <Button
        icon={<FilePenLine size={15} />}
        onClick={() => {
          setDraftsOpen(true)
          void loadDraftsSilently()
        }}
      >
        {editableDrafts.length ? `草稿（${editableDrafts.length}）` : '草稿'}
      </Button>
    </PageActions>
  ) : null

  return (
    <Page title="合同录入" action={headerActions}>
      {loading && !bootstrap ? (
        <LoadingState message="正在加载合同录入工作区…" />
      ) : loadError || !bootstrap ? (
        <ErrorState
          message={loadError || '合同录入工作区暂不可用'}
          action={<Button onClick={() => void loadBootstrap()}>重试</Button>}
        />
      ) : readOnlyPreview ? (
        <EmptyState
          title="只读模拟模式不支持合同录入"
          message="退出只读模拟后可直接录入合同。"
        />
      ) : !bootstrap.permissions.canCreate ? (
        <EmptyState
          title="当前账号暂无合同录入权限"
          message="如需录入合同，请联系系统管理员开通合同新建权限。"
        />
      ) : (
        <ContractEntryForm
          key={`entry-${sessionKey}`}
          api={api}
          bootstrap={bootstrap}
          formState={form}
          onFormStateChange={setForm}
          draftId={activeDraftId}
          onReset={resetForm}
          onOpenDuplicateContract={(dup) => onOpenExistingContract?.(dup.id)}
          onSaved={(contract) => {
            onNotify?.(`已保存合同 ${contract.code}（${contract.title}）`, 'success')
            resetForm()
            void loadBootstrap()
            void loadDraftsSilently()
            onContractSaved?.(contract)
          }}
        />
      )}

      <Modal
        mobilePresentation="sheet"
        open={draftsOpen}
        title={`草稿${editableDrafts.length ? `（${editableDrafts.length}）` : ''}`}
        onClose={() => setDraftsOpen(false)}
        className="trada-contract-drafts-modal"
      >
        {draftsLoading && drafts.length === 0 ? (
          <LoadingState message="正在加载草稿…" />
        ) : editableDrafts.length === 0 && completedDrafts.length === 0 ? (
          <EmptyState title="暂无草稿" message="未提交的合同内容会自动保存在这里，Richer、Pacta 与 Folio 之间同步共享。" />
        ) : (
          <div className="trada-contract-entry__drafts-list">
            {editableDrafts.map((draft) => {
              const kindLabel = CONTRACT_KIND_OPTIONS.find((o) => o.value === draft.contractKind)?.label ?? '合同'
              return (
                <article className="trada-contract-entry__draft-row" key={draft.id}>
                  <div>
                    <strong>{draft.title || '未命名合同草稿'}</strong>
                    <span>{kindLabel}</span>
                    <small>最近编辑：{formatEditedAt(draft.updatedAt)}</small>
                  </div>
                  <PageActions>
                    <Button variant="primary" icon={<FilePenLine size={14} />} onClick={() => handleResumeDraft(draft)}>
                      继续填写
                    </Button>
                    <Button
                      variant="danger-subtle"
                      disabled={archivingId === draft.id}
                      icon={<Archive size={14} />}
                      onClick={() => void handleArchiveDraft(draft)}
                    >
                      移除
                    </Button>
                  </PageActions>
                </article>
              )
            })}
            {completedDrafts.map((draft) => (
              <article className="trada-contract-entry__draft-row" key={draft.id}>
                <div>
                  <strong>{draft.title || '已提交合同'}（已提交）</strong>
                  <small>提交时间：{formatEditedAt(draft.updatedAt)}</small>
                </div>
                {draft.completedContractId && onOpenExistingContract ? (
                  <Button
                    icon={<CheckCircle2 size={14} />}
                    onClick={() => {
                      setDraftsOpen(false)
                      onOpenExistingContract(draft.completedContractId!)
                    }}
                  >
                    查看合同
                  </Button>
                ) : null}
              </article>
            ))}
          </div>
        )}
        <ModalActions align="end">
          <Button icon={<RefreshCw size={14} />} onClick={() => void loadDraftsSilently()}>
            刷新
          </Button>
          <Button onClick={() => setDraftsOpen(false)}>关闭</Button>
        </ModalActions>
      </Modal>

      {confirmDialog}
    </Page>
  )
}
