import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { Archive, CheckCircle2, FilePenLine, FileText, RefreshCw } from "lucide-react"
import { isReadOnlyPreviewActive } from "@trada/shared/browserTransport"
import { Button } from "@trada/ui/controls"
import { PageActions } from "@trada/ui/layout"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { WorkspaceTabsPage } from "@trada/ui/workspaceTabs"
import {
  type Bootstrap,
  type BusinessPortfolio,
  type TradeDeal,
} from "../api"
import { inputDraftApi, type InputDraft, type InputDraftFormKind } from "../inputDraftApi"
import { notify } from "../toast"
import { selectionFromInputDraft } from "../workflowDraftState"
import { WorkflowModalContent } from "../workflows/WorkflowModalContent"
import type { Selection } from "../workflowTypes"
import {
  dealProjectName,
  errorMessage,
  type BusinessMapTab,
  type View,
} from "../workspaceModel"

type EntryTab = "register" | "drafts"

const FORM_KIND_LABELS: Record<InputDraftFormKind, string> = {
  trade_deal: "业务项目",
  legal_contract: "合同电子档",
  execution_basis: "执行依据",
  execution: "订单登记",
  freight: "运费登记",
  other_cost: "项目费用",
  settlement: "对账",
  attachment_note: "附件说明",
}

function formatEditedAt(value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime())
    ? value
    : new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(parsed)
}

function labelForDraft(draft: InputDraft, boot: Bootstrap) {
  const contractNumber = draft.formKind === "legal_contract" && typeof draft.fields.contractNumber === "string"
    ? draft.fields.contractNumber
    : ""
  if (!draft.dealId) return [contractNumber, "未选择业务项目"].filter(Boolean).join(" · ")
  const deal = boot.deals.find(item => item.id === draft.dealId)
  return deal
    ? [contractNumber, deal.customerGroupName, dealProjectName(deal), deal.code].filter(Boolean).join(" · ")
    : `项目 ${draft.dealId}`
}

export function BusinessEntryView({
  boot,
  onOpen,
  onResumeDraft,
  onViewCompletedDraft,
  onContractRegistered,
  onBusinessPortfolioCreated,
  onDealCreated,
  onNavigate,
  onReload,
  actions,
  notices,
}: {
  boot: Bootstrap
  onOpen: (selection: Selection) => void
  onResumeDraft: (draft: InputDraft) => void
  onViewCompletedDraft: (draft: InputDraft) => void
  onContractRegistered: (draft: InputDraft) => void
  onBusinessPortfolioCreated: (portfolio: BusinessPortfolio) => void
  onDealCreated: (deal: TradeDeal) => void
  onNavigate?: (view: View) => void
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void
  onReload: () => void
  actions?: ReactNode
  notices?: ReactNode
}) {
  const readOnlyPreview = isReadOnlyPreviewActive()
  const [entryTab, setEntryTab] = useState<EntryTab>("register")
  const [inlineSessionKey, setInlineSessionKey] = useState(0)
  const [inlineSelection, setInlineSelection] = useState<Selection>({
    kind: "legalContract",
    contractDirection: "purchase",
  })
  const [drafts, setDrafts] = useState<InputDraft[]>([])
  const [draftsLoading, setDraftsLoading] = useState(!readOnlyPreview)
  const [draftsError, setDraftsError] = useState("")
  const [archivingId, setArchivingId] = useState<string | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()

  const loadDrafts = useCallback((signal?: AbortSignal) => {
    if (readOnlyPreview) {
      setDrafts([])
      setDraftsLoading(false)
      setDraftsError("")
      return Promise.resolve()
    }
    setDraftsLoading(true)
    setDraftsError("")
    return inputDraftApi.list({ includeCompleted: true }, signal).then(rows => {
      setDrafts(rows.filter(row => row.status === "editing" || row.status === "submitting" || row.status === "completed"))
    }).catch(cause => {
      if (signal?.aborted) return
      setDraftsError(errorMessage(cause))
    }).finally(() => {
      if (!signal?.aborted) setDraftsLoading(false)
    })
  }, [readOnlyPreview])

  useEffect(() => {
    const controller = new AbortController()
    void loadDrafts(controller.signal)
    return () => controller.abort()
  }, [loadDrafts, boot.legalContracts.length])

  const editableDrafts = useMemo(
    () => drafts.filter(draft => draft.status === "editing" || draft.status === "submitting"),
    [drafts],
  )
  const completedDrafts = useMemo(
    () => drafts.filter(draft => draft.status === "completed" && draft.completedResourceType && draft.completedResourceId).slice(0, 8),
    [drafts],
  )

  const resetInlineContract = useCallback(() => {
    setInlineSelection({ kind: "legalContract", contractDirection: "purchase" })
    setInlineSessionKey(current => current + 1)
    void loadDrafts()
  }, [loadDrafts])

  const handleResumeDraft = (draft: InputDraft) => {
    try {
      const next = selectionFromInputDraft(draft, boot)
      if (next.kind === "legalContract" && !readOnlyPreview && boot.capabilities.manageContracts) {
        setInlineSelection(next)
        setEntryTab("register")
        return
      }
      onResumeDraft(draft)
    } catch (cause) {
      notify(errorMessage(cause), "error")
    }
  }

  const archiveDraft = async (draft: InputDraft) => {
    const accepted = await confirm({
      title: "移除这份草稿？",
      message: "将停止显示这份未完成草稿。不会删除任何正式业务或附件历史。",
      impact: [FORM_KIND_LABELS[draft.formKind], labelForDraft(draft, boot)],
      confirmLabel: "移除草稿",
    })
    if (!accepted) return
    setArchivingId(draft.id)
    try {
      await inputDraftApi.archive(draft.id, { expectedVersion: draft.version })
      setDrafts(current => current.filter(item => item.id !== draft.id))
      if (inlineSelection.inputDraftId === draft.id) resetInlineContract()
    } catch (cause) {
      setDraftsError(errorMessage(cause))
    } finally {
      setArchivingId(current => current === draft.id ? null : current)
    }
  }

  const tabs = useMemo(() => [
    { value: "register" as const, label: "登记合同" },
    {
      value: "drafts" as const,
      label: editableDrafts.length ? `待续填草稿（${editableDrafts.length}）` : "待续填草稿",
    },
  ], [editableDrafts.length])

  const headerActions = (
    <PageActions>
      {onNavigate ? (
        <Button icon={<FileText size={15} />} onClick={() => onNavigate("globalLedger")}>
          前往合同管理（{boot.legalContracts.length}）
        </Button>
      ) : null}
      {actions}
    </PageActions>
  )

  return (
    <WorkspaceTabsPage
      title="登记合同"
      label="合同登记视图"
      options={tabs}
      value={entryTab}
      onChange={setEntryTab}
      actions={headerActions}
      beforeTabs={notices}
    >
      {entryTab === "register" ? (
        readOnlyPreview ? (
          <EmptyState
            title="只读预览模式不支持登记合同"
            message="退出只读预览后可直接登记合同电子档，当前可前往「合同管理」查看全部合同。"
          />
        ) : !boot.capabilities.manageContracts ? (
          <EmptyState
            title="当前账号暂无合同登记权限"
            message="如需登记合同电子档，请联系管理员开通合同管理权限。"
          />
        ) : (
          <WorkflowModalContent
            key={`inline-entry:${inlineSessionKey}:${inlineSelection.inputDraftId ?? "new"}`}
            inline
            boot={boot}
            selection={inlineSelection}
            onClose={resetInlineContract}
            onOpenContract={(contract) => onOpen({ kind: "contractDetails", contract })}
            onBusinessPortfolioCreated={onBusinessPortfolioCreated}
            onDealCreated={onDealCreated}
            onDraftPersisted={() => {
              void loadDrafts()
            }}
            onContractRegistered={(draft) => {
              resetInlineContract()
              onContractRegistered(draft)
            }}
            onSwitchContractDirection={(direction) => {
              setInlineSelection(current => ({
                ...current,
                inputDraftId: undefined,
                inputDraftBaseVersion: undefined,
                contractDirection: direction,
              }))
            }}
            onSaved={(message, tone = "success") => {
              if (message) notify(message, tone)
              resetInlineContract()
              onReload()
            }}
          />
        )
      ) : null}

      {entryTab === "drafts" ? (
        <Panel
          title={`我的待续填草稿${editableDrafts.length ? `（${editableDrafts.length}）` : ""}`}
          titleHint="未录完的合同会自动保存在草稿里，点「继续填写」会直接回到登记页面接着填；已提交的合同请前往「合同管理」统一查看与维护。"
          actions={!readOnlyPreview ? <Button icon={<RefreshCw size={14} />} onClick={() => void loadDrafts()}>刷新草稿</Button> : undefined}
        >
          {readOnlyPreview ? (
            <EmptyState title="只读预览模式不展示私人草稿" message="退出只读预览后可查看并续填本账号的录入草稿。" />
          ) : draftsLoading ? (
            <LoadingState message="正在加载待续填草稿…" />
          ) : draftsError ? (
            <ErrorState message={draftsError} action={<Button onClick={() => void loadDrafts()}>重试</Button>} />
          ) : !editableDrafts.length && !completedDrafts.length ? (
            <EmptyState title="暂无待续填草稿" message="在「登记合同」中填写一半或保存草稿的内容会出现在这里，方便下次接着填。" />
          ) : (
            <div className="richer-input-draft-list__rows">
              {editableDrafts.map(draft => (
                <article className="richer-input-draft-row" key={draft.id}>
                  <div>
                    <strong>{FORM_KIND_LABELS[draft.formKind]}</strong>
                    <span>{labelForDraft(draft, boot)}</span>
                    <small>最近编辑：{formatEditedAt(draft.updatedAt)}</small>
                  </div>
                  {draft.status === "submitting" ? (
                    <p className="richer-input-draft-row__submitting">正在提交，请稍候…</p>
                  ) : (
                    <PageActions>
                      <Button variant="primary" icon={<FilePenLine size={15} />} onClick={() => handleResumeDraft(draft)}>继续填写</Button>
                      <Button variant="danger" disabled={archivingId === draft.id} icon={<Archive size={15} />} onClick={() => void archiveDraft(draft)}>移除</Button>
                    </PageActions>
                  )}
                </article>
              ))}
              {completedDrafts.map(draft => (
                <article className="richer-input-draft-row richer-input-draft-row--completed" key={draft.id}>
                  <div>
                    <strong>{FORM_KIND_LABELS[draft.formKind]}（已提交）</strong>
                    <span>{labelForDraft(draft, boot)}</span>
                    <small>提交时间：{formatEditedAt(draft.updatedAt)}</small>
                  </div>
                  <PageActions>
                    <Button icon={<CheckCircle2 size={15} />} onClick={() => onViewCompletedDraft(draft)}>查看电子档</Button>
                  </PageActions>
                </article>
              ))}
            </div>
          )}
        </Panel>
      ) : null}

      {confirmDialog}
    </WorkspaceTabsPage>
  )
}
