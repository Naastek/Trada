import { Button } from "@trada/ui/controls"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { DataTable, TruncatedCell, type DataTableColumn } from "@trada/ui/table"
import { type Bootstrap } from "../api"
import { labelOfExecution, labelOfSettlementPeriod, formatBusinessDate, labelOfParty, labelOfOwnEntity, labelOfOwner } from "../workspaceModel";

function labelOfAuditTarget(boot: Bootstrap, targetType: string, targetId: string) {
  if (targetType === "trade_deal") return boot.deals.find((deal) => deal.id === targetId)?.code ?? "业务已不可见";
  if (targetType === "execution") return labelOfExecution(boot.executions, targetId, boot.deals);
  if (targetType === "freight_order") return boot.freightOrders.find((row) => row.id === targetId)?.reference.trim() || "未填写运费单参考号";
  if (targetType === "settlement_period") return labelOfSettlementPeriod(boot.settlementPeriods, targetId);
  if (targetType === "legal_contract") return boot.legalContracts.find((row) => row.id === targetId)?.contractNumber ?? "合同已不可见";
  if (targetType === "contract_link") {
    const row = boot.contractLinks.find((link) => link.id === targetId);
    if (!row) return "合同关联记录已不可见";
    const purchase = boot.legalContracts.find((contract) => contract.id === row.purchaseContractId)?.contractNumber ?? "采购合同已不可见";
    const sale = boot.legalContracts.find((contract) => contract.id === row.saleContractId)?.contractNumber ?? "销售合同已不可见";
    return `${purchase} / ${sale}`;
  }
  if (targetType === "execution_basis") {
    const row = boot.legalContracts.flatMap((contract) => contract.executionBases).find((basis) => basis.id === targetId);
    return row?.basisNumber || "执行依据已不可见";
  }
  if (targetType === "price_interval") {
    const row = boot.legalContracts.flatMap((contract) => contract.executionBases).flatMap((basis) => basis.priceIntervals.map((interval) => ({ basis, interval }))).find(({ interval }) => interval.id === targetId);
    return row ? `${row.basis.basisNumber}，${formatBusinessDate(row.interval.startDate ?? undefined)} 至 ${formatBusinessDate(row.interval.endDate ?? undefined)}` : "报价区间已不可见";
  }
  if (targetType === "other_cost" || targetType === "other_cost_item") return boot.otherCosts.find((row) => row.id === targetId)?.label.trim() || "业务费用记录已不可见";
  if (targetType === "contract_amount_item") return boot.legalContracts.flatMap((contract) => contract.amountItems ?? []).find((item) => item.id === targetId)?.reason || "合同附加金额记录已不可见";
  if (targetType === "document") return boot.documents.find((row) => row.id === targetId)?.fileName ?? "资料已不可见";
  if (targetType === "party") return labelOfParty(boot.parties, targetId);
  if (targetType === "customer_title") return boot.customerTitles?.find((row) => row.id === targetId)?.name ?? "客户抬头已不可见";
  if (targetType === "own_entity") return labelOfOwnEntity(boot.ownEntities, targetId);
  if (targetType === "category") return boot.categories.find((row) => row.id === targetId)?.name ?? "品类已不可见";
  if (targetType === "product") return boot.products.find((row) => row.id === targetId)?.name ?? "产品已不可见";
  if (targetType === "business_portfolio") return boot.businessPortfolios.find((row) => row.id === targetId)?.name ?? "业务组已不可见";
  if (targetType === "customer_group") return boot.customerGroups.find((row) => row.id === targetId)?.name ?? "往来集团已不可见";
  if (targetType === "reporting_projection") return "经营分析";
  if (targetType === "system_setting") return "Richer 设置";
  if (targetType === "richer_profile") return labelOfOwner(boot, targetId);
  return "历史记录已不可见";
}

export function AccessView({ boot }: { boot: Bootstrap }) {
  const actionLabels: Record<string, string> = {
    "trade_deal.created": "创建业务",
    "trade_deal.updated": "更新业务",
    "trade_deal.archived": "归档业务",
    "trade_deal.deleted": "删除业务",
    "trade_deal.terms_versioned": "新增条款版本",
    "execution.posted": "登记订单",
    "execution_basis.created": "创建执行依据",
    "execution_basis.updated": "更新执行依据",
    "execution_basis.completed": "完成执行依据",
    "price_interval.created": "新增报价区间",
    "freight.allocated": "分摊运费",
    "other_cost.created": "新增业务费用",
    "other_cost.reconciled": "核对业务费用",
    "business_cost.created": "新增业务费用",
    "business_cost.updated": "修改业务费用",
    "business_cost.reconciled": "核平业务费用",
    "business_cost.deleted": "删除业务费用",
    "contract_link.created": "关联采销合同",
    "contract_link.deleted": "解除采销合同关联",
    "contract_amount_item.created": "新增合同附加金额",
    "settlement_period.created": "创建结算周期",
    "settlement_period.review_started": "提交结算核对",
    "settlement.confirmed": "确认结算",
    "settlement.reopened": "重开结算",
    "settlement.adjustment_added": "新增结算调整",
    "document.created": "上传资料",
    "document.versioned": "更新资料版本",
    "party.created": "创建往来主体",
    "party.updated": "更新往来主体",
    "party.deleted": "删除往来主体",
    "customer_group.created": "创建往来集团",
    "customer_group.updated": "更新往来集团",
    "customer_group.deleted": "删除往来集团",
    "business_portfolio.created": "创建业务组",
    "business_portfolio.updated": "更新业务组",
    "business_portfolio.deleted": "删除业务组",
    "customer_title.created": "创建客户抬头",
    "customer_title.updated": "更新客户抬头",
    "customer_title.deleted": "删除客户抬头",
    "own_entity.created": "创建我方主体",
    "own_entity.updated": "更新我方主体",
    "own_entity.deleted": "删除我方主体",
    "category.created": "创建品类",
    "category.updated": "更新品类",
    "category.deleted": "删除品类",
    "product.created": "创建产品",
    "product.updated": "更新产品",
    "product.deleted": "删除产品",
    "legal_contract.created": "创建合同草稿",
    "legal_contract.revised": "新增合同修订",
    "legal_contract.activated": "启用合同",
    "legal_contract.terminated": "终止合同",
    "legal_contract.termination_scheduled": "登记合同终止",
    "legal_contract.rescission_scheduled": "登记合同解约",
    "legal_contract.deactivated": "停用合同",
    "legal_contract.reactivated": "重新启用合同",
    "legal_contract.draft_updated": "更新合同草稿",
    "legal_contract.deleted": "删除合同",
    "reporting.rebuilt": "重建经营报表",
    "verified_profit.declared": "申报已核验利润",
    "api_settings.updated": "更新 API 设置",
  };
  const targetLabels: Record<string, string> = {
    trade_deal: "业务",
    execution: "订单记录",
    freight_order: "运费单",
    settlement_period: "结算周期",
    legal_contract: "采购或销售合同",
    contract_link: "采销合同关联",
    execution_basis: "执行依据",
    price_interval: "报价区间",
    other_cost: "业务费用",
    other_cost_item: "业务费用",
    contract_amount_item: "合同附加金额",
    document: "业务资料",
    party: "往来主体",
    customer_title: "客户抬头",
    own_entity: "我方主体",
    category: "品类",
    product: "产品",
    business_portfolio: "业务组",
    customer_group: "往来集团",
    reporting_projection: "经营分析",
    system_setting: "Richer 设置",
    richer_profile: "用户资料",
  };
  const reasonLabel = (reason: string) =>
    reason === "Richer business operation"
      ? "业务操作"
      : reason || "系统记录";
  return (
    <Stack>
      <Panel title="权限与治理">
        <div className="richer-profile">
          <span>账号</span>
          <strong>{boot.actor.displayName}</strong>
          <span>身份</span>
          <strong>{boot.actor.isPlatformAdmin ? "系统管理员" : "普通用户"}</strong>
          <span>数据范围</span>
          <strong>
            {boot.reporting.scope === "owner" ? "仅本人业务" : "全局业务"}
          </strong>
        </div>
        <Button onClick={() => window.location.assign("/trada/passauth/")}>
          前往账号
        </Button>
      </Panel>
      <Panel title="审计记录">
        <DataTable
          ariaLabel="审计记录"
          tableId="richer.access.audit_logs"
          viewMode="compact"
          columns={[
            { key: "time", title: "时间", width: "date", filterType: "date", getValue: (row) => row.createdAt, render: (row) => row.createdAt },
            { key: "actor", title: "操作者", width: "identity", getValue: (row) => labelOfOwner(boot, row.actorAuthUserId), render: (row) => labelOfOwner(boot, row.actorAuthUserId) },
            { key: "action", title: "动作", width: "status", minWidth: "7.5rem", getValue: (row) => actionLabels[row.action] ?? row.action, render: (row) => actionLabels[row.action] ?? row.action },
            { key: "targetType", title: "对象类型", width: "status", minWidth: "7.5rem", getValue: (row) => targetLabels[row.targetType] ?? row.targetType, render: (row) => targetLabels[row.targetType] ?? row.targetType },
            { key: "target", title: "对象", width: "content", getValue: (row) => labelOfAuditTarget(boot, row.targetType, row.targetId), render: (row) => labelOfAuditTarget(boot, row.targetType, row.targetId) },
            { key: "reason", title: "原因", width: "wide-content", getValue: (row) => reasonLabel(row.reason), render: (row) => <TruncatedCell>{reasonLabel(row.reason)}</TruncatedCell> },
          ] satisfies DataTableColumn<Bootstrap["audit"][number]>[]}
          emptyMessage="完成业务操作后显示。"
          emptyTitle="暂无审计记录"
          rowKey={(row) => row.id}
          rows={boot.audit}
          stickyFirstColumn
          tableClassName="richer-table"
          viewportClassName="richer-table-scroll"
        />
      </Panel>
    </Stack>
  );
}
