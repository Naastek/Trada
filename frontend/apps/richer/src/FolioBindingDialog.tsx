import { useEffect, useMemo, useState } from "react";
import { Button } from "@trada/ui/controls";
import { Field, SelectField } from "@trada/ui/form";
import { ChoiceSelectControl } from "@trada/ui/choiceSelect";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import { ErrorState } from "@trada/ui/states";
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
} from "./api";
import { openFolioCreate, type RicherBindingTable } from "./folioNavigation";

const labels: Record<RicherBindingTable, string> = {
  customer_groups: "客户集团",
  own_entities: "自有主体",
  parties: "往来单位",
  products: "产品",
};
const folioKinds: Record<RicherBindingTable, string> = {
  customer_groups: "groups",
  own_entities: "entities",
  parties: "entities",
  products: "products",
};
function recordLabel(row: FolioCatalogRecord) {
  return String(
    row.fields[
      row.kind === "groups"
        ? "集团名称"
        : row.kind === "products"
        ? "产品名称"
        : row.kind === "skus"
        ? "规格名称"
        : "全名"
    ] ?? row.id,
  );
}
function folioError(reason: unknown, fallback: string) {
  return reason instanceof ApiError && reason.status === 403
    ? "无权使用 Folio 资料。请确认已开通 Folio 和 Richer 资料维护权限。"
    : reason instanceof Error
    ? reason.message
    : fallback;
}

export function FolioBindingDialog({
  boot,
  table,
  onClose,
  onSaved,
  onBound,
  fixedConfiguration,
  initialSelection,
}: {
  boot: Bootstrap;
  table: RicherBindingTable | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onBound?: (sourceId: string) => Promise<void> | void;
  fixedConfiguration?: { roles?: PartyRole[]; customerGroupId?: string };
  initialSelection?: { folioRecordId: string; folioSkuRecordId?: string };
}) {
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
    if (!table) return;
    setError("");
    setFolioRecordId(initialSelection?.folioRecordId ?? "");
    setFolioSkuRecordId(initialSelection?.folioSkuRecordId ?? "");
    setCategoryId("");
    setCustomerGroupId(fixedConfiguration?.customerGroupId ?? "");
    setRoles(fixedConfiguration?.roles ?? []);
    setContactName("");
    setContactPhone("");
    void richerApi
      .folioCatalog(table)
      .then(setCatalog)
      .catch((reason: unknown) =>
        setError(folioError(reason, "Folio 资料目录加载失败")),
      );
  }, [table, fixedConfiguration?.customerGroupId, fixedConfiguration?.roles, initialSelection?.folioRecordId, initialSelection?.folioSkuRecordId]);
  const records = useMemo(
    () =>
      (catalog?.records ?? []).filter(
        (row) =>
          row.availability === "available" && row.fields["资料状态"] !== "停用",
      ),
    [catalog],
  );
  const primary = records.filter(
    (row) => row.kind === (table ? folioKinds[table] : ""),
  );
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
      const binding = await richerApi.createFolioBinding({
        sourceTable: table,
        folioRecordId,
        ...(table === "products" ? { folioSkuRecordId } : {}),
        configuration,
      });
      await onBound?.(binding.sourceId);
      await onSaved();
      onClose();
    } catch (reason) {
      setError(folioError(reason, "业务资料配置失败"));
    } finally {
      setSaving(false);
    }
  };
  if (!table) return null;
  return (
    <Modal
      open
      title={`从 Folio 选用${labels[table]}`}
      closeOnEscape={!saving}
      hideCloseButton={saving}
      onClose={() => { if (!saving) onClose(); }}
    >
      <p>
        请选择可用资料。首次选用会自动接入 Richer；共同字段仍由 Folio 管理。
      </p>
      {error ? <ErrorState message={error} /> : null}
      <div className="richer-form-grid">
        {initialSelection ? <p>已从当前业务选择 Folio 资料。</p> : <SelectField
          label="Folio 资料"
          required
          value={folioRecordId}
          onChange={setFolioRecordId}
          options={primary.map((row) => ({
            value: row.id,
            label: recordLabel(row),
          }))}
        />}
        {table === "products" ? (
          <>
            {!initialSelection ? <SelectField
              label="Folio 产品规格"
              required
              value={folioSkuRecordId}
              onChange={setFolioSkuRecordId}
              options={skus.map((row) => ({
                value: row.id,
                label: recordLabel(row),
              }))}
            /> : null}
            <SelectField
              label="Richer 品类"
              required
              value={categoryId}
              onChange={setCategoryId}
              options={boot.categories
                .filter((row) => row.status === "active")
                .map((row) => ({ value: row.id, label: row.name }))}
            />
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
              label="归属客户集团"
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
        <Button
          disabled={
            saving ||
            !folioRecordId ||
            (table === "products" && (!folioSkuRecordId || !categoryId)) ||
            (table === "parties" && roles.length === 0)
          }
          variant="primary"
          onClick={() => void save()}
        >
          {saving ? "正在选用…" : "选用并继续"}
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
              label="归属客户集团"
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
        >
          {saving ? "正在保存…" : "保存业务资料"}
        </Button>
        <Button disabled={saving} onClick={onClose}>
          取消
        </Button>
      </ModalActions>
    </Modal>
  );
}
