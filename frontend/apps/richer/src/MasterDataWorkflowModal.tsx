import { errorMessage } from './errorMessage'
import { useId, useState } from "react";
import { Button } from "@trada/ui/controls";
import { DisplayField, Field, FormGrid, SelectField } from "@trada/ui/form";
import { Stack } from "@trada/ui/layout";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import { ErrorState } from "@trada/ui/states";
import { richerApi, type Bootstrap, type CustomerGroup, type OwnEntity } from "./api";
import { FolioCreateModal } from "./FolioCreateModal";
import { notify } from "./toast";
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
  const formId = useId();
  const category = selection.category;
  const portfolio = selection.businessPortfolio;
  const isCategory = selection.kind === "category" || selection.kind === "categoryEdit";
  const isPortfolio = selection.kind === "businessPortfolio" || selection.kind === "businessPortfolioEdit";
  const [name, setName] = useState(category?.name ?? portfolio?.name ?? "");
  const [status, setStatus] = useState<"active" | "inactive" | "archived">(category?.status ?? portfolio?.status ?? "active");
  const [customerGroupId, setCustomerGroupId] = useState(portfolio?.customerGroupId ?? selection.customerGroup?.id ?? "");
  const [customerGroups, setCustomerGroups] = useState<CustomerGroup[]>(boot.customerGroups);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [groupTouched, setGroupTouched] = useState(false);
  const customerGroupMissing = isPortfolio && !portfolio && !selection.customerGroup && !customerGroupId;
  const [error, setError] = useState("");

  const save = async () => {
    if (saving) return;
    setNameTouched(true);
    setGroupTouched(true);
    if (customerGroupMissing) { document.getElementById(formId)?.querySelector<HTMLElement>('[aria-label="选择往来集团"]')?.focus(); return; }
    if (!name.trim()) { document.getElementById(`${formId}-name`)?.focus(); return; }
    setSaving(true); setError("");
    try {
      if (isCategory) {
        if (selection.kind === "categoryEdit" && category) await richerApi.updateCategory(category.id, { name: name.trim(), status: status as "active" | "inactive" });
        else await richerApi.createCategory(name.trim());
      } else if (isPortfolio) {
        if (selection.kind === "businessPortfolioEdit" && portfolio) await richerApi.updateBusinessPortfolio(portfolio.id, { name: name.trim(), status: status as "active" | "archived" });
        else {
          if (!customerGroupId) throw new Error("请选择往来集团。");
          await richerApi.createBusinessPortfolio({ customerGroupId, name: name.trim() });
        }
      } else throw new Error("共同资料请前往 Folio 管理。");
      onSaved(isCategory ? "品类已保存。" : "业务组已保存。");
    } catch (cause) { setError(errorMessage(cause, "请求失败，请稍后重试。")); }
    finally { setSaving(false); }
  };

  const title = isCategory ? selection.kind === "categoryEdit" ? "编辑品类" : "新增品类" : selection.kind === "businessPortfolioEdit" ? "编辑业务组" : "新建业务组";
  return <>
    <Modal mobilePresentation="sheet" open title={title} closeOnEscape={!saving} hideCloseButton={saving} onClose={onClose}>
      <Stack compact>
        <FormGrid id={formId} noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
          {isPortfolio && selection.customerGroup ? <DisplayField label="往来集团" value={selection.customerGroup.name} /> : null}
          {isPortfolio && !portfolio && !selection.customerGroup ? <SelectField disabled={saving} ariaLabel="选择往来集团" error={groupTouched && customerGroupMissing ? "请选择往来集团。" : undefined} label="往来集团" required value={customerGroupId} onChange={setCustomerGroupId} options={customerGroups.filter((row) => row.status === "active").map((row) => ({ value: row.id, label: row.name }))} createAction={boot.capabilities.createCustomers ? { label: "新增往来集团", onSelect: () => setCreatingGroup(true) } : undefined} /> : null}
          <Field id={`${formId}-name`} disabled={saving} label={isCategory ? "品类名称" : "业务组名称"} required error={nameTouched && !name.trim() ? "请填写名称。" : undefined} onBlur={() => setNameTouched(true)} value={name} onChange={setName} />
          {selection.kind === "categoryEdit" ? <SelectField disabled={saving} label="状态" value={status} onChange={(value) => setStatus(value as "active" | "inactive")} options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} sortOptions={false} /> : null}
          {selection.kind === "businessPortfolioEdit" ? <SelectField disabled={saving} label="状态" value={status} onChange={(value) => setStatus(value as "active" | "archived")} options={[{ value: "active", label: "进行中" }, { value: "archived", label: "已归档" }]} sortOptions={false} /> : null}
        </FormGrid>
        {error ? <ErrorState message={error} /> : null}
        <ModalActions align="end"><Button type="submit" form={formId} loading={saving} loadingLabel="正在保存…" variant="primary">保存</Button><Button disabled={saving} onClick={onClose}>取消</Button></ModalActions>
      </Stack>
    </Modal>
    <FolioCreateModal
      table={creatingGroup ? "customer_groups" : null}
      onClose={() => setCreatingGroup(false)}
      onCreated={async (sourceId) => {
        const refreshed = await richerApi.customerGroups();
        setCustomerGroups(refreshed);
        setCustomerGroupId(sourceId);
        notify("往来集团已写入 Folio 并自动选中", "success");
      }}
    />
  </>;
}
