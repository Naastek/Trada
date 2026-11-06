import { FolioIntakePanel } from '../FolioIntakePanel'
import { useDeferredValue, useEffect, useState, type ReactNode } from "react"
import { Plus } from "lucide-react"
import { Button, TextAction } from "@trada/ui/controls"
import { FolioNumber } from "../FolioNumber"
import { SearchField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState } from "@trada/ui/states"
import { WorkspaceTabsPage } from "@trada/ui/workspaceTabs"
import { type Bootstrap, type Category, type CustomerGroup, type OwnEntity, type Party, type Product } from "../api"
import { type Selection } from "../workflowTypes"
import { type MasterDataSection } from "../workspaceModel";
import { Metric, Table, Status } from "../components/WorkspacePrimitives";
import { FolioBindingDialog, RicherBusinessSettingsDialog, type RicherBusinessSettingsTarget } from "../FolioBindingDialog";
import { openFolioCreate, type RicherBindingTable } from "../folioNavigation";

type Associate = (table: RicherBindingTable, row: OwnEntity | CustomerGroup | Party | Product) => void;
const PARTY_ROLE_LABELS: Record<Party["roles"][number], string> = {
  customer: "客户",
  supplier: "供应商",
  carrier: "物流商",
};

const MASTER_DATA_SECTIONS: Array<{ value: MasterDataSection; label: string }> = [
  { value: "entities", label: "我方主体" },
  { value: "customerGroups", label: "往来集团" },
  { value: "parties", label: "往来主体" },
  { value: "categories", label: "品类" },
  { value: "products", label: "产品" },
];

function readSearches(): Partial<Record<MasterDataSection, string>> {
  const params = new URLSearchParams(window.location.search);
  return Object.fromEntries(MASTER_DATA_SECTIONS.map(({ value }) => [value, params.get(`masterSearch.${value}`) ?? ""]));
}

export function MasterDataView({
  boot,
  section,
  onSectionChange,
  onOpen,
  onReload,
  actions,
  notices,
}: {
  boot: Bootstrap;
  section: MasterDataSection;
  onSectionChange: (section: MasterDataSection) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => Promise<void>;
  actions?: ReactNode;
  notices?: ReactNode;
}) {
  const [searches, setSearches] = useState(readSearches);
  const query = searches[section] ?? "";
  useEffect(() => {
    const restore = () => setSearches(readSearches());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const setQuery = (value: string) => {
    setSearches(current => ({ ...current, [section]: value }));
    const url = new URL(window.location.href);
    const key = `masterSearch.${section}`;
    if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const [bindingTable, setBindingTable] = useState<RicherBindingTable | null>(null);
  const [existing, setExisting] = useState<{ sourceId: string; name: string; fields: Record<string, string | null> }>();
  const associate: Associate = (table, row) => {
    const value = row as unknown as Record<string, unknown>;
    const names = table === 'own_entities' ? ['name', 'shortName', 'taxId'] : table === 'parties' ? ['name', 'taxId'] : table === 'products' ? ['name', 'specification'] : ['name'];
    setExisting({ sourceId: row.id, name: row.name, fields: Object.fromEntries(names.map(name => [name, typeof value[name] === 'string' ? value[name] as string : null])) });
    setBindingTable(table);
  };
  const [businessSettingsTarget, setBusinessSettingsTarget] = useState<RicherBusinessSettingsTarget | null>(null);
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const includes = (...values: Array<string | null | undefined>) => !deferred || values.join(" ").toLowerCase().includes(deferred);
  const counts: Record<MasterDataSection, number> = { entities: boot.ownEntities.length, customerGroups: boot.customerGroups.length, parties: boot.parties.length, categories: boot.categories.length, products: boot.products.length };
  const sectionActions: Partial<Record<MasterDataSection, { label: string; selection: Selection }>> = {
    entities: { label: "去 Folio 新增", selection: { kind: "ownEntity" } },
    customerGroups: { label: "去 Folio 新增", selection: { kind: "customerGroup" } },
    parties: { label: "去 Folio 新增", selection: { kind: "party" } },
    categories: { label: "新增品类", selection: { kind: "category" } },
    products: { label: "去 Folio 新增", selection: { kind: "product" } },
  };
  const action = sectionActions[section];
  const canCreateAction = section === "customerGroups"
    ? boot.capabilities.createCustomers
    : section === "parties"
      ? boot.capabilities.createParties
    : section === "products"
      ? boot.capabilities.createProducts
      : boot.capabilities.manageMasterData;
  const sectionLabel = MASTER_DATA_SECTIONS.find((item) => item.value === section)!.label;
  const selectSection = (value: MasterDataSection) => { onSectionChange(value); };
  return (
    <>
    <FolioBindingDialog boot={boot} existing={existing} table={bindingTable} onClose={() => { setBindingTable(null); setExisting(undefined); }} onSaved={onReload} />
    <RicherBusinessSettingsDialog boot={boot} target={businessSettingsTarget} onClose={() => setBusinessSettingsTarget(null)} onSaved={onReload} />
    <WorkspaceTabsPage title="资料中心" label="基础资料分类" options={MASTER_DATA_SECTIONS.map((item) => ({ ...item, label: `${item.label}${counts[item.value]}` }))} value={section} onChange={selectSection} actions={actions}>
    <Stack>
      {notices}
      {section !== "categories" ? <FolioIntakePanel resource={section === "entities" ? "own_entities" : section === "customerGroups" ? "customer_groups" : section} categories={boot.categories} canConfigure={section === "products" && boot.capabilities.createProducts} /> : null}
      <Panel title="资料中心">
        <div className="richer-master-summary">
          {MASTER_DATA_SECTIONS.filter((item) => item.value !== "parties").map((item) => <Metric key={item.value} label={item.label} value={`${counts[item.value]} 条`} />)}
        </div>
      </Panel>
      <Panel
        title={sectionLabel}
        titleHint={section === "customerGroups" ? "集团仅用于归总；签约主体在往来主体维护。" : undefined}
        actions={<div className="richer-master-actions"><SearchField clearable ariaLabel={`搜索${sectionLabel}`} placeholder="搜索当前清单" value={query} onValueChange={setQuery} />{canCreateAction && action ? section === "categories" ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen(action.selection)}>{action.label}</Button> : <><TextAction onClick={() => openFolioCreate(section === "entities" ? "own_entities" : section === "customerGroups" ? "customer_groups" : section === "parties" ? "parties" : "products")}>去 Folio 新增</TextAction></> : null}</div>}
      >
        {section === "entities" ? <OwnEntitiesTable onAssociate={boot.capabilities.manageMasterData ? associate : undefined} canManage={canCreateAction} rows={boot.ownEntities.filter((row) => includes(row.name, row.shortName, row.taxId))} onEdit={(row) => setBusinessSettingsTarget({ table: "own_entities", row })} /> : null}
        {section === "customerGroups" ? <CustomerGroupsTable onAssociate={boot.capabilities.manageMasterData ? associate : undefined} boot={boot} canManage={canCreateAction} rows={boot.customerGroups.filter((row) => includes(row.name))} onEdit={(row) => setBusinessSettingsTarget({ table: "customer_groups", row })} /> : null}
        {section === "parties" ? <PartiesTable onAssociate={boot.capabilities.manageMasterData ? associate : undefined} canManage={canCreateAction} rows={boot.parties.filter((row) => includes(row.name, row.taxId, row.contactName, row.customerGroupName))} onEdit={(row) => setBusinessSettingsTarget({ table: "parties", row })} /> : null}
        {section === "categories" ? <CategoriesTable boot={boot} rows={boot.categories.filter((row) => includes(row.name))} onOpen={onOpen} /> : null}
        {section === "products" ? <ProductsTable onAssociate={boot.capabilities.manageMasterData ? associate : undefined} boot={boot} canManage={canCreateAction} rows={boot.products.filter((row) => includes(row.code, row.name, row.specification, boot.categories.find((category) => category.id === row.categoryId)?.name))} onEdit={(row) => setBusinessSettingsTarget({ table: "products", row })} /> : null}
      </Panel>
    </Stack>
    </WorkspaceTabsPage>
    </>
  );
}

function FolioRowAction({ onEdit }: { table: string; sourceId: string; kind?: string; onEdit?: () => void }) {
  return <div className="richer-master-row-actions">{onEdit ? <TextAction onClick={onEdit}>编辑业务资料</TextAction> : null}</div>;
}

function OwnEntitiesTable({ rows, canManage, onEdit, onAssociate }: { rows: OwnEntity[]; canManage: boolean; onEdit: (row: OwnEntity) => void; onAssociate?: Associate }) {
  if (!rows.length) return <EmptyState title="暂无我方主体" message="请在 Folio 维护有效我方主体，应用同步后自动加入。" />;
  return <Table label="我方主体"><thead><tr><th>Folio 资料编号</th><th>主体名称</th><th>简称</th><th>税号</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><FolioNumber table="own_entities" sourceId={row.id} onAssociate={onAssociate ? () => onAssociate('own_entities', row) : undefined} /></td><td><strong>{row.name}</strong></td><td>{row.shortName || "—"}</td><td>{row.taxId || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="own_entities" sourceId={row.id} onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}

function CustomerGroupsTable({ boot, rows, canManage, onEdit, onAssociate }: { boot: Bootstrap; rows: CustomerGroup[]; canManage: boolean; onEdit: (row: CustomerGroup) => void; onAssociate?: Associate }) {
  if (!rows.length) return <EmptyState title="暂无往来集团" message="请在 Folio 维护有效客户集团，应用同步后自动加入。" />;
  return <Table label="往来集团"><thead><tr><th>Folio 资料编号</th><th>集团名称</th><th>往来主体</th><th>进行中业务</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><FolioNumber table="customer_groups" sourceId={row.id} onAssociate={onAssociate ? () => onAssociate('customer_groups', row) : undefined} /></td><td><strong>{row.name}</strong></td><td>{boot.parties.filter((party) => party.customerGroupId === row.id).length} 个</td><td>{boot.deals.filter((deal) => deal.customerGroupId === row.id && deal.status === "active").length} 笔</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="customer_groups" sourceId={row.id} onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}

function PartiesTable({ rows, canManage, onEdit, onAssociate }: { rows: Party[]; canManage: boolean; onEdit: (row: Party) => void; onAssociate?: Associate }) {
  if (!rows.length) return <EmptyState title="暂无往来主体" message="请在 Folio 维护有效往来主体，应用同步后自动加入或显示待配置。" />;
  return <Table label="往来主体"><thead><tr><th>Folio 资料编号</th><th>名称 / 税号</th><th>角色</th><th>往来集团</th><th>联系人</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><FolioNumber table="parties" sourceId={row.id} onAssociate={onAssociate ? () => onAssociate('parties', row) : undefined} /></td><td><strong>{row.name}</strong><br/><span className="richer-cell-muted">{row.taxId || "未填写税号"}</span></td><td>{row.roles.map((role) => PARTY_ROLE_LABELS[role]).join("、")}</td><td>{row.roles.includes("customer") ? row.customerGroupName || "未归组" : "—"}</td><td>{row.contactName || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="parties" sourceId={row.id} onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}

function CategoriesTable({ boot, rows, onOpen }: { boot: Bootstrap; rows: Category[]; onOpen: (selection: Selection) => void }) {
  if (!rows.length) return <EmptyState title="暂无品类" message="先新增品类，再新增产品。" />;
  return <Table label="品类"><thead><tr><th>品类名称</th><th>产品数量</th><th>业务数量</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{boot.products.filter((product) => product.categoryId === row.id).length}</td><td>{boot.deals.filter((deal) => deal.category === row.name).length}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <TextAction onClick={() => onOpen({ kind: "categoryEdit", category: row })}>编辑</TextAction> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}

function ProductsTable({ boot, rows, canManage, onEdit, onAssociate }: { boot: Bootstrap; rows: Product[]; canManage: boolean; onEdit: (row: Product) => void; onAssociate?: Associate }) {
  if (!rows.length) return <EmptyState title="暂无产品" message="请在 Folio 维护有效规格，应用同步后自动加入或显示待配置。" />;
  return <Table label="产品"><thead><tr><th>Folio 资料编号</th><th>业务产品编号</th><th>品名</th><th>品类</th><th>规格</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><span>产品：<FolioNumber table="products" sourceId={row.id} kind="products" onAssociate={onAssociate ? () => onAssociate('products', row) : undefined} /></span><br/><span>规格：<FolioNumber table="products" sourceId={row.id} kind="skus" onAssociate={onAssociate ? () => onAssociate('products', row) : undefined} /></span></td><td><strong>{row.code}</strong></td><td>{row.name}</td><td>{boot.categories.find((category) => category.id === row.categoryId)?.name ?? "—"}</td><td>{row.specification || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td><FolioRowAction table="products" sourceId={row.id} kind="products" onEdit={canManage ? () => onEdit(row) : undefined} /></td></tr>)}</tbody></Table>;
}
