import { errorMessage } from './errorMessage'
import { useEffect, useMemo, useState } from "react";
import { Button } from "@trada/ui/controls";
import { DisplayField, Field, FormGrid, SelectField, TextAreaField } from "@trada/ui/form";
import { Stack } from "@trada/ui/layout";
import { Modal, ModalActions, useConfirmDialog } from "@trada/ui/surfaces";
import { DataTable, type DataTableColumn } from "@trada/ui/table";
import { ErrorState } from "@trada/ui/states";
import { DraftAttachments } from "./DraftAttachments";
import { InputDraftSaveStatus } from "./InputDraftList";
import { richerApi, type Bootstrap, type Execution } from "./api";
import type { InputDraftAttachmentRole } from "./inputDraftApi";
import { useInputDraft } from "./useInputDraft";
import { restoreWorkflowForm, workflowDraftContext, workflowDraftFields, workflowDraftSubmitAction } from "./workflowDraftState";
import type { Selection } from "./workflowTypes";

type Props = { boot: Bootstrap; selection: Selection; onClose: () => void; onSaved: (message: string, tone?: "success" | "error") => void; onDraftPersisted: (id: string) => void };

function businessDate(value?: string) { return value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : value || "—"; }
function periodExecutions(boot: Bootstrap, selection: Selection) {
  if (!selection.period) return [];
  const { period } = selection;
  const currentTermsVersion = boot.deals.find((deal) => deal.id === period.dealId)?.currentTermsVersion ?? 0;
  return boot.executions.filter((row) =>
    row.dealId === period.dealId &&
    businessDate(row.executionDate) >= period.periodStart &&
    businessDate(row.executionDate) <= period.periodEnd &&
    (period.contractId === null ||
      (!row.purchaseContractId && !row.saleContractId && currentTermsVersion > 0) ||
      (period.direction === "receivable"
        ? row.saleContractId === period.contractId
        : row.purchaseContractId === period.contractId)),
  );
}
function executionLabel(row: Execution) { return row.reference?.trim() || `${row.executionDate}，${row.quantity}`; }
function settlementContracts(boot: Bootstrap, selection: Selection) {
  const requiredDirection = selection.settlementDirection === "payable" ? "purchase" : selection.settlementDirection === "receivable" ? "sale" : undefined;
  const documented = new Set(boot.documents.filter((row) => row.linkedType === "legal_contract" && row.documentKind === "main_contract" && row.isCurrent).map((row) => row.linkedId));
  return boot.legalContracts.filter((contract) => contract.status === "effective" && (!selection.deal || contract.dealId === selection.deal.id) && (!requiredDirection || contract.direction === requiredDirection) && (!selection.settlementStartDate || !contract.effectiveDate || contract.effectiveDate <= selection.settlementStartDate) && (!selection.settlementEndDate || !contract.expiryDate || contract.expiryDate >= selection.settlementEndDate) && documented.has(contract.id));
}
function title(kind: Selection["kind"]) {
  if (kind === "settlement") return "创建结算周期";
  if (kind === "confirm") return "确认结算版本";
  if (kind === "reopen") return "重开结算期间";
  return "新增结算调整";
}

export function SettlementWorkflowModal({ boot, selection, onClose, onSaved, onDraftPersisted }: Props) {
  const contracts = useMemo(() => settlementContracts(boot, selection), [boot, selection]);
  const defaultContract = selection.contract ?? (contracts.length === 1 ? contracts[0] : undefined);
  const [form, setForm] = useState<Record<string, string>>(() => ({
    settlementContractId: defaultContract?.id ?? "", dealId: selection.deal?.id ?? defaultContract?.dealId ?? "",
    direction: selection.settlementDirection ?? (defaultContract?.direction === "purchase" ? "payable" : "receivable"),
    periodStart: selection.settlementStartDate ?? defaultContract?.effectiveDate ?? "", periodEnd: selection.settlementEndDate ?? defaultContract?.expiryDate ?? "",
    executionId: "", amount: "", reason: "", contractDirection: "purchase", primaryAttachmentId: "",
  }));
  const [confirmedAmounts, setConfirmedAmounts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [feedbackAction, setFeedbackAction] = useState("complete");
  const [error, setError] = useState("");
  const [pendingAttachmentCount, setPendingAttachmentCount] = useState(0);
  const context = workflowDraftContext(selection, form);
  const draftEnabled = Boolean(context.formKind);
  const fields = workflowDraftFields({ selection, form, productIds: [], confirmedAmounts, selectedExecutionIds: [], executionOrderDirection: "sale", documentType: "contract", recognizedFields: {}, recognitionAppliedFields: [], embeddedMasterData: [] });
  const inputDraft = useInputDraft({ enabled: draftEnabled, contextKey: `${selection.kind}:${selection.inputDraftId ?? "new"}:${selection.period?.id ?? ""}`, draftId: selection.inputDraftId, formKind: context.formKind ?? "settlement", dealId: context.dealId, targetId: context.targetId, baseVersion: context.baseVersion, fields, editRevision: JSON.stringify(fields), onHydrate: (draft) => {
    setForm((current) => restoreWorkflowForm(draft, current));
    if (draft.fields.confirmedAmounts && typeof draft.fields.confirmedAmounts === "object") setConfirmedAmounts(draft.fields.confirmedAmounts as Record<string, string>);
  } });
  useEffect(() => { if (inputDraft.draft?.id) onDraftPersisted(inputDraft.draft.id); }, [inputDraft.draft?.id, onDraftPersisted]);
  const rows = periodExecutions(boot, selection);
  const set = (name: string) => (value: string) => setForm((current) => ({ ...current, [name]: value }));
  const save = async () => {
    setSaving(true); setError("");
    try {
      if (draftEnabled) {
        if (pendingAttachmentCount) throw new Error("还有附件未上传成功，请重试或移除后再完成录入。已填写内容可以保存草稿。");
        if (selection.kind === "settlement" && (!form.dealId || !form.settlementContractId || !form.direction || !form.periodStart || !form.periodEnd)) throw new Error("请完整填写结算周期。未完成时可以保存草稿。");
        if (selection.kind === "confirm" && (!selection.period || !rows.length || rows.some((row) => !confirmedAmounts[row.id]?.trim()))) throw new Error("请逐行填写本期间全部执行记录的确认金额。未完成时可以保存草稿。");
        const response = await inputDraft.submit(workflowDraftSubmitAction(selection), inputDraft.attachments.filter((row) => row.isCurrent).map((attachment) => ({ attachmentId: attachment.id, usage: "formal_document" as const })));
        onSaved(response.replayed ? "已确认上次提交成功，未重复创建记录。" : "录入和附件已保存，业务数据已更新。");
        return;
      }
      if (selection.kind === "reopen") {
        if (!selection.period || !form.reason.trim()) throw new Error("请说明重开原因。");
        await richerApi.reopenSettlement(selection.period.id, form.reason);
      } else if (selection.kind === "adjustment") {
        if (!selection.period || !form.executionId || !form.amount.trim() || !form.reason.trim()) throw new Error("请完整填写调整。");
        await richerApi.addAdjustment(selection.period.id, { executionId: form.executionId, amount: form.amount, reason: form.reason });
      } else throw new Error("当前结算操作需要通过草稿提交。");
      onSaved("结算已保存。");
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setSaving(false); }
  };
  const { confirm, confirmDialog } = useConfirmDialog();
  const close = async () => {
    if (!draftEnabled) return onClose();
    if (pendingAttachmentCount && !await confirm({ title: "保存字段并离开？", message: "已保存的字段和附件会保留。尚未上传成功的本机文件无法随草稿恢复，下次需要重新选择。", confirmLabel: "保存字段并离开" })) return;
    try { await inputDraft.save(); onClose(); } catch (cause) { setError(errorMessage(cause)); }
  };
  return <><Modal mobilePresentation="sheet" open title={title(selection.kind)} closeOnEscape={!saving} hideCloseButton={saving} onClose={() => void close()} className={draftEnabled ? "richer-input-workspace" : undefined}>
    <Stack compact>
      {draftEnabled ? <><div className="richer-input-workspace__summary"><p>可以先上传资料，也可以先填写。未完成的内容会自动保存到“我的草稿”。</p><InputDraftSaveStatus state={inputDraft.saveState} savedAt={inputDraft.draft?.updatedAt} error={inputDraft.error} pendingAttachmentCount={pendingAttachmentCount} /></div><details className="richer-input-workspace__attachments"><summary>附件资料{inputDraft.attachments.length ? `，${inputDraft.attachments.length} 份已保存` : "，支持拖拽、粘贴和多选"}</summary><DraftAttachments draftId={inputDraft.draft?.id} attachments={inputDraft.attachments} disabled={saving} uploadAttachment={inputDraft.uploadAttachment} removeAttachment={inputDraft.removeAttachment} defaultRole={"reconciliation_statement" as InputDraftAttachmentRole} onPendingCountChange={setPendingAttachmentCount} /></details></> : null}
      {selection.kind === "settlement" ? <FormGrid><SelectField label="关联合同" required options={contracts.map((contract) => ({ value: contract.id, label: `${contract.direction === "purchase" ? "上游" : "下游"}，${contract.contractNumber}` }))} value={form.settlementContractId} onChange={(value) => { const contract = boot.legalContracts.find((row) => row.id === value); setForm((current) => ({ ...current, settlementContractId: value, dealId: contract?.dealId ?? "", direction: contract?.direction === "purchase" ? "payable" : "receivable", periodStart: selection.settlementStartDate ?? contract?.effectiveDate ?? "", periodEnd: selection.settlementEndDate ?? contract?.expiryDate ?? "" })); }} /><DisplayField label="业务" value={boot.deals.find((row) => row.id === form.dealId)?.code ?? "—"} /><DisplayField label="对账方向" value={form.direction === "receivable" ? "应收" : "应付"} /><Field label="期间开始" required type="date" value={form.periodStart} onChange={set("periodStart")} /><Field label="期间结束" required type="date" value={form.periodEnd} onChange={set("periodEnd")} /></FormGrid> : null}
      {selection.kind === "confirm" ? <Stack compact><div className="richer-form-section"><strong>确认影响</strong><p className="richer-guidance">确认后锁定整个期间；请逐行核对。</p></div>{rows.length > 0 ? <DataTable ariaLabel="本期间逐行确认" tableId="richer.settlements.confirm_lines" viewMode="compact" viewProtection={{ inlineEditing: true }} columns={[{ key: "date", title: "执行日期", width: "date", filterType: "date", getValue: (row: Execution) => row.executionDate, render: (row: Execution) => row.executionDate }, { key: "reference", title: "参考号", width: "identity", getValue: (row: Execution) => executionLabel(row), render: (row: Execution) => executionLabel(row) }, { key: "quantity", title: "数量", width: "quantity", numeric: true, filterType: "number", getValue: (row: Execution) => row.quantity, render: (row: Execution) => row.quantity }, { key: "amount", title: "确认金额", width: "amount", minWidth: "10rem", allowOverflow: true, render: (row: Execution) => <Field label={`执行记录 ${executionLabel(row)} 确认金额`} required inputMode="decimal" value={confirmedAmounts[row.id] ?? ""} onChange={(value) => setConfirmedAmounts((current) => ({ ...current, [row.id]: value }))} /> }] satisfies DataTableColumn<Execution>[]} rowKey={(row) => row.id} rows={rows} stickyFirstColumn tableClassName="richer-table" /> : <ErrorState message="该期间没有可确认的执行记录。" />}</Stack> : null}
      {selection.kind === "reopen" ? <TextAreaField label="重开原因" required value={form.reason} onChange={set("reason")} /> : null}
      {selection.kind === "adjustment" ? <FormGrid><Field label="执行记录" required value={form.executionId} onChange={set("executionId")} /><Field label="调整金额" required inputMode="decimal" value={form.amount} onChange={set("amount")} /><TextAreaField label="调整原因" required value={form.reason} onChange={set("reason")} /></FormGrid> : null}
      {error ? <ErrorState message={error} /> : null}
      <ModalActions align="end">{draftEnabled ? <Button disabled={saving || inputDraft.saveState === "loading"} onClick={() => void inputDraft.save().catch((cause) => setError(errorMessage(cause)))} loading={inputDraft.saveState === "loading" && !saving}>保存草稿</Button> : null}<Button disabled={saving} variant="primary" onClick={() => { setFeedbackAction("complete"); void save(); }} loading={saving && feedbackAction === "complete"}>{draftEnabled ? "完成录入" : "保存"}</Button><Button disabled={saving} onClick={() => { setFeedbackAction("leave"); void close(); }} loading={saving && feedbackAction === "leave"}>{draftEnabled ? "保存并离开" : "取消"}</Button></ModalActions>
    </Stack>
  </Modal>{confirmDialog}</>;
}
