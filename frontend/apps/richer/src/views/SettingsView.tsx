import { useCallback, useEffect, useState } from "react"
import { ExternalLink, RefreshCw, LockKeyhole, Plus } from "lucide-react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button, TextAction } from "@trada/ui/controls"
import { Field, SelectField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { richerApi, type Bootstrap, type ApiSettingsStatus, type CustomerGroup, type OwnEntity, type Party, type Product } from "../api"
import { Status, Table } from "../components/WorkspacePrimitives"
import { FolioBindingDialog, RicherBusinessSettingsDialog, type RicherBusinessSettingsTarget } from "../FolioBindingDialog"
import { FolioNumber } from "../FolioNumber"
import { folioHomeUrl, type RicherBindingTable } from "../folioNavigation"
import { notify } from "../toast"
import { settingsSummaryItems } from "../summaryItems"
import type { Selection } from "../workflowTypes"
import { errorMessage, formatBusinessDate, productDisplayName } from "../workspaceModel";

export function SettingsView({
  boot,
  onReload,
  onOpen,
  onMasterDataReload,
}: {
  boot: Bootstrap;
  onReload: () => void;
  onOpen: (selection: Selection) => void;
  onMasterDataReload: () => Promise<void>;
}) {
  const canManageApiSettings = boot.capabilities.manageApiSettings;
  const canManageMasterData = boot.capabilities.manageMasterData;
  const [status, setStatus] = useState<ApiSettingsStatus | null>(null);
  const [baseUrl, setBaseUrl] = useState("https://dashscope.aliyuncs.com/compatible-mode/v1");
  const [model, setModel] = useState("qwen3.8-max");
  const [apiKey, setApiKey] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(45_000);
  const [loading, setLoading] = useState(canManageApiSettings);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [rebuildingReporting, setRebuildingReporting] = useState(false);
  const [error, setError] = useState("");
  const [legacyTab, setLegacyTab] = useState<RicherBindingTable>("parties");
  const [bindingTable, setBindingTable] = useState<RicherBindingTable | null>(null);
  const [existing, setExisting] = useState<{ sourceId: string; name: string; fields: Record<string, string | null> }>();
  const [businessSettingsTarget, setBusinessSettingsTarget] = useState<RicherBusinessSettingsTarget | null>(null);

  const associate = (table: RicherBindingTable, row: OwnEntity | CustomerGroup | Party | Product) => {
    const value = row as unknown as Record<string, unknown>;
    const names = table === "own_entities" ? ["name", "shortName", "taxId"] : table === "parties" ? ["name", "taxId"] : table === "products" ? ["name", "specification"] : ["name"];
    setExisting({ sourceId: row.id, name: row.name, fields: Object.fromEntries(names.map(name => [name, typeof value[name] === "string" ? value[name] as string : null])) });
    setBindingTable(table);
  };

  const loadSettings = useCallback(async () => {
    if (!canManageApiSettings) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const next = await richerApi.apiSettings();
      setStatus(next);
      setBaseUrl(next.baseUrl);
      setModel(next.model);
      setTimeoutMs(next.timeoutMs);
      setApiKey("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [canManageApiSettings]);

  useEffect(() => { void loadSettings(); }, [loadSettings]);

  const payload = () => ({ enabled: true, apiKey, baseUrl, model, timeoutMs });
  const testConnection = async () => {
    setTesting(true);
    setError("");
    try {
      const result = await richerApi.testQwenSettings(payload());
      notify(`${result.model} 连接测试通过`, "success");
    } catch (cause) {
      setError(errorMessage(cause));
      notify(errorMessage(cause), "error");
    } finally {
      setTesting(false);
    }
  };
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const next = await richerApi.updateQwenSettings(payload());
      setStatus(next);
      setApiKey("");
      notify("千问 API 配置已保存并启用", "success");
      onReload();
    } catch (cause) {
      setError(errorMessage(cause));
      notify(errorMessage(cause), "error");
    } finally {
      setSaving(false);
    }
  };
  const rebuildReporting = async () => {
    setRebuildingReporting(true);
    try {
      await richerApi.rebuildReporting();
      notify("经营分析数据已重新生成", "success");
      onReload();
    } catch (cause) {
      notify(errorMessage(cause), "error");
    } finally {
      setRebuildingReporting(false);
    }
  };

  const reportingMaintenance = boot.capabilities.rebuildReporting ? <Panel title="经营分析数据维护" titleHint="经营分析数据没有及时更新时使用；重新生成经营看板和经营汇总所需的数据，不会新建业务记录。"><Button disabled={rebuildingReporting} icon={<RefreshCw aria-hidden="true" size={15} />} onClick={() => void rebuildReporting()}>{rebuildingReporting ? "正在重新生成…" : "重新生成经营分析数据"}</Button></Panel> : null;

  const masterDataMaintenance = canManageMasterData ? (
    <>
      <FolioBindingDialog boot={boot} existing={existing} table={bindingTable} onClose={() => { setBindingTable(null); setExisting(undefined); }} onSaved={onMasterDataReload} />
      <RicherBusinessSettingsDialog boot={boot} target={businessSettingsTarget} onClose={() => setBusinessSettingsTarget(null)} onSaved={onMasterDataReload} />
      <Panel
        title="产品品类维护"
        titleHint="新产品自动归入默认品类并立即可用；如需按细分品类统计，可在此维护品类。"
        actions={<Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "category" })}>新增品类</Button>}
      >
        {boot.categories.length ? (
          <Table label="品类">
            <thead><tr><th>品类名称</th><th>产品数量</th><th>业务数量</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              {boot.categories.map((row) => (
                <tr key={row.id}>
                  <td><strong>{row.name}</strong></td>
                  <td>{boot.products.filter((product) => product.categoryId === row.id).length}</td>
                  <td>{boot.deals.filter((deal) => deal.category === row.name).length}</td>
                  <td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td>
                  <td><TextAction onClick={() => onOpen({ kind: "categoryEdit", category: row })}>编辑</TextAction></td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <EmptyState title="暂无自定义品类" message="新同步的产品会自动归入默认品类，也可按需新增细分品类。" />
        )}
      </Panel>
      <Panel
        title="历史资料维护"
        titleHint="低频维护入口：用于核对历史旧资料的 Folio 关联或调整 Richer 本地业务属性；日常主档与合同原档请前往 Folio 资料中心维护。"
        actions={
          <a className="button button--secondary" href={folioHomeUrl()} target="_blank" rel="noreferrer">
            <ExternalLink aria-hidden="true" size={14} /> 打开 Folio 资料中心
          </a>
        }
      >
        <details className="richer-settings-legacy-details">
          <summary>展开历史旧资料关联与本地业务配置</summary>
          <Stack compact>
            <div className="richer-dimension-tabs" role="tablist" aria-label="历史资料类别">
              {([
                ["parties", `往来主体（${boot.parties.length}）`],
                ["products", `产品（${boot.products.length}）`],
                ["customer_groups", `往来集团（${boot.customerGroups.length}）`],
                ["own_entities", `我方主体（${boot.ownEntities.length}）`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={legacyTab === key}
                  className={`richer-dimension-tab${legacyTab === key ? " is-active" : ""}`}
                  onClick={() => setLegacyTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            {legacyTab === "parties" ? (
              <Table label="历史往来主体">
                <thead><tr><th>Folio 资料编号</th><th>名称</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  {boot.parties.map((row) => (
                    <tr key={row.id}>
                      <td><FolioNumber table="parties" sourceId={row.id} onAssociate={() => associate("parties", row)} /></td>
                      <td><strong>{row.name}</strong></td>
                      <td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td>
                      <td><TextAction onClick={() => setBusinessSettingsTarget({ table: "parties", row })}>编辑业务资料</TextAction></td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : null}
            {legacyTab === "products" ? (
              <Table label="历史产品">
                <thead><tr><th>Folio 资料编号</th><th>品名</th><th>品类</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  {boot.products.map((row) => (
                    <tr key={row.id}>
                      <td><FolioNumber table="products" sourceId={row.id} kind="products" onAssociate={() => associate("products", row)} /></td>
                      <td><strong>{productDisplayName(row)}</strong></td>
                      <td>{boot.categories.find((category) => category.id === row.categoryId)?.name ?? "—"}</td>
                      <td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td>
                      <td><TextAction onClick={() => setBusinessSettingsTarget({ table: "products", row })}>编辑业务资料</TextAction></td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : null}
            {legacyTab === "customer_groups" ? (
              <Table label="历史往来集团">
                <thead><tr><th>Folio 资料编号</th><th>集团名称</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  {boot.customerGroups.map((row) => (
                    <tr key={row.id}>
                      <td><FolioNumber table="customer_groups" sourceId={row.id} onAssociate={() => associate("customer_groups", row)} /></td>
                      <td><strong>{row.name}</strong></td>
                      <td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td>
                      <td><TextAction onClick={() => setBusinessSettingsTarget({ table: "customer_groups", row })}>编辑业务资料</TextAction></td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : null}
            {legacyTab === "own_entities" ? (
              <Table label="历史我方主体">
                <thead><tr><th>Folio 资料编号</th><th>主体名称</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  {boot.ownEntities.map((row) => (
                    <tr key={row.id}>
                      <td><FolioNumber table="own_entities" sourceId={row.id} onAssociate={() => associate("own_entities", row)} /></td>
                      <td><strong>{row.name}</strong></td>
                      <td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td>
                      <td><TextAction onClick={() => setBusinessSettingsTarget({ table: "own_entities", row })}>编辑业务资料</TextAction></td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : null}
          </Stack>
        </details>
      </Panel>
    </>
  ) : null;

  const apiSettingsSection = !canManageApiSettings ? null : loading ? (
    <LoadingState message="正在读取 Richer 系统设置…" />
  ) : !status ? (
    <ErrorState title="系统设置未能加载" message={error || "Richer API 设置暂不可用"} action={<Button onClick={() => void loadSettings()}>重新加载</Button>} />
  ) : (
    <>
      <DynamicSummary preferenceKey="settings" title="系统状态摘要" scopeLabel="AI 与经营分析" items={settingsSummaryItems(boot, status)} defaultVisibleCount={4} />
      <Panel title="Qwen（千问）合同识别" titleHint="使用 Qwen 视觉模型识别合同和订单文件">
          <div className="richer-settings-form">
            <div className="richer-settings-form__intro">
              <strong>配置</strong>
              <span>使用千问兼容 API；保存后立即生效。</span>
            </div>
            <Field label="API 地址" required value={baseUrl} onChange={setBaseUrl} placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" autoComplete="url" />
            <SelectField ariaLabel="Qwen 模型" label="Qwen 模型" required options={status.models.map((option) => ({ value: option.id, label: `${option.family}，${option.label}` }))} value={model} onChange={setModel} sortOptions={false} wrapOptionLabels />
            <div className="richer-settings-secret">
              <Field label="API Key" required={!status.configured} type="password" value={apiKey} onChange={setApiKey} placeholder={status.configured ? "留空以保留当前密钥" : "输入千问 API Key"} autoComplete="new-password" maxLength={500} />
              <span>密钥不回显；{status.configured ? "留空保留当前密钥" : "尚未保存密钥"}</span>
            </div>
            <div className="richer-settings-security">
              <LockKeyhole aria-hidden="true" size={17} />
              <span>仅管理员可修改；服务端加密保存。</span>
            </div>
            {status.source === "environment" ? <p className="richer-settings-source-note">环境配置生效中；保存后改用加密配置。</p> : null}
            {status.updatedAt ? <p className="richer-settings-source-note">最近更新：{formatBusinessDate(status.updatedAt)}</p> : null}
            {error ? <ErrorState message={error} /> : null}
            <div className="richer-settings-actions">
              <Button disabled={saving || testing} onClick={() => void testConnection()}>{testing ? "正在测试…" : "测试连接"}</Button>
              <Button disabled={saving || testing} variant="primary" onClick={() => void save()} loading={saving}>{"保存配置"}</Button>
            </div>
          </div>
      </Panel>
    </>
  );

  return (
    <Stack>
      {apiSettingsSection}
      {reportingMaintenance}
      {masterDataMaintenance}
    </Stack>
  );
}
