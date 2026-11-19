import { useEffect, useMemo, useState } from "react";

import { goToFolioCreate, type StokaFolioBindingTable as SourceTable } from "./folioNavigation";

import { postJson, requestErrorStatus, requestJson } from "../api/client";
import {
  Button,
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
  code?: string | null;
  version: number;
  fields: Record<string, unknown>;
};
type Catalog = { records: FolioRecord[] };
type BindingResponse = { sourceId: string };

const kindLabel: Record<SourceTable, string> = {
  products: "产品",
  customers: "往来集团",
  warehouses: "仓库",
};
const label = (record: FolioRecord) =>
  `${record.code?.trim() || '待补号'}，` + String(
    record.fields["产品全名"] ?? record.fields[
      record.kind === "groups"
        ? "集团名称"
        : record.kind === "locations"
        ? "仓库名称"
        : record.kind === "skus"
        ? "规格名称"
        : "产品名称"
    ] ?? '未命名资料',
  );

export function FolioBindingDialog({
  sourceTable,
  open,
  onClose,
  onSaved,
  onBound,
  existing,
}: {
  sourceTable: SourceTable | null;
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onBound?: (sourceId: string) => void;
  existing?: { sourceId: string; name: string; fields: Record<string, string | null> };
}) {
  const [completedId, setCompletedId] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [folioRecordId, setFolioRecordId] = useState("");
  const [folioSkuRecordId, setFolioSkuRecordId] = useState("");

  useEffect(() => {
    setCompletedId('');
    setFolioRecordId("");
    setFolioSkuRecordId("");
  }, [open, sourceTable, existing?.sourceId]);
  useEffect(() => {
    if (!open || !sourceTable) return;
    let active = true;
    setCatalog(null);
    setError("");
    void requestJson<Catalog>(
      `/api/folio-catalog?${new URLSearchParams({ sourceTable })}`,
    )
      .then(value => { if (active) setCatalog(value); })
      .catch((reason: unknown) => { if (active)
        setError(
          requestErrorStatus(reason) === 403
            ? "无权使用 Folio 资料。请确认已开通 Folio 和 Stoka 资料维护权限。"
            : reason instanceof Error
            ? reason.message
            : "Folio 资料目录加载失败",
        ); });
    return () => { active = false; };
  }, [open, sourceTable, refresh]);
  const records = useMemo(
    () =>
      (catalog?.records ?? []).filter(
        (record) =>
          record.availability === "available" &&
          !["停用", "归档"].includes(String(record.fields["资料状态"])),
      ),
    [catalog],
  );
  const primaryKind =
    sourceTable === "customers"
      ? "groups"
      : sourceTable === "warehouses"
      ? "locations"
      : "products";
  const primary = records.filter((record) => record.kind === primaryKind && (sourceTable !== "customers" || Array.isArray(record.fields["往来角色"]) && record.fields["往来角色"].includes("客户")));
  const selected = primary.find(record => record.id === folioRecordId);
  const needsLegacySku = sourceTable === "products" && selected !== undefined &&
    !(typeof selected.fields["产品全名"] === "string" && selected.fields["产品全名"].trim());
  const skus = needsLegacySku ? records.filter(
    (record) =>
      record.kind === "skus" &&
      Array.isArray(record.fields["所属产品"]) &&
      record.fields["所属产品"].length === 1 &&
      record.fields["所属产品"][0] === folioRecordId,
  ) : [];
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!sourceTable || saving) return;
    setSaving(true);
    setError("");
    try {
      const versions = Object.fromEntries(records.filter(row => row.id === folioRecordId || needsLegacySku && row.id === folioSkuRecordId).map(row => [row.id, row.version]));
      const result = completedId ? { sourceId: completedId } : await postJson<BindingResponse>(existing ? '/api/folio-existing-bindings' : '/api/folio-bindings', {
        sourceTable, folioRecordId,
        ...(needsLegacySku ? { folioSkuRecordId } : {}),
        ...(existing ? { sourceRecordId: existing.sourceId, expectedSource: existing.fields, recordVersions: versions } : {}),
      });
      setCompletedId(result.sourceId);
      window.dispatchEvent(new Event('folio-source-binding-changed'));
      await onSaved();
      onBound?.(result.sourceId);
      onClose();
    } catch (reason) {
      setError(
        completedId ? "已关联，列表刷新失败，请重试刷新。" : requestErrorStatus(reason) === 403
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
      title={`${existing ? '关联已有资料，' : '选用 '}Folio ${kindLabel[sourceTable]}`}
      open={open}
      closeOnEscape={!saving}
      hideCloseButton={saving}
      onClose={() => { if (!saving) onClose(); }}
    >
      <FormGrid onSubmit={(event) => void submit(event)}>
        <p>
          {existing ? `当前资料：${existing.name}。确认后名称采用所选 Folio 档案，业务编号和业务配置保留。产品包装不一致时不能关联。` : '选择后立即建立 Stoka 稳定资料关联。共同字段仍由 Folio 管理。'}
        </p>
        {error ? <ErrorState message={error} /> : null}
        <SelectField
          label="Folio 资料"
          disabled={saving || Boolean(completedId)}
          required
          value={folioRecordId}
          onChange={value => { setFolioRecordId(value); setFolioSkuRecordId(""); }}
          options={primary.map((record) => ({
            value: record.id,
            label: label(record),
          }))}
        />
        {needsLegacySku ? (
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
        ) : null}
        <FormActions>
          <Button disabled={saving} onClick={() => setRefresh(value => value + 1)}>刷新资料</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={
              saving ||
              !selected ||
              (needsLegacySku && !skus.some(record => record.id === folioSkuRecordId))
            }
           loading={saving}>
            {completedId ? '重试刷新' : existing ? '确认关联' : '选用共同资料'}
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
