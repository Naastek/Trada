import { useId, useState } from "react";
import { Button } from "@trada/ui/controls";
import { DisplayField, Field, FormGrid, SelectField } from "@trada/ui/form";
import { Stack } from "@trada/ui/layout";
import { ErrorState } from "@trada/ui/states";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import {
  richerApi,
  type Bootstrap,
  type BusinessPortfolio,
  type CustomerGroup,
  type Product,
  type TradeDeal,
} from "../api";
import { errorMessage } from "../errorMessage";
import { FolioCreateModal } from "../FolioCreateModal";
import { notify } from "../toast";

export function InlinePortfolioCreateModal({
  open,
  boot,
  customerGroups,
  onCustomerGroupsChange,
  onClose,
  onCreated,
}: {
  open: boolean;
  boot: Bootstrap;
  customerGroups: CustomerGroup[];
  onCustomerGroupsChange: (groups: CustomerGroup[]) => void;
  onClose: () => void;
  onCreated: (portfolio: BusinessPortfolio) => void;
}) {
  const formId = useId();
  const [customerGroupId, setCustomerGroupId] = useState("");
  const [name, setName] = useState("");
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  const save = async () => {
    if (saving) return;
    setTouched(true);
    if (!customerGroupId || !name.trim()) return;
    setSaving(true);
    setError("");
    try {
      const portfolio = await richerApi.createBusinessPortfolio({
        customerGroupId,
        name: name.trim(),
      });
      onCreated(portfolio);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause, "新建业务组失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        mobilePresentation="sheet"
        open
        title="新建业务组"
        closeOnEscape={!saving}
        hideCloseButton={saving}
        onClose={onClose}
      >
        <Stack compact>
          <FormGrid
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <SelectField
              disabled={saving}
              ariaLabel="选择往来集团"
              label="往来集团"
              required
              error={touched && !customerGroupId ? "请选择往来集团。" : undefined}
              value={customerGroupId}
              onChange={setCustomerGroupId}
              options={customerGroups
                .filter((row) => row.status === "active")
                .map((row) => ({ value: row.id, label: row.name }))}
              createAction={
                boot.capabilities.createCustomers
                  ? { label: "新增往来集团", onSelect: () => setCreatingGroup(true) }
                  : undefined
              }
            />
            <Field
              disabled={saving}
              label="业务组名称"
              required
              error={touched && !name.trim() ? "请填写业务组名称。" : undefined}
              value={name}
              onChange={setName}
            />
          </FormGrid>
          {error ? <ErrorState message={error} /> : null}
          <ModalActions align="end">
            <Button
              type="submit"
              form={formId}
              variant="primary"
              loading={saving}
              loadingLabel="正在保存…"
            >
              创建并选中
            </Button>
            <Button disabled={saving} onClick={onClose}>
              取消
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
      <FolioCreateModal
        table={creatingGroup ? "customer_groups" : null}
        onClose={() => setCreatingGroup(false)}
        onCreated={async (sourceId) => {
          const refreshed = await richerApi.customerGroups();
          onCustomerGroupsChange(refreshed);
          setCustomerGroupId(sourceId);
          notify("往来集团已写入 Folio 并自动选中", "success");
        }}
      />
    </>
  );
}

export function InlineDealCreateModal({
  open,
  boot,
  customerGroups,
  ownerOptions,
  initialCustomerGroupId,
  onCustomerGroupsChange,
  onClose,
  onCreated,
}: {
  open: boolean;
  boot: Bootstrap;
  customerGroups: CustomerGroup[];
  businessPortfolios?: BusinessPortfolio[];
  products?: Product[];
  ownerOptions: Array<{ value: string; label: string }>;
  initialCustomerGroupId?: string;
  initialPortfolioId?: string;
  initialProductId?: string;
  onCustomerGroupsChange: (groups: CustomerGroup[]) => void;
  onPortfolioCreated?: (portfolio: BusinessPortfolio) => void;
  onProductsChange?: (products: Product[]) => void;
  onClose: () => void;
  onCreated: (deal: TradeDeal) => void;
}) {
  const formId = useId();
  const [customerGroupId, setCustomerGroupId] = useState(initialCustomerGroupId ?? "");
  const [name, setName] = useState("");
  const [ownerAuthUserId, setOwnerAuthUserId] = useState(
    boot.capabilities.assignDealOwners
      ? ownerOptions.length === 1
        ? ownerOptions[0]!.value
        : ""
      : boot.actor.authUserId,
  );
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  const save = async () => {
    if (saving) return;
    setTouched(true);
    if (!customerGroupId || !name.trim()) return;
    if (boot.capabilities.assignDealOwners && !ownerAuthUserId) return;
    setSaving(true);
    setError("");
    try {
      const deal = await richerApi.createDeal({
        customerGroupId,
        name: name.trim(),
        ownerAuthUserId: boot.capabilities.assignDealOwners ? ownerAuthUserId : undefined,
      });
      onCreated(deal);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause, "新建业务项目失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        mobilePresentation="sheet"
        open
        title="新建业务项目"
        closeOnEscape={!saving}
        hideCloseButton={saving}
        onClose={onClose}
      >
        <Stack compact>
          <p className="richer-guidance">
            填写往来集团与项目名称即可创建（如「正新薯条」「正新起酥油」），同一项目下可挂多份采购与销售合同及多款产品报价。
          </p>
          <FormGrid
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <SelectField
              disabled={saving}
              ariaLabel="选择往来集团"
              label="往来集团"
              required
              error={touched && !customerGroupId ? "请选择往来集团。" : undefined}
              value={customerGroupId}
              onChange={setCustomerGroupId}
              options={customerGroups
                .filter((row) => row.status === "active")
                .map((row) => ({ value: row.id, label: row.name }))}
              createAction={
                boot.capabilities.createCustomers
                  ? { label: "新增往来集团", onSelect: () => setCreatingGroup(true) }
                  : undefined
              }
            />
            <Field
              disabled={saving}
              label="业务项目名称"
              required
              placeholder="例如：薯条、起酥油、年度冷链供应"
              error={touched && !name.trim() ? "请填写业务项目名称。" : undefined}
              value={name}
              onChange={setName}
            />
            {boot.capabilities.assignDealOwners ? (
              <SelectField
                disabled={saving}
                label="项目负责人"
                required
                error={touched && !ownerAuthUserId ? "请选择项目负责人。" : undefined}
                value={ownerAuthUserId}
                onChange={setOwnerAuthUserId}
                options={ownerOptions}
              />
            ) : (
              <DisplayField label="项目负责人" value={`${boot.actor.displayName}（本人）`} />
            )}
          </FormGrid>
          {error ? <ErrorState message={error} /> : null}
          <ModalActions align="end">
            <Button
              type="submit"
              form={formId}
              variant="primary"
              loading={saving}
              loadingLabel="正在保存…"
            >
              创建并选中
            </Button>
            <Button disabled={saving} onClick={onClose}>
              取消
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
      <FolioCreateModal
        table={creatingGroup ? "customer_groups" : null}
        onClose={() => setCreatingGroup(false)}
        onCreated={async (sourceId) => {
          onCustomerGroupsChange(await richerApi.customerGroups());
          setCustomerGroupId(sourceId);
          notify("往来集团已写入 Folio 并自动选中", "success");
        }}
      />
    </>
  );
}
