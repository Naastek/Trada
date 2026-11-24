import { useCallback, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react"
import { Archive, CheckCircle2, FilePenLine, RefreshCw } from "lucide-react"
import { isReadOnlyPreviewActive } from "@trada/shared/browserTransport"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button, TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { PageActions } from "@trada/ui/layout"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { WorkspaceTabsPage } from "@trada/ui/workspaceTabs"
import {
  richerApi,
  type Bootstrap,
  type BusinessPortfolio,
  type LegalContract,
  type TradeDeal,
} from "../api"
import { Status, Table } from "../components/WorkspacePrimitives"
import { inputDraftApi, type InputDraft, type InputDraftFormKind } from "../inputDraftApi"
import { notify } from "../toast"
import { selectionFromInputDraft } from "../workflowDraftState"
import { WorkflowModalContent } from "../workflows/WorkflowModalContent"
import type { Selection } from "../workflowTypes"
import {
  dealBusinessPath,
  errorMessage,
  formatAmount,
  formatBusinessDate,
  formatQuantity,
  hasCompleteCommercialTerms,
  labelOfParty,
  labelOfProduct,
  type BusinessMapTab,
} from "../workspaceModel"

type EntryTab = "register" | "drafts" | "contracts"

const FORM_KIND_LABELS: Record<InputDraftFormKind, string> = {
  trade_deal: "新建业务",
  legal_contract: "合同电子档",
  execution_basis: "执行依据",
  execution: "订单登记",
  freight: "运费登记",
  other_cost: "其他费用",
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
  if (!draft.dealId) return [contractNumber, "未关联具体业务"].filter(Boolean).join(" · ")
  const deal = boot.deals.find(item => item.id === draft.dealId)
  return deal
    ? [contractNumber, deal.customerGroupName, deal.businessPortfolioName, deal.code, deal.productName].filter(Boolean).join("，")
    : `业务 ${draft.dealId}`
}

function contractAmountText(contract: LegalContract) {
  if (!contract.currency) return "—"
  if (contract.pricingMode === "total_amount") return formatAmount(contract.totalAmount, contract.currency)
  if (!contract.quantity || !contract.unitPrice) return "—"
  const total = Number(contract.quantity) * Number(contract.unitPrice)
  return Number.isFinite(total) ? formatAmount(total.toFixed(2), contract.currency) : "—"
}

function taxLabel(contract: LegalContract) {
  if (!contract.taxBasis && contract.taxRate === null) return "未填税率"
  const basis = contract.taxBasis === "tax_inclusive" ? "含税" : contract.taxBasis === "tax_exclusive" ? "不含税" : "税口径待补"
  return contract.taxRate !== null ? `${basis} ${contract.taxRate}%` : `${basis}（缺税率）`
}

function contractProductsText(boot: Bootstrap, contract: LegalContract, deal?: TradeDeal) {
  const names = (contract.productIds ?? [])
    .map(id => labelOfProduct(boot.products, id))
    .filter((name): name is string => Boolean(name))
  if (names.length) return names.join("、")
  return deal?.productName ?? deal?.category ?? "—"
}

export function BusinessEntryView({
  boot,
  onOpen,
  onResumeDraft,
  onViewCompletedDraft,
  onContractRegistered,
  onBusinessPortfolioCreated,
  onDealCreated,
  onNavigateToBusinessDeal,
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
  const [directionFilter, setDirectionFilter] = useState<"" | "purchase" | "sale">("")
  const [statusFilter, setStatusFilter] = useState<"" | "draft" | "gaps">("")
  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())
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

  const mainDocContractIds = useMemo(() => new Set(
    boot.documents
      .filter(doc => doc.linkedType === "legal_contract" && doc.documentKind === "main_contract" && doc.isCurrent)
      .map(doc => doc.linkedId),
  ), [boot.documents])

  const activeContracts = useMemo(() => {
    const dealsById = new Map(boot.deals.map(deal => [deal.id, deal]))
    return boot.legalContracts
      .filter(contract => contract.status === "draft" || contract.status === "effective")
      .map(contract => {
        const deal = dealsById.get(contract.dealId)
        const hasMainDoc = mainDocContractIds.has(contract.id)
        const commercialComplete = contract.contractStructure === "framework" || hasCompleteCommercialTerms(contract)
        const gaps: string[] = []
        if (!hasMainDoc) gaps.push("缺合同签件")
        if (contract.contractStructure === "framework") {
          if (!contract.quantity) gaps.push("框架缺数量")
          if (!contract.executionStartDate && !contract.effectiveDate) gaps.push("框架缺日期")
        } else if (!commercialComplete) {
          gaps.push("条款待补全")
        }
        if (contract.paymentDays === null) gaps.push("缺账期")
        if (contract.taxRate === null) gaps.push("缺税率")
        return { contract, deal, hasMainDoc, commercialComplete, gaps }
      })
      .filter(({ contract, deal, gaps }) => {
        if (directionFilter && contract.direction !== directionFilter) return false
        if (statusFilter === "draft" && contract.status !== "draft") return false
        if (statusFilter === "gaps" && gaps.length === 0) return false
        if (!deferredQuery) return true
        const haystack = [
          contract.contractNumber,
          deal?.code,
          deal?.customerGroupName,
          deal?.productName,
          labelOfParty(boot.parties, contract.partyId),
          contractProductsText(boot, contract, deal),
        ].filter(Boolean).join(" ").toLowerCase()
        return haystack.includes(deferredQuery)
      })
      .sort((left, right) => right.contract.updatedAt.localeCompare(left.contract.updatedAt))
  }, [boot, deferredQuery, directionFilter, mainDocContractIds, statusFilter])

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

  const activateContract = async (contract: LegalContract) => {
    const accepted = await confirm({
      title: "确认合同核对生效",
      message: `确定合同“${contract.contractNumber}”已核对完成并进入正式台账吗？`,
      impact: ["生效后将在资金与利润、合同台账中标记为已生效合同。"],
      confirmLabel: "确认生效",
    })
    if (!accepted) return
    try {
      await richerApi.activateLegalContract(contract.id)
      notify("合同已核对生效", "success")
      onReload()
    } catch (cause) {
      notify(errorMessage(cause), "error")
    }
  }

  const tabs = useMemo(() => [
    { value: "register" as const, label: "登记合同" },
    {
      value: "drafts" as const,
      label: editableDrafts.length ? `待续填草稿（${editableDrafts.length}）` : "待续填草稿",
    },
    { value: "contracts" as const, label: `已登记合同（${activeContracts.length}）` },
  ], [activeContracts.length, editableDrafts.length])

  return (
    <WorkspaceTabsPage
      title="登记合同"
      label="合同登记视图"
      options={tabs}
      value={entryTab}
      onChange={setEntryTab}
      actions={actions}
      beforeTabs={notices}
    >
      {entryTab === "register" ? (
        readOnlyPreview ? (
          <EmptyState
            title="只读预览模式不支持登记合同"
            message="退出只读预览后可直接登记合同电子档，当前可切换至「已登记合同」查看。"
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
          titleHint="未录完的合同会自动保存在草稿里，点「继续填写」会直接回到登记页面接着填；刚提交成功的记录也可直接点开电子档。"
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

      {entryTab === "contracts" ? (
        <Panel
          title={`已登记合同（${activeContracts.length}）`}
          titleHint="集中核对已录入的采购与销售合同，快速补全签件、税率、账期或履行日期。"
          actions={
            <div className="richer-analysis-tools">
              <SearchField clearable ariaLabel="搜索已登记合同" placeholder="搜合同号、客户、产品" value={query} onValueChange={setQuery} />
              <ChoiceSelectControl
                label="方向"
                allLabel="全部方向"
                options={[{ value: "purchase", label: "采购合同" }, { value: "sale", label: "销售合同" }]}
                selectedValues={directionFilter ? [directionFilter] : []}
                onSelectedValuesChange={values => setDirectionFilter((values[0] as "" | "purchase" | "sale") ?? "")}
                sortOptions={false}
              />
              <ChoiceSelectControl
                label="核对状态"
                allLabel="全部状态"
                options={[{ value: "draft", label: "仅待核对草稿" }, { value: "gaps", label: "仅存在缺口" }]}
                selectedValues={statusFilter ? [statusFilter] : []}
                onSelectedValuesChange={values => setStatusFilter((values[0] as "" | "draft" | "gaps") ?? "")}
                sortOptions={false}
              />
            </div>
          }
        >
          {activeContracts.length ? (
            <Table label="已登记合同清单">
              <thead>
                <tr>
                  <th>合同 / 方向</th>
                  <th>所属业务与往来方</th>
                  <th>产品与数量</th>
                  <th>金额 / 税率</th>
                  <th>账期与履行日期</th>
                  <th>状态与缺口</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {activeContracts.map(({ contract, deal, hasMainDoc, commercialComplete, gaps }) => (
                  <tr key={contract.id}>
                    <td>
                      <TextAction onClick={() => onOpen({ kind: "contractDetails", contract })}>
                        <strong>{contract.contractNumber}</strong>
                      </TextAction>
                      <div className="richer-cell-muted">
                        {contract.direction === "purchase" ? "采购" : "销售"} · {contract.contractStructure === "framework" ? "框架合同" : "完整合同"}
                      </div>
                    </td>
                    <td>
                      <div>{deal ? dealBusinessPath(boot, deal) : "业务不可见"}</div>
                      <div className="richer-cell-muted">{labelOfParty(boot.parties, contract.partyId)}</div>
                    </td>
                    <td>
                      <div>{contractProductsText(boot, contract, deal)}</div>
                      <div className="richer-cell-muted">
                        {contract.quantity && contract.quantityUnit ? `${formatQuantity(contract.quantity)} ${contract.quantityUnit}` : "数量待补"}
                      </div>
                    </td>
                    <td>
                      <div><strong>{contractAmountText(contract)}</strong></div>
                      <div className="richer-cell-muted">{taxLabel(contract)}</div>
                    </td>
                    <td>
                      <div>{contract.paymentDays !== null ? `账期 ${contract.paymentDays} 天` : "账期未填"}</div>
                      <div className="richer-cell-muted">
                        {contract.executionStartDate
                          ? `${formatBusinessDate(contract.executionStartDate)} ~ ${formatBusinessDate(contract.executionEndDate ?? undefined)}`
                          : contract.effectiveDate
                            ? `生效 ${formatBusinessDate(contract.effectiveDate)}`
                            : "日期未填"}
                      </div>
                    </td>
                    <td>
                      <div className="richer-attention-labels">
                        <Status tone={contract.status === "effective" ? "positive" : "warning"}>
                          {contract.status === "effective" ? "已生效" : "待核对"}
                        </Status>
                        {gaps.map(gap => <Status key={gap} tone="warning">{gap}</Status>)}
                      </div>
                    </td>
                    <td>
                      <div className="richer-row-actions">
                        {boot.capabilities.uploadDocuments && !hasMainDoc && !readOnlyPreview ? (
                          <TextAction onClick={() => onOpen({ kind: "contractFile", contract })}>上传签件</TextAction>
                        ) : null}
                        {boot.capabilities.manageContracts && contract.status === "draft" && !readOnlyPreview ? (
                          <TextAction onClick={() => onOpen({ kind: "contractRevision", contract })}>编辑条款</TextAction>
                        ) : null}
                        {boot.capabilities.manageContracts && contract.status === "draft" && hasMainDoc && commercialComplete && !readOnlyPreview ? (
                          <TextAction onClick={() => void activateContract(contract)}>核对生效</TextAction>
                        ) : null}
                        {deal ? (
                          <TextAction onClick={() => onNavigateToBusinessDeal(deal, "contracts")}>查看业务</TextAction>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title={query || directionFilter || statusFilter ? "没有匹配的合同" : "还没有已登记合同"}
              message={query || directionFilter || statusFilter ? "放宽搜索条件或筛选后再试。" : "切换至「登记合同」即可直接录入第一份合同电子档。"}
            />
          )}
        </Panel>
      ) : null}

      {confirmDialog}
    </WorkspaceTabsPage>
  )
}
