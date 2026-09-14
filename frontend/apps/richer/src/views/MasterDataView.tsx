import { useDeferredValue, useState, type KeyboardEvent } from "react"
import { Plus } from "lucide-react"
import { Button, TextAction } from "@trada/ui/controls"
import { FolioSourceLink } from "../FolioSourceLink"
import { SearchField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState } from "@trada/ui/states"
import { type Bootstrap, type Category, type CustomerGroup, type OwnEntity, type Party, type Product } from "../api"
import { type Selection } from "../workflowTypes"
import { type MasterDataSection } from "../workspaceModel";
import { Metric, Table, Status } from "../components/WorkspacePrimitives";
import { FolioBindingDialog, RicherBusinessSettingsDialog, type RicherBusinessSettingsTarget } from "../FolioBindingDialog";
import { openFolioCreate, type RicherBindingTable } from "../folioNavigation";

const PARTY_ROLE_LABELS: Record<Party["roles"][number], string> = {
  customer: "客户",
  supplier: "供应商",
  carrier: "物流商",
};

const MASTER_DATA_SECTIONS: Array<{ value: MasterDataSection; label: string }> = [
  { value: "entities", label: "自有主体" },
  { value: "customerGroups", label: "客户集团" },
  { value: "parties", label: "往来单位" },
  { value: "categories", label: "品类" },
  { value: "products", label: "产品信息" },
];

export function MasterDataView({
  boot,
  section,
  onSectionChange,
  onOpen,
}: {
  boot: Bootstrap;
  section: MasterDataSection;
  onSectionChange: (section: MasterDataSection) => void;
  onOpen: (selection: Selection) => void;
}) {
  const [query, setQuery] = useState("");
  const [bindingTable, setBindingTable] = useState<RicherBindingTable | null>(null);
  const [businessSettingsTarget, setBusinessSettingsTarget] = useState<RicherBusinessSettingsTarget | null>(null);
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const includes = (...values: Array<string | null | undefined>) => !deferred || values.join(" ").toLowerCase().includes(deferred);
  const counts: Record<MasterDataSection, number> = { entities: boot.ownEntities.length, customerGroups: boot.customerGroups.length, parties: boot.parties.length, categories: boot.categories.length, products: boot.products.length };
  const actions: Partial<Record<MasterDataSection, { label: string; selection: Selection }>> = {
    entities: { label: "配置业务资料", selection: { kind: "ownEntity" } },
    customerGroups: { label: "配置业务资料", selection: { kind: "customerGroup" } },
    parties: { label: "配置业务资料", selection: { kind: "party" } },
    categories: { label: "新增品类", selection: { kind: "category" } },
    products: { label: "配置业务资料", selection: { kind: "product" } },
  };
  const action = actions[section];
  const canCreateAction = section === "customerGroups"
    ? boot.capabilities.createCustomers
    : section === "parties"
      ? boot.capabilities.createParties
    : section === "products"
      ? boot.capabilities.createProducts
      : boot.capabilities.manageMasterData;
  const sectionLabel = MASTER_DATA_SECTIONS.find((item) => item.value === section)!.label;
  const selectSection = (value: MasterDataSection) => { onSectionChange(value); setQuery(""); };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, value: MasterDataSection) => {
    const current = MASTER_DATA_SECTIONS.findIndex((item) => item.value === value);
    const target = event.key === "Home" ? 0 : event.key === "End" ? MASTER_DATA_SECTIONS.length - 1 : event.key === "ArrowRight" ? (current + 1) % MASTER_DATA_SECTIONS.length : event.key === "ArrowLeft" ? (current - 1 + MASTER_DATA_SECTIONS.length) % MASTER_DATA_SECTIONS.length : -1;
    if (target < 0) return;
    event.preventDefault(); const next = MASTER_DATA_SECTIONS[target]!.value; selectSection(next); document.getElementById(`richer-master-tab-${next}`)?.focus();
  };
  return (
    <>
    <FolioBindingDialog boot={boot} table={bindingTable} onClose={() => setBindingTable(null)} onSaved={async () => { window.location.reload(); }} />
    <RicherBusinessSettingsDialog boot={boot} target={businessSettingsTarget} onClose={() => setBusinessSettingsTarget(null)} onSaved={async () => { window.location.reload(); }} />
    <Stack>
      <Panel title="资料中心">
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
      <Panel
        title={sectionLabel}
        titleHint={section === "customerGroups" ? "集团仅用于归总；签约主体在往来单位维护。" : undefined}
        actions={<div className="richer-master-actions"><SearchField ariaLabel={`搜索${sectionLabel}`} placeholder="搜索当前清单" value={query} onValueChange={setQuery} />{canCreateAction && action ? section === "categories" ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen(action.selection)}>{action.label}</Button> : <><Button icon={<Plus size={15} />} variant="primary" onClick={() => setBindingTable(section === "entities" ? "own_entities" : section === "customerGroups" ? "customer_groups" : section === "parties" ? "parties" : "products")}>{action.label}</Button><TextAction onClick={() => openFolioCreate(section === "entities" ? "own_entities" : section === "customerGroups" ? "customer_groups" : section === "parties" ? "parties" : "products")}>去 Folio 新增</TextAction></> : null}</div>}
      >
        {section === "entities" ? <OwnEntitiesTable canManage={canCreateAction} rows={boot.ownEntities.filter((row) => includes(row.name, row.shortName, row.taxId))} onEdit={(row) => setBusinessSettingsTarget({ table: "own_entities", row })} /> : null}
        {section === "customerGroups" ? <CustomerGroupsTable boot={boot} canManage={canCreateAction} rows={boot.customerGroups.filter((row) => includes(row.name))} onEdit={(row) => setBusinessSettingsTarget({ table: "customer_groups", row })} /> : null}
        {section === "parties" ? <PartiesTable canManage={canCreateAction} rows={boot.parties.filter((row) => includes(row.name, row.taxId, row.contactName, row.customerGroupName))} onEdit={(row) => setBusinessSettingsTarget({ table: "parties", row })} /> : null}
        {section === "categories" ? <CategoriesTable boot={boot} rows={boot.categories.filter((row) => includes(row.name))} onOpen={onOpen} /> : null}
        {section === "products" ? <ProductsTable boot={boot} canManage={canCreateAction} rows={boot.products.filter((row) => includes(row.code, row.name, row.specification, boot.categories.find((category) => category.id === row.categoryId)?.name))} onEdit={(row) => setBusinessSettingsTarget({ table: "products", row })} /> : null}
      </Panel>
      </div>
    </Stack>
    </>
  );
}

function FolioRowAction({ table, sourceId, kind, onEdit }: { table: string; sourceId: string; kind?: string; onEdit?: () => void }) {
  return <div className="richer-master-row-actions"><FolioSourceLink table={table} sourceId={sourceId} kind={kind} label="在 Folio 管理" />{onEdit ? <TextAction onClick={onEdit}>编辑业务资料</TextAction> : null}</div>;
}

function OwnEntitiesTable({ rows, canManage, onEdit }: { rows: OwnEntity[]; canManage: boolean; onEdit: (row: OwnEntity) => void }) {
  if (!rows.length) return <EmptyState title="暂无自有主体" message="请在 Folio 新增资料，再返回配置业务资料。" />;
  return <Table label="自有主体"><thead><tr><th>主体名称</th><th>简称</th><th>税号</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{row.shortName || "—"}</td><td>{row.taxId || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="own_entities" sourceId={row.id} onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}

function CustomerGroupsTable({ boot, rows, canManage, onEdit }: { boot: Bootstrap; rows: CustomerGroup[]; canManage: boolean; onEdit: (row: CustomerGroup) => void }) {
  if (!rows.length) return <EmptyState title="暂无客户集团" message="请在 Folio 新增资料，再返回配置业务资料。" />;
  return <Table label="客户集团"><thead><tr><th>集团名称</th><th>往来单位</th><th>进行中业务</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{boot.parties.filter((party) => party.customerGroupId === row.id).length} 个</td><td>{boot.deals.filter((deal) => deal.customerGroupId === row.id && deal.status === "active").length} 笔</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="customer_groups" sourceId={row.id} onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}

function PartiesTable({ rows, canManage, onEdit }: { rows: Party[]; canManage: boolean; onEdit: (row: Party) => void }) {
  if (!rows.length) return <EmptyState title="暂无往来单位" message="请在 Folio 新增资料，再返回配置业务资料。" />;
  return <Table label="往来单位"><thead><tr><th>名称 / 税号</th><th>角色</th><th>客户集团</th><th>联系人</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong><br/><span className="richer-cell-muted">{row.taxId || "未填写税号"}</span></td><td>{row.roles.map((role) => PARTY_ROLE_LABELS[role]).join("、")}</td><td>{row.roles.includes("customer") ? row.customerGroupName || "未归组" : "—"}</td><td>{row.contactName || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="parties" sourceId={row.id} onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}

function CategoriesTable({ boot, rows, onOpen }: { boot: Bootstrap; rows: Category[]; onOpen: (selection: Selection) => void }) {
  if (!rows.length) return <EmptyState title="暂无品类" message="先新增品类，再新增产品。" />;
  return <Table label="品类"><thead><tr><th>品类名称</th><th>产品数量</th><th>业务数量</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{boot.products.filter((product) => product.categoryId === row.id).length}</td><td>{boot.deals.filter((deal) => deal.category === row.name).length}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <TextAction onClick={() => onOpen({ kind: "categoryEdit", category: row })}>编辑</TextAction> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}

function ProductsTable({ boot, rows, canManage, onEdit }: { boot: Bootstrap; rows: Product[]; canManage: boolean; onEdit: (row: Product) => void }) {
  if (!rows.length) return <EmptyState title="暂无产品信息" message="请在 Folio 新增资料，再返回配置业务资料。" />;
  return <Table label="产品信息"><thead><tr><th>产品编码</th><th>品名</th><th>品类</th><th>规格</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.code}</strong></td><td>{row.name}</td><td>{boot.categories.find((category) => category.id === row.categoryId)?.name ?? "—"}</td><td>{row.specification || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="products" sourceId={row.id} kind="products" onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}
