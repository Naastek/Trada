import { useState } from "react";
import { Button } from "@trada/ui/controls";
import { DisplayField, Field, FormGrid, SelectField } from "@trada/ui/form";
import { Stack } from "@trada/ui/layout";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import { ErrorState } from "@trada/ui/states";
import { richerApi, type Bootstrap, type CustomerGroup, type OwnEntity } from "./api";
import type { Selection } from "./workflowTypes";

type Props = {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onOwnEntityCreated: (ownEntity: OwnEntity) => void;
  onCustomerGroupCreated: (customerGroup: CustomerGroup) => void;
  onSaved: (message: string, tone?: "success" | "error") => void;
};

/** WorkflowModal only routes Richer-local business portfolios and categories here. */
export function MasterDataWorkflowModal({ boot, selection, onClose, onSaved }: Props) {
  const category = selection.category;
  const portfolio = selection.businessPortfolio;
  const isCategory = selection.kind === "category" || selection.kind === "categoryEdit";
  const isPortfolio = selection.kind === "businessPortfolio" || selection.kind === "businessPortfolioEdit";
  const [name, setName] = useState(category?.name ?? portfolio?.name ?? "");
  const [status, setStatus] = useState<"active" | "inactive" | "archived">(category?.status ?? portfolio?.status ?? "active");
  const [customerGroupId, setCustomerGroupId] = useState(portfolio?.customerGroupId ?? selection.customerGroup?.id ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async () => {
    if (!name.trim() || saving) return;
    setSaving(true); setError("");
    try {
      if (isCategory) {
        if (selection.kind === "categoryEdit" && category) await richerApi.updateCategory(category.id, { name: name.trim(), status: status as "active" | "inactive" });
        else await richerApi.createCategory(name.trim());
      } else if (isPortfolio) {
        if (selection.kind === "businessPortfolioEdit" && portfolio) await richerApi.updateBusinessPortfolio(portfolio.id, { name: name.trim(), status: status as "active" | "archived" });
        else {
          if (!customerGroupId) throw new Error("请选择客户集团。");
          await richerApi.createBusinessPortfolio({ customerGroupId, name: name.trim() });
        }
      } else throw new Error("共同资料请前往 Folio 管理。");
      onSaved("保存成功，已刷新服务端证据。");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "请求失败，请稍后重试。"); }
    finally { setSaving(false); }
  };

  const title = isCategory ? selection.kind === "categoryEdit" ? "编辑品类" : "新增品类" : selection.kind === "businessPortfolioEdit" ? "编辑业务组" : "新建业务组";
  return <Modal open title={title} closeOnEscape={!saving} hideCloseButton={saving} onClose={onClose}>
    <Stack compact>
      <FormGrid>
        {isPortfolio && selection.customerGroup ? <DisplayField label="客户集团" value={selection.customerGroup.name} /> : null}
        {isPortfolio && !portfolio && !selection.customerGroup ? <SelectField label="客户集团" required value={customerGroupId} onChange={setCustomerGroupId} options={boot.customerGroups.filter((row) => row.status === "active").map((row) => ({ value: row.id, label: row.name }))} /> : null}
        <Field label={isCategory ? "品类名称" : "业务组名称"} required value={name} onChange={setName} />
        {selection.kind === "categoryEdit" ? <SelectField label="状态" value={status} onChange={(value) => setStatus(value as "active" | "inactive")} options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} sortOptions={false} /> : null}
        {selection.kind === "businessPortfolioEdit" ? <SelectField label="状态" value={status} onChange={(value) => setStatus(value as "active" | "archived")} options={[{ value: "active", label: "进行中" }, { value: "archived", label: "已归档" }]} sortOptions={false} /> : null}
      </FormGrid>
      {error ? <ErrorState message={error} /> : null}
      <ModalActions align="end"><Button disabled={saving || !name.trim() || (isPortfolio && !portfolio && !selection.customerGroup && !customerGroupId)} variant="primary" onClick={() => void save()}>{saving ? "正在保存…" : "保存"}</Button><Button disabled={saving} onClick={onClose}>取消</Button></ModalActions>
    </Stack>
  </Modal>;
}
