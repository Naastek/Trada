import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { type BootstrapPayload } from '../../../shared/types'
import { createBootstrap, installAppTestMocks, render } from '../../../tests/fixtures/appTestFixtures'
import { selectChoice } from '../../testChoice'

describe('FormDesk dispatch session continuity and standard ship-from warehouse selection', () => {
  let bootstrap: BootstrapPayload

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    bootstrap = {
      ...createBootstrap(),
      shipFromWarehouses: [
        {
          id: 'fl-xsy-sh',
          code: 'FL-000001',
          warehouseName: '星双耀上海大仓',
          region: '上海',
          groupId: 'grp-xsy',
          groupName: '星双耀',
          warehouseKind: 'xsy_port_warehouse',
        },
        {
          id: 'fl-factory-nj',
          code: 'FL-000002',
          warehouseName: '南侨嘉定工厂',
          region: '上海嘉定',
          groupId: 'grp-sup',
          groupName: '南侨集团',
          warehouseKind: 'supplier_factory',
        },
      ],
    }
    installAppTestMocks(bootstrap)
  })

  it('allows standard Folio ship-from warehouse selection alongside freeform input and carries a stable dispatchSessionId across pickup + delivery exports', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    // Select standard ship-from warehouse from Folio picker -> populates 提货仓
    selectChoice(screen.getByRole('combobox', { name: '选择发货大仓' }), 'fl-xsy-sh')
    expect(screen.getByLabelText('提货仓')).toHaveValue('星双耀上海大仓')

    // Freeform edits in 提货仓 remain fully compatible
    fireEvent.change(screen.getByLabelText('提货仓'), { target: { value: '自定义外仓临时提货' } })
    expect(screen.getByLabelText('提货仓')).toHaveValue('自定义外仓临时提货')
    selectChoice(screen.getByRole('combobox', { name: '选择发货大仓' }), 'fl-xsy-sh')
    expect(screen.getByLabelText('提货仓')).toHaveValue('星双耀上海大仓')

    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    fireEvent.change(screen.getByLabelText('原文识别'), {
      target: {
        value: `客户：塔斯汀
合同编号：UP-2026-001
日期：4月2日
起止地：上海-徐州
车号：沪A12345
车型：12.5米箱车
装运数量：100件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    fireEvent.change(screen.getByLabelText('提货仓'), { target: { value: '星双耀上海大仓' } })

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))
    await waitFor(() => {
      const exportCalls = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes('/api/document-export/pdf/'))
      expect(exportCalls).toHaveLength(2)
    })

    const exportCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).includes('/api/document-export/pdf/'))

    const sessionIds = exportCalls.map(([, init]) => JSON.parse(String(init?.body)).draft.dispatchSessionId)
    expect(sessionIds[0]).toMatch(/^[a-zA-Z0-9_-]{16,120}$/)
    expect(sessionIds[0]).toBe(sessionIds[1])

    // Next order starts with a fresh dispatchSessionId cleanly on second export
    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    fireEvent.change(screen.getByLabelText('原文识别'), {
      target: {
        value: `客户：塔斯汀
合同编号：UP-2026-002
日期：4月3日
起止地：上海-徐州
车号：沪A67890
车型：12.5米箱车
装运数量：200件
司机姓名：王五
电话：15376122556
身份证：372926198610073916
批次：20260102 200 袋`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))

    await waitFor(() => {
      const allExports = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes('/api/document-export/pdf/'))
      expect(allExports).toHaveLength(4)
    })

    const secondOrderCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).includes('/api/document-export/pdf/'))
      .slice(2)
    const nextSessionIds = secondOrderCalls.map(([, init]) => JSON.parse(String(init?.body)).draft.dispatchSessionId)
    expect(nextSessionIds[0]).toMatch(/^[a-zA-Z0-9_-]{16,120}$/)
    expect(nextSessionIds[0]).toBe(nextSessionIds[1])
    expect(nextSessionIds[0]).not.toBe(sessionIds[0])
  }, 15_000)
})
