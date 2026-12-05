import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, CheckCircle2, FilePenLine, RefreshCw } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button } from '@trada/ui/controls'
import { formatDateTime } from '@trada/ui/format'
import { PageActions } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import {
  createContractEditorApi,
  readCachedContractEditorBootstrap,
  readCachedContractEditorDrafts,
  writeCachedContractEditorBootstrap,
  writeCachedContractEditorDrafts,
  type ContractEditorBootstrap,
  type ContractEditorContract,
  type ContractEditorDraft,
} from './api'
import { ContractEntryForm } from './ContractEntryForm'
import {
  CONTRACT_KIND_OPTIONS,
  createEmptyContractForm,
  formatContractEntryTabLabel,
  formStateFromDraftPayload,
  isContractFormMeaningful,
  type ContractFormState,
} from './model'

function formatEditedAt(value: string) {
  return formatDateTime(value, { timeZone: 'Asia/Shanghai' })
}

interface ContractEntryTab {
  tabId: string
  sequence: number
  form: ContractFormState
  baselineSnapshot: string
  draftId: string | null
  lastSavedSnapshot: string
  sessionKey: number
}

function createBlankEntryTab(tabId: string, sequence: number): ContractEntryTab {
  const form = createEmptyContractForm('purchase')
  return {
    tabId,
    sequence,
    form,
    baselineSnapshot: JSON.stringify(form),
    draftId: null,
    lastSavedSnapshot: '',
    sessionKey: 0,
  }
}

function nextTabSequence(tabs: readonly ContractEntryTab[]): number {
  let maxSeq = 0
  for (const tab of tabs) {
    if (tab.sequence > maxSeq) maxSeq = tab.sequence
  }
  return maxSeq + 1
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

  const [bootstrap, setBootstrap] = useState<ContractEditorBootstrap | null>(() =>
    readCachedContractEditorBootstrap(apiBasePath),
  )
  const [loading, setLoading] = useState(() => readCachedContractEditorBootstrap(apiBasePath) === null)
  const [loadError, setLoadError] = useState('')

  const tabIdCounterRef = useRef(1)
  const [tabs, setTabs] = useState<ContractEntryTab[]>(() => [createBlankEntryTab('entry-tab-1', 1)])
  const [activeTabId, setActiveTabId] = useState<string>('entry-tab-1')

  const [drafts, setDrafts] = useState<ContractEditorDraft[]>(() =>
    readOnlyPreview ? [] : (readCachedContractEditorDrafts(apiBasePath) ?? []),
  )
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [draftsLoading, setDraftsLoading] = useState(false)
  const [archivingId, setArchivingId] = useState<string | null>(null)

  const tabsRef = useRef(tabs)
  const bootstrapRef = useRef(bootstrap)
  useEffect(() => {
    tabsRef.current = tabs
    bootstrapRef.current = bootstrap
  }, [tabs, bootstrap])

  const autosaveTimersRef = useRef<Map<string, number>>(new Map())
  const autosavePendingSnapshotRef = useRef<Map<string, string>>(new Map())
  const autosaveInFlightRef = useRef<Set<string>>(new Set())

  const clearTabAutosaveTimer = useCallback((tabId: string) => {
    const timer = autosaveTimersRef.current.get(tabId)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      autosaveTimersRef.current.delete(tabId)
    }
    autosavePendingSnapshotRef.current.delete(tabId)
  }, [])

  useEffect(
    () => () => {
      for (const timer of autosaveTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      autosaveTimersRef.current.clear()
      autosavePendingSnapshotRef.current.clear()
    },
    [],
  )

  const loadBootstrap = useCallback(async () => {
    if (!bootstrapRef.current) setLoading(true)
    setLoadError('')
    try {
      const data = await api.bootstrap()
      writeCachedContractEditorBootstrap(apiBasePath, data)
      setBootstrap(data)
    } catch (cause) {
      if (!bootstrapRef.current) {
        setLoadError(cause instanceof Error ? cause.message : '加载合同录入环境失败')
      }
    } finally {
      setLoading(false)
    }
  }, [api, apiBasePath])

  // Silent draft list refresh: never pop toast or inline error banners outside the drafts modal.
  const loadDraftsSilently = useCallback(async () => {
    if (readOnlyPreview) {
      setDrafts([])
      return
    }
    setDraftsLoading(true)
    try {
      const res = await api.listDrafts()
      writeCachedContractEditorDrafts(apiBasePath, res.drafts)
      setDrafts(res.drafts)
    } catch {
      // Intentionally silent per UX spec: do not interrupt form editing with draft refresh failures.
    } finally {
      setDraftsLoading(false)
    }
  }, [api, apiBasePath, readOnlyPreview])

  useEffect(() => {
    void loadBootstrap()
    void loadDraftsSilently()
  }, [loadBootstrap, loadDraftsSilently])

  // Silent per-tab background autosave for meaningful unsaved drafts (isolated per tabId to prevent cross-talk).
  useEffect(() => {
    if (readOnlyPreview || !bootstrap?.permissions.canCreate) return

    const liveTabIds = new Set(tabs.map((t) => t.tabId))
    for (const scheduledTabId of [...autosaveTimersRef.current.keys()]) {
      if (!liveTabIds.has(scheduledTabId)) {
        clearTabAutosaveTimer(scheduledTabId)
      }
    }

    for (const tab of tabs) {
      if (!isContractFormMeaningful(tab.form)) {
        clearTabAutosaveTimer(tab.tabId)
        continue
      }
      const snapshot = JSON.stringify(tab.form)
      if (snapshot === tab.lastSavedSnapshot) {
        clearTabAutosaveTimer(tab.tabId)
        continue
      }
      if (autosavePendingSnapshotRef.current.get(tab.tabId) === snapshot) {
        continue
      }

      clearTabAutosaveTimer(tab.tabId)
      autosavePendingSnapshotRef.current.set(tab.tabId, snapshot)
      const tabId = tab.tabId

      const timer = window.setTimeout(() => {
        autosaveTimersRef.current.delete(tabId)
        autosavePendingSnapshotRef.current.delete(tabId)

        if (autosaveInFlightRef.current.has(tabId)) return
        const currentTab = tabsRef.current.find((t) => t.tabId === tabId)
        const currentBootstrap = bootstrapRef.current
        if (!currentTab || !currentBootstrap?.permissions.canCreate) return
        if (!isContractFormMeaningful(currentTab.form)) return

        const latestSnapshot = JSON.stringify(currentTab.form)
        if (latestSnapshot === currentTab.lastSavedSnapshot) return

        const capturedSessionKey = currentTab.sessionKey
        autosaveInFlightRef.current.add(tabId)

        const draftTitle =
          currentTab.form.title.trim() ||
          currentBootstrap.entities.find((e) => e.id === currentTab.form.counterpartyEntityId)?.name ||
          '未命名合同草稿'

        void api
          .saveDraft({
            id: currentTab.draftId,
            title: draftTitle,
            contractKind: currentTab.form.contractKind,
            payload: currentTab.form as unknown as Record<string, unknown>,
          })
          .then((res) => {
            setTabs((prev) =>
              prev.map((t) =>
                t.tabId === tabId && t.sessionKey === capturedSessionKey
                  ? { ...t, draftId: res.draft.id, lastSavedSnapshot: latestSnapshot }
                  : t,
              ),
            )
            setDrafts((current) => [res.draft, ...current.filter((d) => d.id !== res.draft.id)])
          })
          .catch(() => {
            // Intentionally silent per UX spec.
          })
          .finally(() => {
            autosaveInFlightRef.current.delete(tabId)
          })
      }, 1200)

      autosaveTimersRef.current.set(tabId, timer)
    }
  }, [api, bootstrap, clearTabAutosaveTimer, readOnlyPreview, tabs])

  const editableDrafts = useMemo(() => drafts.filter((d) => d.status === 'editing'), [drafts])
  const completedDrafts = useMemo(() => drafts.filter((d) => d.status === 'completed').slice(0, 8), [drafts])

  const isTabDirty = useCallback(
    (tab: ContractEntryTab) => JSON.stringify(tab.form) !== tab.baselineSnapshot,
    [],
  )

  const updateTabForm = useCallback(
    (tabId: string, updater: ContractFormState | ((prev: ContractFormState) => ContractFormState)) => {
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.tabId !== tabId) return tab
          const nextForm = typeof updater === 'function' ? updater(tab.form) : updater
          return { ...tab, form: nextForm }
        }),
      )
    },
    [],
  )

  const resetTab = useCallback(
    (tabId: string) => {
      clearTabAutosaveTimer(tabId)
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.tabId !== tabId) return tab
          const nextForm = createEmptyContractForm('purchase')
          return {
            ...tab,
            form: nextForm,
            baselineSnapshot: JSON.stringify(nextForm),
            draftId: null,
            lastSavedSnapshot: '',
            sessionKey: tab.sessionKey + 1,
          }
        }),
      )
    },
    [clearTabAutosaveTimer],
  )

  const handleAddTab = useCallback(() => {
    tabIdCounterRef.current += 1
    const nextId = `entry-tab-${tabIdCounterRef.current}`
    setTabs((prev) => {
      const seq = nextTabSequence(prev)
      return [...prev, createBlankEntryTab(nextId, seq)]
    })
    setActiveTabId(nextId)
  }, [])

  const removeTabNow = useCallback(
    (tabId: string) => {
      clearTabAutosaveTimer(tabId)
      const currentTabs = tabsRef.current
      if (currentTabs.length <= 1) {
        resetTab(tabId)
        return
      }
      const idx = currentTabs.findIndex((t) => t.tabId === tabId)
      const remaining = currentTabs.filter((t) => t.tabId !== tabId)
      setTabs(remaining)
      if (activeTabId === tabId) {
        const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]
        if (fallback) setActiveTabId(fallback.tabId)
      }
    },
    [activeTabId, clearTabAutosaveTimer, resetTab],
  )

  const handleCloseTab = async (tabId: string) => {
    const target = tabs.find((t) => t.tabId === tabId)
    if (!target || tabs.length <= 1) return

    if (isTabDirty(target)) {
      const tabLabel = formatContractEntryTabLabel(target.form, {
        nextCode: bootstrap?.nextCode,
        sequence: target.sequence,
      })
      const ok = await confirm({
        title: '关闭未保存的合同录入？',
        message: target.draftId
          ? '该标签内有尚未提交的合同内容，关闭后可从右上角「草稿」中继续填写已自动保存的部分。'
          : '该标签内有尚未保存的合同内容，关闭标签将丢弃当前已填写的数据。',
        impact: [tabLabel],
        confirmLabel: '放弃内容并关闭',
      })
      if (!ok) return
    }

    removeTabNow(tabId)
  }

  const handleResumeDraft = (draft: ContractEditorDraft) => {
    // If this draft is already open in a tab, focus that tab directly to avoid duplicate editing.
    const existingTab = tabs.find((t) => t.draftId === draft.id)
    if (existingTab) {
      setActiveTabId(existingTab.tabId)
      setDraftsOpen(false)
      return
    }

    const restored = formStateFromDraftPayload(draft.payload)
    const snapshot = JSON.stringify(restored)
    const currentActive = tabs.find((t) => t.tabId === activeTabId)
    const canReuseActive =
      currentActive && !currentActive.draftId && !isContractFormMeaningful(currentActive.form)

    if (canReuseActive && currentActive) {
      clearTabAutosaveTimer(currentActive.tabId)
      setTabs((prev) =>
        prev.map((tab) =>
          tab.tabId === currentActive.tabId
            ? {
                ...tab,
                form: restored,
                baselineSnapshot: snapshot,
                draftId: draft.id,
                lastSavedSnapshot: snapshot,
                sessionKey: tab.sessionKey + 1,
              }
            : tab,
        ),
      )
    } else {
      tabIdCounterRef.current += 1
      const nextId = `entry-tab-${tabIdCounterRef.current}`
      setTabs((prev) => [
        ...prev,
        {
          tabId: nextId,
          sequence: nextTabSequence(prev),
          form: restored,
          baselineSnapshot: snapshot,
          draftId: draft.id,
          lastSavedSnapshot: snapshot,
          sessionKey: 0,
        },
      ])
      setActiveTabId(nextId)
    }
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
      const boundTab = tabsRef.current.find((t) => t.draftId === draft.id)
      if (boundTab) {
        if (tabsRef.current.length <= 1) {
          resetTab(boundTab.tabId)
        } else {
          removeTabNow(boundTab.tabId)
        }
      }
    } catch {
      // Silent outside confirmation
    } finally {
      setArchivingId((cur) => (cur === draft.id ? null : cur))
    }
  }

  const canRenderWorkspace =
    Boolean(bootstrap) && !loadError && !readOnlyPreview && Boolean(bootstrap?.permissions.canCreate)

  const tabOptions = useMemo<WorkspaceTab<string>[]>(
    () =>
      tabs.map((tab) => ({
        value: tab.tabId,
        label: formatContractEntryTabLabel(tab.form, {
          nextCode: bootstrap?.nextCode,
          sequence: tab.sequence,
        }),
        closable: tabs.length > 1,
        dirty: isTabDirty(tab),
      })),
    [bootstrap?.nextCode, isTabDirty, tabs],
  )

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
    <>
      {canRenderWorkspace ? (
        <DocumentTabsBar
          label="合同录入标签"
          options={tabOptions}
          value={activeTabId}
          onChange={setActiveTabId}
          onCloseTab={(tabId) => void handleCloseTab(tabId)}
          onAddTab={handleAddTab}
          addTabLabel="新建合同录入"
          actions={headerActions}
        />
      ) : null}

      <Page title="合同录入">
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
          tabs.map((tab) => {
            const isCurrent = tab.tabId === activeTabId
            return (
              <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
                <ContractEntryForm
                  key={`${tab.tabId}-${tab.sessionKey}`}
                  api={api}
                  bootstrap={bootstrap}
                  formState={tab.form}
                  onFormStateChange={(updater) => updateTabForm(tab.tabId, updater)}
                  draftId={tab.draftId}
                  onReset={() => resetTab(tab.tabId)}
                  onOpenDuplicateContract={(dup) => onOpenExistingContract?.(dup.id)}
                  onSaved={(contract) => {
                    onNotify?.(`已保存合同 ${contract.code}（${contract.title}）`, 'success')
                    removeTabNow(tab.tabId)
                    void loadBootstrap()
                    void loadDraftsSilently()
                    onContractSaved?.(contract)
                  }}
                />
              </div>
            )
          })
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
    </>
  )
}
