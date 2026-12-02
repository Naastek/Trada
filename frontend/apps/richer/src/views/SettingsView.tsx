import { useCallback, useEffect, useState } from "react"
import { LockKeyhole, Plus } from "lucide-react"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button, TextAction } from "@trada/ui/controls"
import { Field, SelectField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { DataTable, type DataTableColumn } from "@trada/ui/table"
import { richerApi, type Bootstrap, type ApiSettingsStatus } from "../api"
import { Status } from "../components/WorkspacePrimitives"
import { notify } from "../toast"
import { settingsSummaryItems } from "../summaryItems"
import type { Selection } from "../workflowTypes"
import { errorMessage, formatBusinessDate } from "../workspaceModel"

export function SettingsView({
  boot,
  onReload,
  onOpen,
}: {
  boot: Bootstrap
  onReload: () => void
  onOpen: (selection: Selection) => void
}) {
  const canManageApiSettings = boot.capabilities.manageApiSettings
  const canManageMasterData = boot.capabilities.manageMasterData
  const [status, setStatus] = useState<ApiSettingsStatus | null>(null)
  const [baseUrl, setBaseUrl] = useState("https://dashscope.aliyuncs.com/compatible-mode/v1")
  const [model, setModel] = useState("qwen3.8-max")
  const [apiKey, setApiKey] = useState("")
  const [timeoutMs, setTimeoutMs] = useState(45_000)
  const [loading, setLoading] = useState(canManageApiSettings)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState("")

  const loadSettings = useCallback(async () => {
    if (!canManageApiSettings) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError("")
    try {
      const next = await richerApi.apiSettings()
      setStatus(next)
      setBaseUrl(next.baseUrl)
      setModel(next.model)
      setTimeoutMs(next.timeoutMs)
      setApiKey("")
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setLoading(false)
    }
  }, [canManageApiSettings])

  useEffect(() => { void loadSettings() }, [loadSettings])

  const payload = () => ({ enabled: true, apiKey, baseUrl, model, timeoutMs })
  const testConnection = async () => {
    setTesting(true)
    setError("")
    try {
      const result = await richerApi.testQwenSettings(payload())
      notify(`${result.model} 连接测试通过`, "success")
    } catch (cause) {
      setError(errorMessage(cause))
      notify(errorMessage(cause), "error")
    } finally {
      setTesting(false)
    }
  }
  const save = async () => {
    setSaving(true)
    setError("")
    try {
      const next = await richerApi.updateQwenSettings(payload())
      setStatus(next)
      setApiKey("")
      notify("千问 API 配置已保存并启用", "success")
      onReload()
    } catch (cause) {
      setError(errorMessage(cause))
      notify(errorMessage(cause), "error")
    } finally {
      setSaving(false)
    }
  }

  const categoryMaintenance = canManageMasterData ? (
    <Panel
      title="产品品类"
      actions={<Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "category" })}>新增品类</Button>}
    >
      {boot.categories.length ? (
        <DataTable
          ariaLabel="品类"
          tableId="richer.settings.categories"
          viewMode="compact"
          columns={[
            { key: "name", title: "品类名称", width: "identity", render: (row) => <strong>{row.name}</strong> },
            { key: "products", title: "产品数量", width: "quantity", numeric: true, filterType: "number", getValue: (row) => boot.products.filter((product) => product.categoryId === row.id).length, render: (row) => boot.products.filter((product) => product.categoryId === row.id).length },
            { key: "deals", title: "业务数量", width: "quantity", numeric: true, filterType: "number", getValue: (row) => boot.deals.filter((deal) => deal.category === row.name).length, render: (row) => boot.deals.filter((deal) => deal.category === row.name).length },
            { key: "status", title: "状态", width: "status", getValue: (row) => row.status === "active" ? "启用" : "停用", render: (row) => <Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status> },
            { key: "actions", title: "操作", width: "actions", resizable: false, render: (row) => <TextAction onClick={() => onOpen({ kind: "categoryEdit", category: row })}>编辑</TextAction> },
          ] satisfies DataTableColumn<Bootstrap["categories"][number]>[]}
          rowKey={(row) => row.id}
          rows={boot.categories}
          stickyFirstColumn
          tableClassName="richer-table"
          viewportClassName="richer-table-scroll"
        />
      ) : (
        <EmptyState title="暂无自定义品类" message="需要细分统计时可新增品类。" />
      )}
    </Panel>
  ) : null

  const apiSettingsSection = !canManageApiSettings ? null : loading ? (
    <LoadingState motif="sync" message="正在读取 Richer 设置…" />
  ) : !status ? (
    <ErrorState title="Richer 设置未能加载" message={error || "API 设置暂不可用"} action={<Button onClick={() => void loadSettings()}>重新加载</Button>} />
  ) : (
    <>
      <DynamicSummary preferenceKey="settings" title="合同识别状态" scopeLabel="Qwen 视觉识别" items={settingsSummaryItems(boot, status)} defaultVisibleCount={3} />
      <Panel title="Qwen（千问）合同识别">
        <div className="richer-settings-form">
          <Field label="API 地址" required value={baseUrl} onChange={setBaseUrl} placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" autoComplete="url" />
          <SelectField ariaLabel="Qwen 模型" label="Qwen 模型" required options={status.models.map((option) => ({ value: option.id, label: `${option.family}，${option.label}` }))} value={model} onChange={setModel} sortOptions={false} wrapOptionLabels />
          <div className="richer-settings-secret">
            <Field label="API Key" required={!status.configured} type="password" revealable value={apiKey} onChange={setApiKey} placeholder={status.configured ? "留空以保留当前密钥" : "输入千问 API Key"} autoComplete="new-password" maxLength={500} />
            <span>{status.configured ? "已配置密钥，留空保持不变" : "尚未配置密钥"}</span>
          </div>
          {status.updatedAt ? <p className="richer-settings-source-note"><LockKeyhole aria-hidden="true" size={14} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />最近更新：{formatBusinessDate(status.updatedAt)}</p> : null}
          {error ? <ErrorState message={error} /> : null}
          <div className="richer-settings-actions">
            <Button disabled={saving || testing} onClick={() => void testConnection()}>{testing ? "正在测试…" : "测试连接"}</Button>
            <Button disabled={saving || testing} variant="primary" onClick={() => void save()} loading={saving}>保存配置</Button>
          </div>
        </div>
      </Panel>
    </>
  )

  return (
    <Stack>
      {apiSettingsSection}
      {categoryMaintenance}
    </Stack>
  )
}
