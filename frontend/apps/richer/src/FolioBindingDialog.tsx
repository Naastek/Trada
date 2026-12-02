import { useEffect, useMemo, useState } from "react";
import { Button } from "@trada/ui/controls";
import { Field, SelectField } from "@trada/ui/form";
import { ChoiceSelectControl } from "@trada/ui/choiceSelect";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import { ErrorState } from "@trada/ui/states";
import { errorMessage } from "./errorMessage";
import { readEntityRoles, readGroupRoles } from "../../../integrations/folioCatalog/entityRoleRules";
import {
  ApiError,
  type Bootstrap,
  type CustomerGroup,
  type FolioCatalog,
  type FolioCatalogRecord,
  type OwnEntity,
  type Party,
  type PartyRole,
  type Product,
  richerApi,
  request,
} from "./api";
import { openFolioCreate, type RicherBindingTable } from "./folioNavigation";

const labels: Record<RicherBindingTable, string> = {
  customer_groups: "往来集团",
  own_entities: "我方主体",
  parties: "往来主体",
  products: "产品",
};
const folioKinds: Record<RicherBindingTable, string> = {
  customer_groups: "groups",
  own_entities: "entities",
  parties: "entities",
  products: "products",
};
function recordLabel(row: FolioCatalogRecord) {
  return `${row.code?.trim() || '待补号'}，` + String(
    row.fields[
      row.kind === "groups"
        ? "集团名称"
        : row.kind === "products"
        ? (row.fields["产品全名"] ? "产品全名" : "产品名称")
        : row.kind === "skus"
        ? "规格名称"
        : "全名"
    ] ?? '未命名资料',
  );
}
function folioError(reason: unknown, fallback: string) {
  return reason instanceof ApiError && reason.status === 403
    ? "无权使用 Folio 资料。请确认已开通 Folio 和 Richer 资料维护权限。"
    : errorMessage(reason, fallback);
}

export function FolioBindingDialog({
  boot,
  table,
  onClose,
  onSaved,
  onBound,
  fixedConfiguration,
  initialSelection,
  existing,
}: {
  boot: Bootstrap;
  table: RicherBindingTable | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onBound?: (sourceId: string) => Promise<void> | void;
  fixedConfiguration?: { roles?: PartyRole[]; customerGroupId?: string };
  initialSelection?: { folioRecordId: string; folioSkuRecordId?: string };
  existing?: { sourceId: string; name: string; fields: Record<string, string | null> };
}) {
  const [completedId, setCompletedId] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [catalog, setCatalog] = useState<FolioCatalog | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [folioRecordId, setFolioRecordId] = useState("");
  const [folioSkuRecordId, setFolioSkuRecordId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [customerGroupId, setCustomerGroupId] = useState("");
  const [roles, setRoles] = useState<string[]>([]);
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  useEffect(() => {
    setFolioRecordId(initialSelection?.folioRecordId ?? "");
    setFolioSkuRecordId(initialSelection?.folioSkuRecordId ?? "");
    setCategoryId("");
    setCustomerGroupId(fixedConfiguration?.customerGroupId ?? "");
    setRoles(fixedConfiguration?.roles ?? []);
    setContactName("");
    setContactPhone("");
  }, [table, fixedConfiguration?.customerGroupId, fixedConfiguration?.roles, initialSelection?.folioRecordId, initialSelection?.folioSkuRecordId]);
  useEffect(() => {
    if (!table) return;
    let active = true;
    setCatalog(null);
    setError("");
    void richerApi
      .folioCatalog(table)
      .then(value => { if (active) setCatalog(value); })
      .catch((reason: unknown) => { if (active) setError(folioError(reason, "Folio 资料目录加载失败")); });
    return () => { active = false; };
  }, [refresh, table, fixedConfiguration?.customerGroupId, fixedConfiguration?.roles, initialSelection?.folioRecordId, initialSelection?.folioSkuRecordId]);
  useEffect(() => { setCompletedId('') }, [table, existing?.sourceId]);
  const records = useMemo(
    () =>
      (catalog?.records ?? []).filter(
        (row) =>
          row.availability === "available" && !["停用", "归档"].includes(String(row.fields["资料状态"])),
      ),
    [catalog],
  );
  const primary = records.filter((row) => {
    if (row.kind !== (table ? folioKinds[table] : "")) return false;
    if (table === "customer_groups") {
      return readGroupRoles(row.fields).includes("客户");
    }
    if (table === "own_entities") {
      return readEntityRoles(row.fields).includes("我方");
    }
    if (table === "parties") {
      const roles = readEntityRoles(row.fields);
      const legacyUsages = Array.isArray(row.fields["主体用途"]) ? row.fields["主体用途"].map(String) : [];
      return roles.includes("客户") || roles.includes("供应商") || (!Array.isArray(row.fields["角色"]) && legacyUsages.includes("往来主体"));
    }
    return true;
  });
  const selected = primary.find(row => row.id === folioRecordId);
  const usesLegacySku = table === "products" && selected !== undefined && !Object.hasOwn(selected.fields, "产品全名");
  const skus = records.filter(
    (row) =>
      row.kind === "skus" &&
      (Array.isArray(row.fields["所属产品"])
        ? row.fields["所属产品"].includes(folioRecordId)
        : row.fields["所属产品"] === folioRecordId),
  );
  const save = async () => {
    if (!table || saving) return;
    setSaving(true);
    setError("");
    try {
      const configuration =
        table === "products"
          ? { categoryId }
          : table === "parties"
          ? {
              customerGroupId: customerGroupId || undefined,
              roles,
              contactName: contactName || undefined,
              contactPhone: contactPhone || undefined,
            }
          : {};
      const versions = Object.fromEntries(records.filter(row => row.id === folioRecordId || usesLegacySku && row.id === folioSkuRecordId).map(row => [row.id, row.version]));
      const binding = completedId ? { sourceId: completedId } : existing
        ? await request<{ sourceId: string }>('/folio-existing-bindings', { method: 'POST', body: JSON.stringify({ sourceTable: table, sourceRecordId: existing.sourceId, expectedSource: existing.fields, recordVersions: versions, folioRecordId, ...(usesLegacySku ? { folioSkuRecordId } : {}) }) })
        : await richerApi.createFolioBinding({ sourceTable: table, folioRecordId, ...(usesLegacySku ? { folioSkuRecordId } : {}), configuration });
      setCompletedId(binding.sourceId);
      window.dispatchEvent(new Event('folio-source-binding-changed'));
      await onBound?.(binding.sourceId);
      await onSaved();
      onClose();
    } catch (reason) {
      setError(completedId ? "已关联，列表刷新失败，请重试刷新。" : folioError(reason, "业务资料配置失败"));
    } finally {
      setSaving(false);
    }
  };
  if (!table) return null;
  return (
    <Modal
      mobilePresentation="sheet"
      open
      title={`${existing ? '关联已有资料，' : '从 Folio 选用'}${labels[table]}`}
      closeOnEscape={!saving}
      hideCloseButton={saving}
      onClose={() => { if (!saving) onClose(); }}
    >
      <p>
        有效共同资料会自动加入 Richer；缺少本地配置时请在 Folio 资料补齐。历史身份关联仍须明确核对。
      </p>
      {existing ? <p>当前资料：{existing.name}。确认后公共字段采用所选 Folio 档案，业务编号、业务配置及历史记录保留。</p> : null}
      {error ? <ErrorState message={error} /> : null}
      <div className="richer-form-grid">
        {initialSelection ? <p>已从当前业务选择 Folio 资料。</p> : <SelectField
          label="Folio 资料"
          required
          value={folioRecordId}
          onChange={value => { setFolioRecordId(value); setFolioSkuRecordId(""); }}
          options={primary.map((row) => ({
            value: row.id,
            label: recordLabel(row),
          }))}
        />}
        {table === "products" ? (
          <>
            {usesLegacySku && !initialSelection ? <SelectField
              label="Folio 产品规格"
              required
              value={folioSkuRecordId}
              onChange={setFolioSkuRecordId}
              options={skus.map((row) => ({
                value: row.id,
                label: recordLabel(row),
              }))}
            /> : null}
            {!existing ? <SelectField
              label="Richer 品类"
              required
              value={categoryId}
              onChange={setCategoryId}
              options={boot.categories
                .filter((row) => row.status === "active")
                .map((row) => ({ value: row.id, label: row.name }))}
            /> : null}
          </>
        ) : null}
        {table === "parties" && !fixedConfiguration?.roles ? (
          <>
            <ChoiceSelectControl
              label="往来角色"
              selectedValues={roles}
              onSelectedValuesChange={setRoles}
              options={[
                { value: "customer", label: "客户" },
                { value: "supplier", label: "供应商" },
                { value: "carrier", label: "物流商" },
              ]}
            />
            <SelectField
              label="归属往来集团"
              value={customerGroupId}
              onChange={setCustomerGroupId}
              options={[
                { value: "", label: "不归组" },
                ...boot.customerGroups
                  .filter((row) => row.status === "active")
                  .map((row) => ({ value: row.id, label: row.name })),
              ]}
            />
            <Field
              label="联系人"
              value={contactName}
              onChange={setContactName}
            />
            <Field
              label="联系电话"
              value={contactPhone}
              onChange={setContactPhone}
            />
          </>
        ) : null}
      </div>
      <ModalActions align="end">
        <Button disabled={saving} onClick={() => setRefresh(value => value + 1)}>刷新资料</Button>
        <Button
          disabled={
            saving ||
            !selected ||
            (usesLegacySku && !skus.some(row => row.id === folioSkuRecordId)) ||
            (table === "products" && !existing && !categoryId) ||
            (table === "parties" && !existing && roles.length === 0)
          }
          variant="primary"
          onClick={() => void save()}
        >
          {saving ? existing ? "正在关联…" : "正在选用…" : completedId ? "重试刷新" : existing ? "确认关联" : "选用并继续"}
        </Button>
        <Button disabled={saving} onClick={() => openFolioCreate(table)}>
          去 Folio 新增
        </Button>
        <Button disabled={saving} onClick={onClose}>
          取消
        </Button>
      </ModalActions>
    </Modal>
  );
}

export type RicherBusinessSettingsTarget =
  | { table: "customer_groups"; row: CustomerGroup }
  | { table: "own_entities"; row: OwnEntity }
  | { table: "parties"; row: Party }
  | { table: "products"; row: Product };

export function RicherBusinessSettingsDialog({
  boot,
  target,
  onClose,
  onSaved,
}: {
  boot: Bootstrap;
  target: RicherBusinessSettingsTarget | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<"active" | "inactive">("active");
  const [categoryId, setCategoryId] = useState("");
  const [customerGroupId, setCustomerGroupId] = useState("");
  const [roles, setRoles] = useState<PartyRole[]>([]);
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  useEffect(() => {
    if (!target) return;
    setError("");
    setStatus(target.row.status === "active" ? "active" : "inactive");
    if (target.table === "products") setCategoryId(target.row.categoryId);
    if (target.table === "parties") {
      setCustomerGroupId(target.row.customerGroupId ?? "");
      setRoles(target.row.roles);
      setContactName(target.row.contactName ?? "");
      setContactPhone(target.row.contactPhone ?? "");
    }
  }, [target]);
  if (!target) return null;
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      if (target.table === "customer_groups")
        await richerApi.updateCustomerGroupBusinessSettings(target.row.id, {
          status,
        });
      if (target.table === "own_entities")
        await richerApi.updateOwnEntityBusinessSettings(target.row.id, {
          status,
        });
      if (target.table === "products")
        await richerApi.updateProductBusinessSettings(target.row.id, {
          categoryId,
          status,
        });
      if (target.table === "parties")
        await richerApi.updatePartyBusinessSettings(target.row.id, {
          roles,
          customerGroupId: customerGroupId || null,
          contactName: contactName || null,
          contactPhone: contactPhone || null,
          status,
        });
      await onSaved();
      onClose();
    } catch (reason) {
      setError(folioError(reason, "业务资料保存失败"));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      mobilePresentation="sheet"
      open
      title={`编辑 Richer ${labels[target.table]}业务资料`}
      onClose={onClose}
    >
      <p>共同字段由 Folio 管理；这里仅维护 Richer 的业务配置。</p>
      {error ? <ErrorState message={error} /> : null}
      <div className="richer-form-grid">
        {target.table === "products" ? (
          <SelectField
            label="Richer 品类"
            required
            value={categoryId}
            onChange={setCategoryId}
            options={boot.categories
              .filter((row) => row.status === "active" || row.id === categoryId)
              .map((row) => ({ value: row.id, label: row.name }))}
          />
        ) : null}
        {target.table === "parties" ? (
          <>
            <ChoiceSelectControl
              label="往来角色"
              selectedValues={roles}
              onSelectedValuesChange={(values) =>
                setRoles(values as PartyRole[])
              }
              options={[
                { value: "customer", label: "客户" },
                { value: "supplier", label: "供应商" },
                { value: "carrier", label: "物流商" },
              ]}
            />
            <SelectField
              label="归属往来集团"
              value={customerGroupId}
              onChange={setCustomerGroupId}
              options={[
                { value: "", label: "不归组" },
                ...boot.customerGroups
                  .filter(
                    (row) =>
                      row.status === "active" || row.id === customerGroupId,
                  )
                  .map((row) => ({ value: row.id, label: row.name })),
              ]}
            />
            <Field
              label="联系人"
              value={contactName}
              onChange={setContactName}
            />
            <Field
              label="联系电话"
              value={contactPhone}
              onChange={setContactPhone}
            />
          </>
        ) : null}
        <SelectField
          label="状态"
          value={status}
          onChange={(value) => setStatus(value as "active" | "inactive")}
          options={[
            { value: "active", label: "启用" },
            { value: "inactive", label: "停用" },
          ]}
          sortOptions={false}
        />
      </div>
      <ModalActions align="end">
        <Button
          disabled={
            saving ||
            (target.table === "products" && !categoryId) ||
            (target.table === "parties" && !roles.length)
          }
          variant="primary"
          onClick={() => void save()}
         loading={saving}>
          {"保存业务资料"}
        </Button>
        <Button disabled={saving} onClick={onClose}>
          取消
        </Button>
      </ModalActions>
    </Modal>
  );
}
