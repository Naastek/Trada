import { useMemo, useState } from 'react'
import { DataTable, FilterGrid, Page, Panel, Section, SelectField, Stack, StatGrid } from '../../components/Primitives'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { useApi } from '../../hooks/useApi'
import { compactDateTime, ton } from '../../utils/format'

type CalculationHistoryRow = {
  id: string
  createdAt: string
  pinned: boolean
  summary: {
    requiredQtyTon?: string
    allocatedQtyTon?: string
    shortageQtyTon?: string
    coveragePercent?: string
    openAlerts?: number
  }
}

type CalculationHistoryResponse = {
  rows: CalculationHistoryRow[]
}

type CalculationDiffRow = {
  rowKey: string
  labelPrimary: string
  labelSecondary: string
  periodKey: string
  fromCoveragePercent: number
  toCoveragePercent: number
  fromShortageQtyTon: string
  toShortageQtyTon: string
}

type CalculationDiffResponse = {
  baseline: string
  target: string
  rows: CalculationDiffRow[]
}

const emptyHistory: CalculationHistoryResponse = { rows: [] }
const emptyDiff: CalculationDiffResponse = { baseline: '', target: '', rows: [] }

function runLabel(row: CalculationHistoryRow | undefined) {
  return row ? `${compactDateTime(row.createdAt)} · ${row.id}` : ''
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

export function CalculationHistoryPanel({ showHeading = false }: { showHeading?: boolean } = {}) {
  const history = useApi<CalculationHistoryResponse>('/api/calculation-history', emptyHistory)
  const [baselineId, setBaselineId] = useState('')
  const [targetId, setTargetId] = useState('')
  const effectiveTarget = targetId || history.data.rows[0]?.id || ''
  const effectiveBaseline = baselineId || history.data.rows.find((row) => row.id !== effectiveTarget)?.id || ''
  const diffUrl = effectiveBaseline && effectiveTarget
    ? `/api/calculation-history/diff?baseline=${effectiveBaseline}&target=${effectiveTarget}`
    : null
  const diff = useApi<CalculationDiffResponse>(diffUrl, emptyDiff)
  const latest = history.data.rows[0]
  const options = history.data.rows.map((row) => ({ value: row.id, label: runLabel(row) }))
  const changedRows = useMemo(() => diff.data.rows.filter((row) => (
    row.fromCoveragePercent !== row.toCoveragePercent || row.fromShortageQtyTon !== row.toShortageQtyTon
  )), [diff.data.rows])

  const content = (
    <>
      <StatGrid
        stats={[
          { label: '历史批次', value: history.data.rows.length, onClick: () => scrollToSection('calculation-run-list') },
          { label: '最新覆盖率', value: `${Number(latest?.summary.coveragePercent ?? 0).toFixed(1)}%`, onClick: () => scrollToSection('calculation-run-list') },
          { label: '最新缺口', value: `${ton(latest?.summary.shortageQtyTon)} 吨`, tone: Number(latest?.summary.shortageQtyTon ?? 0) > 0 ? 'danger' : 'ok', onClick: () => scrollToSection('calculation-diff-panel') },
          { label: '最新预警', value: latest?.summary.openAlerts ?? 0, tone: Number(latest?.summary.openAlerts ?? 0) > 0 ? 'danger' : 'ok', onClick: () => scrollToSection('calculation-run-list') },
        ]}
      />
      {history.loading ? <LoadingState message="计算历史加载中" /> : null}
      {history.error ? <ErrorState message={history.error} /> : null}
      {!history.loading && !history.error && history.data.rows.length === 0 ? <EmptyState title="暂无计算历史" /> : null}
      {history.data.rows.length > 0 ? (
        <>
          <div id="calculation-run-list">
            <Panel title="批次列表">
              <DataTable
                rows={history.data.rows as unknown as Record<string, unknown>[]}
                columns={[
                  { key: 'createdAt', title: '计算时间', width: 'date', render: (row) => compactDateTime(String(row.createdAt ?? '')) },
                  { key: 'id', title: '批次', width: 'identity', render: (row) => String(row.id ?? '-') },
                  { key: 'coverage', title: '覆盖率', width: 'quantity', render: (row) => `${Number((row.summary as CalculationHistoryRow['summary'])?.coveragePercent ?? 0).toFixed(1)}%` },
                  { key: 'shortage', title: '缺口吨数', width: 'quantity', render: (row) => `${ton((row.summary as CalculationHistoryRow['summary'])?.shortageQtyTon)} 吨` },
                  { key: 'alerts', title: '未处理预警', width: 'quantity', render: (row) => String((row.summary as CalculationHistoryRow['summary'])?.openAlerts ?? 0) },
                ]}
              />
            </Panel>
          </div>
          <div id="calculation-diff-panel">
            <Panel title="批次对比" hint={`${changedRows.length} 个变化单元`}>
              <FilterGrid>
                <SelectField label="基准批次" value={effectiveBaseline} onChange={setBaselineId} options={options} />
                <SelectField label="目标批次" value={effectiveTarget} onChange={setTargetId} options={options} />
              </FilterGrid>
              {diff.loading ? <LoadingState message="批次变化加载中" /> : null}
              {diff.error ? <ErrorState message={diff.error} /> : null}
              {!diff.loading && !diff.error ? (
                <DataTable
                  rows={changedRows as unknown as Record<string, unknown>[]}
                  columns={[
                    { key: 'row', title: '仓库 x SKU', width: 'wide-content', render: (row) => `${row.labelPrimary ?? '-'} / ${row.labelSecondary ?? '-'}` },
                    { key: 'period', title: '周期', width: 'date', render: (row) => String(row.periodKey ?? '-') },
                    { key: 'coverage', title: '覆盖变化', width: 'quantity', render: (row) => `${Number(row.fromCoveragePercent ?? 0).toFixed(1)}% -> ${Number(row.toCoveragePercent ?? 0).toFixed(1)}%` },
                    { key: 'shortage', title: '缺口变化', width: 'quantity', render: (row) => `${ton(row.fromShortageQtyTon)} -> ${ton(row.toShortageQtyTon)} 吨` },
                  ]}
                />
              ) : null}
            </Panel>
          </div>
        </>
      ) : null}
    </>
  )

  if (showHeading) {
    return <Section title="计算历史">{content}</Section>
  }

  return (
    <Stack>
      {content}
    </Stack>
  )
}

export function CalculationHistoryPage() {
  return (
    <Page title="计算历史">
      <CalculationHistoryPanel />
    </Page>
  )
}
