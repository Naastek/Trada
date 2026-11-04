import { useState, type ReactNode } from 'react'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { MotionSurface } from '@trada/ui/motion'
import { AlertTriangle, ChevronDown, RefreshCw, Settings2, Table2 } from 'lucide-react'
import { ErrorState } from '@trada/ui/states'
import { Button, FieldFrame, FormActions } from './Primitives'
import { displayFeishuCapability, FEISHU_CAPABILITY_LABELS, type FeishuBitablePublicStatus } from '../feishuBitable'
import { displayFeishuTime, workspaceIssues } from './feishuBitablePanelModel'

export function HelpInput({
  label,
  description,
  value,
  onChange,
  placeholder,
  type = 'text',
  autoComplete,
}: {
  label: string
  description?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: string
  autoComplete?: string
}) {
  return (
    <FieldFrame label={label} description={description}>
      <input
        autoComplete={autoComplete}
        placeholder={placeholder}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldFrame>
  )
}

export function HelpSelect({
  label,
  description,
  value,
  onChange,
  options,
  emptyLabel,
  required = false,
}: {
  label: string
  description?: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  emptyLabel: string
  required?: boolean
}) {
  return (
    <FieldFrame label={label} description={description} highlight={required && !value ? 'required' : false}>
      <ChoiceSelectControl
        ariaLabel={label}
        label={label}
        selectedValues={value ? [value] : []}
        onSelectedValuesChange={(values) => onChange(values[0] ?? '')}
        options={options}
        allLabel={emptyLabel}
        required={required}
        sortOptions={false}
      />
    </FieldFrame>
  )
}

export function StatusSummary({
  status,
  extraActions,
}: {
  status: FeishuBitablePublicStatus
  extraActions?: ReactNode
}) {
  const capability = displayFeishuCapability(status)
  const summary = status.lastSyncSummary
  const issues = summary?.mappingIssues ?? []
  const syncLabels: Record<string, string> = { success: '同步完成', partial: '部分同步成功', failed: '同步失败' }
  const syncLabel = status.lastSyncStatus
    ? syncLabels[status.lastSyncStatus] ?? '同步状态待确认'
    : '尚未同步'
  return (
    <div className="feishu-summary">
      <div className="feishu-summary__overview">
        <div className="feishu-summary__connection">
          <span className="muted">接入状态</span>
          <strong>{FEISHU_CAPABILITY_LABELS[capability]}</strong>
          {status.mode === 'mock' ? <span className="muted">本地 Mock</span> : null}
        </div>
        <span className="feishu-summary__time muted">
          上次探测 {displayFeishuTime(status.lastProbeAt, '尚未探测')}
        </span>
      </div>
      <div className="feishu-summary__tables">
        {(['plans', 'orders'] as const).map((table) => (
          <div key={table} className="feishu-summary__table">
            <span className="muted">{table === 'plans' ? '计划表' : '订单表'}</span>
            <span>{status.tables[table].tableName || status.tables[table].tableId || '未配置'}</span>
            {(status.tables[table].missingFieldLabels ?? []).length ? (
              <span className="muted">缺列：{status.tables[table].missingFieldLabels.join('、')}</span>
            ) : null}
          </div>
        ))}
      </div>
      <div className="feishu-summary__sync" aria-live="polite">
        <div className="feishu-summary__overview">
          <strong>{syncLabel}</strong>
          <span className="feishu-summary__time muted">上次同步 {displayFeishuTime(status.lastSyncAt, '尚未同步')}</span>
        </div>
        {summary ? (
          <div className="feishu-summary__counts muted">
            <span>计划：读取 {summary.plansRead}，写入 {summary.plansUpserted}，移除 {summary.plansRemoved}</span>
            <span>订单：读取 {summary.ordersRead}，写入 {summary.ordersUpserted}，移除 {summary.ordersRemoved}</span>
          </div>
        ) : null}
        {status.lastSyncError ? <ErrorState className="feishu-summary__error" message={status.lastSyncError} /> : null}
      </div>
      {issues.length ? (
        <details className="feishu-summary__details">
          <summary>
            <strong>查看异常明细（{issues.length} 项）</strong>
            <span className="muted">{(['plans', 'orders'] as const).map((table) => `${table === 'plans' ? '计划表' : '订单表'} ${issues.filter((issue) => issue.table === table).length} 项`).join('，')}</span>
          </summary>
          <ScrollArea className="feishu-summary__issues-scroll-area" viewportClassName="feishu-summary__issues"  viewportProps={{ "role": "region", "aria-label": "同步异常明细", "tabIndex": 0 }}>
            {(['plans', 'orders'] as const).map((table) => {
              const tableIssues = issues.filter((issue) => issue.table === table)
              if (!tableIssues.length) return null
              return (
                <section key={table}>
                  <h4>{table === 'plans' ? '计划表' : '订单表'}，{tableIssues.length} 项</h4>
                  <ol>
                    {tableIssues.map((issue, index) => (
                      <li key={`${issue.recordId ?? 'table'}-${index}`}>
                        <span>{issue.message}</span>
                        {issue.recordId ? <small className="muted">飞书记录：{issue.recordId}</small> : null}
                      </li>
                    ))}
                  </ol>
                </section>
              )
            })}
          </ScrollArea>
        </details>
      ) : null}
      {status.lastProbeError ? <ErrorState className="feishu-summary__error" title="连接探测异常" message={status.lastProbeError} /> : null}
      {status.notes.length ? <div className="feishu-summary__notes muted">{status.notes.map((note) => <p key={note}>{note}</p>)}</div> : null}
      <details className="feishu-summary__details">
        <summary>连接详情</summary>
        <dl className="feishu-summary__credentials">
          <div><dt>App ID</dt><dd>{status.appIdMasked || '未配置'}</dd></div>
          <div><dt>App Secret</dt><dd>{status.appSecretConfigured ? '已配置' : '未配置'}</dd></div>
          <div><dt>表格 Token</dt><dd>{status.bitableAppTokenMasked || '未配置'}</dd></div>
        </dl>
      </details>
      {extraActions}
    </div>
  )
}

export function WorkspaceFeishuStrip({
  status,
  busy,
  canPreviewPlans,
  canPreviewOrders,
  previewingTable,
  onOpenSettings,
  onRefresh,
  onPreview,
}: {
  status: FeishuBitablePublicStatus
  busy: boolean
  canPreviewPlans: boolean
  canPreviewOrders: boolean
  previewingTable: 'plans' | 'orders' | null
  onOpenSettings: () => void
  onRefresh: () => void
  onPreview: (table: 'plans' | 'orders') => void
}) {
  const [expanded, setExpanded] = useState(false)
  const capability = displayFeishuCapability(status)
  const issues = workspaceIssues(status)
  const syncLabels: Record<string, string> = { success: '同步完成', partial: '部分同步成功', failed: '同步失败' }
  const syncLabel = status.lastSyncStatus ? syncLabels[status.lastSyncStatus] ?? '同步状态待确认' : '尚未同步'
  const connectionLabel = !status.credentialsConfigured || !status.bitableAppTokenConfigured
    ? '连接未配置'
    : !(['plans', 'orders'] as const).some((table) => status.tables[table].configured)
      ? '尚未选择计划或订单表'
      : FEISHU_CAPABILITY_LABELS[capability]

  return (
    <MotionSurface as="section" className={`feishu-workspace ${expanded ? 'is-expanded' : ''}`} variant="notice">
      <div className="feishu-workspace__bar">
        <button
          aria-controls="feishu-workspace-detail"
          aria-expanded={expanded}
          className="feishu-workspace__toggle"
          onClick={() => setExpanded((value) => !value)}
          type="button"
        >
          <span className="feishu-workspace__icon" aria-hidden="true"><Table2 size={16} /></span>
          <span className="feishu-workspace__copy">
            <strong>飞书计划与订单</strong>
            <span className="feishu-workspace__status" role="status" aria-atomic="true">
              {connectionLabel}{status.mode === 'mock' ? '，本地 Mock' : ''}，{syncLabel}
            </span>
          </span>
          {issues.count ? (
            <span className="feishu-workspace__badge feishu-workspace__badge--alert" title="展开查看飞书连接或映射异常">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{issues.label}，{issues.count} 项</span>
            </span>
          ) : null}
          <ChevronDown className="feishu-workspace__chevron" size={16} aria-hidden="true" />
        </button>
        <Button className="feishu-workspace__settings" icon={<Settings2 size={15} />} onClick={onOpenSettings}>连接飞书多维表格</Button>
      </div>
      {expanded ? (
        <div id="feishu-workspace-detail" className="feishu-workspace__detail">
          <StatusSummary
            status={status}
            extraActions={(
              <FormActions inline>
                <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={onRefresh}>重新读取状态</Button>
                {canPreviewPlans ? <Button disabled={previewingTable !== null} onClick={() => onPreview('plans')}>{previewingTable === 'plans' ? '正在预览…' : '预览计划换算'}</Button> : null}
                {canPreviewOrders ? <Button disabled={previewingTable !== null} onClick={() => onPreview('orders')}>{previewingTable === 'orders' ? '正在预览…' : '预览订单换算'}</Button> : null}
              </FormActions>
            )}
          />
        </div>
      ) : null}
    </MotionSurface>
  )
}

