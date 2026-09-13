import { useCallback, useEffect, useState } from "react"
import { RefreshCw, SlidersHorizontal, Sparkles, LockKeyhole } from "lucide-react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button } from "@trada/ui/controls"
import { Field, SelectField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { ErrorState, LoadingState } from "@trada/ui/states"
import { richerApi, type Bootstrap, type ApiSettingsStatus } from "../api"
import { notify } from "../toast"
import { settingsSummaryItems } from "../summaryItems"
import { errorMessage, formatBusinessDate } from "../workspaceModel";
import { Status } from "../components/WorkspacePrimitives";

export function SettingsView({ boot, onReload }: { boot: Bootstrap; onReload: () => void }) {
  const canManageApiSettings = boot.capabilities.manageApiSettings;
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

  if (!canManageApiSettings) return reportingMaintenance;
  if (loading) return <LoadingState message="正在读取 Richer 系统设置…" />;
  if (!status) return <ErrorState title="系统设置未能加载" message={error || "Richer API 设置暂不可用"} action={<Button onClick={() => void loadSettings()}>重新加载</Button>} />;

  return (
    <Stack>
    <DynamicSummary preferenceKey="settings" title="系统状态摘要" scopeLabel="AI 与经营分析" items={settingsSummaryItems(boot, status)} defaultVisibleCount={4} />
    <div className="richer-settings-layout">
      <aside aria-label="系统设置分类" className="richer-settings-categories" role="tablist" aria-orientation="vertical">
        <button aria-controls="richer-settings-ai-panel" aria-selected="true" className="is-active" id="richer-settings-ai-tab" role="tab" type="button">
          <Sparkles aria-hidden="true" size={17} />
          <span>AI 与文档</span>
        </button>
        <button aria-disabled="true" disabled role="tab" type="button">
          <SlidersHorizontal aria-hidden="true" size={17} />
          <span>运行参数</span>
          <Status>待启用</Status>
        </button>
      </aside>
      <div className="richer-settings-detail">
      <Panel title="Qwen（千问）合同识别" titleHint="使用 Qwen 视觉模型识别合同和订单文件">
        <div aria-labelledby="richer-settings-ai-tab" id="richer-settings-ai-panel" role="tabpanel">
          <div className="richer-settings-form">
            <div className="richer-settings-form__intro">
              <strong>配置</strong>
              <span>使用千问兼容 API；保存后立即生效。</span>
            </div>
            <Field label="API 地址" required value={baseUrl} onChange={setBaseUrl} placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" autoComplete="url" />
            <SelectField ariaLabel="Qwen 模型" label="Qwen 模型" required options={status.models.map((option) => ({ value: option.id, label: `${option.family} · ${option.label}` }))} value={model} onChange={setModel} sortOptions={false} wrapOptionLabels />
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
              <Button disabled={saving || testing} variant="primary" onClick={() => void save()}>{saving ? "正在保存…" : "保存配置"}</Button>
            </div>
          </div>
        </div>
      </Panel>
      {reportingMaintenance}
      </div>
    </div>
    </Stack>
  );
}
