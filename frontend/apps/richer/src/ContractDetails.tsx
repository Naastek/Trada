import { useState } from "react";
import { Archive, CheckCircle2, ExternalLink, FileUp, FolderKanban, GitFork, Pencil, Receipt, RefreshCw, ScrollText, Tag } from "lucide-react";
import { Button, TextAction } from "@trada/ui/controls";
import { DisplayField, FormGrid, SelectField } from "@trada/ui/form";
import { PageActions, Stack } from "@trada/ui/layout";
import { Modal, ModalActions, useConfirmDialog } from "@trada/ui/surfaces";
import { DataTable, type DataTableColumn } from "@trada/ui/table";
import { richerApi, type Bootstrap, type Execution, type LegalContract, type QuotaDeductionBasis, type TradeDeal } from "./api";
import { Status } from "./components/WorkspacePrimitives";
import { pactaContractUrl } from "./pactaLinks";
import { notify } from "./toast";
import {
  OTHER_COST_TYPE_LABELS,
  contractDirectionLabel,
  dealBusinessPath,
  downloadDocument,
  errorMessage,
  formatAmount,
  formatBusinessDate,
  formatQuantity,
  labelOfParty,
  labelOfProduct,
} from "./workspaceModel";
import type { Selection } from "./workflowTypes";

export function OrderContractLinks({ row, contracts, onOpen }: {
  row: Execution;
  contracts: LegalContract[];
  onOpen: (selection: Selection) => void;
}) {
  return (["purchase", "sale"] as const).map(direction => {
    const id = direction === "purchase" ? row.purchaseContractId : row.saleContractId;
    const revisionId = direction === "purchase" ? row.purchaseContractRevisionId : row.saleContractRevisionId;
    const priceIntervalId = direction === "purchase" ? row.purchasePriceIntervalId : row.salePriceIntervalId;
    if (!id) return null;
    const contract = contracts.find(item => item.id === id && item.dealId === row.dealId);
    const revision = contract?.revisions?.find(item => item.id === revisionId);
    const label = direction === "purchase" ? "采购" : "销售";
    return <div key={direction}>{contract
      ? <TextAction onClick={() => onOpen({ kind: "contractDetails", contract, contractRevisionId: revisionId ?? undefined, contractPriceIntervalId: priceIntervalId ?? undefined })}>
        {label} {revision?.contractNumber ?? contract.contractNumber}{revision ? ` v${revision.revisionNumber}` : ""}
      </TextAction>
      : <span>{label}合同已不可见</span>}</div>;
  });
}

const CONTRACT_STATUS_LABELS: Record<LegalContract["status"], string> = {
  draft: "待核对",
  effective: "已生效",
  terminated: "已终止",
  expired: "已到期",
  archived: "已归档",
};

export function ContractDetails({ boot, contract, revisionId, priceIntervalId, onClose, onGoToBusiness, onOpenFolioContract, onOpen, onReload }: {
  boot: Bootstrap;
  contract: LegalContract;
  revisionId?: string;
  priceIntervalId?: string;
  onClose: () => void;
  onGoToBusiness: (deal: TradeDeal) => void;
  onOpenFolioContract?: (target: { recordId?: string | null; code?: string | null }) => void;
  onOpen?: (selection: Selection) => void;
  onReload?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { confirm, confirmDialog } = useConfirmDialog();
  const readOnly = true;
  const deal = boot.deals.find(item => item.id === contract.dealId);
  const revision = contract.revisions?.find(item => item.id === revisionId);
  const terms = revision ?? contract;
  const basis = priceIntervalId ? contract.executionBases?.find(row => row.priceIntervals.some(interval => interval.id === priceIntervalId)) : undefined;
  const interval = basis?.priceIntervals.find(row => row.id === priceIntervalId);
  const documents = boot.documents.filter(item => item.linkedType === "legal_contract" && item.linkedId === contract.id
    && (revisionId ? item.contractRevisionId === revisionId || item.id === interval?.sourceDocumentId : item.isCurrent));
  const currentMainDocument = boot.documents.find(item => item.linkedType === "legal_contract" && item.linkedId === contract.id && item.documentKind === "main_contract" && item.isCurrent);
  const orders = boot.executions.filter(item => item.purchaseContractId === contract.id || item.saleContractId === contract.id);
  const contractCosts = boot.otherCosts.filter(item => item.contractId === contract.id || Boolean(item.contractIds?.includes(contract.id)));
  const lines = contract.lines ?? [];
  const perProductTerms = lines.some((line) => Boolean(line.taxBasis || line.tradeTerm || line.priceBasis || line.paymentDays != null));
  const dealActive = !deal || deal.status === "active";
  const canEdit = false;
  const [basisValue, setBasisValue] = useState<QuotaDeductionBasis>(contract.quotaDeductionBasis ?? "auto_direction");
  const [updatingBasis, setUpdatingBasis] = useState(false);
  const progress = contract.fulfillmentProgress ?? null;

  const handleQuotaBasisChange = async (next: string) => {
    const nextBasis = next as QuotaDeductionBasis;
    setBasisValue(nextBasis);
    setUpdatingBasis(true);
    try {
      await richerApi.updateContractQuotaDeductionBasis(contract.id, nextBasis);
      notify("合同额度扣减口径已更新并同步重算履约", "success");
      onReload?.();
    } catch (cause) {
      setBasisValue(contract.quotaDeductionBasis ?? "auto_direction");
      notify(errorMessage(cause), "error");
    } finally {
      setUpdatingBasis(false);
    }
  };

  const runLifecycle = async (action: "activate" | "archive" | "restore") => {
    const config = action === "activate"
      ? { title: "确认合同核对生效", message: `确定合同「${contract.contractNumber}」已核对完成并生效吗？`, confirmLabel: "确认生效", success: "合同已核对生效" }
      : action === "archive"
        ? { title: "确认归档合同", message: `确定归档合同「${contract.contractNumber}」吗？`, confirmLabel: "确认归档", success: "合同已归档" }
        : { title: "确认恢复归档合同", message: `确定恢复合同「${contract.contractNumber}」吗？`, confirmLabel: "确认恢复", success: "合同已恢复" };
    if (!await confirm({ ...config, impact: ["合同修订、报价行与附件历史均会完整保留。"] })) return;
    setBusy(true);
    try {
      if (action === "archive") await richerApi.deactivateLegalContract(contract.id);
      else await richerApi.activateLegalContract(contract.id);
      notify(config.success, "success");
      onReload?.();
    } catch (cause) {
      notify(errorMessage(cause), "error");
    } finally {
      setBusy(false);
    }
  };

  return <>
    <Modal mobilePresentation="sheet" open title={`${contractDirectionLabel(contract)} ${terms.contractNumber}`} onClose={onClose}>
      <Stack>
        <PageActions>
          {onOpen ? (
            <Button
              variant="secondary"
              icon={<GitFork size={14} aria-hidden="true" />}
              onClick={() => onOpen({
                kind: "lineage",
                lineageAnchor: {
                  anchorType: "contract",
                  anchorId: contract.id,
                  title: contract.folioCode || terms.contractNumber,
                },
              })}
            >
              全链路追踪
            </Button>
          ) : null}
          <a
            className="button button--secondary"
            href={pactaContractUrl(contract.folioContractId)}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink size={14} aria-hidden="true" /> 去 Pacta 查看 / 维护合同
          </a>
        </PageActions>
        {canEdit && onOpen && (boot.capabilities.manageContracts || (boot.capabilities.settle && contract.status === "draft")) ? (
          <PageActions>
            {boot.capabilities.manageContracts ? (
              <Button icon={<Pencil size={15} />} variant="primary" onClick={() => onOpen({ kind: "contractRevision", contract })}>
                {contract.status === "draft" ? "编辑 / 补全条款" : "修订合同"}
              </Button>
            ) : null}
            {boot.capabilities.manageContracts ? (
              <Button icon={<Tag size={15} />} onClick={() => onOpen({ kind: "contractLines", contract })}>
                录报价 / 调价
              </Button>
            ) : null}
            {boot.capabilities.manageContracts ? (
              <Button icon={<Receipt size={15} />} onClick={() => onOpen({ kind: "otherCost", contract })}>
                记合同费用
              </Button>
            ) : null}
            {boot.capabilities.manageContracts ? (
              <Button icon={<FolderKanban size={15} />} onClick={() => onOpen({ kind: "contractGroupAssign", contract })}>
                调整归组
              </Button>
            ) : null}
            {boot.capabilities.settle && contract.status === "draft" ? (
              <Button disabled={busy} icon={<CheckCircle2 size={15} />} onClick={() => void runLifecycle("activate")}>
                核对生效
              </Button>
            ) : null}
          </PageActions>
        ) : null}

        <FormGrid>
          {contract.title ? <DisplayField label="合同名称" value={contract.title} /> : null}
          <DisplayField label="所属合同归组" value={deal ? `${dealBusinessPath(boot, deal)}${deal.tradeType ? ` · ${deal.tradeType}` : ""}` : contract.dealId ? "归组已不可见" : "未归组"} />
          <DisplayField label="合同状态" value={`${CONTRACT_STATUS_LABELS[contract.status]}${revisionId ? (revision ? `（冻结版本 v${revision.revisionNumber}）` : "（冻结版本不可见）") : ` · v${contract.currentRevision}`}`} />
          {contract.folioCode ? (
            <DisplayField label="Folio 编号" value={contract.folioCode} />
          ) : null}
          {basis && interval ? <DisplayField label="冻结执行依据" value={basis.basisNumber} hint={`${interval.startDate ?? "不限"} 至 ${interval.endDate ?? "不限"}`} /> : null}
          {(!revisionId || revision) ? <>
            <DisplayField label="我方签约主体" value={boot.ownEntities.find(row => row.id === terms.ownEntityId)?.name ?? "—"} />
            <DisplayField label="往来主体" value={labelOfParty(boot.parties, terms.partyId)} />
            <DisplayField label="合同种类" value={contract.documentNature === "framework" ? "框架合同" : contract.documentNature === "addendum" ? "补充协议" : contract.documentNature === "quotation" ? "报价单" : contract.documentNature === "other" ? "其他" : contract.contractStructure === "framework" ? "框架合同" : "正式合同"} />
            <DisplayField label="签署日期" value={formatBusinessDate(terms.signedDate ?? undefined)} />
            <DisplayField label="生效 / 到期日期" value={`${formatBusinessDate(terms.effectiveDate ?? undefined)} ~ ${formatBusinessDate(terms.expiryDate ?? undefined)}`} />
            <DisplayField label="履行区间与账期" value={`${formatBusinessDate(terms.executionStartDate ?? undefined)} ~ ${formatBusinessDate(terms.executionEndDate ?? undefined)} · ${terms.paymentDays !== null ? `${terms.paymentDays} 天` : perProductTerms ? "按产品分别设置" : "账期未填"}`} />
            <DisplayField label="合同口径金额" value={terms.pricingMode === "total_amount" ? formatAmount(terms.totalAmount, terms.currency) : terms.quantity && terms.unitPrice ? `${formatQuantity(terms.quantity)} ${terms.quantityUnit ?? ""} × ${formatAmount(terms.unitPrice, terms.currency)}` : "按产品报价行或待补报价"} />
            <DisplayField label="税率与交付" value={perProductTerms && !terms.taxBasis && !terms.priceBasis ? "按产品分别设置（见下方明细）" : `${terms.taxBasis === "tax_inclusive" ? "含税" : terms.taxBasis === "tax_exclusive" ? "不含税" : perProductTerms ? "按产品设置" : "未填"}${terms.taxRate !== null ? ` ${terms.taxRate}%` : ""} · ${terms.tradeTerm ? `${terms.tradeTerm} · ` : ""}${terms.priceBasis === "delivered" ? "到货价" : terms.priceBasis === "ex_works" ? "出厂价" : perProductTerms ? "按产品设置" : "交付方式未填"}`} />
          </> : null}
        </FormGrid>

        <section aria-label="履约执行进度">
          <div className="richer-section-header-row">
            <h3>履约执行进度（来自 Pacta 实时同步）</h3>
            {canEdit && boot.capabilities.manageContracts && (contract.direction === "purchase" || contract.direction === "sale") ? (
              <SelectField
                label="额度扣减口径"
                value={basisValue}
                disabled={updatingBasis}
                onChange={(value) => void handleQuotaBasisChange(value)}
                options={[
                  { value: "auto_direction", label: contract.direction === "purchase" ? "默认（采购按提货量）" : "默认（销售按实收量）" },
                  { value: "outbound", label: "按提货量扣减" },
                  { value: "received", label: "按实收量扣减" },
                ]}
              />
            ) : null}
          </div>
          {progress && progress.productProgress.length > 0 ? (
            <DataTable
              ariaLabel="合同分产品履约进度表"
              tableId="richer.contract_details.fulfillment_progress"
              viewMode="compact"
              columns={[
                {
                  key: "product",
                  title: "产品",
                  width: "identity",
                  getValue: (item) => `${item.productName} ${item.productSpec ?? ""}`.trim(),
                  render: (item) => (
                    <>
                      <strong>{item.productName}</strong>
                      {item.productSpec ? <div className="richer-cell-muted">{item.productSpec}</div> : null}
                    </>
                  ),
                },
                {
                  key: "agreed",
                  title: "约定总量",
                  width: "quantity",
                  render: (item) => {
                    const unit = item.agreedUnit || item.packageUnit || "箱";
                    return item.isFrameworkUnlimited
                      ? <Status tone="neutral">框架不限量</Status>
                      : item.agreedQuantity !== null ? `${formatQuantity(String(item.agreedQuantity))} ${unit}` : "—";
                  },
                },
                { key: "orderedPending", title: "已下单待提", width: "quantity", numeric: true, render: (item) => `${formatQuantity(String(item.orderedPendingPickupBoxQty))} ${item.packageUnit || "箱"}` },
                { key: "inTransit", title: "已提在途", width: "quantity", numeric: true, render: (item) => `${formatQuantity(String(item.pickedUpInTransitBoxQty))} ${item.packageUnit || "箱"}` },
                { key: "pickedUp", title: "累计提货", width: "quantity", numeric: true, render: (item) => `${formatQuantity(String(item.actualPickedUpBoxQty))} ${item.packageUnit || "箱"}` },
                { key: "received", title: "客户实收", width: "quantity", numeric: true, render: (item) => `${formatQuantity(String(item.receivedBoxQty))} ${item.packageUnit || "箱"}` },
                {
                  key: "remaining",
                  title: "剩余可用",
                  width: "quantity",
                  render: (item) => {
                    const unit = item.agreedUnit || item.packageUnit || "箱";
                    const overDispatched = item.remainingAvailableQty !== null && item.remainingAvailableQty < 0;
                    return item.isFrameworkUnlimited ? (
                      <span className="richer-cell-muted">不限</span>
                    ) : item.remainingAvailableQty !== null ? (
                      overDispatched
                        ? <Status tone="critical">超发 {formatQuantity(String(Math.abs(item.remainingAvailableQty)))} {unit}</Status>
                        : <strong>{formatQuantity(String(item.remainingAvailableQty))} {unit}</strong>
                    ) : "—";
                  },
                },
              ] satisfies DataTableColumn<(typeof progress.productProgress)[number]>[]}
              rowKey={(item) => item.quotaId}
              rows={progress.productProgress}
              stickyFirstColumn
              tableClassName="richer-table"
              viewportClassName="richer-table-scroll"
            />
          ) : (
            <p className="richer-cell-muted">暂无 Pacta 关联提货或实收记录，Pacta 录入订单与提货后将自动更新本合同进度。</p>
          )}
        </section>

        <section aria-label="产品与报价明细">
          <h3>产品与报价明细（{lines.length} 行）</h3>
          {lines.length ? (
            <DataTable
              ariaLabel="合同产品报价行"
              tableId="richer.contract_details.quote_lines"
              viewMode="compact"
              columns={[
                { key: "product", title: "产品", width: "identity", getValue: (line) => labelOfProduct(boot.products, line.productId) ?? line.productId, render: (line) => <strong>{labelOfProduct(boot.products, line.productId) ?? line.productId}</strong> },
                { key: "quantity", title: "数量", width: "quantity", numeric: true, filterType: "number", getValue: (line) => line.quantity, render: (line) => line.quantity ? `${formatQuantity(line.quantity)} ${line.quantityUnit ?? ""}` : "—" },
                {
                  key: "price",
                  title: "单价 / 总价",
                  width: "amount",
                  numeric: true,
                  filterType: "number",
                  getValue: (line) => line.pricingMode === "total_amount" ? line.totalAmount : line.unitPrice,
                  render: (line) => line.pricingMode === "total_amount"
                    ? formatAmount(line.totalAmount, contract.currency)
                    : line.unitPrice ? formatAmount(line.unitPrice, contract.currency) : <Status tone="warning">待报价</Status>,
                },
                {
                  key: "tax",
                  title: "含税 / 税率",
                  width: "status",
                  numeric: true,
                  render: (line) => {
                    const effectiveTaxBasis = line.taxBasis ?? contract.taxBasis;
                    const effectiveTaxRate = line.taxRate ?? contract.taxRate;
                    return `${effectiveTaxBasis === "tax_inclusive" ? "含税" : effectiveTaxBasis === "tax_exclusive" ? "未税" : ""}${effectiveTaxRate != null ? `${effectiveTaxBasis ? " " : ""}${effectiveTaxRate}%` : ""}` || "—";
                  },
                },
                ...(perProductTerms ? [{
                  key: "terms",
                  title: "贸易术语 / 交付",
                  width: "content" as const,
                  render: (line: (typeof lines)[number]) => {
                    const effectiveTradeTerm = line.tradeTerm ?? contract.tradeTerm;
                    const effectivePriceBasis = line.priceBasis ?? contract.priceBasis;
                    return [effectiveTradeTerm, effectivePriceBasis === "delivered" ? "到货价" : effectivePriceBasis === "ex_works" ? "出厂价" : null].filter(Boolean).join(" · ") || "—";
                  },
                }, {
                  key: "paymentDays",
                  title: "账期",
                  width: "status" as const,
                  render: (line: (typeof lines)[number]) => {
                    const effectivePaymentDays = line.paymentDays ?? contract.paymentDays;
                    return effectivePaymentDays != null ? `${effectivePaymentDays} 天` : "—";
                  },
                }] : []),
                { key: "valid", title: "有效期", width: "date", render: (line) => `${line.validFrom || "不限"} ~ ${line.validTo || "长期有效"}` },
                { key: "reason", title: "说明", width: "content", render: (line) => line.changeReason || "—" },
              ] satisfies DataTableColumn<(typeof lines)[number]>[]}
              rowKey={(line) => line.id}
              rows={lines}
              stickyFirstColumn
              tableClassName="richer-table"
              viewportClassName="richer-table-scroll"
            />
          ) : (
            <p className="richer-cell-muted">
              {contract.contractStructure === "framework"
                ? "框架合同尚未录入分产品报价，可点击上方「录报价 / 调价」维护不同品名与调价生效日期。"
                : "当前合同按表头统一条款维护；如需拆分为多产品或按月调价，可点击「录报价 / 调价」。"}
            </p>
          )}
        </section>

        <section aria-label="合同其他费用">
          <h3>合同其他费用（{contractCosts.length} 项）</h3>
          {contractCosts.length ? (
            <DataTable
              ariaLabel="合同挂接其他费用"
              tableId="richer.contract_details.other_costs"
              viewMode="compact"
              columns={[
                {
                  key: "label",
                  title: "费用类型与名称",
                  width: "wide-content",
                  getValue: (cost) => `${cost.code ?? ""} ${cost.label} ${OTHER_COST_TYPE_LABELS[cost.costType]}`,
                  render: (cost) => (
                    <>
                      <strong>{cost.code ? `${cost.code} · ` : ""}{cost.label}</strong>
                      <div className="richer-cell-muted">
                        {OTHER_COST_TYPE_LABELS[cost.costType]}
                        {cost.allocationScope === "order_allocated" ? " · 按订单分摊" : " · 合同直挂"}
                        {cost.payeePartyId ? ` · ${labelOfParty(boot.parties, cost.payeePartyId)}` : ""}
                        {cost.borneBy && cost.borneBy !== "company" ? ` · ${cost.borneBy === "supplier" ? "供应商承担" : "客户承担"}` : ""}
                      </div>
                    </>
                  ),
                },
                {
                  key: "expectedPaymentDate",
                  title: "预计付款日",
                  width: "date",
                  render: (cost) => cost.expectedPaymentDate
                    ? formatBusinessDate(cost.expectedPaymentDate)
                    : (!cost.borneBy || cost.borneBy === "company")
                      ? <Status tone="warning">缺预计付款日</Status>
                      : "—",
                },
                { key: "amount", title: "当前经营口径", width: "amount", numeric: true, render: (cost) => <strong>{formatAmount(cost.effectiveAmount, cost.currency)}</strong> },
                {
                  key: "status",
                  title: "状态",
                  width: "status",
                  render: (cost) => (
                    <>
                      <Status tone={cost.status === "reconciled" ? "positive" : "warning"}>
                        {cost.status === "estimated" ? "预估待对账" : cost.status === "actual" ? "已登记实际" : "已冲抵"}
                      </Status>
                      {cost.status === "estimated" && canEdit && onOpen && boot.capabilities.manageContracts ? (
                        <div>
                          <TextAction onClick={() => onOpen({ kind: "otherCostReconcile", otherCost: cost, contract, deal })}>
                            登记实际并冲抵
                          </TextAction>
                        </div>
                      ) : null}
                    </>
                  ),
                },
              ] satisfies DataTableColumn<(typeof contractCosts)[number]>[]}
              rowKey={(cost) => cost.id}
              rows={contractCosts}
              stickyFirstColumn
              tableClassName="richer-table"
              viewportClassName="richer-table-scroll"
            />
          ) : (
            <p className="richer-cell-muted">暂未挂接运费、仓储费、样品费等其他费用；点击上方「记合同费用」即可挂接并自动汇总到所属合同归组。</p>
          )}
        </section>

        <section aria-label="合同文件">
          <div className="richer-section-header-row">
            <h3>合同文件</h3>
            {canEdit && onOpen && boot.capabilities.uploadDocuments ? (
              <Button icon={<FileUp size={15} />} onClick={() => onOpen(currentMainDocument ? { kind: "contractRevision", contract, document: currentMainDocument } : { kind: "contractFile", contract })}>
                {currentMainDocument ? "更新合同原件" : "上传合同原件"}
              </Button>
            ) : null}
          </div>
          {documents.length ? <ul>{documents.map(document => <li key={document.id}>
            <TextAction onClick={() => void downloadDocument(document)}>{document.fileName} · 文件 v{document.version}</TextAction>
          </li>)}</ul> : <p>本版本暂无可查看的合同文件。</p>}
        </section>

        {orders.length ? (
          <section aria-label="关联履行订单">
            <h3>关联履行订单 · {orders.length} 笔</h3>
            <ul>{orders.map(row => <li key={row.id}>
              {[row.reference, formatBusinessDate(row.executionDate), formatQuantity(row.quantity)].filter(Boolean).join(" · ")}
            </li>)}</ul>
          </section>
        ) : null}
      </Stack>
      <ModalActions>
        {canEdit && boot.capabilities.settle && contract.status === "effective" ? (
          <Button disabled={busy} icon={<Archive size={15} />} onClick={() => void runLifecycle("archive")}>归档</Button>
        ) : null}
        {!readOnly && !revisionId && dealActive && boot.capabilities.settle && contract.status === "archived" ? (
          <Button disabled={busy} icon={<RefreshCw size={15} />} onClick={() => void runLifecycle("restore")}>恢复归档合同</Button>
        ) : null}
        {(contract.folioContractId || contract.folioCode) && onOpenFolioContract ? (
          <Button
            icon={<ScrollText aria-hidden="true" size={14} />}
            onClick={() => onOpenFolioContract({ recordId: contract.folioContractId, code: contract.folioCode })}
          >
            查看 Folio 合同
          </Button>
        ) : null}
        {deal ? <Button onClick={() => onGoToBusiness(deal)}>进入所属归组</Button> : null}
        <Button onClick={onClose}>关闭</Button>
      </ModalActions>
    </Modal>
    {confirmDialog}
  </>;
}
