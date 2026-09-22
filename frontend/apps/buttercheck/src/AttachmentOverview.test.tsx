import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import AttachmentOverview from './AttachmentOverview'
import { attachmentFields } from './attachmentFields'
import type { Material, Observation, Task } from './api'
function observation(fileId: string, value: string): Observation { return { field: 'batch', raw: value, value, evidence: { id: 'e1', fileId, page: 1, x: 1, y: 1, width: 10, height: 10, pageWidth: 100, pageHeight: 100, imageUrl: '/evidence', pageUrl: '/page' } } }
function fixture(): Task {
  const materials: Material[] = ['delivery', 'coa'].map((kind, index) => ({ id: `f${index}`, name: '同名附件.pdf', digest: `${index}`, mimeType: 'application/pdf', kind: kind as Material['kind'], status: 'ready', pages: 1, rows: [{ id: 'r1', batch: observation(`f${index}`, '00012345') }], observations: [], originalUrl: '/original' }))
  return { id: 't', name: 'internal', ownerId: 'u', revision: 1, createdAt: '', updatedAt: '', status: 'review', materials, batches: [{ id: 'b', number: '00012345', date: '', rowIds: ['r1'], candidates: [] }], checks: [{ id: 'c', batchId: 'b', field: 'batch', label: '批次号', status: 'consistent', message: '', sources: materials.map((m) => ({ ...m.rows[0].batch!, label: m.kind, fileId: m.id })) }], associations: [], corrections: [], audit: [], blockers: [] }
}
describe('attachment relationship table', () => {
 it('shows content values and stable attachment references despite identical filenames', () => {
  const task = fixture(); const rows = attachmentFields(task, task.materials[0])
  expect(rows[0]).toMatchObject({ relationships: ['A02 · coa'], status: '一致', batches: ['00012345'] })
  render(<AttachmentOverview task={task} busy={false} onOpen={vi.fn()} onRetry={vi.fn()} />)
  const table = screen.getByRole('table', { name: '附件与关联' })
  expect(within(table).getByText('A01 · 送货单')).toBeInTheDocument()
  expect(within(table).getByText('A02 · COA')).toBeInTheDocument()
  expect(within(table).getAllByText('00012345')).toHaveLength(2)
 })
 it('does not infer a relationship from a same batch or repeated evidence id in another file', () => {
  const task = fixture(); task.checks[0].sources = task.checks[0].sources.slice(1)
  expect(attachmentFields(task, task.materials[0])[0]).toMatchObject({ relationships: [], status: '待关联' })
 })
 it('preserves inactive, failed and unclassified attachments instead of presenting consistency', () => {
  const task = fixture(); task.materials[0].ignoredReason = '司机资料'
  expect(attachmentFields(task, task.materials[0])[0].status).toBe('不参与核对')
  task.materials[1].supersedes = 'f0'; delete task.materials[0].ignoredReason
  expect(attachmentFields(task, task.materials[0])[0].status).toBe('已被替换')
  task.materials[1].status = 'failed'; task.materials[1].rows = []
  expect(attachmentFields(task, task.materials[1])[0].status).toBe('处理失败')
  task.materials[1].status = 'ready'; task.materials[1].kind = 'other'
  expect(attachmentFields(task, task.materials[1])[0].status).toBe('未提取核心字段')
 })
 it('keeps conflicting and missing evidence visible even when another batch is consistent', () => {
  const task = fixture(); task.checks.push({ ...task.checks[0], id: 'c2', status: 'conflict' })
  expect(attachmentFields(task, task.materials[0])[0].status).toBe('不一致')
  task.checks[1].status = 'missing'
  expect(attachmentFields(task, task.materials[0])[0].status).toBe('缺少证据')
 })
 it('links driver text fields to the delivery source and its actual comparison state', () => {
  const task = fixture()
  const driverText: Material = { id: 'driver-text', name: '粘贴文字.txt', digest: 'driver', mimeType: 'text/plain', kind: 'driver', status: 'ready', pages: 0, rows: [], observations: [], originalUrl: '/original', textContent: '司机张三', supplementalFields: [{ label: '司机姓名', value: '张三', field: 'driverName' }] }
  const driverEvidence: Observation = { ...observation('f0', '张三'), field: 'driverName' }
  task.materials[0].driverObservations = [driverEvidence]
  task.materials.push(driverText)
  task.driverChecks = [{ id: 'driver-name', field: 'driverName', label: '司机姓名', status: 'conflict', message: '姓名不一致', sources: [{ fileId: 'f0', label: '送货单', raw: '李四', value: '李四', evidence: driverEvidence.evidence }, { fileId: 'driver-text', label: '文字资料', raw: '张三', value: '张三' }] }]
  expect(attachmentFields(task, driverText).find((row) => row.fieldLabel === '司机姓名')).toMatchObject({ relationships: ['A01 · 送货单'], status: '不一致', value: '张三' })
  expect(attachmentFields(task, task.materials[0]).find((row) => row.fieldLabel === '司机姓名')).toMatchObject({ relationships: ['A03 · 文字资料'], status: '不一致' })
 })
})
