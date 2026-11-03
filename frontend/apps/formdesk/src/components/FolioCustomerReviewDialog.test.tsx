import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { FolioCustomerReviewDialog } from './FolioCustomerReviewDialog'
import type { FolioCatalogPayload } from './folioCatalog'

const group = { id: 'group', kind: 'groups', code: 'FG-001', version: 1, availability: 'available', fields: { 集团名称: 'QA 集团' } }
const entity = { id: 'entity', kind: 'entities', code: 'FE-001', version: 2, availability: 'available', fields: { 全名: 'QA 公司', 税号: 'QA-TAX', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' } }
const customer = { id: 'customer', name: 'QA 集团', shortName: 'QA' }
afterEach(() => vi.unstubAllGlobals())
function setup(pending = false) {
  const onReviewed = vi.fn(); const onClose = vi.fn()
  const catalog: FolioCatalogPayload = { records: [group, entity, { ...entity, id: 'supplier', fields: { ...entity.fields, 全名: '供应商公司', 往来角色: ['供应商'] } }], boundRecordIds: ['group'], bindings: [{ sourceRecordId: 'customer', folioRecordId: 'group' }], pendingBindings: pending ? [{ sourceRecordId: 'customer', folioRecordId: 'entity', legacyGroupId: 'group' }] : [] }
  render(<FolioCustomerReviewDialog group={group} customer={customer} catalog={catalog} onClose={onClose} onReviewed={onReviewed} />)
  return { onReviewed, onClose }
}
it('requires a concrete company and confirmation, then reports the actual saved record', async () => {
  const fetcher = vi.fn(async () => Response.json({ record: { ...customer, name: 'QA 公司' } }))
  vi.stubGlobal('fetch', fetcher)
  const f = setup()
  expect(screen.getByRole('button', { name: '确认关联' })).toBeDisabled()
  await userEvent.click(screen.getByRole('combobox', { name: '对应公司' }))
  expect(screen.queryByRole('option', { name: /供应商公司/ })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('option', { name: 'QA 公司（FE-001）' }))
  expect(screen.getByText('QA-TAX')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '确认关联' })).toBeDisabled()
  await userEvent.click(screen.getByRole('checkbox', { name: '已核对合同或开票资料，这条客户记录对应所选公司' }))
  await userEvent.click(screen.getByRole('button', { name: '确认关联' }))
  await waitFor(() => expect(f.onReviewed).toHaveBeenCalledWith({ ...customer, name: 'QA 公司' }))
  expect(fetcher).toHaveBeenCalledWith('/trada/formdesk/api/folio-customer-reviews', expect.objectContaining({ method: 'POST', body: JSON.stringify({ sourceRecordId: 'customer', legacyGroupId: 'group', folioRecordId: 'entity', recordVersion: 2, expectedSource: { name: 'QA 集团', shortName: 'QA' }, confirmed: true }) }))
  expect(f.onClose).toHaveBeenCalledOnce()
})

it('keeps a failed review open for retry and never reports false success', async () => {
  const fetcher = vi.fn(async () => Response.json({ message: '公司资料已变化，请刷新后重新核对' }, { status: 409 }))
  vi.stubGlobal('fetch', fetcher)
  const f = setup(true)
  expect(screen.getByRole('combobox', { name: '对应公司' })).toBeDisabled()
  expect(screen.getByText('上次核对尚未完成，请继续确认所选公司。')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('checkbox', { name: '已核对合同或开票资料，这条客户记录对应所选公司' }))
  await userEvent.click(screen.getByRole('button', { name: '确认关联' }))
  expect(await screen.findByText('公司资料已变化，请刷新后重新核对')).toBeInTheDocument()
  expect(f.onReviewed).not.toHaveBeenCalled()
  expect(f.onClose).not.toHaveBeenCalled()
  fetcher.mockImplementation(async () => Response.json({ record: { ...customer, name: 'QA 公司' } }))
  await userEvent.click(screen.getByRole('button', { name: '确认关联' }))
  await waitFor(() => expect(f.onReviewed).toHaveBeenCalledOnce())
})

it('requires renewed confirmation when the periodically refreshed company version changes', async () => {
  const onReviewed = vi.fn(); const onClose = vi.fn()
  const catalog: FolioCatalogPayload = { records: [group, entity], boundRecordIds: ['group'], pendingBindings: [{ sourceRecordId: 'customer', folioRecordId: 'entity', legacyGroupId: 'group' }] }
  const view = render(<FolioCustomerReviewDialog group={group} customer={customer} catalog={catalog} onClose={onClose} onReviewed={onReviewed} />)
  await userEvent.click(screen.getByRole('checkbox', { name: '已核对合同或开票资料，这条客户记录对应所选公司' }))
  expect(screen.getByRole('button', { name: '确认关联' })).toBeEnabled()
  view.rerender(<FolioCustomerReviewDialog group={group} customer={customer} catalog={{ ...catalog, records: [group, { ...entity, version: 3, fields: { ...entity.fields, 税号: 'CHANGED' } }] }} onClose={onClose} onReviewed={onReviewed} />)
  expect(screen.getByRole('button', { name: '确认关联' })).toBeDisabled()
  expect(screen.getByText('资料已更新，请重新核对公司信息并确认。')).toBeInTheDocument()
  expect(screen.getByText('CHANGED')).toBeInTheDocument()
})
