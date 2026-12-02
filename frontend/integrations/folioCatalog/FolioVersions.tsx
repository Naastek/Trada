import { SelectField } from '@trada/ui/form'
import { formatDateTime } from '@trada/ui/format'
import { HelpTip } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import type { Catalog, FolioRecord, RecordRevision } from './api'
import { valueText } from './historyValue'

type VersionSource = 'manual' | 'system-sync-status' | 'feishu' | 'projection' | string

function sourceLabel(source: VersionSource) {
  if (source === 'system-sync-status') return '同步状态更新'
  if (source.includes('feishu')) return '飞书同步'
  if (source.includes('projection')) return '应用资料更新'
  return 'Folio 版本记录'
}

function availabilityText(value: RecordRevision['availability'] | undefined) {
  if (value === undefined) return '当时可用状态未记录'
  return value === 'available' ? '可用' : '已归档'
}

function codeText(value: RecordRevision['code'] | undefined) {
  if (value === undefined) return '当时编号未记录'
  return value || '空'
}

export function FolioVersions({ revisions, value, onChange, catalog, catalogs, records }: {
  revisions: RecordRevision[]; value: string; onChange: (version: string) => void
  catalog: Catalog; catalogs: Catalog[]; records: FolioRecord[]
}) {
  const ordered = [...revisions].sort((left, right) => right.version - left.version)
  const selected = ordered.find(item => String(item.version) === value) ?? ordered[0]
  if (!selected) return <p role="status">暂无资料版本</p>
  return <div className="folio-history__details">
    <SelectField description={<HelpTip label="版本记录说明" content="版本也会记录同步状态变化，不代表每次都修改了资料字段。" />} label="查看版本" options={ordered.map(item => ({ value: String(item.version), label: `版本 ${item.version}，${sourceLabel(item.source)}` }))} sortOptions={false} value={String(selected.version)} onChange={onChange} />
    <FolioVersionSnapshot revision={selected} catalog={catalog} catalogs={catalogs} records={records} />
  </div>
}

export function FolioVersionSnapshot({ revision: selected, catalog, catalogs, records }: {
  revision: RecordRevision; catalog: Catalog; catalogs: Catalog[]; records: FolioRecord[]
}) {
  const snapshotRows = [
    { key: '__code__', label: '编号', value: codeText(selected.code === null && selected.availability === undefined ? undefined : selected.code) },
    { key: '__availability__', label: '可用状态', value: availabilityText(selected.availability) },
    ...catalog.fields.map((field) => ({
      key: field.name,
      label: field.name,
      value: Object.hasOwn(selected.fields, field.name)
        ? valueText(selected.fields[field.name], true, field.name, catalog, catalogs, records)
        : '当时字段未记录',
    })),
  ]
  const columns: DataTableColumn<(typeof snapshotRows)[number]>[] = [
    { key: 'field', title: '字段', width: 'identity', isRowHeader: true, render: (row) => row.label },
    { key: 'value', title: '版本值', width: 'wide-content', render: (row) => row.value },
  ]
  return <>
      {selected.source === 'system-sync-status' ? <p className="folio-history__evidence">此版本记录同步状态更新。</p> : null}
      <p>记录时间：{formatDateTime(selected.createdAt, { timeZone: 'Asia/Shanghai' })}</p>
      <DataTable
        tableId="folio.record_versions"
        viewMode="compact"
        ariaLabel="版本资料快照"
        columns={columns}
        rowKey={(row) => row.key}
        rows={snapshotRows}
        stickyFirstColumn
        tableClassName="folio-history__table"
        viewportClassName="folio-history__table-wrap"
      />
  </>
}
