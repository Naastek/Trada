import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  BarChart3,
  BookOpenCheck,
  Building2,
  FileText,
  LayoutDashboard,
  LogOut,
  Plus,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { appSwitchOptionsFor } from "@trada/ui/appSwitch";
import {
  AccessDeniedScreen,
  PassAuthRedirectScreen,
} from "@trada/ui/authScreens";
import { Button, IconButton, TextAction } from "@trada/ui/controls";
import {
  CheckboxField,
  Field,
  FileInput,
  FormGrid,
  SearchField,
  SelectField,
  TextAreaField,
} from "@trada/ui/form";
import { PageActions, Stack } from "@trada/ui/layout";
import { ScrollArea } from "@trada/ui/scrollArea";
import { AppShell, MobileMenuLogoutAction } from "@trada/ui/shell";
import { Modal, ModalActions, Page, Panel } from "@trada/ui/surfaces";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessState,
} from "@trada/ui/states";
import {
  ApiError,
  fileToBase64,
  richerApi,
  type Bootstrap,
  type BusinessDocument,
  type Category,
  type Currency,
  type Execution,
  type LegalContract,
  type LinkedType,
  type OwnEntity,
  type Party,
  type PartyRole,
  type Product,
  type ReportingSummary,
  type SettlementPeriod,
  type TradeDeal,
} from "./api";
import { notify } from "./toast";

type View =
  | "overview"
  | "business"
  | "contracts"
  | "operations"
  | "settlements"
  | "analysis"
  | "masterData"
  | "access";
type ModalKind =
  | "party"
  | "partyEdit"
  | "ownEntity"
  | "ownEntityEdit"
  | "category"
  | "categoryEdit"
  | "product"
  | "productEdit"
  | "deal"
  | "terms"
  | "legalContract"
  | "contractRevision"
  | "contractFile"
  | "execution"
  | "freight"
  | "settlement"
  | "document"
  | "confirm"
  | "reopen"
  | "adjustment"
  | null;
type Selection = {
  kind: ModalKind;
  period?: SettlementPeriod;
  deal?: TradeDeal;
  party?: Party;
  ownEntity?: OwnEntity;
  category?: Category;
  product?: Product;
  contract?: LegalContract;
  document?: BusinessDocument;
};
const NAV: Array<{
  view: View;
  label: string;
  icon: typeof LayoutDashboard;
  group: "业务闭环" | "资料与治理";
  gated?: "audit";
}> = [
  { view: "overview", label: "工作台", icon: LayoutDashboard, group: "业务闭环" },
  { view: "business", label: "业务中心", icon: BookOpenCheck, group: "业务闭环" },
  { view: "contracts", label: "合同台账", icon: FileText, group: "业务闭环" },
  { view: "operations", label: "执行与成本", icon: Activity, group: "业务闭环" },
  { view: "settlements", label: "对账单", icon: ReceiptText, group: "业务闭环" },
  { view: "analysis", label: "经营分析", icon: BarChart3, group: "业务闭环" },
  { view: "masterData", label: "资料中心", icon: Building2, group: "资料与治理" },
  { view: "access", label: "权限与审计", icon: ShieldCheck, group: "资料与治理", gated: "audit" },
];
const PARTY_ROLES = [
  { value: "customer", label: "客户" },
  { value: "supplier", label: "供应商" },
  { value: "carrier", label: "物流商" },
];
const TAX_OPTIONS = [
  { value: "tax_inclusive", label: "含税" },
  { value: "tax_exclusive", label: "不含税" },
];
const STANDARD_TAX_RATE_OPTIONS = ["0", "1", "3", "6", "9", "13"].map((value) => ({
  value,
  label: `${value}%`,
}));
const PRICE_OPTIONS = [
  { value: "delivered", label: "到货价" },
  { value: "ex_works", label: "出厂价" },
];
const DIRECTION_OPTIONS = [
  { value: "receivable", label: "应收" },
  { value: "payable", label: "应付" },
];
const BORNE_OPTIONS = [
  { value: "company", label: "本公司承担" },
  { value: "supplier", label: "供应商承担" },
  { value: "customer", label: "客户承担" },
];
const PARTY_ROLE_LABELS: Record<Party["roles"][number], string> = {
  customer: "客户",
  supplier: "供应商",
  carrier: "物流商",
};
const SETTLEMENT_STATUS_LABELS: Record<SettlementPeriod["status"], string> = {
  open: "待核对",
  under_review: "核对中",
  confirmed: "已确认",
  reopened: "已重开",
};
const BORNE_LABELS: Record<"company" | "supplier" | "customer", string> = {
  company: "本公司承担",
  supplier: "供应商承担",
  customer: "客户承担",
};

function formatAmount(value?: string | null, currency: Currency | 'MIXED' = 'CNY') {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const formatted =
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    (fraction ? `.${fraction.slice(0, 2)}` : "");
  const symbols: Record<Currency, string> = { CNY: '¥', USD: '$', HKD: 'HK$', EUR: '€' };
  return `${negative ? "-" : ""}${currency === 'MIXED' ? '' : symbols[currency]}${formatted}`;
}
function formatQuantity(value?: string, scale = 3) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${formatted}${
    scale ? `.${fraction.padEnd(scale, "0").slice(0, scale)}` : ""
  }`;
}
function formatBusinessDate(value?: string) {
  return value && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? value.slice(0, 10)
    : value || "—";
}
function labelOfParty(parties: Party[], id: string) {
  return parties.find((row) => row.id === id)?.name ?? "—";
}
function labelOfDeal(deals: TradeDeal[], id: string) {
  const row = deals.find((deal) => deal.id === id);
  return row ? `${row.code} · ${row.category}` : "—";
}
function labelOfRole(role: Bootstrap["actor"]["role"]) {
  return role === "sales" ? "业务员" : role === "finance" ? "财务" : "管理员";
}
function allowed(boot: Bootstrap, item: (typeof NAV)[number]) {
  return !item.gated || (item.gated === "audit" && boot.capabilities.viewAudit);
}
function canCreateLegalContracts(boot: Bootstrap) {
  return boot.capabilities.manageContracts;
}
function labelOfOwner(boot: Bootstrap, authUserId: string) {
  if (authUserId === boot.actor.authUserId) return boot.actor.displayName;
  return (
    boot.profiles.find((profile) => profile.authUserId === authUserId)
      ?.displayName ?? authUserId
  );
}
function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : "请求失败，请稍后重试。";
}
function apiStatus(cause: unknown) {
  return cause instanceof ApiError ? cause.status : 0;
}
async function downloadDocument(row: BusinessDocument) {
  try {
    const blob = await richerApi.downloadDocument(row.id);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = row.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (cause) {
    notify(errorMessage(cause), "error");
  }
}

export default function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<unknown>(null);
  const [view, setView] = useState<View>("overview");
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>({ kind: null });
  const [logoutError, setLogoutError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setFailure(null);
    try {
      setBoot(await richerApi.bootstrap());
    } catch (cause) {
      setFailure(cause);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const nav = useMemo(
    () => (boot ? NAV.filter((item) => allowed(boot, item)) : []),
    [boot],
  );
  useEffect(() => {
    if (nav.length && !nav.some((item) => item.view === view))
      setView("overview");
  }, [nav, view]);
  const logout = async () => {
    setLogoutError("");
    setLoggingOut(true);
    try {
      await richerApi.logout();
      window.location.assign("/trada/login");
    } catch (cause) {
      setLogoutError(errorMessage(cause));
    } finally {
      setLoggingOut(false);
    }
  };
  if (loading)
    return <LoadingState message="正在核验 Richer 权限与业务数据…" />;
  if (failure) {
    const status = apiStatus(failure);
    if (status === 401)
      return (
        <PassAuthRedirectScreen eyebrow="Richer · 管理会计" module="richer" />
      );
    if (status === 403)
      return (
        <AccessDeniedScreen
          eyebrow="Richer · 管理会计"
          heading="暂无 Richer 访问权限"
          message={errorMessage(failure)}
        />
      );
    return (
      <ErrorState
        title="Richer 未能加载"
        message={errorMessage(failure)}
        action={<Button onClick={() => void load()}>重新加载</Button>}
      />
    );
  }
  if (!boot) return null;
  const navigationItem = ({ view: key, label, icon: Icon }: (typeof nav)[number]) => (
    <button
      aria-current={view === key ? "page" : undefined}
      className={view === key ? "nav-item nav-item--active" : "nav-item"}
      key={key}
      type="button"
      onClick={() => {
        setView(key);
        setMenuOpen(false);
      }}
    >
      <Icon aria-hidden="true" size={17} />
      <span>{label}</span>
    </button>
  );
  const navigationGroups = (["业务闭环", "资料与治理"] as const).map((group) => {
    const items = nav.filter((item) => item.group === group);
    return items.length ? <section className="richer-nav-group" key={group} aria-label={group}><span className="richer-nav-group__label">{group}</span>{items.map(navigationItem)}</section> : null;
  });
  const navigation = (
    <nav aria-label="Richer 主导航" className="nav-list richer-nav">
      {navigationGroups}
    </nav>
  );
  const title = NAV.find((item) => item.view === view)?.label ?? "Richer";
  const roleLabel =
    boot.actor.role === "sales"
      ? "业务员 · 仅本人业务范围"
      : boot.actor.role === "finance"
      ? "财务 · 全局范围"
      : "管理员 · 全局范围";
  return (
    <AppShell
      appSwitchOptions={appSwitchOptionsFor("richer")}
      brand={{ title: "Richer", subtitle: "管理会计" }}
      collapsed={collapsed}
      footer={
        <>
          <div>
            <strong>{boot.actor.displayName}</strong>
            <span>{roleLabel}</span>
          </div>
          <IconButton
            icon={<LogOut aria-hidden="true" size={16} />}
            disabled={loggingOut}
            label={loggingOut ? "正在退出" : "退出"}
            light={false}
            onClick={() => void logout()}
          />
        </>
      }
      mobile={{
        menuOpen,
        onToggleMenu: () => setMenuOpen((open) => !open),
        menu: (
          <div className="richer-mobile-menu-content">
            <div className="richer-mobile-menu__nav">{navigationGroups}</div>
            <div className="richer-mobile-menu__footer">
              <div className="richer-mobile-menu__user">
                <strong>{boot.actor.displayName}</strong>
                <span>{roleLabel}</span>
              </div>
              <MobileMenuLogoutAction
                disabled={loggingOut}
                label={loggingOut ? "正在退出…" : "退出登录"}
                onLogout={() => void logout()}
              />
            </div>
          </div>
        ),
      }}
      nav={navigation}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
      overlay={
        logoutError ? (
          <ErrorState
            action={<Button disabled={loggingOut} onClick={() => void logout()}>重试退出</Button>}
            className="logout-error-banner"
            message={logoutError}
          />
        ) : null
      }
    >
      <Page
        title={title}
        action={
          <PageActions>
            {actionsFor(view, boot, (kind) => setSelection({ kind }))}
            <Button icon={<RefreshCw size={15} />} onClick={() => void load()}>
              刷新
            </Button>
          </PageActions>
        }
      >
        <ViewContent
          boot={boot}
          view={view}
          onNavigate={setView}
          onOpen={(next) => setSelection(next)}
          onReload={load}
        />
      </Page>
      <WorkflowModal
        boot={boot}
        selection={selection}
        onClose={() => setSelection({ kind: null })}
        onSaved={(message) => {
          setSelection({ kind: null });
          notify(message, "success");
          void load();
        }}
      />
    </AppShell>
  );
}

function actionsFor(
  view: View,
  boot: Bootstrap,
  onOpen: (kind: ModalKind) => void,
) {
  if (view === "business" && boot.capabilities.createDeals)
    return (
      <Button
        icon={<Plus size={15} />}
        variant="primary"
        onClick={() => onOpen("deal")}
      >
        新增业务
      </Button>
    );
  if (view === "contracts" && boot.capabilities.manageContracts)
    return (
      <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen("legalContract")}>
        新增合同
      </Button>
    );
  if (view === "operations")
    return (
      <>
        {boot.capabilities.recordExecutions ? (
          <Button
            icon={<Plus size={15} />}
            variant="primary"
            onClick={() => onOpen("execution")}
          >
            登记执行
          </Button>
        ) : null}
        {boot.capabilities.recordFreight ? (
          <Button icon={<Plus size={15} />} onClick={() => onOpen("freight")}>
            录入运费
          </Button>
        ) : null}
      </>
    );
  if (view === "settlements" && boot.capabilities.settle)
    return (
      <Button
        icon={<Plus size={15} />}
        variant="primary"
        onClick={() => onOpen("settlement")}
      >
        新建结算周期
      </Button>
    );
  if (view === "masterData") return null;
  return null;
}
function Metric({
  label,
  value,
  title,
  tone,
}: {
  label: string;
  value: string;
  title?: string;
  tone?: "positive" | "warning";
}) {
  return (
    <div className={`richer-metric ${tone ? `richer-metric--${tone}` : ""}`}>
      <span>{label}</span>
      <strong title={title ?? value}>{value}</strong>
    </div>
  );
}
function Table({ children, label }: { children: ReactNode; label: string }) {
  return (
    <ScrollArea
      className="richer-table-scroll"
      viewportClassName="richer-table-viewport"
    >
      <table className="richer-table">
        <caption className="sr-only">{label}</caption>
        {children}
      </table>
    </ScrollArea>
  );
}
function Status({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "positive" | "warning";
}) {
  return (
    <span className={`richer-status richer-status--${tone}`}>{children}</span>
  );
}

function ViewContent({
  boot,
  view,
  onNavigate,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  view: View;
  onNavigate: (view: View) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  if (view === "overview")
    return <OverviewView boot={boot} onNavigate={onNavigate} />;
  if (view === "business") return <DealsView boot={boot} onOpen={onOpen} />;
  if (view === "contracts") return <ContractsView boot={boot} onOpen={onOpen} onReload={onReload} />;
  if (view === "operations") return <OperationsView boot={boot} />;
  if (view === "settlements")
    return <SettlementsView boot={boot} onOpen={onOpen} onReload={onReload} />;
  if (view === "analysis")
    return (
      <Stack>
        <Reports
          reporting={boot.reporting}
          canRebuild={boot.capabilities.rebuildReporting}
          onRebuild={async () => {
            try {
              await richerApi.rebuildReporting();
              notify("报表快照已重建", "success");
              onReload();
            } catch (cause) {
              notify(errorMessage(cause), "error");
            }
          }}
        />
        <ProfitEvidence executions={boot.executions} deals={boot.deals} />
      </Stack>
    );
  if (view === "masterData") return <MasterDataView boot={boot} onOpen={onOpen} />;
  return <AccessView boot={boot} />;
}

function OverviewView({
  boot,
  onNavigate,
}: {
  boot: Bootstrap;
  onNavigate: (view: View) => void;
}) {
  const openSettlements = boot.settlementPeriods.filter(
    (row) => row.status !== "confirmed",
  ).length;
  const activeDeals = boot.deals.filter(
    (row) => row.status === "active",
  ).length;
  const workflow = [
    {
      label: "往来单位",
      value: `${boot.parties.length} 家`,
      ready: boot.parties.length > 0,
      view: "masterData" as View,
    },
    {
      label: "业务中心",
      value: `${activeDeals} 笔进行中`,
      ready: boot.deals.length > 0,
      view: "business" as View,
    },
    {
      label: "合同证据",
      value: `${boot.legalContracts.filter((row) => row.status === "effective").length} 份已生效`,
      ready: boot.legalContracts.some((row) => row.status === "effective"),
      view: "contracts" as View,
    },
    {
      label: "执行记录",
      value: `${boot.executions.length} 条`,
      ready: boot.executions.length > 0,
      view: "operations" as View,
    },
    {
      label: "对账结算",
      value: openSettlements ? `${openSettlements} 个待处理` : "已处理",
      ready: boot.settlementPeriods.length > 0 && openSettlements === 0,
      view: "settlements" as View,
    },
  ];
  const sales = boot.actor.role === "sales";
  const roleTitle = sales
    ? "我的业务工作台"
    : boot.actor.role === "finance"
    ? "结算工作台"
    : "经营治理工作台";
  const roleHint = sales
    ? "只显示本人负责业务；完成业务、执行、运费和资料后交由财务结算"
    : boot.actor.role === "finance"
    ? "核对全局业务证据，提交核对、确认结算并重建经营快照"
    : "监督全局业务闭环、异常结算与权限审计";
  return (
    <Stack>
      <Panel title={roleTitle} hint={roleHint}>
        <div className="richer-metrics">
          <Metric
            label={sales ? "本人预估贡献毛利" : "预估贡献毛利"}
            value={formatAmount(boot.reporting.estimatedContributionMarginAmount, boot.reporting.currency)}
            title={boot.reporting.estimatedContributionMarginAmount ?? undefined}
            tone="positive"
          />
          <Metric
            label="预计净应收头寸"
            value={formatAmount(boot.reporting.estimatedNetReceivablePosition, boot.reporting.currency)}
            title={boot.reporting.estimatedNetReceivablePosition ?? undefined}
            tone="warning"
          />
          <Metric
            label={sales ? "本人进行中业务" : "进行中业务"}
            value={`${activeDeals} 笔`}
          />
          <Metric
            label={sales ? "财务结算状态" : "待处理结算"}
            value={`${openSettlements} 个`}
          />
        </div>
      </Panel>
      <Panel title="业务闭环" hint="从业务事实到利润证据，按顺序完成并保留版本">
        <div className="richer-workflow">
          {workflow.map((step, index) => (
            <button
              className="richer-workflow__step"
              key={step.label}
              type="button"
              onClick={() => onNavigate(step.view)}
            >
              <span className="richer-workflow__index">{index + 1}</span>
              <span>
                <strong>{step.label}</strong>
                <small>{step.value}</small>
              </span>
              <Status tone={step.ready ? "positive" : "warning"}>
                {step.ready ? "已就绪" : "待处理"}
              </Status>
            </button>
          ))}
        </div>
      </Panel>
      {sales ? (
        <Panel
          title="我的下一步"
          actions={
            <TextAction
              onClick={() =>
                onNavigate(boot.executions.length ? "analysis" : "operations")
              }
            >
              {boot.executions.length ? "查看本人利润证据" : "登记执行"}
            </TextAction>
          }
        >
          <div className="richer-task">
            <div>
              <strong>
                {boot.executions.length
                  ? "核对运费与利润快照后移交财务"
                  : "先登记本人业务的实际执行"}
              </strong>
              <span>
                结算由财务确认；你可以查看状态和本人业务的结算证据，但不能修改。
              </span>
            </div>
            <Status tone="warning">本人范围</Status>
          </div>
        </Panel>
      ) : openSettlements > 0 ? (
        <Panel
          title="当前待办"
          actions={
            <TextAction onClick={() => onNavigate("settlements")}>
              进入对账结算
            </TextAction>
          }
        >
          <div className="richer-task">
            <div>
              <strong>{openSettlements} 个结算周期等待核对</strong>
              <span>
                先提交核对，再逐行确认；确认后锁定期间并生成不可覆盖的修订。
              </span>
            </div>
            <Status tone="warning">需要处理</Status>
          </div>
        </Panel>
      ) : (
        <SuccessState message="当前没有待处理结算；利润与资金头寸来自服务端快照，预估净应收不是实际现金余额。" />
      )}
      <Panel
        title="近期执行"
        actions={
          <TextAction onClick={() => onNavigate("operations")}>
            查看执行与成本
          </TextAction>
        }
      >
        <ExecutionTable rows={boot.executions.slice(0, 5)} deals={boot.deals} />
      </Panel>
    </Stack>
  );
}

function OperationsView({ boot }: { boot: Bootstrap }) {
  return (
    <Stack>
      <Panel
        title="执行记录"
        hint="每条执行固定引用当时的条款版本，并生成预估利润快照"
      >
        <ExecutionTable rows={boot.executions} deals={boot.deals} />
      </Panel>
      <Panel
        title="运费与成本分摊"
        hint="仅本公司承担的运费进入预估贡献毛利，分摊结果不可覆盖"
      >
        <FreightTable boot={boot} />
      </Panel>
    </Stack>
  );
}
function FreightTable({ boot }: { boot: Bootstrap }) {
  return boot.freightOrders.length ? (
    <Table label="运费单">
      <thead>
        <tr>
          <th>运费单号</th>
          <th>物流商</th>
          <th>承担方</th>
          <th>金额</th>
          <th>分摊明细</th>
        </tr>
      </thead>
      <tbody>
        {boot.freightOrders.map((row) => {
          const currency = boot.deals.find((deal) => deal.id === boot.executions.find((execution) => execution.id === row.allocations[0]?.executionId)?.dealId)?.currency;
          return (
          <tr key={row.id}>
            <td>{row.reference}</td>
            <td>{labelOfParty(boot.parties, row.carrierPartyId)}</td>
            <td>{BORNE_LABELS[row.borneBy]}</td>
            <td>{formatAmount(row.amount, currency)}</td>
            <td>
              {row.allocations
                .map(
                  (allocation) =>
                    `${labelOfDeal(
                      boot.deals,
                      boot.executions.find(
                        (execution) => execution.id === allocation.executionId,
                      )?.dealId ?? "",
                    )} · ${formatAmount(allocation.amount, currency)}`,
                )
                .join("；")}
            </td>
          </tr>
        );})}
      </tbody>
    </Table>
  ) : (
    <EmptyState
      title="暂无运费单"
      message="登记执行后录入运费，服务端会按执行数量保存分摊快照。"
    />
  );
}

type MasterDataSection = "deals" | "entities" | "parties" | "categories" | "products";
const MASTER_DATA_SECTIONS: Array<{ value: MasterDataSection; label: string }> = [
  { value: "deals", label: "业务清单" },
  { value: "entities", label: "自有主体" },
  { value: "parties", label: "往来单位" },
  { value: "categories", label: "品类" },
  { value: "products", label: "产品信息" },
];

function MasterDataView({ boot, onOpen }: { boot: Bootstrap; onOpen: (selection: Selection) => void }) {
  const [section, setSection] = useState<MasterDataSection>("deals");
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const includes = (...values: Array<string | null | undefined>) => !deferred || values.join(" ").toLowerCase().includes(deferred);
  const counts: Record<MasterDataSection, number> = { deals: boot.deals.length, entities: boot.ownEntities.length, parties: boot.parties.length, categories: boot.categories.length, products: boot.products.length };
  const actions: Partial<Record<MasterDataSection, { label: string; selection: Selection }>> = {
    entities: { label: "新增自有主体", selection: { kind: "ownEntity" } },
    parties: { label: "新增往来单位", selection: { kind: "party" } },
    categories: { label: "新增品类", selection: { kind: "category" } },
    products: { label: "新增产品", selection: { kind: "product" } },
  };
  const action = actions[section];
  const selectSection = (value: MasterDataSection) => { setSection(value); setQuery(""); };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, value: MasterDataSection) => {
    const current = MASTER_DATA_SECTIONS.findIndex((item) => item.value === value);
    const target = event.key === "Home" ? 0 : event.key === "End" ? MASTER_DATA_SECTIONS.length - 1 : event.key === "ArrowRight" ? (current + 1) % MASTER_DATA_SECTIONS.length : event.key === "ArrowLeft" ? (current - 1 + MASTER_DATA_SECTIONS.length) % MASTER_DATA_SECTIONS.length : -1;
    if (target < 0) return;
    event.preventDefault(); const next = MASTER_DATA_SECTIONS[target]!.value; selectSection(next); document.getElementById(`richer-master-tab-${next}`)?.focus();
  };
  return (
    <Stack>
      <Panel title="资料中心" hint="集中查看业务目录，并维护自有主体、往来单位、品类与产品主数据">
        <div className="richer-master-summary">
          {MASTER_DATA_SECTIONS.filter((item) => item.value !== "parties").map((item) => <Metric key={item.value} label={item.label} value={`${counts[item.value]} 条`} />)}
        </div>
        <div className="richer-master-tabs" role="tablist" aria-label="基础资料分类">
          {MASTER_DATA_SECTIONS.map((item) => (
            <button id={`richer-master-tab-${item.value}`} key={item.value} type="button" role="tab" aria-selected={section === item.value} aria-controls={`richer-master-panel-${item.value}`} tabIndex={section === item.value ? 0 : -1} className={section === item.value ? "is-active" : ""} onClick={() => selectSection(item.value)} onKeyDown={(event) => onTabKeyDown(event, item.value)}>
              {item.label}<span>{counts[item.value]}</span>
            </button>
          ))}
        </div>
      </Panel>
      <div id={`richer-master-panel-${section}`} role="tabpanel" aria-labelledby={`richer-master-tab-${section}`}>
      <Panel title={MASTER_DATA_SECTIONS.find((item) => item.value === section)!.label} actions={<div className="richer-master-actions"><SearchField ariaLabel={`搜索${MASTER_DATA_SECTIONS.find((item) => item.value === section)!.label}`} placeholder="搜索当前清单" value={query} onValueChange={setQuery} />{boot.capabilities.manageMasterData && action ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen(action.selection)}>{action.label}</Button> : null}</div>}>
        {section === "deals" ? <MasterDealsTable boot={boot} rows={boot.deals.filter((row) => includes(row.code, row.category, labelOfOwner(boot, row.ownerAuthUserId)))} /> : null}
        {section === "entities" ? <OwnEntitiesTable boot={boot} rows={boot.ownEntities.filter((row) => includes(row.name, row.shortName, row.taxId))} onOpen={onOpen} /> : null}
        {section === "parties" ? <PartiesTable boot={boot} rows={boot.parties.filter((row) => includes(row.name, row.taxId, row.contactName))} onOpen={onOpen} /> : null}
        {section === "categories" ? <CategoriesTable boot={boot} rows={boot.categories.filter((row) => includes(row.name))} onOpen={onOpen} /> : null}
        {section === "products" ? <ProductsTable boot={boot} rows={boot.products.filter((row) => includes(row.code, row.name, row.specification, boot.categories.find((category) => category.id === row.categoryId)?.name))} onOpen={onOpen} /> : null}
      </Panel>
      </div>
    </Stack>
  );
}

function MasterDealsTable({ boot, rows }: { boot: Bootstrap; rows: TradeDeal[] }) {
  if (!rows.length) return <EmptyState title="暂无匹配业务" message="业务创建后会自动汇总到这里。" />;
  return <Table label="业务清单"><thead><tr><th>业务编号</th><th>品名</th><th>品类</th><th>负责人</th><th>承诺数量</th><th>执行区间</th><th>状态</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.code}</strong></td><td>{row.productName ?? "—"}</td><td>{row.category}</td><td>{labelOfOwner(boot, row.ownerAuthUserId)}</td><td>{formatQuantity(row.committedQuantity)}</td><td>{row.executionStartDate} 至 {row.executionEndDate}</td><td><Status tone={row.status === "active" ? "positive" : row.status === "draft" ? "warning" : "neutral"}>{row.status === "active" ? "进行中" : row.status === "draft" ? "草稿" : "已关闭"}</Status></td></tr>)}</tbody></Table>;
}
function OwnEntitiesTable({ boot, rows, onOpen }: { boot: Bootstrap; rows: OwnEntity[]; onOpen: (selection: Selection) => void }) {
  if (!rows.length) return <EmptyState title="暂无自有主体" message="建立集团内参与采购、销售或结算的公司主体。" />;
  return <Table label="自有主体"><thead><tr><th>主体名称</th><th>简称</th><th>税号</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{row.shortName || "—"}</td><td>{row.taxId || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <TextAction onClick={() => onOpen({ kind: "ownEntityEdit", ownEntity: row })}>编辑</TextAction> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}
function PartiesTable({ boot, rows, onOpen }: { boot: Bootstrap; rows: Party[]; onOpen: (selection: Selection) => void }) {
  if (!rows.length) return <EmptyState title="暂无往来单位" message="建立客户、供应商或物流商档案。" />;
  return <Table label="往来单位"><thead><tr><th>名称</th><th>角色</th><th>联系人</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td>{row.name}</td><td>{row.roles.map((role) => PARTY_ROLE_LABELS[role]).join("、")}</td><td>{row.contactName || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <TextAction onClick={() => onOpen({ kind: "partyEdit", party: row })}>编辑</TextAction> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}
function CategoriesTable({ boot, rows, onOpen }: { boot: Bootstrap; rows: Category[]; onOpen: (selection: Selection) => void }) {
  if (!rows.length) return <EmptyState title="暂无品类" message="先建立品类，再为品类维护产品。" />;
  return <Table label="品类"><thead><tr><th>品类名称</th><th>产品数量</th><th>业务数量</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{boot.products.filter((product) => product.categoryId === row.id).length}</td><td>{boot.deals.filter((deal) => deal.category === row.name).length}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <TextAction onClick={() => onOpen({ kind: "categoryEdit", category: row })}>编辑</TextAction> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}
function ProductsTable({ boot, rows, onOpen }: { boot: Bootstrap; rows: Product[]; onOpen: (selection: Selection) => void }) {
  if (!rows.length) return <EmptyState title="暂无产品信息" message="产品按品类归档，统一维护编码、规格和计量单位。" />;
  return <Table label="产品信息"><thead><tr><th>产品编码</th><th>品名</th><th>品类</th><th>规格</th><th>单位</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.code}</strong></td><td>{row.name}</td><td>{boot.categories.find((category) => category.id === row.categoryId)?.name ?? "—"}</td><td>{row.specification || "—"}</td><td>{row.unit}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <TextAction onClick={() => onOpen({ kind: "productEdit", product: row })}>编辑</TextAction> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}

function AccessView({ boot }: { boot: Bootstrap }) {
  const actionLabels: Record<string, string> = {
    "trade_deal.created": "创建业务",
    "trade_deal.terms_versioned": "新增条款版本",
    "execution.posted": "登记执行",
    "freight.allocated": "分摊运费",
    "settlement_period.created": "创建结算周期",
    "settlement_period.review_started": "提交结算核对",
    "settlement.confirmed": "确认结算",
    "settlement.reopened": "重开结算",
    "settlement.adjustment_added": "新增结算调整",
    "document.created": "上传资料",
    "document.versioned": "更新资料版本",
    "party.created": "创建往来单位",
    "party.updated": "更新往来单位",
    "own_entity.created": "创建自有主体",
    "own_entity.updated": "更新自有主体",
    "category.created": "创建品类",
    "category.updated": "更新品类",
    "product.created": "创建产品",
    "product.updated": "更新产品",
    "legal_contract.created": "创建合同草稿",
    "legal_contract.revised": "新增合同修订",
    "legal_contract.activated": "启用合同",
    "legal_contract.terminated": "终止合同",
  };
  const targetLabels: Record<string, string> = {
    trade_deal: "业务",
    execution: "执行记录",
    freight_order: "运费单",
    settlement_period: "结算周期",
    legal_contract: "采购或销售合同",
    document: "业务资料",
    party: "往来单位",
    own_entity: "自有主体",
    category: "品类",
    product: "产品",
    richer_profile: "Richer 用户资料",
  };
  const reasonLabel = (reason: string) =>
    reason === "Richer business operation"
      ? "业务操作"
      : reason || "系统记录";
  return (
    <Stack>
      <Panel
        title="权限与治理"
        hint="角色与状态由 PassAuth 账号中心管理；Richer 只执行本地业务权限"
      >
        <div className="richer-profile">
          <span>账号</span>
          <strong>{boot.actor.displayName}</strong>
          <span>角色</span>
          <strong>{labelOfRole(boot.actor.role)}</strong>
          <span>数据范围</span>
          <strong>
            {boot.reporting.scope === "owner" ? "仅本人业务" : "全局业务"}
          </strong>
        </div>
        <Button onClick={() => window.location.assign("/trada/account-center")}>
          前往账号中心管理角色
        </Button>
      </Panel>
      <Panel
        title="审计记录"
        hint="展示谁在何时操作了什么对象；不记录金额、价格、利润或原始敏感文本"
      >
        <Table label="审计记录">
          <thead>
            <tr>
              <th>时间</th>
              <th>操作者</th>
              <th>动作</th>
              <th>对象类型</th>
              <th>对象标识</th>
              <th>原因</th>
            </tr>
          </thead>
          <tbody>
            {boot.audit.map((row) => (
              <tr key={row.id}>
                <td>{row.createdAt}</td>
                <td>{labelOfOwner(boot, row.actorAuthUserId)}</td>
                <td>{actionLabels[row.action] ?? row.action}</td>
                <td>{targetLabels[row.targetType] ?? row.targetType}</td>
                <td>{row.targetId.slice(0, 12)}</td>
                <td>{reasonLabel(row.reason)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
        {boot.audit.length === 0 ? (
          <EmptyState
            title="暂无审计记录"
            message="业务操作发生后会在这里留下可追溯记录。"
          />
        ) : null}
      </Panel>
    </Stack>
  );
}

function ExecutionTable({
  rows,
  deals,
}: {
  rows: Execution[];
  deals: TradeDeal[];
}) {
  return rows.length ? (
    <Table label="执行单">
      <thead>
        <tr>
          <th>执行日期</th>
          <th>业务</th>
          <th>条款版本</th>
          <th>数量</th>
          <th>快照预估毛利</th>
          <th>快照版本</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td>{formatBusinessDate(row.executionDate)}</td>
            <td>{labelOfDeal(deals, row.dealId)}</td>
            <td>v{row.termsVersion}</td>
            <td>{formatQuantity(row.quantity)}</td>
            <td>{formatAmount(row.profitSnapshot.contributionMarginAmount, deals.find((deal) => deal.id === row.dealId)?.currency)}</td>
            <td>v{row.profitSnapshot.revision}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  ) : (
    <EmptyState
      title="暂无执行记录"
      message="先建立业务，再登记实际执行数量。"
    />
  );
}
function ProfitEvidence({ executions, deals }: { executions: Execution[]; deals: TradeDeal[] }) {
  const [selectedId, setSelectedId] = useState("");
  const selected =
    executions.find((row) => row.id === selectedId) ?? executions[0];
  if (!selected) return null;
  const p = selected.profitSnapshot;
  const currency = deals.find((deal) => deal.id === selected.dealId)?.currency;
  return (
    <Panel
      title="利润证据下钻"
      hint={`执行时点预估快照 · ${selected.reference || selected.id}`}
    >
      <SelectField
        label="执行记录"
        options={executions.map((row) => ({
          value: row.id,
          label: `${formatBusinessDate(row.executionDate)} · ${
            row.reference || row.id.slice(0, 8)
          }`,
        }))}
        value={selected.id}
        onChange={setSelectedId}
      />
      <div className="richer-metrics">
        <Metric label="预估收入" value={formatAmount(p.revenueAmount, currency)} />
        <Metric
          label="预估采购成本"
          value={formatAmount(p.purchaseCostAmount, currency)}
        />
        <Metric label="预估运费" value={formatAmount(p.freightCostAmount, currency)} />
        <Metric
          label="预估直接费用"
          value={formatAmount(p.allocatedDirectCostAmount, currency)}
        />
      </div>
    </Panel>
  );
}
function DealsView({
  boot,
  onOpen,
}: {
  boot: Bootstrap;
  onOpen: (selection: Selection) => void;
}) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const rows = boot.deals.filter(
    (row) =>
      !deferredQuery ||
      `${row.code} ${row.productName ?? ""} ${row.category} ${labelOfOwner(boot, row.ownerAuthUserId)}`
        .toLowerCase()
        .includes(deferredQuery),
  );
  return (
    <Stack>
      <Panel
        title={boot.actor.role === "sales" ? "我的业务" : "业务中心"}
        hint="一笔业务按基础、采购和销售信息保存负责人、税基、税点及历史条款版本"
        actions={
          <SearchField
            ariaLabel="搜索业务中心"
            placeholder="搜索编号、品名、品类或负责人"
            value={query}
            onValueChange={setQuery}
          />
        }
      >
        <Table label="业务中心">
          <thead>
            <tr>
              <th>业务</th>
              <th>负责人</th>
              <th>采销链路</th>
              <th>承诺数量</th>
              <th>执行区间</th>
              <th>条款证据</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const terms =
                row.terms.find(
                  (item) => item.version === row.currentTermsVersion,
                ) ?? row.terms.at(-1);
              return (
                <tr key={row.id}>
                  <td>
                    <strong>{row.code}</strong>
                    <br />
                    <span className="richer-cell-muted">{row.productName ?? "历史业务未关联品名"} · {row.category} · {row.currency}</span>
                  </td>
                  <td>{labelOfOwner(boot, row.ownerAuthUserId)}</td>
                  <td>
                    {terms
                      ? `${labelOfParty(
                          boot.parties,
                          terms.purchasePartyId,
                        )} → ${labelOfParty(boot.parties, terms.salePartyId)}`
                      : "条款待完善"}
                    <br />
                    <span className="richer-cell-muted">采购税点 {terms?.purchaseTaxRate ? `${terms.purchaseTaxRate}%` : "历史未记录"} · 销售税点 {terms?.saleTaxRate ? `${terms.saleTaxRate}%` : "历史未记录"}</span>
                    <br />
                    <span className="richer-cell-muted">上游合同 {boot.legalContracts.filter((contract) => contract.dealId === row.id && contract.direction === "purchase").length} 份 · 下游合同 {boot.legalContracts.filter((contract) => contract.dealId === row.id && contract.direction === "sale").length} 份</span>
                  </td>
                  <td>{formatQuantity(row.committedQuantity)}</td>
                  <td>
                    {row.executionStartDate} 至 {row.executionEndDate}
                  </td>
                  <td>
                    当前 v{row.currentTermsVersion} · 共 {row.terms.length} 版
                  </td>
                  <td>
                    <Status
                      tone={
                        row.status === "active"
                          ? "positive"
                          : row.status === "draft"
                          ? "warning"
                          : "neutral"
                      }
                    >
                      {row.status === "active"
                        ? "进行中"
                        : row.status === "draft"
                        ? "草稿"
                        : "已关闭"}
                    </Status>
                  </td>
                  <td>
                    <div className="richer-inline-actions">
                      {boot.capabilities.createDeals ? (
                        <TextAction
                          disabled={row.status === "closed"}
                          onClick={() => onOpen({ kind: "terms", deal: row })}
                        >
                          新增条款版本
                        </TextAction>
                      ) : null}
                      {canCreateLegalContracts(boot) ? (
                        <TextAction
                          disabled={row.status === "closed"}
                          onClick={() =>
                            onOpen({ kind: "legalContract", deal: row })
                          }
                        >
                          新增合同
                        </TextAction>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
        {rows.length === 0 ? (
          <EmptyState
            title={query ? "没有匹配的业务" : "业务中心暂无记录"}
            message={
              query
                ? "请调整搜索条件。"
                : "先在基础资料建立客户和供应商，再录入采购腿、销售腿及直接费用。"
            }
          />
        ) : null}
      </Panel>
      <LegalContractsPanel
        contracts={boot.legalContracts}
        deals={boot.deals}
        parties={boot.parties}
      />
    </Stack>
  );
}
function LegalContractsPanel({
  contracts,
  deals,
  parties,
}: {
  contracts: LegalContract[];
  deals: TradeDeal[];
  parties: Party[];
}) {
  return (
    <Panel
      title="采购与销售合同"
      hint="合同主体由当前业务条款的采购方或销售方决定"
    >
      <Table label="采购与销售合同">
        <thead>
          <tr>
            <th>合同编号</th>
            <th>业务</th>
            <th>方向</th>
            <th>合同相对方</th>
            <th>签署日期</th>
          </tr>
        </thead>
        <tbody>
          {contracts.map((row) => (
            <tr key={row.id}>
              <td>{row.contractNumber}</td>
              <td>{labelOfDeal(deals, row.dealId)}</td>
              <td>{row.direction === "purchase" ? "上游合同" : "下游合同"}</td>
              <td>{labelOfParty(parties, row.partyId)}</td>
              <td>{row.signedDate || "—"}</td>
            </tr>
          ))}
        </tbody>
      </Table>
      {contracts.length === 0 ? (
        <EmptyState
          title="暂无合同"
          message="在业务中心分别建立采购合同或销售合同。"
        />
      ) : null}
    </Panel>
  );
}

function ContractsView({ boot, onOpen, onReload }: { boot: Bootstrap; onOpen: (selection: Selection) => void; onReload: () => void }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [direction, setDirection] = useState("all");
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const rows = boot.legalContracts.filter((row) => (!deferred || `${row.contractNumber} ${labelOfDeal(boot.deals, row.dealId)} ${labelOfParty(boot.parties, row.partyId)}`.toLowerCase().includes(deferred)) && (status === "all" || row.status === status) && (direction === "all" || row.direction === direction));
  const statusLabel: Record<LegalContract["status"], string> = { draft: "草稿", effective: "生效", terminated: "已终止", expired: "已到期", archived: "已归档" };
  return (
    <Stack>
      <Panel title="背靠背合同台账" hint="每笔业务可包含多个周期的上游合同和下游合同；合同主件、修订和附件备份均保留历史">
        <div className="richer-filters">
          <SearchField ariaLabel="搜索合同" placeholder="搜索合同编号、业务或相对方" value={query} onValueChange={setQuery} />
          <SelectField label="状态" options={[{ value: "all", label: "全部状态" }, { value: "draft", label: "草稿" }, { value: "effective", label: "生效" }, { value: "terminated", label: "已终止" }, { value: "expired", label: "已到期" }, { value: "archived", label: "已归档" }]} value={status} onChange={setStatus} sortOptions={false} />
          <SelectField label="方向" options={[{ value: "all", label: "全部方向" }, { value: "purchase", label: "上游合同" }, { value: "sale", label: "下游合同" }]} value={direction} onChange={setDirection} sortOptions={false} />
        </div>
        <Table label="合同台账">
          <thead><tr><th>合同编号</th><th>业务 / 相对方</th><th>方向</th><th>有效期</th><th>背靠背状态</th><th>状态</th><th>版本证据</th><th>操作</th></tr></thead>
          <tbody>{rows.map((row) => {
            const documents = boot.documents.filter((item) => item.linkedType === "legal_contract" && item.linkedId === row.id);
            const currentMain = documents.find((item) => item.documentKind === "main_contract" && item.isCurrent);
            const paired = Boolean(row.effectiveDate && row.expiryDate && boot.legalContracts.some((candidate) => candidate.id !== row.id && candidate.dealId === row.dealId && candidate.direction !== row.direction && candidate.effectiveDate === row.effectiveDate && candidate.expiryDate === row.expiryDate));
            return <tr key={row.id}>
              <td><strong>{row.contractNumber}</strong><br /><span className="richer-cell-muted">更新于 {formatBusinessDate(row.updatedAt)}</span></td>
              <td>{labelOfDeal(boot.deals, row.dealId)}<br /><span className="richer-cell-muted">{labelOfParty(boot.parties, row.partyId)}</span></td>
              <td>{row.direction === "purchase" ? "采购合同" : "销售合同"}</td>
              <td>{row.effectiveDate || "—"} 至 {row.expiryDate || "—"}</td>
              <td><Status tone={paired ? "positive" : "warning"}>{paired ? "上下游已配对" : row.direction === "purchase" ? "待补下游合同" : "待补上游合同"}</Status></td>
              <td><Status tone={row.status === "effective" ? "positive" : row.status === "draft" ? "warning" : "neutral"}>{statusLabel[row.status]}</Status></td>
              <td><details><summary>合同 v{row.currentRevision} · 文件 {documents.length} 版</summary><ul className="richer-evidence-list">{row.revisions.map((revision) => <li key={revision.id}>v{revision.revisionNumber} · {revision.changeReason} · {formatBusinessDate(revision.createdAt)}</li>)}{documents.map((document) => <li key={document.id}><button className="richer-link-button" type="button" onClick={() => void downloadDocument(document)}>{document.documentKind === "main_contract" ? "主件" : document.documentKind === "addendum" ? "补充协议" : "附件"} v{document.version} · {document.fileName}{document.isCurrent ? "（当前）" : ""}</button></li>)}</ul></details></td>
              <td><div className="richer-inline-actions">
                {boot.capabilities.manageContracts ? <TextAction onClick={() => onOpen({ kind: "contractRevision", contract: row })}>新增修订</TextAction> : null}
                {boot.capabilities.uploadDocuments ? <TextAction onClick={() => onOpen(currentMain ? { kind: "contractRevision", contract: row } : { kind: "contractFile", contract: row })}>{currentMain ? "更新主件" : "上传主件"}</TextAction> : null}
                {boot.capabilities.uploadDocuments ? <TextAction onClick={() => onOpen({ kind: "document", contract: row })}>上传附件备份</TextAction> : null}
                {boot.capabilities.settle && row.status === "draft" ? <TextAction onClick={async () => { try { await richerApi.activateLegalContract(row.id); notify("合同已启用", "success"); onReload(); } catch (cause) { notify(errorMessage(cause), "error"); } }}>启用</TextAction> : null}
                {!boot.capabilities.manageContracts && !boot.capabilities.uploadDocuments && !boot.capabilities.settle ? <span className="richer-cell-muted">只读</span> : null}
              </div></td>
            </tr>;
          })}</tbody>
        </Table>
        {rows.length === 0 ? <EmptyState title={boot.legalContracts.length ? "没有匹配的合同" : "暂无合同"} message={boot.legalContracts.length ? "请调整搜索或筛选条件。" : "先创建合同草稿并上传主件，再由财务启用。"} /> : null}
      </Panel>
      <SuccessState message="合同修订不会回写既有业务条款、执行利润快照或已确认结算；财务证据继续按原版本保留。" />
    </Stack>
  );
}
function SettlementsView({
  boot,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  const writable = boot.capabilities.settle;
  return (
    <Stack>
      <Panel title={writable ? "上下游对账规则" : "上下游对账进度"}>
        <p className="richer-guidance">
          {writable
            ? "待核对先提交核对，再逐行确认；确认会锁定整个期间并生成不可覆盖的修订，纠错必须重开。"
            : "销售只能查看本人业务的结算状态与证据；提交核对、确认、重开和调整由财务或管理员完成。"}
        </p>
      </Panel>
      <Panel
        title="对账单周期"
        hint="下游应收与上游应付分别建期；每个周期可上传多份对账单和附件备份"
      >
        <Table label="结算周期">
          <thead>
            <tr>
              <th>业务</th>
              <th>方向</th>
              <th>期间</th>
              <th>状态</th>
              <th>修订与逐行证据</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {boot.settlementPeriods.map((row) => {
              const currency = boot.deals.find((deal) => deal.id === row.dealId)?.currency;
              return (
              <tr key={row.id}>
                <td>{labelOfDeal(boot.deals, row.dealId)}<br /><span className="richer-cell-muted">{row.contractId ? boot.legalContracts.find((contract) => contract.id === row.contractId)?.contractNumber ?? "合同已不可见" : "历史对账（未关联合同）"}</span></td>
                <td>{row.direction === "receivable" ? "下游对账（应收）" : "上游对账（应付）"}</td>
                <td>
                  {row.periodStart} 至 {row.periodEnd}
                </td>
                <td>
                  <Status
                    tone={row.status === "confirmed" ? "positive" : "warning"}
                  >
                    {SETTLEMENT_STATUS_LABELS[row.status]}
                  </Status>
                </td>
                <td>
                  {row.revisions.length
                    ? row.revisions.map((revision) => (
                        <details key={revision.id}>
                          <summary>
                            v{revision.revisionNumber} ·{" "}
                            {formatAmount(revision.totalConfirmedAmount, currency)} ·{" "}
                            {revision.confirmedByAuthUserId} ·{" "}
                            {formatBusinessDate(revision.confirmedAt)}
                          </summary>
                          <ul className="richer-evidence-list">
                            {revision.lines.map((line) => (
                              <li key={line.id}>
                                {boot.executions.find(
                                  (execution) =>
                                    execution.id === line.executionId,
                                )?.reference || line.executionId.slice(0, 8)}
                                ：预估 {formatAmount(line.estimatedAmount, currency)} /
                                确认 {formatAmount(line.confirmedAmount, currency)} / 调整{" "}
                                {formatAmount(line.adjustmentAmount, currency)}
                              </li>
                            ))}
                          </ul>
                        </details>
                      ))
                    : "尚未生成确认修订"}
                </td>
                <td>
                  {writable ? (
                    <div className="richer-inline-actions">
                      {row.status === "open" || row.status === "reopened" ? (
                        <TextAction
                          onClick={async () => {
                            try {
                              await richerApi.markSettlementUnderReview(row.id);
                              notify("已提交核对", "success");
                              onReload();
                            } catch (cause) {
                              notify(errorMessage(cause), "error");
                            }
                          }}
                        >
                          提交核对
                        </TextAction>
                      ) : null}
                      {row.status === "under_review" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "confirm", period: row })
                          }
                        >
                          确认
                        </TextAction>
                      ) : null}
                      {row.status === "confirmed" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "reopen", period: row })
                          }
                        >
                          重开
                        </TextAction>
                      ) : null}
                      {row.status === "reopened" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "adjustment", period: row })
                          }
                        >
                          新增调整
                        </TextAction>
                      ) : null}
                      {boot.capabilities.uploadDocuments ? <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction> : null}
                    </div>
                  ) : boot.capabilities.uploadDocuments ? (
                    <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction>
                  ) : (
                    <span className="richer-cell-muted">只读</span>
                  )}
                </td>
              </tr>
            );})}
          </tbody>
        </Table>
        {boot.settlementPeriods.length === 0 ? (
          <EmptyState
            title="暂无结算周期"
            message={
              writable
                ? "按业务、对方和应收/应付方向建立对账期间。"
                : "财务尚未为本人业务建立结算周期。"
            }
          />
        ) : null}
      </Panel>
    </Stack>
  );
}
function Reports({
  reporting,
  canRebuild,
  onRebuild,
}: {
  reporting: ReportingSummary;
  canRebuild: boolean;
  onRebuild: () => void;
}) {
  return (
    <Stack>
      <Panel
        title={
          reporting.scope === "owner" ? "我的利润与资金头寸" : "利润与资金头寸"
        }
        hint="所有金额均来自版本化预估利润快照；结算确认金额在结算页单独展示"
        actions={
          canRebuild ? <Button onClick={onRebuild}>重建快照</Button> : undefined
        }
      >
        <div className="richer-metrics">
          <Metric
            label="预计收入"
            value={formatAmount(reporting.estimatedRevenueAmount, reporting.currency)}
          />
          <Metric
            label="预计采购成本"
            value={formatAmount(reporting.estimatedPurchaseCostAmount, reporting.currency)}
          />
          <Metric
            label="预计运费"
            value={formatAmount(reporting.estimatedFreightCostAmount, reporting.currency)}
          />
          <Metric
            label="预计直接费用"
            value={formatAmount(reporting.estimatedDirectCostAmount, reporting.currency)}
          />
        </div>
      </Panel>
      <SuccessState
        message={`当前范围：${
          reporting.scope === "owner" ? "仅本人负责业务" : "全局业务"
        }；生成时间：${
          reporting.generatedAt
        }。${reporting.currency === 'MIXED' ? '当前包含多币种，金额不可直接相加，汇总暂不显示。' : `金额币种：${reporting.currency}。`}所有金额均为预估，预计净应收不代表实际现金余额。`}
      />
    </Stack>
  );
}

function emptyWorkflowForm(): Record<string, string> {
  return {
    name: "",
    roles: "customer",
    contactName: "",
    contactPhone: "",
    taxId: "",
    partyStatus: "active",
    shortName: "",
    masterStatus: "active",
    productCode: "",
    productName: "",
    productId: "",
    productCategoryId: "",
    specification: "",
    unit: "",
    code: "",
    category: "",
    currency: "CNY",
    ownerAuthUserId: "",
    quantity: "",
    start: "",
    end: "",
    supplierId: "",
    customerId: "",
    taxBasis: "tax_inclusive",
    purchaseUnitPrice: "",
    saleUnitPrice: "",
    purchaseTaxRate: "13",
    saleTaxRate: "13",
    purchasePaymentDays: "0",
    salePaymentDays: "0",
    purchasePriceBasis: "delivered",
    salePriceBasis: "delivered",
    directCosts: "",
    dealId: "",
    executionDate: "",
    reference: "",
    carrierPartyId: "",
    amount: "",
    executionId: "",
    borneBy: "company",
    direction: "receivable",
    settlementContractId: "",
    periodStart: "",
    periodEnd: "",
    contractDirection: "purchase",
    contractNumber: "",
    signedDate: "",
    effectiveDate: "",
    expiryDate: "",
    amendmentType: "content_update",
    changeReason: "",
    linkedType: "trade_deal",
    linkedId: "",
    reason: "",
    confirmedAmount: "",
  };
}
function WorkflowModal({
  boot,
  selection,
  onClose,
  onSaved,
}: {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [inlineSaving, setInlineSaving] = useState(false);
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState<Record<string, string>>(emptyWorkflowForm);
  const [confirmedAmounts, setConfirmedAmounts] = useState<
    Record<string, string>
  >({});
  const [selectedExecutionIds, setSelectedExecutionIds] = useState<string[]>(
    [],
  );
  const [selectedPartyRoles, setSelectedPartyRoles] = useState<PartyRole[]>(["customer"]);
  const [categories, setCategories] = useState<Category[]>(boot.categories);
  const [products, setProducts] = useState<Product[]>(boot.products);
  const [parties, setParties] = useState<Party[]>(boot.parties);
  const [addingProduct, setAddingProduct] = useState(false);
  const [addingCategory, setAddingCategory] = useState(false);
  const [addingPartyRole, setAddingPartyRole] = useState<PartyRole | null>(null);
  const [addingTaxRate, setAddingTaxRate] = useState<"purchase" | "sale" | null>(null);
  const [newCategory, setNewCategory] = useState("");
  const [newTaxRate, setNewTaxRate] = useState("");
  const [newParty, setNewParty] = useState({ name: "", taxId: "", contactName: "", contactPhone: "" });
  useEffect(() => {
    setError("");
    setFile(null);
    const next = emptyWorkflowForm();
    if (selection.party) Object.assign(next, { name: selection.party.name, taxId: selection.party.taxId ?? "", contactName: selection.party.contactName ?? "", contactPhone: selection.party.contactPhone ?? "", partyStatus: selection.party.status });
    if (selection.deal) Object.assign(next, { dealId: selection.deal.id, effectiveDate: selection.deal.executionStartDate, expiryDate: selection.deal.executionEndDate });
    if (selection.ownEntity) Object.assign(next, { name: selection.ownEntity.name, shortName: selection.ownEntity.shortName ?? "", taxId: selection.ownEntity.taxId ?? "", masterStatus: selection.ownEntity.status });
    if (selection.category) Object.assign(next, { category: selection.category.name, masterStatus: selection.category.status });
    if (selection.product) Object.assign(next, { productCode: selection.product.code, productName: selection.product.name, productCategoryId: selection.product.categoryId, specification: selection.product.specification ?? "", unit: selection.product.unit, masterStatus: selection.product.status });
    if (selection.contract) Object.assign(next, { contractNumber: selection.contract.contractNumber, signedDate: selection.contract.signedDate ?? "", effectiveDate: selection.contract.effectiveDate ?? "", expiryDate: selection.contract.expiryDate ?? "", dealId: selection.contract.dealId });
    if (selection.kind === "document" && selection.contract) Object.assign(next, { linkedType: "legal_contract", linkedId: selection.contract.id });
    if (selection.kind === "document" && selection.period) Object.assign(next, { linkedType: "settlement_period", linkedId: selection.period.id });
    setForm(next);
    setSelectedPartyRoles(selection.party?.roles ?? ["customer"]);
    setConfirmedAmounts({});
    setSelectedExecutionIds([]);
    setProducts(boot.products);
    setCategories(boot.categories);
    setParties(boot.parties);
    setAddingProduct(false);
    setAddingCategory(false);
    setAddingPartyRole(null);
    setAddingTaxRate(null);
    setNewCategory("");
    setNewTaxRate("");
    setNewParty({ name: "", taxId: "", contactName: "", contactPhone: "" });
  }, [boot.categories, boot.parties, boot.products, selection.kind, selection.period, selection.deal, selection.party, selection.ownEntity, selection.category, selection.product, selection.contract]);
  if (!selection.kind) return null;
  const set = (name: string) => (value: string) =>
    setForm((current) => ({ ...current, [name]: value }));
  const required = (...keys: string[]) =>
    keys.every((key) => form[key]?.trim());
  const partyOptions = parties.map((row) => ({
    value: row.id,
    label: `${row.name}（${row.roles.join("、")}）`,
  }));
  const supplierOptions = parties
    .filter((row) => row.status === "active" && row.roles.includes("supplier"))
    .map((row) => ({ value: row.id, label: row.name }));
  const customerOptions = parties
    .filter((row) => row.status === "active" && row.roles.includes("customer"))
    .map((row) => ({ value: row.id, label: row.name }));
  const carrierOptions = parties
    .filter((row) => row.status === "active" && row.roles.includes("carrier"))
    .map((row) => ({ value: row.id, label: row.name }));
  const dealOptions = boot.deals.map((row) => ({
    value: row.id,
    label: `${row.code} · ${row.category}`,
  }));
  const executionOptions = boot.executions.map((row) => ({
    value: row.id,
    label: `${formatBusinessDate(row.executionDate)} · ${labelOfDeal(
      boot.deals,
      row.dealId,
    )}`,
  }));
  const ownerOptions = boot.profiles
    .filter((profile) => profile.role === "sales")
    .map((profile) => ({
      value: profile.authUserId,
      label: profile.displayName,
    }));
  const activeProducts = products.filter((product) => product.status === "active");
  const selectedProduct = activeProducts.find((product) => product.id === form.productId);
  const selectedProductCategory = categories.find((category) => category.id === selectedProduct?.categoryId);
  const productOptions = activeProducts.map((product) => ({ value: product.id, label: product.name }));
  const productCategoryOptions = categories.filter((category) => category.status === "active").map((category) => ({ value: category.id, label: category.name }));
  const taxRateOptions = (selected: string) => STANDARD_TAX_RATE_OPTIONS.some((option) => option.value === selected) || !selected
    ? STANDARD_TAX_RATE_OPTIONS
    : [...STANDARD_TAX_RATE_OPTIONS, { value: selected, label: `${selected}%` }];
  const periodExecutions = selection.period
    ? boot.executions.filter(
        (row) =>
          row.dealId === selection.period!.dealId &&
          formatBusinessDate(row.executionDate) >=
            selection.period!.periodStart &&
          formatBusinessDate(row.executionDate) <= selection.period!.periodEnd,
      )
    : [];
  const linkedOptions: Record<
    LinkedType,
    Array<{ value: string; label: string }>
  > = {
    party: partyOptions,
    trade_deal: dealOptions,
    execution: executionOptions,
    settlement_period: boot.settlementPeriods.map((row) => ({
      value: row.id,
      label: `${labelOfDeal(boot.deals, row.dealId)} · ${row.periodStart}`,
    })),
    legal_contract: boot.legalContracts.map((row) => ({
      value: row.id,
      label: `${row.direction === "purchase" ? "采购" : "销售"} · ${
        row.contractNumber
      }`,
    })),
  };
  const termsPayload = () => ({
    taxBasis: form.taxBasis as "tax_inclusive" | "tax_exclusive",
    purchasePartyId: form.supplierId,
    salePartyId: form.customerId,
    purchaseUnitPrice: form.purchaseUnitPrice,
    saleUnitPrice: form.saleUnitPrice,
    purchaseTaxRate: form.purchaseTaxRate,
    saleTaxRate: form.saleTaxRate,
    purchasePriceBasis: form.purchasePriceBasis as "delivered" | "ex_works",
    salePriceBasis: form.salePriceBasis as "delivered" | "ex_works",
    purchasePaymentDays: Number(form.purchasePaymentDays || 0),
    salePaymentDays: Number(form.salePaymentDays || 0),
    directCosts: form.directCosts
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const separator = line.lastIndexOf("=");
        if (separator <= 0)
          throw new ApiError("直接费用请按“名称=金额”每行填写一项。", 400);
        return {
          label: line.slice(0, separator).trim(),
          amount: line.slice(separator + 1).trim(),
        };
      }),
  });
  const createInlineCategory = async () => {
    setError("");
    try {
      setInlineSaving(true);
      const category = await richerApi.createCategory(newCategory);
      setCategories((current) => [...current, category]);
      set("productCategoryId")(category.id);
      setNewCategory("");
      setAddingCategory(false);
      notify("品类已新建", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const createInlineProduct = async () => {
    setError("");
    try {
      setInlineSaving(true);
      if (!required("productCode", "productName", "productCategoryId", "unit")) throw new ApiError("请完整填写产品编码、品名、品类和计量单位。", 400);
      const product = await richerApi.createProduct({
        code: form.productCode,
        name: form.productName,
        categoryId: form.productCategoryId,
        specification: form.specification || undefined,
        unit: form.unit,
      });
      setProducts((current) => [...current, product]);
      setForm((current) => ({
        ...current,
        productId: product.id,
        productCode: "",
        productName: "",
        productCategoryId: "",
        specification: "",
        unit: "",
      }));
      setAddingProduct(false);
      setAddingCategory(false);
      notify("产品已新建并选中", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const createInlineParty = async () => {
    if (!addingPartyRole) return;
    setError("");
    try {
      setInlineSaving(true);
      if (!newParty.name.trim()) throw new ApiError("请填写往来单位名称。", 400);
      const party = await richerApi.createParty({
        name: newParty.name,
        taxId: newParty.taxId || undefined,
        contactName: newParty.contactName || undefined,
        contactPhone: newParty.contactPhone || undefined,
        roles: [addingPartyRole],
      });
      setParties((current) => [...current, party]);
      const targetField = addingPartyRole === "supplier" ? "supplierId" : addingPartyRole === "customer" ? "customerId" : "carrierPartyId";
      set(targetField)(party.id);
      setNewParty({ name: "", taxId: "", contactName: "", contactPhone: "" });
      setAddingPartyRole(null);
      notify(`${PARTY_ROLE_LABELS[addingPartyRole]}已新建并选中`, "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const saveInlineTaxRate = () => {
    const value = newTaxRate.trim();
    if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value) || Number(value) > 100) {
      setError("税点请输入 0 至 100 之间、最多两位小数的百分比。");
      return;
    }
    set(addingTaxRate === "purchase" ? "purchaseTaxRate" : "saleTaxRate")(String(Number(value)));
    setAddingTaxRate(null);
    setNewTaxRate("");
    setError("");
  };
  const inlinePartyEditor = addingPartyRole ? (
    <div className="richer-inline-create richer-inline-create--stacked">
      <strong>新增{PARTY_ROLE_LABELS[addingPartyRole]}</strong>
      <FormGrid>
        <Field label="单位名称" required value={newParty.name} onChange={(name) => setNewParty((current) => ({ ...current, name }))} />
        <Field label="统一社会信用代码 / 税号" value={newParty.taxId} onChange={(taxId) => setNewParty((current) => ({ ...current, taxId }))} />
        <Field label="联系人" value={newParty.contactName} onChange={(contactName) => setNewParty((current) => ({ ...current, contactName }))} />
        <Field label="联系电话" value={newParty.contactPhone} onChange={(contactPhone) => setNewParty((current) => ({ ...current, contactPhone }))} />
      </FormGrid>
      <div className="richer-inline-actions">
        <Button disabled={inlineSaving} onClick={() => setAddingPartyRole(null)}>取消</Button>
        <Button disabled={inlineSaving || !newParty.name.trim()} variant="primary" onClick={() => void createInlineParty()}>{inlineSaving ? "正在保存…" : `保存${PARTY_ROLE_LABELS[addingPartyRole]}`}</Button>
      </div>
    </div>
  ) : null;
  const inlineTaxRateEditor = addingTaxRate ? (
    <div className="richer-inline-create">
      <Field label={`新增${addingTaxRate === "purchase" ? "采购" : "销售"}税点（%）`} required inputMode="decimal" value={newTaxRate} onChange={setNewTaxRate} />
      <Button disabled={!newTaxRate.trim()} onClick={saveInlineTaxRate}>添加税点</Button>
    </div>
  ) : null;
  const save = async () => {
    setError("");
    try {
      setSaving(true);
      if (selection.kind === "party" || selection.kind === "partyEdit") {
        if (!required("name")) throw new ApiError("请填写单位名称。", 400);
        if (selectedPartyRoles.length === 0) throw new ApiError("请至少选择一个单位角色。", 400);
        const payload = {
          name: form.name,
          taxId: form.taxId || undefined,
          roles: selectedPartyRoles,
          contactName: form.contactName || undefined,
          contactPhone: form.contactPhone || undefined,
        };
        if (selection.kind === "partyEdit" && selection.party) await richerApi.updateParty(selection.party.id, { ...payload, status: form.partyStatus as Party["status"] });
        else await richerApi.createParty(payload);
      }
      if (selection.kind === "ownEntity" || selection.kind === "ownEntityEdit") {
        if (!required("name")) throw new ApiError("请填写主体名称。", 400);
        const payload = { name: form.name, shortName: form.shortName || undefined, taxId: form.taxId || undefined };
        if (selection.kind === "ownEntityEdit" && selection.ownEntity) await richerApi.updateOwnEntity(selection.ownEntity.id, { ...payload, status: form.masterStatus as OwnEntity["status"] });
        else await richerApi.createOwnEntity(payload);
      }
      if (selection.kind === "category" || selection.kind === "categoryEdit") {
        if (!required("category")) throw new ApiError("请填写品类名称。", 400);
        if (selection.kind === "categoryEdit" && selection.category) await richerApi.updateCategory(selection.category.id, { name: form.category, status: form.masterStatus as Category["status"] });
        else await richerApi.createCategory(form.category);
      }
      if (selection.kind === "product" || selection.kind === "productEdit") {
        if (!required("productCode", "productName", "productCategoryId", "unit")) throw new ApiError("请完整填写产品编码、品名、品类和计量单位。", 400);
        const payload = { code: form.productCode, name: form.productName, categoryId: form.productCategoryId, specification: form.specification || undefined, unit: form.unit };
        if (selection.kind === "productEdit" && selection.product) await richerApi.updateProduct(selection.product.id, { ...payload, status: form.masterStatus as Product["status"] });
        else await richerApi.createProduct(payload);
      }
      if (selection.kind === "deal") {
        if (
          !required(
            "productId",
            "quantity",
            "start",
            "end",
            "supplierId",
            "customerId",
            "purchaseUnitPrice",
            "saleUnitPrice",
            "purchaseTaxRate",
            "saleTaxRate",
          ) ||
          (boot.capabilities.assignDealOwners && !required("ownerAuthUserId"))
        )
          throw new ApiError("请完整填写业务、负责人、条款和执行区间。", 400);
        await richerApi.createDeal({
          productId: form.productId,
          currency: form.currency as Currency,
          ownerAuthUserId: boot.capabilities.assignDealOwners
            ? form.ownerAuthUserId
            : undefined,
          committedQuantity: form.quantity,
          executionStartDate: form.start,
          executionEndDate: form.end,
          terms: termsPayload(),
        });
      }
      if (selection.kind === "terms") {
        if (
          !selection.deal ||
          !required(
            "supplierId",
            "customerId",
            "purchaseUnitPrice",
            "saleUnitPrice",
            "purchaseTaxRate",
            "saleTaxRate",
          )
        )
          throw new ApiError("请完整填写新条款版本。", 400);
        await richerApi.addDealTerms(selection.deal.id, termsPayload());
      }
      if (selection.kind === "legalContract") {
        const dealId = selection.deal?.id || form.dealId;
        if (!dealId || !required("contractNumber")) throw new ApiError("请选择业务并填写合同编号。", 400);
        await richerApi.createLegalContract({
          dealId,
          direction: form.contractDirection as "purchase" | "sale",
          contractNumber: form.contractNumber,
          signedDate: form.signedDate || undefined,
          effectiveDate: form.effectiveDate || undefined,
          expiryDate: form.expiryDate || undefined,
        });
      }
      if (selection.kind === "contractRevision") {
        if (!selection.contract || !required("contractNumber", "changeReason")) throw new ApiError("请完整填写修订内容和原因。", 400);
        if (form.amendmentType === "content_update" && !file) throw new ApiError("内容变更必须选择新版合同主件。", 400);
        await richerApi.reviseLegalContract(selection.contract.id, { amendmentType: form.amendmentType as "administrative" | "content_update" | "renewal" | "termination", changeReason: form.changeReason, contractNumber: form.contractNumber, signedDate: form.signedDate || undefined, effectiveDate: form.effectiveDate || undefined, expiryDate: form.expiryDate || undefined, ...(file ? { fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file) } : {}) });
      }
      if (selection.kind === "contractFile") {
        if (!selection.contract || !file) throw new ApiError("请选择合同主件。", 400);
        if (selection.document && !required("changeReason")) throw new ApiError("更新主件必须填写变更原因。", 400);
        await richerApi.uploadDocument({ fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file), linkedType: "legal_contract", linkedId: selection.contract.id, documentKind: "main_contract", replacesDocumentId: selection.document?.id, changeReason: form.changeReason || undefined });
      }
      if (selection.kind === "execution") {
        if (!required("dealId", "executionDate", "quantity"))
          throw new ApiError("请完整填写执行记录。", 400);
        await richerApi.createExecution({
          dealId: form.dealId,
          executionDate: form.executionDate,
          quantity: form.quantity,
          reference: form.reference || undefined,
        });
      }
      if (selection.kind === "freight") {
        if (
          !required("carrierPartyId", "reference", "amount") ||
          selectedExecutionIds.length === 0
        )
          throw new ApiError("请完整填写运费单并至少选择一条执行记录。", 400);
        await richerApi.createFreightOrder({
          carrierPartyId: form.carrierPartyId,
          reference: form.reference,
          amount: form.amount,
          borneBy: form.borneBy as "company" | "supplier" | "customer",
          executionIds: selectedExecutionIds,
        });
      }
      if (selection.kind === "settlement") {
        if (!required("dealId", "settlementContractId", "direction", "periodStart", "periodEnd"))
          throw new ApiError("请完整填写结算周期。", 400);
        await richerApi.createSettlementPeriod({
          dealId: form.dealId,
          contractId: form.settlementContractId,
          direction: form.direction as "receivable" | "payable",
          periodStart: form.periodStart,
          periodEnd: form.periodEnd,
        });
      }
      if (selection.kind === "confirm") {
        if (
          !selection.period ||
          periodExecutions.length === 0 ||
          periodExecutions.some((row) => !confirmedAmounts[row.id]?.trim())
        )
          throw new ApiError("请逐行填写本期间全部执行记录的确认金额。", 400);
        await richerApi.confirmSettlement(
          selection.period.id,
          periodExecutions.map((row) => ({
            executionId: row.id,
            confirmedAmount: confirmedAmounts[row.id],
          })),
        );
      }
      if (selection.kind === "reopen") {
        if (!selection.period || !required("reason"))
          throw new ApiError("请说明重开原因。", 400);
        await richerApi.reopenSettlement(selection.period.id, form.reason);
      }
      if (selection.kind === "adjustment") {
        if (!selection.period || !required("executionId", "amount", "reason"))
          throw new ApiError("请完整填写调整。", 400);
        await richerApi.addAdjustment(selection.period.id, {
          executionId: form.executionId,
          amount: form.amount,
          reason: form.reason,
        });
      }
      if (selection.kind === "document") {
        if (!file || !required("linkedType", "linkedId"))
          throw new ApiError("请选择文件和真实关联对象。", 400);
        await richerApi.uploadDocument({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
          linkedType: form.linkedType as LinkedType,
          linkedId: form.linkedId,
          documentKind: form.linkedType === "settlement_period" ? "reconciliation_statement" : "supporting",
        });
      }
      onSaved("保存成功，已刷新服务端证据。");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const title: Record<Exclude<ModalKind, null>, string> = {
    party: "新增往来单位",
    partyEdit: "编辑往来单位",
    ownEntity: "新增自有主体",
    ownEntityEdit: "编辑自有主体",
    category: "新增品类",
    categoryEdit: "编辑品类",
    product: "新增产品",
    productEdit: "编辑产品",
    deal: "新增业务",
    terms: "新增条款版本",
    legalContract: "新增采购或销售合同",
    contractRevision: "新增合同修订",
    contractFile: "上传合同主件",
    execution: "登记执行单",
    freight: "录入运费单",
    settlement: "创建结算周期",
    document: "上传资料",
    confirm: "确认结算版本",
    reopen: "重开结算期间",
    adjustment: "新增结算调整",
  };
  return (
    <Modal open title={title[selection.kind]} onClose={onClose}>
      <Stack compact>
        {selection.kind === "party" || selection.kind === "partyEdit" ? (
          <Stack compact>
          <FormGrid>
            <Field
              label="单位名称"
              required
              value={form.name}
              onChange={set("name")}
            />
            <Field label="统一社会信用代码 / 税号" value={form.taxId} onChange={set("taxId")} />
            <Field
              label="联系人"
              value={form.contactName}
              onChange={set("contactName")}
            />
            <Field
              label="联系电话"
              value={form.contactPhone}
              onChange={set("contactPhone")}
            />
            {selection.kind === "partyEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.partyStatus} onChange={set("partyStatus")} sortOptions={false} /> : null}
          </FormGrid>
          <div className="richer-checkbox-grid" role="group" aria-label="单位角色">
            {PARTY_ROLES.map((role) => <CheckboxField key={role.value} label={role.label} checked={selectedPartyRoles.includes(role.value as PartyRole)} onCheckedChange={(checked) => setSelectedPartyRoles((current) => checked ? [...new Set([...current, role.value as PartyRole])] : current.filter((item) => item !== role.value))} />)}
          </div>
          </Stack>
        ) : null}
        {selection.kind === "ownEntity" || selection.kind === "ownEntityEdit" ? <FormGrid><Field label="主体名称" required value={form.name} onChange={set("name")} /><Field label="主体简称" value={form.shortName} onChange={set("shortName")} /><Field label="统一社会信用代码 / 税号" value={form.taxId} onChange={set("taxId")} />{selection.kind === "ownEntityEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
        {selection.kind === "category" || selection.kind === "categoryEdit" ? <FormGrid><Field label="品类名称" required value={form.category} onChange={set("category")} />{selection.kind === "categoryEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
        {selection.kind === "product" || selection.kind === "productEdit" ? <FormGrid><Field label="产品编码" required value={form.productCode} onChange={set("productCode")} /><Field label="品名" required value={form.productName} onChange={set("productName")} /><SelectField label="所属品类" required options={productCategoryOptions} value={form.productCategoryId} onChange={(value) => { set("productCategoryId")(value); setAddingCategory(false); }} sortOptions={false} createAction={boot.capabilities.manageMasterData ? { label: "新增品类", onSelect: () => setAddingCategory(true) } : undefined} /><Field label="规格型号" value={form.specification} onChange={set("specification")} /><Field label="计量单位" required value={form.unit} onChange={set("unit")} />{selection.kind === "productEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
        {(selection.kind === "product" || selection.kind === "productEdit") && addingCategory ? <div className="richer-inline-create"><Field label="新品类名称" required value={newCategory} onChange={setNewCategory} /><Button disabled={!newCategory.trim() || inlineSaving} onClick={() => void createInlineCategory()}>{inlineSaving ? "正在保存…" : "保存品类"}</Button></div> : null}
        {selection.kind === "deal" || selection.kind === "terms" ? (
          <div className="richer-deal-form-sections">
            <fieldset className="richer-form-section">
              <legend>基础信息</legend>
              <FormGrid>
                {selection.kind === "deal" ? (
                  <>
                    <Field label="业务编号" value="保存后按日期和下游客户首字母自动生成" onChange={() => undefined} disabled />
                    <SelectField label="品名" required options={productOptions} value={form.productId} onChange={(value) => { set("productId")(value); setAddingProduct(false); }} sortOptions={false} createAction={boot.capabilities.manageMasterData ? { label: "新增产品", onSelect: () => setAddingProduct(true) } : undefined} />
                    <Field label="品类" value={selectedProductCategory?.name ?? "选择品名后自动带出"} onChange={() => undefined} disabled />
                    <SelectField label="币种" required options={boot.currencies.map((value) => ({ value, label: value }))} value={form.currency} onChange={set("currency")} sortOptions={false} />
                    {boot.capabilities.assignDealOwners ? <SelectField label="业务负责人" required options={ownerOptions} value={form.ownerAuthUserId} onChange={set("ownerAuthUserId")} /> : <Field label="业务负责人" value={`${boot.actor.displayName}（本人）`} onChange={() => undefined} disabled />}
                    <Field label="承诺数量" required inputMode="decimal" value={form.quantity} onChange={set("quantity")} />
                    <Field label="执行开始日期" required type="date" value={form.start} onChange={set("start")} />
                    <Field label="执行结束日期" required type="date" value={form.end} onChange={set("end")} />
                  </>
                ) : null}
                <SelectField label="统一计价税基" options={TAX_OPTIONS} value={form.taxBasis} onChange={set("taxBasis")} sortOptions={false} />
              </FormGrid>
              {selection.kind === "deal" && addingProduct ? <div className="richer-inline-create richer-inline-create--stacked"><strong>新增产品</strong><FormGrid><Field label="产品编码" required value={form.productCode} onChange={set("productCode")} /><Field label="品名" required value={form.productName} onChange={set("productName")} /><SelectField label="所属品类" required options={productCategoryOptions} value={form.productCategoryId} onChange={(value) => { set("productCategoryId")(value); setAddingCategory(false); }} sortOptions={false} createAction={boot.capabilities.manageMasterData ? { label: "新增品类", onSelect: () => setAddingCategory(true) } : undefined} /><Field label="规格型号" value={form.specification} onChange={set("specification")} /><Field label="计量单位" required value={form.unit} onChange={set("unit")} /></FormGrid>{addingCategory ? <div className="richer-inline-create"><Field label="新品类名称" required value={newCategory} onChange={setNewCategory} /><Button disabled={!newCategory.trim() || inlineSaving} onClick={() => void createInlineCategory()}>{inlineSaving ? "正在保存…" : "保存品类"}</Button></div> : null}<div className="richer-inline-actions"><Button disabled={inlineSaving} onClick={() => { setAddingProduct(false); setAddingCategory(false); }}>取消</Button><Button disabled={inlineSaving} variant="primary" onClick={() => void createInlineProduct()}>{inlineSaving ? "正在保存…" : "保存产品"}</Button></div></div> : null}
              <TextAreaField label="业务直接费用" placeholder="每行一项，例如：仓储费=1200.00" value={form.directCosts} onChange={set("directCosts")} />
            </fieldset>

            <fieldset className="richer-form-section">
              <legend>采购信息</legend>
              <FormGrid>
                <SelectField label="供应商" required options={supplierOptions} value={form.supplierId} onChange={set("supplierId")} createAction={boot.capabilities.manageMasterData ? { label: "新增供应商", onSelect: () => setAddingPartyRole("supplier") } : undefined} />
                <Field label="采购单价" required inputMode="decimal" value={form.purchaseUnitPrice} onChange={set("purchaseUnitPrice")} />
                <SelectField label="采购税点" required options={taxRateOptions(form.purchaseTaxRate)} value={form.purchaseTaxRate} onChange={set("purchaseTaxRate")} sortOptions={false} createAction={{ label: "新增采购税点", onSelect: () => setAddingTaxRate("purchase") }} />
                <SelectField label="采购价格基准" options={PRICE_OPTIONS} value={form.purchasePriceBasis} onChange={set("purchasePriceBasis")} sortOptions={false} />
                <Field label="采购账期（天）" required inputMode="numeric" value={form.purchasePaymentDays} onChange={set("purchasePaymentDays")} />
              </FormGrid>
              {addingPartyRole === "supplier" ? inlinePartyEditor : null}
              {addingTaxRate === "purchase" ? inlineTaxRateEditor : null}
            </fieldset>

            <fieldset className="richer-form-section">
              <legend>销售信息</legend>
              <FormGrid>
                <SelectField label="客户" required options={customerOptions} value={form.customerId} onChange={set("customerId")} createAction={boot.capabilities.manageMasterData ? { label: "新增客户", onSelect: () => setAddingPartyRole("customer") } : undefined} />
                <Field label="销售单价" required inputMode="decimal" value={form.saleUnitPrice} onChange={set("saleUnitPrice")} />
                <SelectField label="销售税点" required options={taxRateOptions(form.saleTaxRate)} value={form.saleTaxRate} onChange={set("saleTaxRate")} sortOptions={false} createAction={{ label: "新增销售税点", onSelect: () => setAddingTaxRate("sale") }} />
                <SelectField label="销售价格基准" options={PRICE_OPTIONS} value={form.salePriceBasis} onChange={set("salePriceBasis")} sortOptions={false} />
                <Field label="销售账期（天）" required inputMode="numeric" value={form.salePaymentDays} onChange={set("salePaymentDays")} />
              </FormGrid>
              {addingPartyRole === "customer" ? inlinePartyEditor : null}
              {addingTaxRate === "sale" ? inlineTaxRateEditor : null}
            </fieldset>
          </div>
        ) : null}
        {selection.kind === "legalContract" ? (
          <Stack compact><FormGrid>
            {selection.deal ? <Field
              label="关联业务"
              value={
                selection.deal
                  ? `${selection.deal.code} · ${selection.deal.category}`
                  : ""
              }
              onChange={() => undefined}
              disabled
            /> : <SelectField label="关联业务" required options={dealOptions} value={form.dealId} onChange={set("dealId")} />}
            <SelectField
              label="合同方向"
              options={[
                { value: "purchase", label: "上游合同" },
                { value: "sale", label: "下游合同" },
              ]}
              value={form.contractDirection}
              onChange={set("contractDirection")}
              sortOptions={false}
            />
            <Field
              label="合同编号"
              required
              value={form.contractNumber}
              onChange={set("contractNumber")}
            />
            <Field
              label="签署日期"
              type="date"
              value={form.signedDate}
              onChange={set("signedDate")}
            />
            <Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} />
            <Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} />
          </FormGrid><p className="richer-guidance">默认沿用业务执行周期。请为同一背靠背周期分别创建上游和下游合同；创建后上传合同主件，主件齐备后由财务启用。</p></Stack>
        ) : null}
        {selection.kind === "contractRevision" ? (
          <Stack compact><FormGrid>
            <SelectField label="修订类型" options={[{ value: "administrative", label: "信息更正" }, { value: "content_update", label: "内容变更" }, { value: "renewal", label: "续签" }, ...(boot.capabilities.settle ? [{ value: "termination", label: "终止" }] : [])]} value={form.amendmentType} onChange={set("amendmentType")} sortOptions={false} />
            <Field label="合同编号" required value={form.contractNumber} onChange={set("contractNumber")} />
            <Field label="签署日期" type="date" value={form.signedDate} onChange={set("signedDate")} />
            <Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} />
            <Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} />
          </FormGrid><TextAreaField label="修订原因" required value={form.changeReason} onChange={set("changeReason")} /><FileInput label={form.amendmentType === "content_update" ? "新版合同主件（必填）" : "同步更新合同主件（可选）"} accept="application/pdf,image/png,image/jpeg" file={file} placeholder="选择新版合同主件" onFileSelect={setFile} /></Stack>
        ) : null}
        {selection.kind === "contractFile" ? (
          <Stack compact><FileInput label={selection.document ? "选择新版合同主件" : "选择合同主件"} accept="application/pdf,image/png,image/jpeg" file={file} placeholder="选择 PDF、PNG 或 JPEG 合同主件" onFileSelect={setFile} />{selection.document ? <TextAreaField label="变更原因" required value={form.changeReason} onChange={set("changeReason")} /> : null}</Stack>
        ) : null}
        {selection.kind === "execution" ? (
          <FormGrid>
            <SelectField
              label="业务"
              required
              options={dealOptions}
              value={form.dealId}
              onChange={set("dealId")}
            />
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
        ) : null}
        {selection.kind === "freight" ? (
          <Stack compact>
            <FormGrid>
              <SelectField
                label="物流商"
                required
                options={carrierOptions}
                value={form.carrierPartyId}
                onChange={set("carrierPartyId")}
                createAction={boot.capabilities.manageMasterData ? { label: "新增物流商", onSelect: () => setAddingPartyRole("carrier") } : undefined}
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
            {addingPartyRole === "carrier" ? inlinePartyEditor : null}
            <Panel
              title="关联执行记录"
              hint="可选多条；服务端按执行数量分摊，同一张运费单不能跨业务负责人"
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
                  message="请先登记执行记录。"
                />
              ) : null}
            </Panel>
          </Stack>
        ) : null}
        {selection.kind === "settlement" ? (
          <FormGrid>
            <SelectField
              label="关联合同"
              required
              options={boot.legalContracts.filter((row) => row.status === "effective" && boot.documents.some((document) => document.linkedType === "legal_contract" && document.linkedId === row.id && document.documentKind === "main_contract" && document.isCurrent)).map((row) => ({ value: row.id, label: `${row.direction === "purchase" ? "上游" : "下游"} · ${row.contractNumber} · ${labelOfDeal(boot.deals, row.dealId)}` }))}
              value={form.settlementContractId}
              onChange={(value) => {
                const contract = boot.legalContracts.find((row) => row.id === value);
                setForm((current) => ({ ...current, settlementContractId: value, dealId: contract?.dealId ?? "", direction: contract?.direction === "purchase" ? "payable" : "receivable", periodStart: contract?.effectiveDate ?? "", periodEnd: contract?.expiryDate ?? "" }));
              }}
            />
            <SelectField
              label="业务"
              required
              options={dealOptions}
              value={form.dealId}
              onChange={set("dealId")}
              disabled
            />
            <SelectField
              label="对账方向"
              options={DIRECTION_OPTIONS}
              value={form.direction}
              onChange={set("direction")}
              sortOptions={false}
              disabled
            />
            <Field
              label="期间开始"
              required
              type="date"
              value={form.periodStart}
              onChange={set("periodStart")}
            />
            <Field
              label="期间结束"
              required
              type="date"
              value={form.periodEnd}
              onChange={set("periodEnd")}
            />
          </FormGrid>
        ) : null}
        {selection.kind === "confirm" ? (
          <Stack compact>
            <Panel title="确认影响">
              <p className="richer-guidance">
                确认会锁定整个结算期间并生成新的不可覆盖修订版本；请逐行核对本期间所有执行记录。
              </p>
            </Panel>
            <Table label="本期间逐行确认">
              <thead>
                <tr>
                  <th>执行日期</th>
                  <th>参考号</th>
                  <th>数量</th>
                  <th>确认金额</th>
                </tr>
              </thead>
              <tbody>
                {periodExecutions.map((row) => (
                  <tr key={row.id}>
                    <td>{formatBusinessDate(row.executionDate)}</td>
                    <td>{row.reference || row.id.slice(0, 8)}</td>
                    <td>{formatQuantity(row.quantity)}</td>
                    <td>
                      <Field
                        label={`执行记录 ${row.reference || row.id} 确认金额`}
                        required
                        inputMode="decimal"
                        value={confirmedAmounts[row.id] ?? ""}
                        onChange={(value) =>
                          setConfirmedAmounts((current) => ({
                            ...current,
                            [row.id]: value,
                          }))
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {periodExecutions.length === 0 ? (
              <ErrorState message="该期间没有可确认的执行记录。" />
            ) : null}
          </Stack>
        ) : null}
        {selection.kind === "reopen" ? (
          <TextAreaField
            label="重开原因"
            required
            value={form.reason}
            onChange={set("reason")}
          />
        ) : null}
        {selection.kind === "adjustment" ? (
          <FormGrid>
            <SelectField
              label="执行记录"
              required
              options={periodExecutions.map((row) => ({
                value: row.id,
                label: `${formatBusinessDate(row.executionDate)} · ${
                  row.reference || row.id.slice(0, 8)
                }`,
              }))}
              value={form.executionId}
              onChange={set("executionId")}
            />
            <Field
              label="调整金额"
              required
              inputMode="decimal"
              value={form.amount}
              onChange={set("amount")}
            />
            <TextAreaField
              label="调整原因"
              required
              value={form.reason}
              onChange={set("reason")}
            />
          </FormGrid>
        ) : null}
        {selection.kind === "document" ? (
          <Stack compact>
            <SelectField
              label="关联类型"
              options={[
                { value: "party", label: "往来单位" },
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
            <FileInput
              accept=".pdf,.png,.jpg,.jpeg"
              file={file}
              formats={["PDF", "PNG", "JPEG"]}
              label="选择业务资料"
              placeholder="文件不超过 8 MB"
              onFileSelect={setFile}
              onReject={setError}
            />
          </Stack>
        ) : null}
        {error ? <ErrorState message={error} /> : null}
        <ModalActions align="end">
          <Button
            disabled={saving || inlineSaving || addingProduct || Boolean(addingPartyRole) || Boolean(addingTaxRate)}
            variant="primary"
            onClick={() => void save()}
          >
            {saving ? "正在保存…" : "保存"}
          </Button>
          <Button disabled={saving || inlineSaving} onClick={onClose}>
            取消
          </Button>
        </ModalActions>
      </Stack>
    </Modal>
  );
}
