import { Button, TextAction } from "@trada/ui/controls";
import { DisplayField, FormGrid } from "@trada/ui/form";
import { Stack } from "@trada/ui/layout";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import type { Bootstrap, Execution, LegalContract, TradeDeal } from "./api";
import { dealBusinessPath, downloadDocument, formatBusinessDate, formatQuantity, labelOfParty } from "./workspaceModel";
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

export function ContractDetails({ boot, contract, revisionId, priceIntervalId, onClose, onOpen, onGoToBusiness }: {
  boot: Bootstrap;
  contract: LegalContract;
  revisionId?: string;
  priceIntervalId?: string;
  onClose: () => void;
  onGoToBusiness: (deal: TradeDeal) => void;
  onOpen: (selection: Selection) => void;
}) {
  const deal = boot.deals.find(item => item.id === contract.dealId);
  const revision = contract.revisions?.find(item => item.id === revisionId);
  const terms = revision ?? contract;
  const basis = priceIntervalId ? contract.executionBases?.find(row => row.priceIntervals.some(interval => interval.id === priceIntervalId)) : undefined;
  const interval = basis?.priceIntervals.find(row => row.id === priceIntervalId);
  const documents = boot.documents.filter(item => item.linkedType === "legal_contract" && item.linkedId === contract.id
    && (revisionId ? item.contractRevisionId === revisionId || item.id === interval?.sourceDocumentId : item.isCurrent));
  const orders = boot.executions.filter(item => item.dealId === contract.dealId
    && (item.purchaseContractId === contract.id || item.saleContractId === contract.id));
  const canRecord = boot.capabilities.recordExecutions && deal?.status === "active" && contract.executionStatus !== "stopped";

  return <Modal open title={`${contract.direction === "purchase" ? "采购" : "销售"}合同 ${terms.contractNumber}`} onClose={onClose}>
    <Stack>
      <FormGrid>
        <DisplayField label="业务归属" value={deal ? dealBusinessPath(boot, deal) : "业务已不可见"} />
        <DisplayField label="合同版本" value={revisionId ? revision ? `订单冻结版本 v${revision.revisionNumber}` : "订单冻结版本已不可见" : contract.entryStatus === "draft" ? "已登记，待核对" : `当前版本 v${contract.currentRevision}`} />
        {basis && interval ? <DisplayField label="冻结执行依据" value={basis.basisNumber} hint={`${interval.startDate ?? "不限"} 至 ${interval.endDate ?? "不限"}`} /> : null}
        {(!revisionId || revision) ? <>
          <DisplayField label="我方签约主体" value={boot.ownEntities.find(row => row.id === terms.ownEntityId)?.name ?? "—"} />
          <DisplayField label="往来主体" value={labelOfParty(boot.parties, terms.partyId)} />
          <DisplayField label="签署日期" value={formatBusinessDate(terms.signedDate ?? undefined)} />
          <DisplayField label="合同结构" value={contract.contractStructure === "framework" ? "框架合同" : "完整合同"} />
        </> : null}
      </FormGrid>
      <section aria-label="合同文件">
        <h3>合同文件</h3>
        {documents.length ? <ul>{documents.map(document => <li key={document.id}>
          <TextAction onClick={() => void downloadDocument(document)}>{document.fileName} · 文件 v{document.version}</TextAction>
        </li>)}</ul> : <p>本版本暂无可查看的合同文件。</p>}
      </section>
      <section aria-label="关联履行订单">
        <h3>关联履行订单 · {orders.length} 笔</h3>
        {orders.length ? <ul>{orders.map(row => <li key={row.id}>
          {[row.reference, formatBusinessDate(row.executionDate), formatQuantity(row.quantity)].filter(Boolean).join(" · ")}
        </li>)}</ul> : null}
      </section>
    </Stack>
    <ModalActions>
      {canRecord ? <Button variant="primary" onClick={() => onOpen({ kind: "execution", deal, contract })}>在本合同下登记订单</Button> : null}
      {deal ? <Button onClick={() => onGoToBusiness(deal)}>进入所属业务</Button> : null}
      <Button onClick={onClose}>关闭</Button>
    </ModalActions>
  </Modal>;
}
