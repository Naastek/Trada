import { ScrollArea } from '@trada/ui/scrollArea'
import { TextAction } from '@trada/ui/controls'
import { Panel } from '@trada/ui/surfaces'
import { TableEmptyState } from '@trada/ui/table'
import type { Material, Task } from './api'
import './attachment-overview.css'
import { attachmentFields } from './attachmentFields'

const kindLabels = { delivery: '送货单', quarantine: '检验检疫证明', coa: 'COA', customs: '报关单', seals: '铅封照片', driver: '司机信息', other: '待匹配资料' }
type Props = { task: Task; busy: boolean; onOpen: (material: Material) => void; onRetry: (material: Material) => void }
export default function AttachmentOverview({ task, busy, onOpen, onRetry }: Props) {
  return <Panel title="附件与关联" hint={`${task.materials.length} 份资料`}><ScrollArea className="butter-attachment-scroll-scroll-area" viewportClassName="butter-attachment-scroll table-viewport"  viewportProps={{ "role": "region", "aria-label": "附件字段与关联关系", "tabIndex": 0 }}><table className="data-table butter-attachment-table" aria-label="附件与关联"><thead><tr><th scope="col">资料</th><th scope="col">提供字段</th><th scope="col">原文</th><th scope="col">关联资料</th><th scope="col">核对情况</th></tr></thead><tbody>{task.materials.length ? task.materials.map((material, index) => {
    const rows = attachmentFields(task, material)
    return rows.map((row, rowIndex) => <tr key={`${material.id}:${rowIndex}`}>{rowIndex === 0 ? <th scope="rowgroup" rowSpan={rows.length}><strong>A{String(index + 1).padStart(2, '0')}，{kindLabels[material.kind]}</strong><TextAction disabled={busy} onClick={() => onOpen(material)}>{material.name}</TextAction>{material.error ? <span className="butter-attachment-note">{material.error} <TextAction disabled={busy} onClick={() => onRetry(material)}>重试</TextAction></span> : null}</th> : null}<td className="butter-attachment-field">{row.fieldLabel}</td><td className="butter-attachment-value">{(row.value ?? row.observation?.raw) || '—'}{row.observation && row.observation.raw !== row.observation.value ? <small>用于比对：{row.observation.value || '未识别'}</small> : null}</td><td className="butter-attachment-relations">{row.relationships.length ? row.relationships.map((relation) => <span key={relation}>{relation}</span>) : '—'}</td><td className="butter-attachment-status"><span className={row.status === '一致' ? 'butter-relation-ok' : 'butter-relation-pending'}>{row.status}</span></td></tr>)
  }) : <TableEmptyState colSpan={5} title="尚未上传资料" />}</tbody></table></ScrollArea></Panel>
}
