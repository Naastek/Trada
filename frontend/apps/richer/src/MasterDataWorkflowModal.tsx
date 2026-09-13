import { useMemo, useState } from "react";
import { Button } from "@trada/ui/controls";
import { CheckboxField, DisplayField, Field, FormGrid, SelectField } from "@trada/ui/form";
import { Stack } from "@trada/ui/layout";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import { ErrorState } from "@trada/ui/states";
import { FolioSourceLink } from "./FolioSourceLink";
import { richerApi, type Bootstrap, type CustomerGroup, type OwnEntity, type PartyRole } from "./api";
import { useFolioSource } from "./useFolioSource";
import type { Selection } from "./workflowTypes";

type Props = {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onOwnEntityCreated: (ownEntity: OwnEntity) => void;
  onCustomerGroupCreated: (customerGroup: CustomerGroup) => void;
  onSaved: (message: string, tone?: "success" | "error") => void;
};

const titles = {
  party: "新增往来单位", partyEdit: "编辑往来单位",
  customerGroup: "新增客户集团", customerGroupEdit: "编辑客户集团",
  businessPortfolio: "新建业务组", businessPortfolioEdit: "编辑业务组",
  ownEntity: "新增主体", ownEntityEdit: "编辑主体",
  category: "新增品类", categoryEdit: "编辑品类",
  product: "新增产品", productEdit: "编辑产品",
} as const;
const partyRoles: Array<{ value: PartyRole; label: string }> = [
  { value: "customer", label: "客户" },
  { value: "supplier", label: "供应商" },
  { value: "carrier", label: "物流商" },
];

function messageFor(cause: unknown) {
  return cause instanceof Error ? cause.message : "请求失败，请稍后重试。";
}

export function MasterDataWorkflowModal({ boot, selection, onClose, onOwnEntityCreated, onCustomerGroupCreated, onSaved }: Props) {
  const folioTable = selection.kind === "ownEntityEdit" ? "own_entities" : selection.kind === "customerGroupEdit" ? "customer_groups" : selection.kind === "partyEdit" ? "parties" : selection.kind === "productEdit" ? "products" : "";
  const folioSourceId = selection.ownEntity?.id ?? selection.customerGroup?.id ?? selection.party?.id ?? selection.product?.id ?? "";
  const folioSource = useFolioSource(folioTable, folioTable ? folioSourceId : "", folioTable === "products" ? "products" : undefined);
  const folioReadOnly = (field: string) => Boolean(folioTable) && (folioSource.status === "mapped" ? folioSource.managedFields.includes(field) : folioSource.status !== "unknown");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [addingCustomerGroup, setAddingCustomerGroup] = useState(false);
  const [newCustomerGroupName, setNewCustomerGroupName] = useState("");
  const [roles, setRoles] = useState<PartyRole[]>(selection.party?.roles ?? ["customer"]);
  const [form, setForm] = useState<Record<string, string>>(() => ({
    name: selection.party?.name ?? selection.businessPortfolio?.name ?? selection.ownEntity?.name ?? ((selection.kind === "customerGroup" || selection.kind === "customerGroupEdit") ? selection.customerGroup?.name : "") ?? "",
    taxId: selection.party?.taxId ?? selection.ownEntity?.taxId ?? "",
    contactName: selection.party?.contactName ?? "",
    contactPhone: selection.party?.contactPhone ?? "",
    customerGroupId: selection.party?.customerGroupId ?? selection.customerGroup?.id ?? selection.businessPortfolio?.customerGroupId ?? "",
    shortName: selection.ownEntity?.shortName ?? "",
    category: selection.category?.name ?? "",
    productName: selection.product?.name ?? "",
    productCategoryId: selection.product?.categoryId ?? "",
    specification: selection.product?.specification ?? "",
    productCode: selection.product?.code ?? "",
    masterStatus: selection.customerGroup?.status ?? selection.businessPortfolio?.status ?? selection.ownEntity?.status ?? selection.category?.status ?? selection.product?.status ?? "active",
    partyStatus: selection.party?.status ?? "active",
  }));
  const set = (field: string) => (value: string) => setForm((current) => ({ ...current, [field]: value }));
  const customerGroups = useMemo(() => boot.customerGroups.filter((group) => group.status === "active" || group.id === selection.party?.customerGroupId), [boot.customerGroups, selection.party?.customerGroupId]);
  const [categories, setCategories] = useState(() => boot.categories.filter((category) => category.status === "active" || category.id === selection.product?.categoryId));
  const createCategory = async () => {
    if (!newCategory.trim()) return;
    setSaving(true); setError("");
    try {
      const category = await richerApi.createCategory(newCategory.trim());
      setCategories((current) => [...current, category]);
      setForm((current) => ({ ...current, productCategoryId: category.id }));
      setNewCategory(""); setAddingCategory(false);
    } catch (cause) { setError(messageFor(cause)); }
    finally { setSaving(false); }
  };
  const createCustomerGroup = async () => {
    if (!newCustomerGroupName.trim()) return;
    setSaving(true); setError("");
    try {
      const customerGroup = await richerApi.createCustomerGroup({ name: newCustomerGroupName.trim() });
      onCustomerGroupCreated(customerGroup);
      setForm((current) => ({ ...current, customerGroupId: customerGroup.id }));
      setNewCustomerGroupName(""); setAddingCustomerGroup(false);
    } catch (cause) { setError(messageFor(cause)); }
    finally { setSaving(false); }
  };
  const save = async () => {
    setSaving(true); setError("");
    try {
      if (selection.kind === "party" || selection.kind === "partyEdit") {
        if (!form.name.trim() || !roles.length) throw new Error("请填写往来单位名称并选择至少一个角色。");
        const payload = { name: form.name, taxId: form.taxId || undefined, customerGroupId: roles.includes("customer") ? form.customerGroupId || undefined : undefined, roles, contactName: form.contactName || undefined, contactPhone: form.contactPhone || undefined };
        if (selection.kind === "partyEdit" && selection.party) await richerApi.updateParty(selection.party.id, { ...payload, status: form.partyStatus as "active" | "inactive" });
        else await richerApi.createParty(payload);
      } else if (selection.kind === "customerGroup" || selection.kind === "customerGroupEdit") {
        if (!form.name.trim()) throw new Error("请填写客户集团名称。");
        if (selection.kind === "customerGroupEdit" && selection.customerGroup) await richerApi.updateCustomerGroup(selection.customerGroup.id, { name: form.name, status: form.masterStatus as "active" | "inactive" });
        else onCustomerGroupCreated(await richerApi.createCustomerGroup({ name: form.name }));
      } else if (selection.kind === "businessPortfolio" || selection.kind === "businessPortfolioEdit") {
        if (!form.name.trim() || !form.customerGroupId) throw new Error("请选择客户集团并填写业务组名称。");
        if (selection.kind === "businessPortfolioEdit" && selection.businessPortfolio) await richerApi.updateBusinessPortfolio(selection.businessPortfolio.id, { name: form.name, status: form.masterStatus as "active" | "archived" });
        else await richerApi.createBusinessPortfolio({ customerGroupId: form.customerGroupId, name: form.name });
      } else if (selection.kind === "ownEntity" || selection.kind === "ownEntityEdit") {
        if (!form.name.trim()) throw new Error("请填写主体名称。");
        const payload = { name: form.name, shortName: form.shortName || undefined, taxId: form.taxId || undefined };
        if (selection.kind === "ownEntityEdit" && selection.ownEntity) await richerApi.updateOwnEntity(selection.ownEntity.id, { ...payload, status: form.masterStatus as "active" | "inactive" });
        else onOwnEntityCreated(await richerApi.createOwnEntity(payload));
      } else if (selection.kind === "category" || selection.kind === "categoryEdit") {
        if (!form.category.trim()) throw new Error("请填写品类名称。");
        if (selection.kind === "categoryEdit" && selection.category) await richerApi.updateCategory(selection.category.id, { name: form.category, status: form.masterStatus as "active" | "inactive" });
        else await richerApi.createCategory(form.category);
      } else if (selection.kind === "product" || selection.kind === "productEdit") {
        if (!form.productName.trim() || !form.productCategoryId) throw new Error("请填写品名并选择所属品类。");
        const payload = { name: form.productName, categoryId: form.productCategoryId, specification: form.specification || undefined };
        if (selection.kind === "productEdit" && selection.product) await richerApi.updateProduct(selection.product.id, { ...payload, status: form.masterStatus as "active" | "inactive" });
        else await richerApi.createProduct(payload);
      } else return;
      onSaved("保存成功，已刷新服务端证据。");
    } catch (cause) { setError(messageFor(cause)); }
    finally { setSaving(false); }
  };
  const kind = selection.kind as keyof typeof titles;
  return <Modal open title={titles[kind]} closeOnEscape={!saving} hideCloseButton={saving} onClose={onClose}>
    <Stack compact>
      {folioTable ? <div className="richer-guidance"><FolioSourceLink table={folioTable} sourceId={folioSourceId} kind={folioTable === "products" ? "products" : undefined} label={folioTable === "products" ? "管理产品" : "共同资料"} status={folioSource.status} />{folioSource.status === "loading" ? <span role="status">正在核对共同资料…</span> : null}</div> : null}
      {(selection.kind === "party" || selection.kind === "partyEdit") ? <Stack compact><FormGrid>
        <Field label="单位名称" required readOnly={folioReadOnly("name")} value={form.name} onChange={set("name")} />
        <Field label="统一社会信用代码 / 税号" readOnly={folioReadOnly("taxId")} value={form.taxId} onChange={set("taxId")} />
        {roles.includes("customer") ? <SelectField label="归属客户集团" required options={customerGroups.map((group) => ({ value: group.id, label: group.name }))} value={form.customerGroupId} onChange={(value) => { set("customerGroupId")(value); setAddingCustomerGroup(false); }} createAction={boot.capabilities.createCustomers ? { label: "新增客户集团", onSelect: () => setAddingCustomerGroup(true) } : undefined} /> : null}
        <Field label="联系人" value={form.contactName} onChange={set("contactName")} />
        <Field label="联系电话" value={form.contactPhone} onChange={set("contactPhone")} />
        {selection.kind === "partyEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.partyStatus} onChange={set("partyStatus")} sortOptions={false} /> : null}
      </FormGrid><div className="richer-checkbox-grid" role="group" aria-label="单位角色">{partyRoles.map((role) => <CheckboxField key={role.value} label={role.label} checked={roles.includes(role.value)} onCheckedChange={(checked) => setRoles((current) => boot.capabilities.manageMasterData ? (checked ? [...new Set([...current, role.value])] : current.filter((item) => item !== role.value)) : (checked ? [role.value] : []))} />)}</div>{roles.includes("customer") && addingCustomerGroup ? <div className="richer-inline-create"><Field label="新客户集团名称" required value={newCustomerGroupName} onChange={setNewCustomerGroupName} /><Button disabled={saving} onClick={() => { setAddingCustomerGroup(false); setNewCustomerGroupName(""); }}>取消</Button><Button disabled={saving || !newCustomerGroupName.trim()} variant="primary" onClick={() => void createCustomerGroup()}>{saving ? "正在保存…" : "保存客户集团"}</Button></div> : null}</Stack> : null}
      {(selection.kind === "customerGroup" || selection.kind === "customerGroupEdit") ? <Stack compact><div className="richer-customer-title-note"><div><strong>客户集团仅用于归总</strong><span>签约、开票和收付款主体在往来单位维护。</span></div></div><FormGrid><Field label="客户集团名称" required readOnly={folioReadOnly("name")} value={form.name} onChange={set("name")} />{selection.kind === "customerGroupEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid></Stack> : null}
      {(selection.kind === "businessPortfolio" || selection.kind === "businessPortfolioEdit") ? <FormGrid>{selection.businessPortfolio || selection.customerGroup ? <DisplayField label="客户集团" value={selection.customerGroup?.name ?? customerGroups.find((group) => group.id === selection.businessPortfolio?.customerGroupId)?.name ?? "客户集团"} /> : <SelectField label="客户集团" required options={customerGroups.map((group) => ({ value: group.id, label: group.name }))} value={form.customerGroupId} onChange={set("customerGroupId")} />}<Field label="业务组名称" required value={form.name} onChange={set("name")} />{selection.kind === "businessPortfolioEdit" ? <SelectField label="状态" options={[{ value: "active", label: "进行中" }, { value: "archived", label: "已归档" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
      {(selection.kind === "ownEntity" || selection.kind === "ownEntityEdit") ? <FormGrid><Field label="主体名称" required readOnly={folioReadOnly("name")} value={form.name} onChange={set("name")} /><Field label="主体简称" readOnly={folioReadOnly("shortName")} value={form.shortName} onChange={set("shortName")} /><Field label="统一社会信用代码 / 税号" readOnly={folioReadOnly("taxId")} value={form.taxId} onChange={set("taxId")} />{selection.kind === "ownEntityEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
      {(selection.kind === "category" || selection.kind === "categoryEdit") ? <FormGrid><Field label="品类名称" required value={form.category} onChange={set("category")} />{selection.kind === "categoryEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
      {(selection.kind === "product" || selection.kind === "productEdit") ? <Stack compact>{selection.kind === "productEdit" ? <DisplayField label="产品编号" value={form.productCode} hint="自动生成，不可修改" /> : null}<FormGrid><Field label="品名" required readOnly={folioReadOnly("name")} value={form.productName} onChange={set("productName")} /><SelectField label="所属品类" required options={categories.map((category) => ({ value: category.id, label: category.name }))} value={form.productCategoryId} onChange={set("productCategoryId")} sortOptions={false} createAction={boot.capabilities.manageMasterData ? { label: "新增品类", onSelect: () => setAddingCategory(true) } : undefined} /><Field label="规格型号" readOnly={folioReadOnly("specification")} value={form.specification} onChange={set("specification")} />{selection.kind === "productEdit" ? <FolioSourceLink table="products" sourceId={folioSourceId} kind="skus" label="管理规格" /> : null}{selection.kind === "productEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid>{addingCategory ? <div className="richer-inline-create"><Field label="新品类名称" required value={newCategory} onChange={setNewCategory} /><Button disabled={!newCategory.trim() || saving} onClick={() => void createCategory()}>{saving ? "正在保存…" : "保存品类"}</Button></div> : null}</Stack> : null}
      {error ? <ErrorState message={error} /> : null}
      <ModalActions align="end"><Button disabled={saving} variant="primary" onClick={() => void save()}>{saving ? "正在保存…" : "保存"}</Button><Button disabled={saving} onClick={onClose}>取消</Button></ModalActions>
    </Stack>
  </Modal>;
}
