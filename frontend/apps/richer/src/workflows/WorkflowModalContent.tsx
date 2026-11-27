import { Checkbox } from "@trada/ui/checkbox";
import { Button,SegmentedControl } from "@trada/ui/controls";
import { CheckboxField,DisplayField,Field,FileInput,FormGrid,SearchField,SelectField,TextAreaField } from "@trada/ui/form";
import { Stack } from "@trada/ui/layout";
import { ScrollArea } from "@trada/ui/scrollArea";
import { EmptyState,ErrorState } from "@trada/ui/states";
import { Modal,ModalActions,Panel } from "@trada/ui/surfaces";
import { Plus,Sparkles,Trash2 } from "lucide-react";
import { ApiError,richerApi,type ContractRecognition,type LinkedType,type RecognitionDocumentType } from "../api";
import { DraftAttachmentPreview } from "../DraftAttachmentPreview";
import { DraftAttachments } from "../DraftAttachments";
import { FolioBindingDialog } from "../FolioBindingDialog";
import { FolioCreateModal } from "../FolioCreateModal";
import { folioReferenceLabel } from '../folioReferenceLabel';
import { type InputDraftAttachmentRole } from "../inputDraftApi";
import { InputDraftSaveStatus } from "../InputDraftList";
import { notify } from "../toast";
import { TRADE_TYPE_PRESETS, dealBusinessPath,dealDisplayName,dealProjectName,errorMessage,formatAmount,formatQuantity,labelOfDeal,labelOfOwner,labelOfParty } from "../workspaceModel";
import { BORNE_OPTIONS,COMMERCIAL_TERMS_SCOPE_OPTIONS,CONTRACT_DIRECTION_OPTIONS,CONTRACT_RECOGNITION_DATE_FIELDS,CONTRACT_RECOGNITION_FIELD_LABELS,CONTRACT_RECOGNITION_FORM_FIELDS,DOCUMENT_NATURE_OPTIONS,MAX_CONTRACT_RECOGNITION_FILE_BYTES,ORDER_RECOGNITION_FORM_FIELDS,PRICE_OPTIONS,RECOGNITION_CONFIDENCE_LABELS,RECOGNITION_DOCUMENT_TYPE_LABELS,RECOGNITION_DOCUMENT_TYPE_OPTIONS,RECOGNITION_INPUT_LABELS,TAX_OPTIONS,TRADE_TERM_OPTIONS,contractRecognitionFieldLabel,folioOptionSelection,paymentTermsLabel,recognizedContractEntries,tradeTermToPriceBasis } from "./workflowModalModel";
function summarizeContractRecognitionWarnings(warnings: string[], direction: "purchase" | "sale") {
  const grouped = new Map<string, string[]>();
  const remaining: string[] = [];
  for (const warning of warnings) {
    const match = warning.match(/^([A-Za-z]+) (?:的)?(缺少可核对的原文证据|识别值格式无效|原文证据过长)，已留空$/);
    const fieldName = match?.[1] as keyof ContractRecognition["fields"] | undefined;
    if (!match || !fieldName || !CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]) {
      remaining.push((Object.keys(CONTRACT_RECOGNITION_FIELD_LABELS) as Array<keyof ContractRecognition["fields"]>)
        .reduce((message, name) => message.replaceAll(name, contractRecognitionFieldLabel(name, direction)), warning)
        .replaceAll("directCostLabel", "其他费用项目")
        .replaceAll("directCostAmount", "其他费用金额"));
      continue;
    }
    const reason = match[2] === "缺少可核对的原文证据" ? "缺少原文证据" : match[2];
    grouped.set(reason, [...(grouped.get(reason) ?? []), contractRecognitionFieldLabel(fieldName, direction)]);
  }
  return [
    ...[...grouped.entries()].map(([reason, fields]) => `${reason}，已留空：${fields.join("、")}`),
    ...remaining,
  ];
}

import { InlineDealCreateModal, InlinePortfolioCreateModal } from "./InlineBusinessCreateModals";
import { useWorkflowModalContent } from "./useWorkflowModalContent";

export function WorkflowModalContent(props: Parameters<typeof useWorkflowModalContent>[0] & { inline?: boolean; onOpenFolioContract?: (target: { recordId?: string | null; code?: string | null }) => void }) {
  const { inline = false, onOpenFolioContract, ...hookProps } = props;
  const state = useWorkflowModalContent(hookProps);
  if (!state) return null;
  const { addContractLineRow, addingCategory, addingTaxRate, aiPopoverOpen, applyContractRecognition, applyExecutionOrderField, applyExecutionOrderRecognition, applyRecognizedField, beginRecognizedIdentityCreate, bindFolioDirect, boot, businessPortfolios, carrierOptionsWithFolio, changeRecognitionIdentityTarget, chooseContractDeal, chooseOwnEntity, chooseParty, clearFolioBinding, closeWorkflow, confirmDialog, confirmRecognizedIdentity, contractDealOptions, contractDocumentTypes, contractFiles, contractLineRows, contractProductEditor, contractRecognition, contractSaveStatus, createInlineCategory, creatingBusinessPortfolio, creatingDeal, currentDraftAttachments, customerGroupOptions, customerGroups, contractCustomerGroupHint, customerPartyOptions, dealOptions, deals, displayFolioCode, draftEnabled, duplicateContract, error, executionBasisOptions, executionOptions, executionOrderAppliedFields, executionOrderDirection, executionOrderFile, executionOrderRecognition, feedbackAction, file, folioBinding, folioBindingGeneration, folioCreate, form, groupContractDirection, groupContractSearch, handleInlineDealCreated, handleInlinePortfolioCreated, inlineQuantityUnitEditor, inlineSaving, inlineTaxRateEditor, inputDraft, isPerProductTerms, linkedOptions, missingContractField, newCategory, onOpenContract, openFolioCreateModal, ownEntityOptions, ownEntityOptionsWithFrozen, ownerOptions, pendingAttachmentCount, productOptions, products, quantityUnitOptions, recognitionApplied, recognitionAppliedFields, recognitionDirectCosts, recognitionError, recognitionFieldValues, recognitionIdentitySelections, recognitionIdentityTargets, recognitionPartyLabel, recognitionRequestIdRef, recognizeContract, recognizeExecutionOrder, recognizedIdentitySuggestions, recognizing, removeContractLineRow, removeDeal, save, saveContractSide, saving, selectedContractDeal, selectedContractLines, selectedContractProductIds, selectedDraftAttachment, selectedExecutionIds, selectedGroupContractIds, selectedPurchaseBasis, selection, set, setAiPopoverOpen, setContractDocumentTypes, setContractFiles, setContractRecognition, setCreatingBusinessPortfolio, setCreatingDeal, setCustomerGroups, setError, setExecutionOrderAppliedFields, setExecutionOrderDirection, setExecutionOrderFile, setExecutionOrderRecognition, setFeedbackAction, setFile, setFolioCreate, setForm, setGroupContractDirection, setGroupContractSearch, setNewCategory, setOwnEntities, setParties, setPendingAttachmentCount, setProducts, setRecognitionApplied, setRecognitionAppliedFields, setRecognitionDirectCosts, setRecognitionError, setRecognitionFieldValues, setRecognitionIdentitySelections, setRecognizing, setSaving, setSelectedExecutionIds, sharedContractDealId, supplierOptions, supplierOptionsWithFolio, switchCommercialTermsScope, switchContractDirection, taxRateOptions, title, toggleGroupContract, updateContractLineRow } = state;
  const createOwnEntityAction = boot.capabilities.manageMasterData ? {
    label: "新增我方主体",
    onSelect: () => openFolioCreateModal({
      table: "own_entities",
      onCreated: async (sourceId) => {
        setOwnEntities(await richerApi.ownEntities());
        set("ownEntityId")(sourceId);
        notify("我方主体已写入 Folio 并自动选中", "success");
      },
    }),
  } : undefined;
  const createSupplierAction = boot.capabilities.createParties ? {
    label: "新增供应商",
    onSelect: () => openFolioCreateModal({
      table: "parties",
      role: "供应商",
      onCreated: async (sourceId) => {
        setParties(await richerApi.parties());
        set("contractPartyId")(sourceId);
        notify("供应商已写入 Folio 并自动选中", "success");
      },
    }),
  } : undefined;
  const createCustomerAction = boot.capabilities.createParties ? {
    label: "新增客户",
    onSelect: () => openFolioCreateModal({
      table: "parties",
      role: "客户",
      onCreated: async (sourceId) => {
        setParties(await richerApi.parties());
        set("contractPartyId")(sourceId);
        notify("客户已写入 Folio 并自动选中", "success");
      },
    }),
  } : undefined;
  const contractCounterpartyField = form.contractDirection === "purchase"
    ? <SelectField label="供应商往来主体" required highlight={missingContractField("contractPartyId")} options={supplierOptionsWithFolio} value={form.contractPartyId} onChange={(value) => chooseParty(value, ["supplier"])} createAction={createSupplierAction} wrapOptionLabels />
    : <SelectField label="客户往来主体" required highlight={missingContractField("contractPartyId")} options={customerPartyOptions} value={form.contractPartyId} onChange={(value) => chooseParty(value, ["customer"])} createAction={createCustomerAction} wrapOptionLabels />;

  if (!selection.kind) return null;
  const modalTitle = selection.kind === "contractRevision" && selection.document
    ? "更新正式合同文件"
    : selection.kind === "contractRevision" && selection.contract?.status === "draft"
      ? "编辑合同草稿"
      : selection.kind === "contractRevision"
        ? "编辑正式合同"
        : selection.kind === "executionBasis" && selection.executionBasis
          ? "调整执行价格"
          : title[selection.kind];
  const supportsInlineContractAi = selection.kind === "legalContract" || (selection.kind === "contractRevision" && !selection.document && selection.contract?.status !== "draft");
  const suggestedDeals = (contractRecognition?.matches.suggestedDealIds ?? [])
    .map((id) => deals.find((item) => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const duplicateBanner = duplicateContract && (duplicateContract.legalContract || duplicateContract.folioContractId) ? (
    <div className="richer-coverage-note richer-coverage-note--warning" role="alert">
      <strong>该合同文件已归档（{duplicateContract.folioCode ?? duplicateContract.title ?? "已录入合同"}）</strong>
      <span>该合同已有记录，请勿重复登记。</span>
      {duplicateContract.legalContract && onOpenContract ? (
        <Button variant="secondary" onClick={() => onOpenContract(duplicateContract.legalContract!)}>打开已有合同</Button>
      ) : (duplicateContract.folioContractId || duplicateContract.folioCode) && onOpenFolioContract ? (
        <Button
          variant="secondary"
          onClick={() => onOpenFolioContract({ recordId: duplicateContract.folioContractId, code: duplicateContract.folioCode })}
        >
          查看 Folio 合同
        </Button>
      ) : null}
    </div>
  ) : null;
  const contractAiResultPanel = recognitionError || contractRecognition ? (
    <div className="richer-ai-recognition__panel" id="richer-ai-recognition-panel" aria-label="AI 识别结果">
      {recognitionError ? <div className="richer-ai-recognition__error" role="alert"><strong>识别未完成</strong><span>{recognitionError}</span></div> : null}
      {contractRecognition ? (() => {
        const recognizedFields = recognizedContractEntries(contractRecognition);
        const contractFillableFieldCount = recognizedFields.filter(([name]) => Boolean(CONTRACT_RECOGNITION_FORM_FIELDS[name])).length;
        const warnings = summarizeContractRecognitionWarnings(contractRecognition.warnings, contractRecognition.direction);
        return <div className="richer-ai-recognition__result">
          <div className="richer-ai-recognition__summary" role="status" aria-live="polite">
            <div>
              <strong>{RECOGNITION_DOCUMENT_TYPE_LABELS[contractRecognition.documentType ?? contractDocumentTypes[form.contractDirection as "purchase" | "sale"]]}识别结果，{recognizedFields.length} 个字段{contractRecognition.fields.orderReference.value ? `（${contractFillableFieldCount} 个可填入合同）` : ""}</strong>
              {contractRecognition.input ? <small>{RECOGNITION_INPUT_LABELS[contractRecognition.input.method]}{contractRecognition.input.pagesTotal > 0 ? `，${contractRecognition.input.pagesProcessed}/${contractRecognition.input.pagesTotal} 页` : ""}</small> : null}
            </div>
            <Button disabled={recognitionApplied} variant="primary" onClick={applyContractRecognition}>{recognitionApplied ? "已填入全部字段" : "全部填入"}</Button>
          </div>
          {!selectedContractDeal && suggestedDeals.length > 0 && selection.kind === "legalContract" ? (
            <div className="richer-ai-recognition__warnings" aria-label="推荐业务项目">
              <strong>推荐所属业务项目（点击一键选中）</strong>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                {suggestedDeals.map((deal) => (
                  <Button key={deal.id} variant="secondary" onClick={() => chooseContractDeal(deal.id, deal)}>
                    选用：{dealBusinessPath({ ...boot, customerGroups, businessPortfolios }, deal)}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          {warnings.length > 0 ? <div className="richer-ai-recognition__warnings"><strong>需核对</strong><ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></div> : null}
          <div className="richer-ai-recognition__identities" aria-label="签约双方识别建议">
            {recognizedIdentitySuggestions.map((suggestion) => {
              const target = recognitionIdentityTargets[suggestion.key];
              const targetLabel = target === "ownEntity" ? "我方签约主体" : recognitionPartyLabel;
              const recordOptions = (target === "ownEntity" ? ownEntityOptions : form.contractDirection === "purchase" ? supplierOptions : customerPartyOptions)
                .filter((option) => !folioOptionSelection(option.value));
              const selectedId = recognitionIdentitySelections[suggestion.key];
              const confirmedId = target === "ownEntity" ? form.ownEntityId : form.contractPartyId;
              const name = suggestion.name ?? "未识别公司";
              return <div className={`richer-ai-recognition__identity is-${suggestion.confidence}`} key={suggestion.key}>
                <div className="richer-ai-recognition__identity-source"><span className={`richer-ai-recognition__confidence is-${suggestion.confidence}`}>{RECOGNITION_CONFIDENCE_LABELS[suggestion.confidence]}</span><strong>{name}</strong>{suggestion.taxId ? <span>税号：{suggestion.taxId}</span> : null}{suggestion.sourceText ? <small>“{suggestion.sourceText}”</small> : null}</div>
                <div className="richer-ai-recognition__identity-controls">
                  <SelectField ariaLabel={`选择${name} 填入位置`} label="识别身份" options={[{ value: "ownEntity", label: "我方签约主体" }, { value: "party", label: recognitionPartyLabel }]} value={target} onChange={(value) => changeRecognitionIdentityTarget(suggestion.key, value as "ownEntity" | "party")} sortOptions={false} />
                  <SelectField ariaLabel={`选择${name} 对应${targetLabel}资料`} emptyLabel={`请选择${targetLabel}资料`} label={`对应${targetLabel}`} options={recordOptions} value={selectedId} onChange={(value) => setRecognitionIdentitySelections((current) => ({ ...current, [suggestion.key]: value }))} sortOptions={false} wrapOptionLabels />
                  <div className="richer-ai-recognition__identity-actions">
                    <Button aria-label={`确认将${name}填入${targetLabel}`} disabled={!selectedId || confirmedId === selectedId} variant="primary" onClick={() => confirmRecognizedIdentity(suggestion.key)}>{confirmedId === selectedId && selectedId ? "已确认填入" : "确认填入"}</Button>
                    {suggestion.name && (target === "ownEntity" ? boot.capabilities.manageMasterData : boot.capabilities.createParties) ? <Button onClick={() => beginRecognizedIdentityCreate(suggestion.key, suggestion, target)}>{target === "party" ? form.contractDirection === "sale" ? "去 Folio 新增客户" : "去 Folio 新增往来主体" : "去 Folio 新增主体"}</Button> : null}
                  </div>
                </div>
              </div>;
            })}
          </div>
          <div className="richer-ai-recognition__details">
            {contractRecognition.fields.orderReference.value ? <p className="richer-guidance">订单参考号“{contractRecognition.fields.orderReference.value}”不作为合同编号，请在订单页登记。</p> : null}
            <dl className="richer-ai-recognition__evidence">{recognizedFields.flatMap(([name, field]) => {
              const formName = CONTRACT_RECOGNITION_FORM_FIELDS[name];
              if (!formName) return [];
              const value = recognitionFieldValues[name] ?? field.value ?? "";
              const firstLine = selectedContractLines[0];
              const usesLines = selection.kind === "legalContract" || (selection.kind === "contractRevision" && selection.contract?.status === "draft" && !selection.document);
              const currentTargetValue = usesLines && firstLine
                ? (name === "quantity" ? firstLine.quantity : name === "quantityUnit" ? firstLine.quantityUnit : name === "unitPrice" ? firstLine.unitPrice : name === "totalAmount" ? firstLine.totalAmount : name === "taxRate" ? firstLine.taxRate : form[formName])
                : form[formName];
              const applied = recognitionAppliedFields.has(name) && Boolean(value) && currentTargetValue === value;
              const updateValue = (nextValue: string) => { setRecognitionFieldValues((current) => ({ ...current, [name]: nextValue })); setRecognitionAppliedFields((current) => { const next = new Set(current); next.delete(name); return next; }); setRecognitionApplied(false); };
              return [<div key={name} className={`richer-ai-recognition__evidence-item is-${field.confidence}`}>
                <dt><span>{contractRecognitionFieldLabel(name, contractRecognition.direction)}</span><span className={`richer-ai-recognition__confidence is-${field.confidence}`}>{RECOGNITION_CONFIDENCE_LABELS[field.confidence]}</span></dt>
                <dd>
                  {name === "taxBasis" ? <SelectField label="识别结果：当前报价是否含税" options={TAX_OPTIONS} value={value} onChange={updateValue} sortOptions={false} /> : <Field label={`识别结果：${contractRecognitionFieldLabel(name, contractRecognition.direction)}`} type={CONTRACT_RECOGNITION_DATE_FIELDS.has(name) ? "date" : "text"} value={value} onChange={updateValue} />}
                  {field.sourceText ? <q>{field.sourceText}</q> : null}
                  <Button disabled={!value || applied} onClick={() => applyRecognizedField(name)}>{applied ? "已填入此字段" : "填入此字段"}</Button>
                </dd>
              </div>];
            })}</dl>
            {recognitionDirectCosts.length > 0 ? <div className="richer-ai-recognition__costs"><strong>识别到 {recognitionDirectCosts.length} 项其他成本</strong><p className="richer-guidance">其他成本不会写入合同。保存后可在合同详情的「记合同费用」或所属合同归组的「费用与附件」直接记账。</p></div> : null}
          </div>
        </div>;
      })() : null}
    </div>
  ) : null;

  const isSingleColumnLegalContract = selection.kind === "legalContract";
  const isSplitDraftWorkspace = draftEnabled && !isSingleColumnLegalContract && ["contractRevision", "executionBasis", "document", "contractFile"].includes(selection.kind);
  const workspaceBody = (
      <div onSubmit={(event) => event.preventDefault()}>
      <Stack compact>
        {draftEnabled ? (
          <div className="richer-input-workspace__status-bar">
            <InputDraftSaveStatus state={inputDraft.saveState} savedAt={inputDraft.draft?.updatedAt} error={inputDraft.error} pendingAttachmentCount={pendingAttachmentCount} />
          </div>
        ) : null}
        <fieldset className={`richer-input-workspace__fields${isSplitDraftWorkspace ? " richer-input-workspace__fields--split" : ""}`} disabled={saving || inlineSaving || inputDraft.saveState === "loading"}>
        {draftEnabled && !isSingleColumnLegalContract ? <aside className="richer-input-workspace__files"><details className="richer-input-workspace__attachments" open={selection.kind !== "deal" && selection.kind !== "dealEdit"}>
          <summary>{supportsInlineContractAi ? "附件与 AI 识别" : "附件资料"}{currentDraftAttachments.length ? `（${currentDraftAttachments.length}）` : ""}</summary>
          <DraftAttachments
            draftId={inputDraft.draft?.id}
            attachments={inputDraft.attachments}
            disabled={saving || inlineSaving}
            uploadAttachment={inputDraft.uploadAttachment}
            removeAttachment={inputDraft.removeAttachment}
            defaultRole={(selection.kind === "contractFile" ? "main_contract" : selection.kind === "execution" ? "order" : selection.kind === "executionBasis" ? "quotation" : selection.kind === "contractRevision" ? form.revisionDocumentKind : "supporting") as InputDraftAttachmentRole}
            onPendingCountChange={setPendingAttachmentCount}
            duplicateBanner={duplicateBanner}
            aiRecognition={supportsInlineContractAi ? {
              enabled: Boolean(boot.capabilities.recognizeContracts),
              visionReady: Boolean(boot.capabilities.recognizeContractFiles),
              recognizing,
              hasResult: Boolean(contractRecognition && !recognitionError),
              error: recognitionError,
              popoverOpen: aiPopoverOpen,
              onPopoverOpenChange: setAiPopoverOpen,
              onRecognize: (attachmentId) => void recognizeContract(undefined, attachmentId),
              resultSlot: contractAiResultPanel,
            } : undefined}
          />
          {currentDraftAttachments.length > 1 ? <SelectField label="本次识别或金额核对的主凭证" value={form.primaryAttachmentId} options={currentDraftAttachments.map(row => ({ value: row.id, label: row.fileName }))} onChange={set("primaryAttachmentId")} /> : null}
        </details>{["contractRevision", "executionBasis", "document", "contractFile"].includes(selection.kind) ? <DraftAttachmentPreview draftId={inputDraft.draft?.id} attachment={selectedDraftAttachment} /> : null}</aside> : null}
        <div className="richer-input-workspace__form">
        {selection.kind === "deal" || selection.kind === "dealEdit" ? (() => {
          const selectableContracts = boot.legalContracts
            .filter((contract) => contract.status !== "archived" && contract.status !== "terminated")
            .filter((contract) => groupContractDirection === "all" || contract.direction === groupContractDirection)
            .filter((contract) => {
              const q = groupContractSearch.trim().toLowerCase();
              if (!q) return true;
              const partyName = labelOfParty(boot.parties, contract.partyId);
              const dealLabel = contract.dealId ? labelOfDeal(boot.deals, contract.dealId) : "未归组";
              return `${contract.contractNumber} ${contract.title ?? ""} ${partyName} ${dealLabel}`.toLowerCase().includes(q);
            })
            .sort((left, right) => {
              const leftSelected = selectedGroupContractIds.includes(left.id) ? 0 : 1;
              const rightSelected = selectedGroupContractIds.includes(right.id) ? 0 : 1;
              if (leftSelected !== rightSelected) return leftSelected - rightSelected;
              const leftUngrouped = !left.dealId ? 0 : 1;
              const rightUngrouped = !right.dealId ? 0 : 1;
              if (leftUngrouped !== rightUngrouped) return leftUngrouped - rightUngrouped;
              return left.contractNumber.localeCompare(right.contractNumber);
            });
          const selectedPurchaseCount = selectedGroupContractIds.filter((id) => boot.legalContracts.find((c) => c.id === id)?.direction === "purchase").length;
          const selectedSaleCount = selectedGroupContractIds.filter((id) => boot.legalContracts.find((c) => c.id === id)?.direction === "sale").length;
          return (
          <div className="richer-deal-form-sections">
            <fieldset className="richer-form-section">
              <legend>合同归组信息</legend>
              <p className="richer-guidance">{selection.kind === "dealEdit" ? "可调整归组名称、贸易类型、负责人或包含的合同；归组至少需保留一份合同。" : "将相关的采买合同与销售合同归为一组（如同一客户的某笔贸易业务），方便按客户、合同组和贸易类型透视整体盈亏与所需资金。"}</p>
              <FormGrid>
                {selection.deal?.customerGroupId ? (
                  <DisplayField label="往来集团" value={selection.deal.customerGroupName ?? "已绑定往来集团"} hint="所属往来集团不可变更" />
                ) : (
                  <SelectField
                    label="往来集团"
                    required
                    options={customerGroupOptions}
                    value={form.customerGroupId}
                    onChange={(value) => {
                      const selected = folioOptionSelection(value);
                      if (!selected) { set("customerGroupId")(value); return; }
                      void bindFolioDirect("customer_groups", selected, {}, async (sourceId) => { setCustomerGroups(await richerApi.customerGroups()); set("customerGroupId")(sourceId); });
                    }}
                    createAction={boot.capabilities.createCustomers ? {
                      label: "新增往来集团",
                      onSelect: () => openFolioCreateModal({
                        table: "customer_groups",
                        onCreated: async (sourceId) => {
                          setCustomerGroups(await richerApi.customerGroups());
                          set("customerGroupId")(sourceId);
                          notify("往来集团已写入 Folio 并自动选中", "success");
                        },
                      }),
                    } : undefined}
                  />
                )}
                <Field label="合同归组名称" required placeholder="例如：正新集团 · 8月薯条采销" value={form.name} onChange={set("name")} />
                <SelectField
                  label="贸易类型"
                  options={[
                    { value: "", label: "暂不分类" },
                    ...TRADE_TYPE_PRESETS.map((preset) => ({ value: preset, label: preset })),
                    { value: "__custom__", label: "自定义分类…" },
                  ]}
                  value={form.tradeType}
                  onChange={set("tradeType")}
                  sortOptions={false}
                />
                {form.tradeType === "__custom__" ? (
                  <Field label="自定义贸易类型" required maxLength={60} placeholder="例如：来料加工、保税仓储贸易" value={form.tradeTypeCustom} onChange={set("tradeTypeCustom")} />
                ) : null}
              </FormGrid>
              {addingCategory ? <div className="richer-inline-create"><Field label="新品类名称" required value={newCategory} onChange={setNewCategory} /><Button disabled={!newCategory.trim() || inlineSaving} onClick={() => void createInlineCategory()} loading={inlineSaving}>{inlineSaving ? "正在保存…" : "保存品类"}</Button></div> : null}
            </fieldset>
            <fieldset className="richer-form-section">
              <legend>包含合同（必选，至少 1 份）</legend>
              <div className="richer-group-contract-picker">
                <div className="richer-group-contract-toolbar">
                  <SearchField ariaLabel="搜索可选合同" placeholder="搜索合同号、往来主体或原归组" value={groupContractSearch} onValueChange={setGroupContractSearch} />
                  <SegmentedControl
                    ariaLabel="按方向筛选合同"
                    mode="group"
                    options={[
                      { value: "all", label: "全部" },
                      { value: "purchase", label: "采购" },
                      { value: "sale", label: "销售" },
                    ]}
                    value={groupContractDirection}
                    onChange={(value) => setGroupContractDirection(value as "all" | "purchase" | "sale")}
                  />
                </div>
                <p className="richer-guidance">
                  已选 <strong>{selectedGroupContractIds.length}</strong> 份合同（采购 {selectedPurchaseCount} 份 · 销售 {selectedSaleCount} 份）
                  {selectedGroupContractIds.length === 0 ? " — 请至少勾选一份合同" : ""}
                </p>
                {selectableContracts.length ? (
                  <ScrollArea
                    className="richer-group-contract-list-scroll"
                    viewportClassName="richer-group-contract-list"
                    viewportProps={{ role: "group", "aria-label": "选择归入合同" }}
                  >
                    {selectableContracts.map((contract) => {
                      const checked = selectedGroupContractIds.includes(contract.id);
                      const otherDeal = contract.dealId && contract.dealId !== selection.deal?.id
                        ? boot.deals.find((d) => d.id === contract.dealId)
                        : null;
                      return (
                        <div
                          key={contract.id}
                          className={`richer-group-contract-option${checked ? " is-selected" : ""}`}
                          onClick={() => toggleGroupContract(contract.id)}
                        >
                          <span onClick={(event) => event.stopPropagation()}>
                            <Checkbox
                              ariaLabel={`选择合同 ${contract.contractNumber}`}
                              checked={checked}
                              size="compact"
                              onCheckedChange={() => toggleGroupContract(contract.id)}
                            />
                          </span>
                          <div>
                            <strong>{contract.direction === "purchase" ? "【采购】" : "【销售】"}{contract.contractNumber}{contract.title ? ` · ${contract.title}` : ""}</strong>
                            <span>
                              {labelOfParty(boot.parties, contract.partyId)}
                              {contract.dealId === selection.deal?.id && selection.deal ? " · 当前归组" : otherDeal ? ` · 原属「${dealProjectName(otherDeal)}」` : " · 未归组"}
                            </span>
                          </div>
                          <span>{contract.pricingMode === "total_amount" ? formatAmount(contract.totalAmount, contract.currency) : contract.quantity && contract.unitPrice ? `${formatQuantity(contract.quantity)}${contract.quantityUnit ?? ""}` : "—"}</span>
                        </div>
                      );
                    })}
                  </ScrollArea>
                ) : (
                  <EmptyState title="暂无可勾选合同" message="请先前往 Pacta 或 Folio 录入合同，同步后再创建合同归组。" />
                )}
              </div>
            </fieldset>
            <fieldset className="richer-form-section">
              <legend>责任归属</legend>
              <p className="richer-guidance">负责人决定数据可见范围（含上下级汇报树）；管理员和财务可查看全局。</p>
              <FormGrid>
                {boot.capabilities.assignDealOwners ? <SelectField label="负责人" required options={ownerOptions} value={form.ownerAuthUserId} onChange={set("ownerAuthUserId")} /> : <DisplayField label="负责人" value={`${boot.actor.displayName}（本人）`} />}
              </FormGrid>
            </fieldset>
          </div>
          );
        })() : null}
        {selection.kind === "contractGroupAssign" && selection.contract ? (
          <Stack compact>
            <DisplayField
              label="目标合同"
              value={`${selection.contract.direction === "purchase" ? "采购合同" : "销售合同"} · ${selection.contract.contractNumber}`}
              hint={`往来主体：${labelOfParty(boot.parties, selection.contract.partyId)}`}
            />
            <SelectField
              label="所属合同归组"
              options={[
                { value: "", label: "暂不归组（移出当前归组）" },
                ...deals
                  .filter((deal) => deal.status === "active" || deal.id === selection.contract?.dealId)
                  .map((deal) => ({
                    value: deal.id,
                    label: `${dealBusinessPath({ ...boot, customerGroups, businessPortfolios }, deal)}${deal.tradeType ? ` · ${deal.tradeType}` : ""}（${deal.code}）`,
                  })),
              ]}
              value={form.dealId}
              onChange={set("dealId")}
              sortOptions={false}
            />
            <p className="richer-guidance">合同挂接的其他费用会随合同自动汇总到新的合同归组；如尚无合适归组，可前往「合同归组」新建并直接勾选此合同。</p>
          </Stack>
        ) : null}
        {selection.kind === "contractLines" && selection.contract ? (
          <Stack compact>
            <DisplayField
              label="目标合同"
              value={`${selection.contract.direction === "purchase" ? "采购合同" : "销售合同"} · ${selection.contract.contractNumber}${selection.contract.folioCode ? ` (${selection.contract.folioCode})` : ""}`}
              hint={selection.contract.status === "draft" ? "草稿合同可直接维护或替换产品报价行。" : "正式合同追加新价时，同产品前序报价行会自动截断至新价生效日前一天。"}
            />
            <fieldset className="richer-form-section">
              <legend>产品与报价行</legend>
              <Stack compact>
                {contractLineRows.map((row, index) => (
                  <div key={row.id ?? `line-${index}`} style={{ border: "1px solid var(--color-border)", borderRadius: 8, padding: 12 }}>
                    <FormGrid>
                      <SelectField
                        label={`产品 ${index + 1}`}
                        required
                        options={productOptions}
                        value={row.productId}
                        onChange={(value) => updateContractLineRow(index, { productId: value })}
                        createAction={boot.capabilities.createProducts ? {
                          label: "新增产品",
                          onSelect: () => openFolioCreateModal({
                            table: "products",
                            onCreated: async (sourceId) => {
                              setProducts(await richerApi.products());
                              updateContractLineRow(index, { productId: sourceId });
                              notify("产品已写入 Folio 并自动选中", "success");
                            },
                          }),
                        } : undefined}
                        wrapOptionLabels
                      />
                      <Field label="数量" inputMode="decimal" value={row.quantity} onChange={(value) => updateContractLineRow(index, { quantity: value })} />
                      <SelectField label="数量单位" options={quantityUnitOptions} value={row.quantityUnit} onChange={(value) => updateContractLineRow(index, { quantityUnit: value })} sortOptions={false} />
                      <Field label="单件净重 (kg，可选)" inputMode="decimal" placeholder="如：10 / 20" value={row.unitWeightKg} onChange={(value) => updateContractLineRow(index, { unitWeightKg: value })} />
                      <SelectField label="计价方式" options={[{ value: "unit_price", label: "按单价" }, { value: "total_amount", label: "按总价" }]} value={row.pricingMode} onChange={(value) => updateContractLineRow(index, { pricingMode: value as "unit_price" | "total_amount" })} sortOptions={false} />
                      {row.pricingMode === "total_amount" ? (
                        <Field label="行总价" inputMode="decimal" value={row.totalAmount} onChange={(value) => updateContractLineRow(index, { totalAmount: value })} />
                      ) : (
                        <Field label="单价" inputMode="decimal" value={row.unitPrice} onChange={(value) => updateContractLineRow(index, { unitPrice: value })} />
                      )}
                      <SelectField label="增值税率" options={taxRateOptions(row.taxRate)} value={row.taxRate} onChange={(value) => updateContractLineRow(index, { taxRate: value })} sortOptions={false} />
                      <Field label="新价生效日" type="date" value={row.validFrom} onChange={(value) => updateContractLineRow(index, { validFrom: value })} />
                      <Field label="有效期至（留空长期）" type="date" value={row.validTo} onChange={(value) => updateContractLineRow(index, { validTo: value })} />
                      <Field label="调价 / 报价说明" placeholder="例如：2026年10月调价单" value={row.changeReason} onChange={(value) => updateContractLineRow(index, { changeReason: value })} />
                    </FormGrid>
                    {contractLineRows.length > 1 ? (
                      <div style={{ marginTop: 8 }}>
                        <Button icon={<Trash2 size={14} />} variant="danger" onClick={() => removeContractLineRow(index)}>移除此行</Button>
                      </div>
                    ) : null}
                  </div>
                ))}
                <div>
                  <Button icon={<Plus size={15} />} variant="secondary" onClick={addContractLineRow}>增加一行产品报价</Button>
                </div>
              </Stack>
            </fieldset>
            <FileInput
              label="上传报价单 / 调价函（可选，自动归档至 Folio）"
              accept="application/pdf,image/png,image/jpeg"
              file={file}
              formats={["PDF", "PNG", "JPG"]}
              instruction="选择、拖拽或粘贴报价依据"
              placeholder=""
              onFileSelect={setFile}
            />
          </Stack>
        ) : null}
        {selection.kind === "contractLink" && selection.contract ? (() => {
          const linkedCounterpartIds = new Set(boot.contractLinks
            .filter((link) => link.purchaseContractId === selection.contract!.id || link.saleContractId === selection.contract!.id)
            .map((link) => selection.contract!.direction === "purchase" ? link.saleContractId : link.purchaseContractId));
          const options = boot.legalContracts
            .filter((contract) => contract.dealId === selection.contract!.dealId && contract.direction !== selection.contract!.direction && !linkedCounterpartIds.has(contract.id) && (!selection.requireExecutableCounterpart || contract.executionStatus === "executable"))
            .map((contract) => ({ value: contract.id, label: `${contract.contractNumber}，${folioReferenceLabel(contract.revisions.find((item) => item.revisionNumber === contract.currentRevision)?.folioReferences, 'parties', contract.partyId) ?? labelOfParty(boot.parties, contract.partyId)}` }));
          return <Stack compact>
            <DisplayField label="当前合同" value={`${selection.contract.direction === "purchase" ? "采购合同" : "销售合同"}，${selection.contract.contractNumber}`} hint={selection.contract.dealId ? labelOfDeal(boot.deals, selection.contract.dealId) : "未关联业务项目"} />
            {options.length ? <SelectField label={selection.contract.direction === "purchase" ? "关联销售合同" : "关联采购合同"} required options={options} value={form.counterpartContractId} onChange={set("counterpartContractId")} /> : <EmptyState title="没有可关联的对向合同" message="同一业务暂无可关联的对向合同。" />}
            <p className="richer-guidance">{selection.requireExecutableCounterpart ? "这里只显示当前可执行的对向合同；已确认关系仍不代表覆盖全部数量或期间。" : "可关联多份对向合同。"}</p>
          </Stack>;
        })() : null}
        {selection.kind === "legalContract" ? (
          <div className="richer-contract-panel" id={`contract-panel-${form.contractDirection}`}>
            <Stack compact>
              <div className="richer-contract-top-grid">
                <fieldset className="richer-form-section richer-contract-upload-section">
                  <legend>合同附件</legend>
                  {draftEnabled ? (
                    <div className="richer-contract-upload-top">
                      <DraftAttachments
                        draftId={inputDraft.draft?.id}
                        attachments={inputDraft.attachments}
                        disabled={saving || inlineSaving}
                        compact
                        uploadLabel="上传合同附件"
                        allowedRoles={["main_contract", "quotation", "addendum", "supporting"]}
                        uploadAttachment={inputDraft.uploadAttachment}
                        removeAttachment={inputDraft.removeAttachment}
                        defaultRole={form.documentNature === "quotation" ? "quotation" : form.documentNature === "addendum" ? "addendum" : "main_contract"}
                        onPendingCountChange={setPendingAttachmentCount}
                        duplicateBanner={duplicateBanner}
                        aiRecognition={{
                          enabled: Boolean(boot.capabilities.recognizeContracts),
                          visionReady: Boolean(boot.capabilities.recognizeContractFiles),
                          recognizing,
                          hasResult: Boolean(contractRecognition && !recognitionError),
                          error: recognitionError,
                          popoverOpen: aiPopoverOpen,
                          onPopoverOpenChange: setAiPopoverOpen,
                          onRecognize: (attachmentId) => void recognizeContract(undefined, attachmentId),
                          resultSlot: contractAiResultPanel,
                        }}
                      />
                      {currentDraftAttachments.length > 1 ? <SelectField label="主凭证" value={form.primaryAttachmentId} options={currentDraftAttachments.map(row => ({ value: row.id, label: row.fileName }))} onChange={set("primaryAttachmentId")} /> : null}
                    </div>
                  ) : (
                    <div className="richer-contract-subsection">
                      <FileInput label="上传合同附件" accept="application/pdf,image/png,image/jpeg" file={contractFiles[form.contractDirection as "purchase" | "sale"]} formats={["PDF", "PNG", "JPG"]} instruction={contractFiles[form.contractDirection as "purchase" | "sale"] ? "已选择合同" : "点击选择、拖拽或粘贴合同文件"} description="支持正式合同、框架合同、补充协议或报价单（单文件 ≤ 10 MB）" placeholder="" className={contractFiles[form.contractDirection as "purchase" | "sale"] ? "richer-contract-file-input--selected" : undefined} onFileSelect={(nextFile) => { recognitionRequestIdRef.current += 1; setRecognizing(false); const direction = form.contractDirection as "purchase" | "sale"; setContractDocumentTypes((current) => ({ ...current, [direction]: "contract" })); setContractRecognition(null); setRecognitionApplied(false); setRecognitionAppliedFields(new Set()); setRecognitionFieldValues({}); setRecognitionDirectCosts([]); if (nextFile && nextFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) { setContractFiles((current) => ({ ...current, [direction]: null })); setRecognitionError("合同识别文件不能超过 10 MB。"); return; } setContractFiles((current) => ({ ...current, [direction]: nextFile })); setRecognitionError(""); }} />
                      <div className="richer-ai-recognition__header" style={{ marginTop: 8 }}>
                        <Button aria-label="AI 识别上传文件" disabled={recognizing || !contractFiles[form.contractDirection as "purchase" | "sale"] || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles} icon={<Sparkles aria-hidden="true" size={15} />} variant={recognitionError ? "primary" : "secondary"} onClick={() => void recognizeContract()}>{recognizing ? "正在识别…" : recognitionError ? "重新识别" : "AI 识别"}</Button>
                      </div>
                      {contractAiResultPanel}
                    </div>
                  )}
                </fieldset>
                <fieldset className="richer-form-section richer-contract-signing-section">
                  <legend>签约信息</legend>
                  <div className="richer-contract-signing-modules">
                    <div className="richer-contract-signing-row richer-contract-signing-row--basic">
                      <DisplayField label="Folio 编号" value={displayFolioCode} />
                      <Field label="合同名称" placeholder="请填写合同名称" value={form.contractTitle} onChange={set("contractTitle")} />
                      <SelectField
                        label="合同类型"
                        required
                        options={CONTRACT_DIRECTION_OPTIONS}
                        value={form.contractDirection}
                        onChange={(value) => { void switchContractDirection(value as "purchase" | "sale"); }}
                        sortOptions={false}
                      />
                      <SelectField
                        label="合同种类"
                        options={DOCUMENT_NATURE_OPTIONS}
                        value={form.documentNature}
                        onChange={set("documentNature")}
                        sortOptions={false}
                      />
                    </div>
                    <div className="richer-contract-signing-row richer-contract-signing-row--parties">
                      <SelectField label="我方签约主体" required highlight={missingContractField("ownEntityId")} options={ownEntityOptionsWithFrozen} value={form.ownEntityId} onChange={chooseOwnEntity} createAction={createOwnEntityAction} />
                      {contractCounterpartyField}
                    </div>
                    <div className="richer-contract-signing-row richer-contract-signing-row--dates">
                      <Field label="签署日期" type="date" value={form.signedDate} onChange={set("signedDate")} />
                      <Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} />
                      <Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} />
                    </div>
                  </div>
                </fieldset>
              </div>
              {contractProductEditor}
              <div className="richer-contract-bottom-grid">
                <fieldset className="richer-form-section richer-contract-commercial-section">
                  <legend>商业条款</legend>
                  <div className="richer-contract-commercial-header">
                    <SegmentedControl
                      ariaLabel="商业条款适用方式"
                      mode="group"
                      options={COMMERCIAL_TERMS_SCOPE_OPTIONS}
                      value={isPerProductTerms ? "per_product" : "unified"}
                      onChange={(next) => switchCommercialTermsScope(next as "unified" | "per_product")}
                    />
                  </div>
                  <div className="richer-contract-commercial-grid">
                    <SelectField label="币种" options={boot.currencies.map((value) => ({ value, label: value }))} value={form.currency} onChange={set("currency")} sortOptions={false} />
                    {isPerProductTerms ? (
                      <p className="richer-contract-commercial-hint">币种保持整份合同统一；含税口径、贸易术语、交付方式与账期请在上方「产品明细」逐行设置。</p>
                    ) : (
                      <>
                        <SelectField label="当前报价是否含税" options={TAX_OPTIONS} value={form.taxBasis} onChange={set("taxBasis")} sortOptions={false} />
                        <SelectField
                          label="贸易术语"
                          emptyLabel="选填，如 DDP / FOB / EXW"
                          options={TRADE_TERM_OPTIONS}
                          value={form.tradeTerm}
                          onChange={(value) => {
                            const derivedBasis = tradeTermToPriceBasis(value);
                            setForm((current) => ({
                              ...current,
                              tradeTerm: value,
                              ...(derivedBasis ? { priceBasis: derivedBasis } : {}),
                            }));
                          }}
                          sortOptions={false}
                        />
                        <SelectField label="报价交付方式" options={PRICE_OPTIONS} value={form.priceBasis} onChange={set("priceBasis")} sortOptions={false} />
                        <Field label={paymentTermsLabel(form.contractDirection as "purchase" | "sale")} inputMode="numeric" value={form.paymentDays} onChange={set("paymentDays")} />
                      </>
                    )}
                  </div>
                  {inlineQuantityUnitEditor}
                </fieldset>
                <fieldset className="richer-form-section richer-contract-attribution-section">
                  <legend>业务归属（选填）</legend>
                  <div className="richer-contract-attribution-grid">
                    {selection.deal ? (
                      <DisplayField label="所属业务项目" value={dealDisplayName(selection.deal)} />
                    ) : (
                      <SelectField
                        label="所属业务项目"
                        emptyLabel="暂不关联业务项目（选填）"
                        options={contractDealOptions}
                        value={sharedContractDealId}
                        onChange={(value) => chooseContractDeal(value)}
                        createAction={boot.capabilities.createDeals ? {
                          label: "新建业务项目",
                          onSelect: () => setCreatingDeal(true),
                        } : undefined}
                        wrapOptionLabels
                      />
                    )}
                    {selectedContractDeal ? <DisplayField label={form.contractDirection === "sale" ? "业务往来集团" : "往来集团"} value={selectedContractDeal.customerGroupName ?? selectedContractDeal.customerName ?? "未绑定往来集团"} /> : null}
                    {selectedContractDeal && !selection.deal ? <DisplayField label="项目负责人" value={labelOfOwner(boot, selectedContractDeal.ownerAuthUserId)} /> : null}
                    {form.contractDirection === "sale" && contractCustomerGroupHint ? <p className="richer-guidance richer-guidance--action">{contractCustomerGroupHint}</p> : null}
                  </div>
                </fieldset>
              </div>
              {addingTaxRate ? inlineTaxRateEditor : null}
            </Stack>
          </div>
        ) : null}
        {selection.kind === "contractRevision" ? selection.document ? (
          <Stack compact><DisplayField label="合同编号" value={selection.contract?.contractNumber ?? "—"} /><DisplayField label="当前正式合同文件" value={selection.document.fileName} hint={`当前版本 v${selection.document.version}`} /><TextAreaField label="变更原因" required highlight={missingContractField("changeReason")} value={form.changeReason} onChange={set("changeReason")} />{draftEnabled ? null : <FileInput label="选择新版正式合同文件" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴合同" placeholder="选择 PDF、PNG 或 JPEG 正式合同文件" onFileSelect={setFile} />}</Stack>
        ) : selection.contract?.status === "draft" ? (
          <Stack compact>
            <fieldset className="richer-form-section"><legend>签约信息</legend>
              <FormGrid>
                <DisplayField label="Folio 编号" value={displayFolioCode} />
                <Field label="合同名称" placeholder="请填写合同名称" value={form.contractTitle} onChange={set("contractTitle")} />
                <DisplayField label="合同类型" value={selection.contract.direction === "purchase" ? "采购合同" : "销售合同"} />
                <SelectField label="合同种类" options={DOCUMENT_NATURE_OPTIONS} value={form.documentNature} onChange={set("documentNature")} sortOptions={false} />
                <SelectField label="我方签约主体" required highlight={missingContractField("ownEntityId")} options={ownEntityOptionsWithFrozen} value={form.ownEntityId} onChange={chooseOwnEntity} createAction={createOwnEntityAction} />
                {contractCounterpartyField}
                <Field label="合同编号" required highlight={missingContractField("contractNumber")} value={form.contractNumber} onChange={set("contractNumber")} />
                <Field label="签署日期" type="date" value={form.signedDate} onChange={set("signedDate")} />
                <Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} />
                <Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} />
              </FormGrid>
            </fieldset>
            {contractProductEditor}
            <fieldset className="richer-form-section"><legend>商业条款</legend>
              <div className="richer-contract-commercial-header">
                <SegmentedControl
                  ariaLabel="商业条款适用方式"
                  mode="group"
                  options={COMMERCIAL_TERMS_SCOPE_OPTIONS}
                  value={isPerProductTerms ? "per_product" : "unified"}
                  onChange={(next) => switchCommercialTermsScope(next as "unified" | "per_product")}
                />
              </div>
              <FormGrid>
                <SelectField label="币种" options={boot.currencies.map((value) => ({ value, label: value }))} value={form.currency} onChange={set("currency")} sortOptions={false} />
                {isPerProductTerms ? (
                  <p className="richer-contract-commercial-hint">币种保持整份合同统一；含税口径、贸易术语、交付方式与账期请在上方「产品明细」逐行设置。</p>
                ) : (
                  <>
                    <SelectField label="当前报价是否含税" options={TAX_OPTIONS} value={form.taxBasis} onChange={set("taxBasis")} sortOptions={false} />
                    <SelectField
                      label="贸易术语"
                      emptyLabel="选填，如 DDP / FOB / EXW"
                      options={TRADE_TERM_OPTIONS}
                      value={form.tradeTerm}
                      onChange={(value) => {
                        const derivedBasis = tradeTermToPriceBasis(value);
                        setForm((current) => ({
                          ...current,
                          tradeTerm: value,
                          ...(derivedBasis ? { priceBasis: derivedBasis } : {}),
                        }));
                      }}
                      sortOptions={false}
                    />
                    <SelectField label="报价交付方式" options={PRICE_OPTIONS} value={form.priceBasis} onChange={set("priceBasis")} sortOptions={false} />
                    <Field label={paymentTermsLabel(form.contractDirection as "purchase" | "sale")} inputMode="numeric" value={form.paymentDays} onChange={set("paymentDays")} />
                  </>
                )}
              </FormGrid>
            </fieldset>
          </Stack>
        ) : (
          <Stack compact>
            {!draftEnabled ? (
            <fieldset className={`richer-form-section richer-ai-recognition${file ? " is-ready" : ""}${recognitionError || contractRecognition ? " has-result" : ""}`}>
              <legend>重新上传并识别</legend>
              <FormGrid>
                <SelectField label="重新上传文件类型" options={RECOGNITION_DOCUMENT_TYPE_OPTIONS.filter((option) => option.value !== "order")} value={contractDocumentTypes[form.contractDirection as "purchase" | "sale"]} onChange={(value) => {
                  recognitionRequestIdRef.current += 1;
                  const direction = form.contractDirection as "purchase" | "sale";
                  const documentType = value as RecognitionDocumentType;
                  setContractDocumentTypes((current) => ({ ...current, [direction]: documentType }));
                  setForm((current) => ({ ...current, revisionDocumentKind: documentType === "contract" ? "main_contract" : documentType }));
                  setContractRecognition(null);
                  setRecognitionError("");
                  setRecognitionApplied(false);
                }} sortOptions={false} />
                <FileInput label="重新上传并识别文件（可选）" accept="application/pdf,image/png,image/jpeg" file={file} formats={["PDF", "PNG", "JPG"]} instruction="选择、拖拽或粘贴文件" placeholder="" onFileSelect={(nextFile) => {
                  recognitionRequestIdRef.current += 1;
                  const direction = form.contractDirection as "purchase" | "sale";
                  setContractRecognition(null);
                  setRecognitionApplied(false);
                  setRecognitionAppliedFields(new Set());
                  setRecognitionFieldValues({});
                  setRecognitionDirectCosts([]);
                  if (nextFile && nextFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) {
                    setFile(null);
                    setContractFiles((current) => ({ ...current, [direction]: null }));
                    setRecognitionError("合同识别文件不能超过 10 MB。");
                    return;
                  }
                  setFile(nextFile);
                  setContractFiles((current) => ({ ...current, [direction]: nextFile }));
                  setRecognitionError("");
                }} />
              </FormGrid>
              <p className="richer-guidance">重新识别不覆盖合同；核对后提交新修订。</p>
              <Button disabled={recognizing || !file || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles || Boolean(contractRecognition && !recognitionError)} icon={<Sparkles aria-hidden="true" size={15} />} variant={recognitionError ? "primary" : "secondary"} onClick={() => void recognizeContract()}>{recognizing ? "正在重新识别…" : recognitionError ? "重新识别" : "AI 重新识别"}</Button>
              {contractAiResultPanel}
            </fieldset>
            ) : null}
            {contractProductEditor}
            <FormGrid>
            <SelectField label="修订类型" options={[{ value: "administrative", label: "信息更正" }, { value: "content_update", label: "法律文本变更" }, { value: "renewal", label: "续签" }]} value={form.amendmentType} onChange={set("amendmentType")} sortOptions={false} />
            <DisplayField label="合同方向" value={selection.contract?.direction === "purchase" ? "采购合同" : "销售合同"} />
            <Field label="合同编号" required highlight={missingContractField("contractNumber")} value={form.contractNumber} onChange={set("contractNumber")} />
            <Field label="签署日期" type="date" value={form.signedDate} onChange={set("signedDate")} />
            <Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} />
            <Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} />
            <SelectField label="修订资料类型" options={[{ value: "main_contract", label: "新版正式合同" }, { value: "quotation", label: "报价单" }, { value: "addendum", label: "补充协议" }]} value={form.revisionDocumentKind} onChange={set("revisionDocumentKind")} sortOptions={false} />
            {draftEnabled ? null : <FileInput label="修订资料（按需上传）" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴文件" placeholder="选择 PDF、PNG 或 JPEG 资料" onFileSelect={setFile} />}
          </FormGrid>
          <p className="richer-guidance">此处只修订合同编号、日期和法律文本。价格、数量、税率、账期或交付方式请通过执行依据维护；终止或解约请登记法律事件。</p>
          <TextAreaField label="修订原因" required highlight={missingContractField("changeReason")} value={form.changeReason} onChange={set("changeReason")} />
          {form.amendmentType === "content_update" || form.amendmentType === "renewal" ? <p className="richer-guidance">法律文本变更或续签必须上传对应资料。</p> : null}</Stack>
        ) : null}
        {selection.kind === "contractFile" ? (
          <Stack compact>{draftEnabled ? null : <FileInput label={selection.document ? "选择新版正式合同文件" : "选择正式合同文件"} accept="application/pdf,image/png,image/jpeg" file={file} placeholder="选择 PDF、PNG 或 JPEG 正式合同文件" onFileSelect={setFile} />}{selection.document ? <TextAreaField label="变更原因" required highlight={missingContractField("changeReason")} value={form.changeReason} onChange={set("changeReason")} /> : null}</Stack>
        ) : null}
        {selection.kind === "executionBasis" && selection.contract ? (
          <Stack compact>
            <p className="richer-guidance">执行依据承载实际可下单的数量、价格和有效期；报价单作为独立资料归档。</p>
            <DisplayField label="所属合同" value={`${selection.contract.direction === "purchase" ? "采购" : "销售"}，${selection.contract.contractNumber}`} />
            <FormGrid>
              <Field label="执行依据编号" required value={form.basisNumber} onChange={set("basisNumber")} />
              <SelectField label="资料类型" required options={[{ value: "quotation", label: "报价单" }, { value: "addendum", label: "补充协议" }, { value: "confirmed_order", label: "已确认订单" }, { value: "contract", label: "合同正文" }]} value={form.basisSourceType} onChange={set("basisSourceType")} sortOptions={false} />
              <SelectField label="作用方式" required options={[{ value: "independent", label: "新建并行执行依据" }, { value: "price_change", label: "从指定日期调整现有价格" }]} value={form.basisPurpose} onChange={(value) => { set("basisPurpose")(value); if (value === "independent") set("targetBasisId")("" ); }} sortOptions={false} />
              {form.basisPurpose === "price_change" ? <SelectField label="目标执行依据" required options={(selection.contract.executionBases ?? []).filter((basis) => basis.entryStatus === "completed").map((basis) => ({ value: basis.id, label: `${basis.basisNumber}，${basis.validFrom ?? "不限"} 至 ${basis.validTo ?? "不限"}，剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}` }))} value={form.targetBasisId} onChange={set("targetBasisId")} /> : null}
              <SelectField label="保存状态" required options={[{ value: "completed", label: "完成，可供订单选择" }, { value: "draft", label: "保存变更草稿" }]} value={form.basisSaveMode} onChange={set("basisSaveMode")} sortOptions={false} />
              <Field label="可执行数量" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.quantity} onChange={set("quantity")} />
              <SelectField label="数量单位" required={form.basisSaveMode === "completed"} options={quantityUnitOptions} value={form.quantityUnit} onChange={set("quantityUnit")} />
              <Field label="履行开始日" required={form.basisSaveMode === "completed"} type="date" value={form.start} onChange={set("start")} />
              <Field label="履行结束日" required={form.basisSaveMode === "completed"} type="date" value={form.end} onChange={set("end")} />
              <Field label="新价生效日" required={form.basisSaveMode === "completed"} type="date" value={form.priceStartDate} onChange={set("priceStartDate")} />
              <Field label="价格结束日" type="date" value={form.priceEndDate} onChange={set("priceEndDate")} />
              <SelectField label="币种" required={form.basisSaveMode === "completed"} options={boot.currencies.map((currency) => ({ value: currency, label: currency }))} value={form.currency} onChange={set("currency")} />
              <SelectField label="计价方式" options={[{ value: "unit_price", label: "单价" }, { value: "total_amount", label: "总价" }]} value={form.pricingMode} onChange={set("pricingMode")} sortOptions={false} />
              {form.pricingMode === "total_amount" ? <Field label="总价" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.totalAmount} onChange={set("totalAmount")} /> : <Field label="单价" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.unitPrice} onChange={set("unitPrice")} />}
              <SelectField label="计价税基" required={form.basisSaveMode === "completed"} options={TAX_OPTIONS} value={form.taxBasis} onChange={set("taxBasis")} sortOptions={false} />
              <Field label="增值税率（%）" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.taxRate} onChange={set("taxRate")} />
              <SelectField label="交付方式" required={form.basisSaveMode === "completed"} options={PRICE_OPTIONS} value={form.priceBasis} onChange={set("priceBasis")} sortOptions={false} />
              <Field label="账期（天）" required={form.basisSaveMode === "completed"} inputMode="numeric" value={form.paymentDays} onChange={set("paymentDays")} />
            </FormGrid>
            <TextAreaField label="变更原因" required={form.basisPurpose === "price_change"} value={form.changeReason} onChange={set("changeReason")} />
            {draftEnabled ? null : <FileInput label="执行依据资料" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴文件" placeholder="选择 PDF、PNG 或 JPEG 资料" onFileSelect={setFile} />}
          </Stack>
        ) : null}
        {selection.kind === "legalEvent" && selection.contract ? <Stack compact>
          <p className="richer-guidance">最后可执行日当天仍可登记订单；次日起拒绝新订单，历史订单和对账证据保留。</p>
          <FormGrid><SelectField label="法律事件" required options={[{ value: "termination", label: "终止" }, { value: "rescission", label: "解约" }]} value={form.legalEventType} onChange={set("legalEventType")} sortOptions={false} /><Field label="最后可执行日" required type="date" value={form.lastExecutableDate} onChange={set("lastExecutableDate")} /></FormGrid>
          <TextAreaField label="原因" required value={form.reason} onChange={set("reason")} />
          {draftEnabled ? null : <FileInput label="终止 / 解约证据" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴正式证据" placeholder="选择 PDF、PNG 或 JPEG 证据" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "contractAmount" && selection.contract ? <Stack compact>
          <p className="richer-guidance">额外金额独立于合同单价和原合同总额，用财务影响方向决定正负，避免重复计入。</p>
          <FormGrid>
            <SelectField label="金额类型" required options={[{ value: "compensation", label: "补偿" }, { value: "penalty", label: "违约金" }, { value: "price_difference", label: "价差" }, { value: "discount_refund", label: "折让 / 退款" }, { value: "termination_compensation", label: "终止补偿" }, { value: "rescission_compensation", label: "解约补偿" }, { value: "other", label: "其他" }]} value={form.amountType} onChange={set("amountType")} sortOptions={false} />
            <SelectField label="财务影响" required options={(selection.contract.direction === "sale" ? [{ value: "increase_receivable", label: "增加应收" }, { value: "decrease_receivable", label: "减少应收" }] : [{ value: "increase_payable", label: "增加应付" }, { value: "decrease_payable", label: "减少应付" }])} value={form.financialEffect} onChange={set("financialEffect")} sortOptions={false} />
            <Field label="金额" required inputMode="decimal" value={form.amount} onChange={set("amount")} />
            <SelectField label="币种" required options={boot.currencies.map((currency) => ({ value: currency, label: currency }))} value={form.currency} onChange={set("currency")} />
            <Field label="发生日期" required type="date" value={form.occurredOn} onChange={set("occurredOn")} />
            <Field label="预计收付日期" type="date" value={form.expectedPaymentDate} onChange={set("expectedPaymentDate")} />
            <SelectField label="状态" required options={[{ value: "expected", label: "预计" }, { value: "confirmed", label: "已确认" }, ...(selection.contract.direction === "sale" ? [{ value: "received", label: "已收款" }] : [{ value: "paid", label: "已付款" }])]} value={form.amountStatus} onChange={set("amountStatus")} sortOptions={false} />
            {(selection.contract.legalEvents ?? []).length ? <SelectField label="关联法律事件" options={[{ value: "", label: "不关联" }, ...(selection.contract.legalEvents ?? []).map((event) => ({ value: event.id, label: `${event.eventType === "termination" ? "终止" : "解约"}，${event.lastExecutableDate}` }))]} value={form.legalEventId} onChange={set("legalEventId")} sortOptions={false} /> : null}
          </FormGrid>
          <TextAreaField label="原因" required value={form.reason} onChange={set("reason")} /><TextAreaField label="备注" value={form.notes} onChange={set("notes")} />
          {draftEnabled ? null : <FileInput label="证据文件（可选）" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴金额证据" placeholder="选择 PDF、PNG 或 JPEG 证据" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "otherCost" && (selection.contractLink || selection.deal || selection.contract) ? <Stack compact>
          <p className="richer-guidance">{selection.contract ? `费用直接挂接到合同「${selection.contract.contractNumber}」，归组后将自动汇总到所属合同组，同步计入成本扣减、所需资金与收付款提醒。` : selection.contractLink ? "费用归属当前背靠背关系，不写入采购或销售合同条款。" : `费用直接归属合同归组「${dealProjectName(selection.deal!)}」。`}预估费用收到对账单后可登记实际金额并自动冲抵。</p>
          <FormGrid>
            <SelectField label="费用类型" required options={[{ value: "freight", label: "运费" }, { value: "warehousing", label: "仓储费" }, { value: "sample", label: "样品费" }, { value: "handling", label: "装卸费" }, { value: "customs", label: "报关费" }, { value: "inspection", label: "检验费" }, { value: "insurance", label: "保险费" }, { value: "commission", label: "佣金" }, { value: "other", label: "其他费用" }]} value={form.costType} onChange={set("costType")} sortOptions={false} />
            <Field label="费用名称" required value={form.name} onChange={set("name")} placeholder="例如：8 月干线运费" />
            <SelectField label="金额状态" required options={[{ value: "estimate", label: "预估" }, { value: "actual", label: "实际" }]} value={form.costEntryType} onChange={set("costEntryType")} sortOptions={false} />
            <Field label="金额" required inputMode="decimal" value={form.amount} onChange={set("amount")} />
            <SelectField label="币种" required options={boot.currencies.map((currency) => ({ value: currency, label: currency }))} value={form.currency} onChange={set("currency")} sortOptions={false} />
            <Field label="发生日期" required type="date" value={form.occurredOn} onChange={set("occurredOn")} />
            <Field label="费用周期开始" type="date" value={form.periodStart} onChange={set("periodStart")} />
            <Field label="费用周期结束" type="date" value={form.periodEnd} onChange={set("periodEnd")} />
            <Field label="预计付款日期" type="date" value={form.expectedPaymentDate} onChange={set("expectedPaymentDate")} />
          </FormGrid>
          <TextAreaField label="备注" value={form.notes} onChange={set("notes")} />
          {draftEnabled ? null : <FileInput label={form.costEntryType === "actual" ? "对账单或费用凭证（必传）" : "预估依据（可选）"} accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴凭证" placeholder="选择 PDF、PNG 或 JPEG 凭证" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "otherCostReconcile" && selection.otherCost ? <Stack compact>
          <div className="richer-cost-reconcile-summary"><DisplayField label="费用项目" value={selection.otherCost.label} /><DisplayField label="当前预估" value={formatAmount(selection.otherCost.estimatedAmount, selection.otherCost.currency)} /><DisplayField label="当前经营口径" value={formatAmount(selection.otherCost.effectiveAmount, selection.otherCost.currency)} /></div>
          <p className="richer-guidance">保存后追加实际金额，并以等额冲抵流水归零原预估；历史流水不会被覆盖。</p>
          <FormGrid><Field label="实际金额" required inputMode="decimal" value={form.amount} onChange={set("amount")} /><Field label="实际发生日期" required type="date" value={form.occurredOn} onChange={set("occurredOn")} /><Field label="预计付款日期" type="date" value={form.expectedPaymentDate} onChange={set("expectedPaymentDate")} /></FormGrid>
          <TextAreaField label="对账说明" value={form.notes} onChange={set("notes")} />
          {draftEnabled ? null : <FileInput label="对账单或费用凭证（必传）" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴凭证" placeholder="选择 PDF、PNG 或 JPEG 凭证" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "execution" ? (
          <Stack compact>
          <fieldset className="richer-form-section richer-ai-recognition"><legend>订单识别回填</legend>
            <FormGrid>
              <SelectField label="订单业务方向" options={[{ value: "sale", label: "客户订单（销售）" }, { value: "purchase", label: "采购订单（采购）" }]} value={executionOrderDirection} onChange={(value) => { recognitionRequestIdRef.current += 1; setExecutionOrderDirection(value as "purchase" | "sale"); setExecutionOrderRecognition(null); setExecutionOrderAppliedFields(new Set()); setRecognitionError(""); }} sortOptions={false} />
              {draftEnabled ? null : <FileInput label="上传并识别订单（可选）" accept="application/pdf,image/png,image/jpeg" file={executionOrderFile} formats={["PDF", "PNG", "JPG"]} instruction="选择、拖拽或粘贴订单" placeholder="" onFileSelect={(nextFile) => { recognitionRequestIdRef.current += 1; setExecutionOrderFile(nextFile); setExecutionOrderRecognition(null); setExecutionOrderAppliedFields(new Set()); setRecognitionError(""); }} />}
            </FormGrid>
            <p className="richer-guidance">可填入参考号、日期和数量；文件同时归档为履约附件。</p>
            <Button disabled={recognizing || !(selectedDraftAttachment || executionOrderFile) || !form.dealId || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles || Boolean(executionOrderRecognition && !recognitionError)} onClick={() => void recognizeExecutionOrder()}>{recognizing ? "正在识别订单" : recognitionError ? "重新识别订单" : "AI 识别订单"}</Button>
            {recognitionError ? <ErrorState title="订单识别失败" message={recognitionError} /> : null}
            {executionOrderRecognition ? (() => {
              const recognizedOrderFields = (Object.keys(ORDER_RECOGNITION_FORM_FIELDS) as Array<keyof typeof ORDER_RECOGNITION_FORM_FIELDS>).filter((fieldName) => executionOrderRecognition.fields[fieldName].value);
              const allApplied = recognizedOrderFields.length > 0 && recognizedOrderFields.every((fieldName) => executionOrderAppliedFields.has(fieldName) && form[ORDER_RECOGNITION_FORM_FIELDS[fieldName]] === executionOrderRecognition.fields[fieldName].value);
              return <div className="richer-ai-recognition__result" aria-label="订单识别结果">
                <div className="richer-ai-recognition__summary" role="status"><div><strong>订单识别结果，{recognizedOrderFields.length} 个可填字段</strong></div><Button variant="primary" disabled={recognizedOrderFields.length === 0 || allApplied} onClick={applyExecutionOrderRecognition}>{allApplied ? "已填入全部字段" : "全部填入"}</Button></div>
                <dl className="richer-ai-recognition__evidence">{recognizedOrderFields.map((fieldName) => {
                  const field = executionOrderRecognition.fields[fieldName];
                  const formName = ORDER_RECOGNITION_FORM_FIELDS[fieldName];
                  const applied = executionOrderAppliedFields.has(fieldName) && form[formName] === field.value;
                  return <div key={fieldName} className={`richer-ai-recognition__evidence-item is-${field.confidence}`}><dt><span>{CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}</span><span className={`richer-ai-recognition__confidence is-${field.confidence}`}>{RECOGNITION_CONFIDENCE_LABELS[field.confidence]}</span></dt><dd><DisplayField label={`识别结果：${CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}`} value={field.value} />{field.sourceText ? <q>{field.sourceText}</q> : null}<Button disabled={applied} onClick={() => applyExecutionOrderField(fieldName)}>{applied ? "已填入此字段" : "填入此字段"}</Button></dd></div>;
                })}</dl>
              </div>;
            })() : null}
          </fieldset>
          <FormGrid>
            {form.purchaseContractId || form.saleContractId ? <DisplayField label="关联业务" value={labelOfDeal(boot.deals, form.dealId)} /> : <SelectField
              label="业务"
              required
              options={dealOptions}
              value={form.dealId}
              onChange={(value) => { recognitionRequestIdRef.current += 1; setExecutionOrderRecognition(null); setExecutionOrderAppliedFields(new Set()); setRecognitionError(""); setForm((current) => ({ ...current, dealId: value, purchaseExecutionBasisId: "", saleExecutionBasisId: "" })); }}
            />}
            {(["purchase", "sale"] as const).map(direction => {
              const contractId = direction === "purchase" ? form.purchaseContractId : form.saleContractId;
              const contract = boot.legalContracts.find(row => row.id === contractId);
              return contract ? <DisplayField key={direction} label="关联合同" value={`${direction === "purchase" ? "采购" : "销售"} · ${contract.contractNumber}`} /> : null;
            })}
            {(form.purchaseContractId || form.saleContractId) && !boot.contractLinks.some(link => form.purchaseContractId ? link.purchaseContractId === form.purchaseContractId : link.saleContractId === form.saleContractId)
              ? <p className="richer-guidance">关联合同尚未建立采销配对，可先保存草稿。</p> : null}
            <SelectField label="采购执行依据" required options={executionBasisOptions.filter(({ contract }) => contract.dealId === form.dealId && contract.direction === "purchase" && contract.executionStatus !== "stopped"
              && (!form.purchaseContractId || contract.id === form.purchaseContractId)
              && (!form.saleContractId || boot.contractLinks.some(link => link.purchaseContractId === contract.id && link.saleContractId === form.saleContractId))).map(({ contract, basis }) => ({ value: basis.id, label: `${contract.contractNumber}，${basis.basisNumber}，${basis.validFrom ?? "不限"} 至 ${basis.validTo ?? "不限"}，剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}` }))} value={form.purchaseExecutionBasisId} onChange={(value) => setForm((current) => ({ ...current, purchaseExecutionBasisId: value, saleExecutionBasisId: "" }))} />
            <SelectField label="销售执行依据" required options={executionBasisOptions.filter(({ contract }) => contract.dealId === form.dealId && contract.direction === "sale" && contract.executionStatus !== "stopped" && (!form.saleContractId || contract.id === form.saleContractId) && selectedPurchaseBasis && boot.contractLinks.some((link) => link.purchaseContractId === selectedPurchaseBasis.contract.id && link.saleContractId === contract.id)).map(({ contract, basis }) => ({ value: basis.id, label: `${contract.contractNumber}，${basis.basisNumber}，${basis.validFrom ?? "不限"} 至 ${basis.validTo ?? "不限"}，剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}` }))} value={form.saleExecutionBasisId} onChange={set("saleExecutionBasisId")} />
            {form.purchaseExecutionBasisId && selectedPurchaseBasis && !boot.contractLinks.some((link) => link.purchaseContractId === selectedPurchaseBasis.contract.id) ? <p className="richer-guidance">先在合同台账关联销售合同。</p> : null}
            <Field
              label="执行日期"
              required
              type="date"
              value={form.executionDate}
              onChange={set("executionDate")}
            />
            <Field
              label="执行数量"
              required
              inputMode="decimal"
              value={form.quantity}
              onChange={set("quantity")}
            />
            <Field
              label="业务参考号"
              value={form.reference}
              onChange={set("reference")}
            />
          </FormGrid>
          </Stack>
        ) : null}
        {selection.kind === "freight" ? (
          <Stack compact>
            {selection.deal ? <DisplayField label="关联业务" value={dealBusinessPath(boot, selection.deal)} hint="从业务地图发起，仅可关联当前业务的订单" /> : null}
            <FormGrid>
              <SelectField
                label="物流商"
                required
                options={carrierOptionsWithFolio}
                value={form.carrierPartyId}
                onChange={(value) => { const selected = folioOptionSelection(value); if (!selected) { set("carrierPartyId")(value); return; } void bindFolioDirect("parties", selected, { roles: ["carrier"] }, async (sourceId) => { const refreshed = await richerApi.parties(); const party = refreshed.find((row) => row.id === sourceId); if (!party?.roles.includes("carrier")) throw new ApiError("该 Folio 资料已接入的往来主体不是物流商，请先核对 Richer 业务资料。", 409); setParties(refreshed); set("carrierPartyId")(sourceId); }); }}
                createAction={boot.capabilities.createParties ? {
                  label: "新增物流商",
                  onSelect: () => openFolioCreateModal({
                    table: "parties",
                    role: "物流商",
                    title: "新增物流商",
                    onCreated: async (sourceId) => {
                      setParties(await richerApi.parties());
                      set("carrierPartyId")(sourceId);
                      notify("物流商已写入 Folio 并自动选中", "success");
                    },
                  }),
                } : undefined}
              />
              <Field
                label="运费单号"
                required
                value={form.reference}
                onChange={set("reference")}
              />
              <Field
                label="运费金额"
                required
                inputMode="decimal"
                value={form.amount}
                onChange={set("amount")}
              />
              <SelectField
                label="承担方"
                options={BORNE_OPTIONS}
                value={form.borneBy}
                onChange={set("borneBy")}
                sortOptions={false}
              />
            </FormGrid>
            <Panel
              title="关联执行记录"
              hint="按执行数量分摊；不可跨负责人"
            >
              {executionOptions.map((option) => (
                <CheckboxField
                  key={option.value}
                  label={option.label}
                  checked={selectedExecutionIds.includes(option.value)}
                  onCheckedChange={(checked) =>
                    setSelectedExecutionIds((current) =>
                      checked
                        ? [...current, option.value]
                        : current.filter((id) => id !== option.value),
                    )
                  }
                />
              ))}
              {executionOptions.length === 0 ? (
                <EmptyState
                  title="暂无可关联执行"
                  message="登记订单后可关联。"
                />
              ) : null}
            </Panel>
          </Stack>
        ) : null}
        {selection.kind === "document" ? (
          <Stack compact>
            <SelectField
              label="关联类型"
              options={[
                { value: "party", label: "往来主体" },
                { value: "trade_deal", label: "业务" },
                { value: "execution", label: "执行记录" },
                { value: "settlement_period", label: "结算期间" },
                { value: "legal_contract", label: "采购或销售合同" },
              ]}
              value={form.linkedType}
              onChange={(value) => {
                set("linkedType")(value);
                set("linkedId")("");
              }}
              sortOptions={false}
            />
            <SelectField
              label="关联对象"
              required
              options={linkedOptions[form.linkedType as LinkedType]}
              value={form.linkedId}
              onChange={set("linkedId")}
            />
            {draftEnabled ? null : <FileInput
              accept=".pdf,.png,.jpg,.jpeg"
              file={file}
              formats={["PDF", "PNG", "JPEG"]}
              label={form.linkedType === "legal_contract" ? "订单、对账单或其他合同附件" : "选择业务资料"}
              placeholder="文件不超过 8 MB"
              onFileSelect={setFile}
              onReject={setError}
            />}
          </Stack>
        ) : null}
        </div></fieldset>
        {error ? <ErrorState message={error} /> : null}
        <ModalActions align="end" className={`richer-input-workspace__footer${inline ? " richer-input-workspace__footer--inline" : ""}`}>
          {inline ? (
            <Button className="richer-footer-reset-btn" variant="secondary" disabled={saving || inlineSaving} onClick={() => { setFeedbackAction("leave"); void closeWorkflow(true); }} loading={saving && feedbackAction === "leave"}>
              清空重填
            </Button>
          ) : null}
          {draftEnabled ? <Button disabled={saving || inlineSaving || inputDraft.saveState === "loading"} onClick={() => {
            setFeedbackAction("draft"); setError(""); setSaving(true);
            void inputDraft.save().then(() => notify(pendingAttachmentCount ? "字段已保存，仍有附件需要重试上传。" : "草稿已保存，可以稍后继续填写。", "success")).catch(cause => setError(errorMessage(cause))).finally(() => setSaving(false));
          }} loading={saving && feedbackAction === "draft"}>保存草稿</Button> : null}
          {selection.kind === "dealEdit" ? (
            <Button disabled={saving || inlineSaving} icon={<Trash2 size={15} />} variant="danger" onClick={() => { setFeedbackAction("delete"); void removeDeal(); }} loading={saving && feedbackAction === "delete"}>
              删除业务
            </Button>
          ) : null}
          <Button
            disabled={saving || inlineSaving || Boolean(addingTaxRate) || (selection.kind === "legalContract" && (contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved" || contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved_missing_attachment"))}
            variant="primary"
            onClick={() => { setFeedbackAction("complete"); void (selection.kind === "legalContract" ? saveContractSide() : save()); }} loading={saving && feedbackAction === "complete"}
          >
            {draftEnabled ? selection.kind === "legalContract" && !selection.deal ? "确认合同录入" : "完成录入" : selection.kind === "legalContract" && contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved" ? `${form.contractDirection === "purchase" ? "采购" : "销售"}合同已保存` : selection.kind === "legalContract" && contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved_missing_attachment" ? "合同已保存，正式合同文件待补" : selection.kind === "legalContract" ? `保存${form.contractDirection === "purchase" ? "采购" : "销售"}合同草稿` : "保存"}
          </Button>
          {!inline ? (
            <Button disabled={saving || inlineSaving} onClick={() => { setFeedbackAction("leave"); void closeWorkflow(true); }} loading={saving && feedbackAction === "leave"}>
              {draftEnabled ? "保存并离开" : selection.kind === "legalContract" && (contractSaveStatus.purchase !== "idle" || contractSaveStatus.sale !== "idle") ? "完成" : "取消"}
            </Button>
          ) : null}
        </ModalActions>
      </Stack>
      </div>
  );
  return (
    <>
    {inline ? (
      <div className="richer-inline-contract-panel">
        {selection.inputDraftId ? (
          <Panel title="继续填写合同草稿">
            {workspaceBody}
          </Panel>
        ) : (
          <div className="panel">
            {workspaceBody}
          </div>
        )}
      </div>
    ) : (
      <Modal
        className={draftEnabled ? "richer-input-workspace" : selection.kind === "legalContract" || (selection.kind === "contractRevision" && selection.contract?.status === "draft" && !selection.document) ? "richer-contract-modal" : undefined}
        mobilePresentation="sheet"
        open
        closeOnEscape={!saving && !inlineSaving}
        hideCloseButton={saving || inlineSaving}
        title={modalTitle}
        onClose={() => void closeWorkflow()}
      >
        {workspaceBody}
      </Modal>
    )}
    <FolioBindingDialog
      key={folioBinding?.generation ?? "no-folio-binding"}
      boot={boot}
      table={folioBinding?.table ?? null}
      fixedConfiguration={folioBinding?.fixedConfiguration}
      initialSelection={folioBinding?.initialSelection}
      onClose={() => {
        if (folioBinding && folioBindingGeneration.current === folioBinding.generation) clearFolioBinding();
      }}
      onBound={folioBinding?.onBound}
      onSaved={async () => undefined}
    />
    <FolioCreateModal
      table={folioCreate?.table ?? null}
      role={folioCreate?.role}
      title={folioCreate?.title}
      onClose={() => setFolioCreate(null)}
      onCreated={async (sourceId) => {
        if (folioCreate) await folioCreate.onCreated(sourceId);
      }}
    />
    {creatingBusinessPortfolio ? (
      <InlinePortfolioCreateModal
        open
        boot={boot}
        customerGroups={customerGroups}
        onCustomerGroupsChange={setCustomerGroups}
        onClose={() => setCreatingBusinessPortfolio(false)}
        onCreated={handleInlinePortfolioCreated}
      />
    ) : null}
    {creatingDeal ? (
      <InlineDealCreateModal
        open
        boot={boot}
        customerGroups={customerGroups}
        businessPortfolios={businessPortfolios}
        products={products}
        ownerOptions={ownerOptions}
        initialPortfolioId={form.businessPortfolioId || undefined}
        initialProductId={selectedContractProductIds.find(Boolean)}
        onCustomerGroupsChange={setCustomerGroups}
        onPortfolioCreated={handleInlinePortfolioCreated}
        onProductsChange={setProducts}
        onClose={() => setCreatingDeal(false)}
        onCreated={handleInlineDealCreated}
      />
    ) : null}
    {confirmDialog}
    </>
  );
}
