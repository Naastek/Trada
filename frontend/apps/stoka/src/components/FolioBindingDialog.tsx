import { useEffect, useMemo, useState } from "react";

import { goToFolioCreate, type StokaFolioBindingTable as SourceTable } from "./folioNavigation";

import { postJson, requestErrorStatus, requestJson } from "../api/client";
import {
  Button,
  Field,
  FormActions,
  FormGrid,
  Modal,
  SelectField,
} from "./Primitives";
import { ErrorState } from "@trada/ui/states";

type FolioRecord = {
  id: string;
  kind: string;
  availability: string;
  fields: Record<string, unknown>;
};
type Catalog = { records: FolioRecord[] };

const kindLabel: Record<SourceTable, string> = {
  products: "产品规格",
  customers: "客户",
  warehouses: "仓库",
};
const label = (record: FolioRecord) =>
  String(
    record.fields[
      record.kind === "groups"
        ? "集团名称"
        : record.kind === "locations"
        ? "仓库名称"
        : record.kind === "skus"
        ? "规格名称"
        : "产品名称"
    ] ?? record.id,
  );

export function FolioBindingDialog({
  sourceTable,
  open,
  onClose,
  onSaved,
}: {
  sourceTable: SourceTable | null;
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [folioRecordId, setFolioRecordId] = useState("");
  const [folioSkuRecordId, setFolioSkuRecordId] = useState("");
  const [productFamily, setProductFamily] = useState("");
  const [portName, setPortName] = useState("");
  const [region, setRegion] = useState("");
  const [warehouseType, setWarehouseType] = useState("");

  useEffect(() => {
    if (!open || !sourceTable) return;
    setError("");
    setFolioRecordId("");
    setFolioSkuRecordId("");
    setProductFamily("");
    setPortName("");
    setRegion("");
    setWarehouseType("");
    void requestJson<Catalog>(
      `/api/folio-catalog?${new URLSearchParams({ sourceTable })}`,
    )
      .then(setCatalog)
      .catch((reason: unknown) =>
        setError(
          requestErrorStatus(reason) === 403
            ? "无权使用 Folio 资料。请确认已开通 Folio 和 Stoka 资料维护权限。"
            : reason instanceof Error
            ? reason.message
            : "Folio 资料目录加载失败",
        ),
      );
  }, [open, sourceTable]);
  const records = useMemo(
    () =>
      (catalog?.records ?? []).filter(
        (record) =>
          record.availability === "available" &&
          record.fields["资料状态"] !== "停用",
      ),
    [catalog],
  );
  const primaryKind =
    sourceTable === "customers"
      ? "groups"
      : sourceTable === "warehouses"
      ? "locations"
      : "products";
  const primary = records.filter((record) => record.kind === primaryKind);
  const skus = records.filter(
    (record) =>
      record.kind === "skus" &&
      (Array.isArray(record.fields["所属产品"])
        ? record.fields["所属产品"].includes(folioRecordId)
        : record.fields["所属产品"] === folioRecordId),
  );
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!sourceTable || saving) return;
    setSaving(true);
    setError("");
    try {
      const configuration =
        sourceTable === "products"
          ? { productFamily }
          : sourceTable === "warehouses"
          ? { portName, region, warehouseType }
          : {};
      await postJson("/api/folio-bindings", {
        sourceTable,
        folioRecordId,
        ...(sourceTable === "products" ? { folioSkuRecordId } : {}),
        configuration,
      });
      await onSaved();
      onClose();
    } catch (reason) {
      setError(
        requestErrorStatus(reason) === 403
          ? "无权配置业务资料。请确认已开通 Folio 和 Stoka 资料维护权限。"
          : reason instanceof Error
          ? reason.message
          : "业务资料配置失败",
      );
    } finally {
      setSaving(false);
    }
  };
  if (!sourceTable) return null;
  return (
    <Modal
      title={`配置 Stoka ${kindLabel[sourceTable]}`}
      open={open}
      onClose={onClose}
    >
      <FormGrid onSubmit={(event) => void submit(event)}>
        <p>
          共同资料由 Folio 管理。选择已有资料后，只填写 Stoka 必需的业务配置。
        </p>
        {error ? <ErrorState message={error} /> : null}
        <SelectField
          label="Folio 资料"
          required
          value={folioRecordId}
          onChange={setFolioRecordId}
          options={primary.map((record) => ({
            value: record.id,
            label: label(record),
          }))}
        />
        {sourceTable === "products" ? (
          <>
            <SelectField
              label="Folio 产品规格"
              required
              value={folioSkuRecordId}
              onChange={setFolioSkuRecordId}
              options={skus.map((record) => ({
                value: record.id,
                label: label(record),
              }))}
            />
            <Field
              label="产品系列"
              required
              value={productFamily}
              onChange={setProductFamily}
            />
          </>
        ) : null}
        {sourceTable === "warehouses" ? (
          <>
            <Field
              label="港口"
              required
              value={portName}
              onChange={setPortName}
            />
            <Field
              label="所在地区"
              required
              value={region}
              onChange={setRegion}
            />
            <Field
              label="仓库类型"
              required
              value={warehouseType}
              onChange={setWarehouseType}
            />
          </>
        ) : null}
        <FormActions>
          <Button
            type="submit"
            variant="primary"
            disabled={
              saving ||
              !folioRecordId ||
              (sourceTable === "products" &&
                (!folioSkuRecordId || !productFamily.trim())) ||
              (sourceTable === "warehouses" &&
                (!portName.trim() || !region.trim() || !warehouseType.trim()))
            }
          >
            {saving ? "正在配置…" : "配置业务资料"}
          </Button>
          <Button onClick={onClose}>取消</Button>
          <Button onClick={() => goToFolioCreate(sourceTable)}>
            去 Folio 新增
          </Button>
        </FormActions>
      </FormGrid>
    </Modal>
  );
}
