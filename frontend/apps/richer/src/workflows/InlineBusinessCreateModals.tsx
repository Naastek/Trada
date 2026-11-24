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
import { productDisplayName } from "../workspaceModel";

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
  businessPortfolios,
  products,
  ownerOptions,
  initialPortfolioId,
  initialProductId,
  onCustomerGroupsChange,
  onPortfolioCreated,
  onProductsChange,
  onClose,
  onCreated,
}: {
  open: boolean;
  boot: Bootstrap;
  customerGroups: CustomerGroup[];
  businessPortfolios: BusinessPortfolio[];
  products: Product[];
  ownerOptions: Array<{ value: string; label: string }>;
  initialPortfolioId?: string;
  initialProductId?: string;
  onCustomerGroupsChange: (groups: CustomerGroup[]) => void;
  onPortfolioCreated: (portfolio: BusinessPortfolio) => void;
  onProductsChange: (products: Product[]) => void;
  onClose: () => void;
  onCreated: (deal: TradeDeal) => void;
}) {
  const formId = useId();
  const initialPortfolio = businessPortfolios.find((row) => row.id === initialPortfolioId);
  const [businessPortfolioId, setBusinessPortfolioId] = useState(initialPortfolio?.id ?? "");
  const [customerGroupId, setCustomerGroupId] = useState(initialPortfolio?.customerGroupId ?? "");
  const [productId, setProductId] = useState(initialProductId ?? "");
  const [ownerAuthUserId, setOwnerAuthUserId] = useState(
    boot.capabilities.assignDealOwners
      ? ownerOptions.length === 1
        ? ownerOptions[0]!.value
        : ""
      : boot.actor.authUserId,
  );
  const [creatingPortfolio, setCreatingPortfolio] = useState(false);
  const [folioTable, setFolioTable] = useState<"customer_groups" | "products" | null>(null);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  const selectedPortfolio = businessPortfolios.find((row) => row.id === businessPortfolioId);
  const effectiveCustomerGroupId = boot.businessPortfoliosSupported
    ? selectedPortfolio?.customerGroupId ?? ""
    : customerGroupId;
  const selectedCustomerGroupName = customerGroups.find(
    (group) => group.id === effectiveCustomerGroupId,
  )?.name;

  const portfolioOptions = businessPortfolios
    .filter((row) => row.status === "active")
    .map((row) => {
      const groupName = customerGroups.find((group) => group.id === row.customerGroupId)?.name;
      return {
        value: row.id,
        label: [groupName, row.name].filter(Boolean).join(" / "),
      };
    });

  const productOptions = products
    .filter((row) => row.status === "active")
    .map((row) => ({ value: row.id, label: productDisplayName(row) }));

  const save = async () => {
    if (saving) return;
    setTouched(true);
    if (boot.businessPortfoliosSupported && !businessPortfolioId) return;
    if (!effectiveCustomerGroupId || !productId) return;
    if (boot.capabilities.assignDealOwners && !ownerAuthUserId) return;
    setSaving(true);
    setError("");
    try {
      const deal = await richerApi.createDeal({
        customerGroupId: effectiveCustomerGroupId,
        ...(businessPortfolioId ? { businessPortfolioId } : {}),
        productId,
        ownerAuthUserId: boot.capabilities.assignDealOwners ? ownerAuthUserId : undefined,
      });
      onCreated(deal);
      onClose();
    } catch (cause) {
      setError(errorMessage(cause, "新建业务失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open
        title="新建业务"
        closeOnEscape={!saving}
        hideCloseButton={saving}
        onClose={onClose}
      >
        <Stack compact>
          <p className="richer-guidance">
            保存后立即生成业务编号并自动选中，合同与 AI 识别可直接关联该业务。
          </p>
          <FormGrid
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {boot.businessPortfoliosSupported ? (
              <>
                <SelectField
                  disabled={saving}
                  label="业务组"
                  required
                  error={touched && !businessPortfolioId ? "请选择业务组。" : undefined}
                  value={businessPortfolioId}
                  onChange={(value) => {
                    setBusinessPortfolioId(value);
                    const nextPortfolio = businessPortfolios.find((row) => row.id === value);
                    setCustomerGroupId(nextPortfolio?.customerGroupId ?? "");
                  }}
                  options={portfolioOptions}
                  createAction={
                    boot.capabilities.createBusinessPortfolios
                      ? { label: "新建业务组", onSelect: () => setCreatingPortfolio(true) }
                      : undefined
                  }
                  wrapOptionLabels
                />
                <DisplayField
                  label="往来集团"
                  value={selectedCustomerGroupName ?? "选择业务组后自动带出"}
                />
              </>
            ) : (
              <SelectField
                disabled={saving}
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
                    ? { label: "新增往来集团", onSelect: () => setFolioTable("customer_groups") }
                    : undefined
                }
              />
            )}
            <SelectField
              disabled={saving}
              label="品名"
              required
              error={touched && !productId ? "请选择品名。" : undefined}
              value={productId}
              onChange={setProductId}
              options={productOptions}
              createAction={
                boot.capabilities.createProducts
                  ? { label: "新增产品", onSelect: () => setFolioTable("products") }
                  : undefined
              }
              sortOptions={false}
              wrapOptionLabels
            />
            {boot.capabilities.assignDealOwners ? (
              <SelectField
                disabled={saving}
                label="业务负责人"
                required
                error={touched && !ownerAuthUserId ? "请选择业务负责人。" : undefined}
                value={ownerAuthUserId}
                onChange={setOwnerAuthUserId}
                options={ownerOptions}
              />
            ) : (
              <DisplayField label="业务负责人" value={`${boot.actor.displayName}（本人）`} />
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
      {creatingPortfolio ? (
        <InlinePortfolioCreateModal
          open
          boot={boot}
          customerGroups={customerGroups}
          onCustomerGroupsChange={onCustomerGroupsChange}
          onClose={() => setCreatingPortfolio(false)}
          onCreated={(portfolio) => {
            onPortfolioCreated(portfolio);
            setBusinessPortfolioId(portfolio.id);
            setCustomerGroupId(portfolio.customerGroupId);
            notify("业务组已新建并自动选中", "success");
          }}
        />
      ) : null}
      <FolioCreateModal
        table={folioTable}
        onClose={() => setFolioTable(null)}
        onCreated={async (sourceId) => {
          if (folioTable === "customer_groups") {
            onCustomerGroupsChange(await richerApi.customerGroups());
            setCustomerGroupId(sourceId);
            notify("往来集团已写入 Folio 并自动选中", "success");
          } else if (folioTable === "products") {
            onProductsChange(await richerApi.products());
            setProductId(sourceId);
            notify("产品已写入 Folio 并自动选中", "success");
          }
        }}
      />
    </>
  );
}
