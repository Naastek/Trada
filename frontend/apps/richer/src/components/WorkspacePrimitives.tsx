import { ScrollArea } from "@trada/ui/scrollArea"
import { StatusBadge, type StatusBadgeTone } from "@trada/ui/states"
import { HelpTip } from "@trada/ui/surfaces"
import { DataTableColumnGroup, type DataTableColumnSpec } from "@trada/ui/table"
import { type ReactNode } from "react"
import { type BusinessCashOccupation,type ContractClosureStatus } from "../api"
import { formatAmount, formatBusinessDate } from "../workspaceModel"

export function Metric({
  label,
  value,
  title,
  tone,
  note,
}: {
  label: string;
  value: string;
  title?: string;
  tone?: "positive" | "warning" | "critical";
  note?: string;
}) {
  return (
    <div className={`richer-metric ${tone ? `richer-metric--${tone}` : ""}`}>
      <span>{label}</span>
      <strong title={title ?? value}>{value}</strong>
      {note ? <small>{note}</small> : null}
    </div>
  );
}

export function Table({
  children,
  label,
  className = "",
  columns,
  stickyFirstColumn = true,
  minWidth,
  scrollClassName = "",
}: {
  children: ReactNode;
  label: string;
  className?: string;
  columns?: readonly DataTableColumnSpec[];
  stickyFirstColumn?: boolean;
  minWidth?: number | string;
  scrollClassName?: string;
}) {
  const tableClassName = [
    "trada-data-table",
    "richer-table",
    stickyFirstColumn && !columns ? "trada-data-table--sticky-first-col" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <ScrollArea
      className={["trada-table-scroll-area", "richer-table-scroll", scrollClassName].filter(Boolean).join(" ")}
      viewportClassName="table-viewport"
    >
      <table className={tableClassName}>
        <caption className="sr-only">{label}</caption>
        {columns ? (
          <DataTableColumnGroup
            columns={columns}
            stickyFirstColumn={stickyFirstColumn}
            minWidth={minWidth}
          />
        ) : null}
        {children}
      </table>
    </ScrollArea>
  );
}

const STATUS_TONE_MAP: Record<"neutral" | "positive" | "warning" | "critical", StatusBadgeTone> = {
  neutral: "neutral",
  positive: "ok",
  warning: "warning",
  critical: "danger",
};

export function Status({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "positive" | "warning" | "critical";
}) {
  return (
    <StatusBadge indicator="icon" tone={STATUS_TONE_MAP[tone]}>{children}</StatusBadge>
  );
}

function contractDirectionClosureLabel(direction: "采购" | "销售", status: ContractClosureStatus["directions"]["purchase"]["status"]) {
  if (status === "missing") return `缺${direction}合同`;
  if (status === "recorded_not_currently_usable") return `${direction}已录入，暂不可执行`;
  return `${direction}当前可用`;
}

const CLOSURE_RELATIONSHIP_LABELS: Record<ContractClosureStatus["relationship"], string> = {
  missing_direction: "尚缺合同方向",
  unlinked: "待确认关系",
  linked_not_ready: "已确认，暂不可执行",
  linked_currently_executable: "当前可执行",
};

export function ContractClosureSummary({ status, compact = false }: { status?: ContractClosureStatus; compact?: boolean }) {
  if (!status) return <span className="richer-cell-muted">闭环状态待确认</span>;
  const relationshipTone = status.relationship === "linked_currently_executable" ? "positive" : "warning";
  return (
    <div className={compact ? "richer-closure-summary richer-closure-summary--compact" : "richer-closure-summary"} aria-label="合同闭环状态">
      <span><Status tone={status.directions.purchase.status === "currently_usable" ? "positive" : "warning"}>{contractDirectionClosureLabel("采购", status.directions.purchase.status)}</Status> 当前可用 {status.directions.purchase.currentlyUsableCount}/{status.directions.purchase.contractCount}</span>
      <span><Status tone={status.directions.sale.status === "currently_usable" ? "positive" : "warning"}>{contractDirectionClosureLabel("销售", status.directions.sale.status)}</Status> 当前可用 {status.directions.sale.currentlyUsableCount}/{status.directions.sale.contractCount}</span>
      <span>背靠背 <Status tone={relationshipTone}>{CLOSURE_RELATIONSHIP_LABELS[status.relationship]}</Status> 已确认 {status.confirmedLinkCount}，可执行配对 {status.executableLinkCount}{!compact ? <HelpTip label="合同闭环状态说明" content="已确认关系不代表已覆盖全部数量或期间；仍须按执行依据、价格和履行范围核对。" /> : null}</span>
    </div>
  );
}

export function BusinessCashOccupationCell({ cash, scopeLabel }: { cash: BusinessCashOccupation; scopeLabel?: string }) {
  if (cash.coverage === "execution_plan_required") return <div title={cash.warnings.join("；")}><Status tone="warning">暂无法测算</Status><br /><span className="richer-cell-muted">缺少预计执行日期或分批计划</span></div>;
  if (cash.coverage === "unavailable" || cash.peakAmount === null) return <div title={cash.warnings.join("；")}><Status tone="warning">暂不可计算</Status>{cash.warnings[0] ? <><br /><span className="richer-cell-muted">{scopeLabel ? `${scopeLabel}，` : ""}{cash.warnings[0]}</span></> : null}</div>;
  return <div title={cash.warnings.join("；")}><strong>{formatAmount(cash.peakAmount, cash.currency)}</strong><br /><span className="richer-cell-muted">{scopeLabel ? `${scopeLabel}，` : ""}{cash.coverage === "partial" ? "已覆盖事件峰值" : "口径已覆盖"}，{cash.peakDate ? `峰值 ${formatBusinessDate(cash.peakDate)}` : "当前无资金峰值"}{cash.coverage === "partial" && cash.warnings.length ? `，缺失 ${cash.warnings.length} 项` : ""}</span></div>;
}
