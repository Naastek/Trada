import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { useState } from 'react'
import { DocumentPreview, type PreviewFieldValues } from './components/DocumentPreview'
import { createBlankDraftValues } from '../shared/draftModel'
import { resolveDocument } from '../shared/documentResolver'
import { applyAutomaticSigningLayers } from '../shared/signingLayers'
import { type BootstrapPayload, type SignatureLayerState } from '../shared/types'
import { selectChoice } from './testChoice'
import { render, createBootstrap, installAppTestMocks, appStyles, appSource, workspaceSource, appEntrySource, toastEventsSource, sharedShellStyles, sharedInputStyles } from '../tests/fixtures/appTestFixtures'

describe('App', () => {
  let bootstrap: BootstrapPayload

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    bootstrap = createBootstrap()
    installAppTestMocks(bootstrap)
  })

function createPreviewFixture(signatureLayers?: SignatureLayerState) {
  const draftValues = createBlankDraftValues(bootstrap, new Date('2026-04-29T00:00:00+08:00'))
  const resolvedSignatureLayers =
    signatureLayers ?? applyAutomaticSigningLayers(bootstrap, draftValues)

  return {
    draftValues,
    signatureLayers: resolvedSignatureLayers,
    resolved: resolveDocument(bootstrap, draftValues, resolvedSignatureLayers),
  }
}

  it('opens the usable draft workbench after bootstrap', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(screen.getAllByText('制单').length).toBeGreaterThan(0)
    const exportButton = screen.getByRole('button', { name: '制单导出' })
    expect(screen.getByRole('group', { name: '制单工具' })).toContainElement(exportButton)
    expect(container.querySelector('.draft-floating-export')).toBeNull()
    expect(container.querySelector('.workspace-header__actions')).toBeNull()
    expect(screen.getByLabelText('原文识别')).toBeInTheDocument()
    expect(screen.getByText('提货委托书（汽车自提）')).toBeInTheDocument()
    expect(screen.getByText('公司公章及合同章有效，个人客户须签字并按手印。')).toBeInTheDocument()
    expect(screen.queryByText(/血印鉴/)).not.toBeInTheDocument()
  })

  it('keeps the effective FormDesk role primary and renders a PassAuth label as a remark', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(
        JSON.stringify({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            roleLabel: '制单审核',
          },
        }),
        { status: 200 },
      )
    ))

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: '用户菜单' }))
    const userMenu = screen.getByRole('menu', { name: '用户菜单' })
    expect(userMenu.querySelector('.sidebar-user-menu__metadata')).toHaveTextContent(/^系统管理员备注：制单审核$/)
    expect(userMenu.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^系统管理员$/)
    expect(userMenu.querySelector('.sidebar-user-menu__remark')).toHaveTextContent(/^备注：制单审核$/)
  })

  it('gives the FormDesk platform-administrator marker precedence over the local role', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(
        JSON.stringify({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            role: 'user',
            roleLabel: '制单审核',
            modulePermissions: {
              mode: 'role-defaults-plus-overrides',
              role: 'admin',
              locked: true,
              defaultPermissionKeys: [],
              overrides: { allow: [], deny: [] },
              effectivePermissionKeys: [],
            },
          },
        }),
        { status: 200 },
      )
    ))

    const { container } = render(<App />)
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: '用户菜单' }))
    const userMenu = screen.getByRole('menu', { name: '用户菜单' })
    expect(userMenu.querySelector('.sidebar-user-menu__metadata')).toHaveTextContent(/^系统管理员备注：制单审核$/)
    expect(userMenu.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^系统管理员$/)
    expect(userMenu.querySelector('.sidebar-user-menu__remark')).toHaveTextContent(/^备注：制单审核$/)
  })

  it.each(['admin', ' ADMIN ', '管理员', '平台管理员', '  '])('suppresses redundant sidebar role remark %j', async (remark) => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(
        JSON.stringify({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            role: 'user',
            roleLabel: remark,
            modulePermissions: {
              mode: 'role-defaults-plus-overrides',
              role: 'admin',
              locked: true,
              defaultPermissionKeys: [],
              overrides: { allow: [], deny: [] },
              effectivePermissionKeys: [],
            },
          },
        }),
        { status: 200 },
      )
    ))

    const { container } = render(<App />)
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: '用户菜单' }))
    const userMenu = screen.getByRole('menu', { name: '用户菜单' })
    expect(userMenu).not.toHaveTextContent('备注：')
    expect(within(userMenu).getByText('系统管理员')).toBeInTheDocument()
  })

  it('shows draft completion status and jumps to the first missing field', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '制单检查' }))
    const completion = await screen.findByRole('dialog', { name: '制单完成度' })
    expect(completion).not.toHaveTextContent(/待补全/)
    expect(within(screen.getByRole('group', { name: '制单工具' })).getByRole('status', { name: /缺少 \d+ 项必填信息/ })).toHaveTextContent(/^\d+$/)

    await userEvent.click(screen.getByRole('button', { name: '定位第一个缺失字段' }))

    expect(screen.getByLabelText('合同编号')).toHaveFocus()
  })

  it('列出缺失抬头并分别定位，不把必填混称为建议', async () => {
    bootstrap.customerHeaderDefaults = {}
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '制单检查' }))
    const completion = screen.getByRole('dialog', { name: '制单完成度' })
    expect(completion).toHaveTextContent(/必填未完成 \d+ 项/)
    for (const label of ['提货抬头', '送货抬头']) {
      await userEvent.click(within(completion).getByRole('button', { name: `补填${label}` }))
      expect(screen.getByLabelText(label)).toHaveFocus()
    }
    expect(within(completion).getByLabelText('建议补充（不影响导出）')).not.toHaveTextContent('抬头')
    expect(screen.getByRole('button', { name: '制单导出' })).toBeDisabled()
  })

  it('两辆实车和空白占位只要求补选抬头，补齐后可导出', async () => {
    bootstrap.customerHeaderDefaults = {}
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    for (const index of [1, 2]) {
      fireEvent.change(screen.getByLabelText(`第${index}车原文识别`), { target: {
        value: `合同编号：UP-2026-001\n起止地：测试提货仓-测试收货仓\n车号：苏A1000${index}\n司机姓名：测试司机${index}\n装运数量：20件`,
      } })
    }
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    await userEvent.click(screen.getByRole('button', { name: '展开第2车明细' }))
    for (const index of [1, 2]) {
      selectChoice(await screen.findByLabelText(`第${index}车货物1产品`), 'product-butter')
    }
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    fireEvent.change(screen.getByLabelText('收货人'), { target: { value: '测试收货员' } })
    await userEvent.click(screen.getByRole('button', { name: '制单检查' }))
    const completion = screen.getByRole('dialog', { name: '制单完成度' })
    expect(completion).toHaveTextContent('必填未完成 2 项')
    for (const label of ['提货抬头', '送货抬头']) {
      selectChoice(screen.getByLabelText(label), 'service-giverny')
    }
    await waitFor(() => expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))).toBe(true))
  })

  it('highlights and focuses missing receiving contact fields consistently', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toBeEnabled())
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    fireEvent.change(screen.getByLabelText('提货日期'), { target: { value: '2026-05-01' } })
    for (const [label, value] of [['提货仓', '验收提货仓'], ['收货仓', '验收收货仓'], ['收货人', '验收收货人']]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
    fireEvent.change(screen.getByPlaceholderText('车号'), { target: { value: '苏A12345' } })
    fireEvent.change(screen.getByPlaceholderText('司机'), { target: { value: '验收司机' } })

    await userEvent.click(screen.getByRole('button', { name: '制单检查' }))
    for (const [label, value] of [['收货电话', '13800000000'], ['收货地址', '验收地址']]) {
      const input = screen.getByLabelText(label)
      expect(input.closest('.field')).toHaveClass('field--optional')
      expect(input.closest('.field')).not.toHaveClass('field--missing')
      expect(screen.getByRole('button', { name: `${label}：/` })).toHaveClass('paper-field-button--optional')
      await userEvent.click(screen.getByRole('button', { name: '定位第一个缺失字段' }))
      expect(input).toHaveFocus()
      fireEvent.change(input, { target: { value } })
      expect(input.closest('.field')).not.toHaveClass('field--optional')
      expect(screen.getByRole('button', { name: `${label}：${value}` })).not.toHaveClass('paper-field-button--optional')
    }
  })

  it('does not expose local credentials when authentication is required', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(JSON.stringify({ message: '请先登录' }), { status: 401 })
    ))

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.queryByLabelText('用户名')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('密码')).not.toBeInTheDocument()
  })

  it('uses the shared notification provider through a FormDesk-owned event adapter', () => {
    expect(appEntrySource).toContain("import { ToastProvider } from '@trada/ui/toast'")
    expect(appEntrySource).toContain("import '@trada/ui/toast.css'")
    expect(appEntrySource).toContain('<ToastProvider eventName={FORMDESK_TOAST_EVENT}>')
    expect(toastEventsSource).toContain("FORMDESK_TOAST_EVENT = 'formdesk:toast'")
    expect(toastEventsSource).toContain('createToastDispatcher(FORMDESK_TOAST_EVENT)')
    expect(appSource).toContain('dispatchFormDeskToast(text, tone)')
    expect(appSource).not.toContain('setToast(')
    expect(appStyles).not.toContain('.toast {')
  })

  it('does not trigger beforeunload or exit confirmation when the draft is blank and untouched', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnloadEvent)
    expect(beforeUnloadEvent.defaultPrevented).toBe(false)

    await userEvent.click(screen.getByRole('button', { name: '印章与签名' }))
    expect(screen.queryByRole('dialog', { name: '放弃未保存的制单内容？' })).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '印章与签名' })).toBeInTheDocument()
  })

  it('does not trigger beforeunload or exit confirmation when switching views or leaving with draft edits, and preserves draft in sessionStorage', async () => {
    const firstRender = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByLabelText('上游公司')).not.toHaveTextContent('星双耀')
    expect(screen.getByLabelText('提货日期')).toHaveValue('')
    expect(screen.getByLabelText('发货日期')).toHaveValue('')
    expect(screen.getByLabelText('到货日期')).toHaveValue('')
    expect(screen.getByLabelText('填表日期')).not.toHaveValue('')

    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')
    await userEvent.type(screen.getByLabelText('原文识别'), '起止地：青岛-徐州')
    fireEvent.change(screen.getByLabelText('提货日期'), { target: { value: '2026-05-01' } })
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-05-02')

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeUnloadEvent)
    expect(beforeUnloadEvent.defaultPrevented).toBe(false)
    expect(window.confirm).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))
    expect(screen.queryByRole('dialog', { name: '放弃未保存的制单内容？' })).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '往来主体' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '制单台' }))
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(screen.getByLabelText('提货仓')).toHaveValue('青岛')
    expect(screen.getByLabelText('原文识别')).toHaveValue('起止地：青岛-徐州')
    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-05-01')
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-05-02')

    // Simulate switching to another Trada app and returning in the same browser tab.
    firstRender.unmount()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(screen.getByLabelText('提货仓')).toHaveValue('青岛')
    expect(screen.getByLabelText('原文识别')).toHaveValue('起止地：青岛-徐州')
    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-05-01')
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-05-02')
  })

  it('uses the compact layout with collapsible sidebar and bottom preview', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(screen.queryByText('新单工具')).not.toBeInTheDocument()
    expect(screen.queryByText('制单工具 1.0')).not.toBeInTheDocument()
    expect(screen.queryByText('固定 4 行')).not.toBeInTheDocument()
    expect(sharedShellStyles).toContain('grid-template-columns: var(--sidebar-width) minmax(0, 1fr);')
    expect(container.querySelector('.draft-info-panel .draft-document-grid .form-grid')).toHaveClass('form-grid--compact')
    expect(container.querySelector('.arrival-date-fields .date-input__field')).toHaveAttribute('aria-label', '到货日期')
    expect(container.querySelector('.draft-top')).toContainElement(
      screen.getByRole('heading', { name: '自动识别' }),
    )
    expect(screen.queryByRole('heading', { name: '原文识别' })).not.toBeInTheDocument()
    expect(container.querySelector('.draft-top')).toContainElement(
      screen.getByRole('heading', { name: '提货单信息' }),
    )
    expect(container.querySelector('.draft-top__right')).toContainElement(
      screen.getByRole('heading', { name: '送货单信息' }),
    )
    expect(screen.getByRole('heading', { name: '提货单信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '送货单信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '产品和运输信息' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '基本信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '收货信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '运输信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '其他信息' })).not.toBeInTheDocument()
    expect(appStyles).toContain('.document-info-group + .document-info-group')
    expect(appStyles).toContain('border-top: 1px solid var(--color-divider);')
    expect(appStyles).toContain('.document-info-group h3::before')
    expect(appStyles).not.toContain('.document-info-group h3::after')
    expect(appStyles).not.toContain('background: rgba(238, 246, 251, 0.54);')
    expect(appStyles).not.toContain('data-theme')
    expect(container.querySelector('.draft-preview')).toContainElement(
      container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement,
    )
    expect(screen.queryByRole('button', { name: '新增抬头' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新增产品' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('上游公司')).not.toHaveTextContent('星双耀')
    expect(screen.getByLabelText('合同编号')).toBeInTheDocument()
    expect(screen.getByLabelText('合同编号').closest('.field')).toHaveClass('field--missing')
    expect(screen.queryByLabelText('上游采购合同编号')).not.toBeInTheDocument()
    expect(screen.getByLabelText('下游销售合同编号')).toBeInTheDocument()
    expect(screen.getByLabelText('发货日期')).toBeInTheDocument()
    expect(screen.getByLabelText('提货仓')).toHaveValue('')
    expect(screen.getByLabelText('收货仓')).toHaveValue('')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).toHaveClass('field--optional')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).not.toHaveClass('field--missing')
    expect(screen.getByPlaceholderText('备注')).toHaveValue('')
    expect(screen.queryByLabelText('负责人签字')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('联系电话')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('负责人联系电话')).not.toBeInTheDocument()
    expect(appStyles).toContain('.draft-raw-panel .panel-heading')
    expect(appStyles).toContain('grid-template-columns: minmax(260px, 0.36fr) minmax(500px, 1fr);')
    expect(appStyles).toContain('grid-template-columns: minmax(0, 1fr) auto;')
    expect(appStyles).toContain('justify-self: start;')
    expect(appStyles).toContain('.recognition-action-stack')
    expect(appStyles).toContain('.recognition-action-stack--multiline')
    expect(appStyles).toContain('.recognition-cargo-input__copy')
    expect(appStyles).toContain('grid-template-columns: repeat(2, minmax(118px, 1fr));')
    expect(appStyles).toMatch(/\.recognition-action-stack\s*\{[^}]*grid-template-rows:\s*minmax\(var\(--trada-control-height\), auto\);/)
    expect(appStyles).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(appStyles).not.toContain('grid-template-columns: repeat(2, minmax(76px, 1fr));')
    expect(appStyles).toContain('container: draft-workspace / inline-size;')
    expect(appStyles).toContain('@container draft-workspace (max-width: 780px)')
    expect(appStyles).toContain('@container draft-raw-panel (max-width: 640px)')
    expect(appStyles).not.toContain('@container draft-workspace (max-width: 1320px)')
    expect(appStyles).not.toContain('.draft-floating-export')
    expect(appStyles).not.toContain('.draft-floating-signing-trigger')

    const collapseButton = screen.getByRole('button', { name: '收起导航' })
    expect(collapseButton).toHaveClass('sidebar-collapse-button')
    expect(collapseButton.querySelector('svg')).toHaveClass('lucide-chevron-left')
    // FormDesk's shell (incl. the collapse control) comes from the shared @trada/ui AppShell;
    // the runtime assertions above prove the collapse button still renders correctly.
    expect(appSource).toContain('<AppShell')
    expect(appSource).not.toContain('PanelLeftClose')
    expect(appSource).not.toContain('PanelLeftOpen')
    expect(sharedShellStyles).toContain('.sidebar-collapse-button')
    expect(sharedShellStyles).toContain('width: 34px;')
    expect(sharedShellStyles).toContain('height: 34px;')

    await userEvent.click(collapseButton)

    expect(container.querySelector('.app-shell--sidebar-collapsed')).toBeInTheDocument()
    const expandButton = screen.getByRole('button', { name: '展开导航' })
    expect(expandButton).toHaveClass('sidebar-collapse-button')
    expect(expandButton.querySelector('svg')).toHaveClass('lucide-chevron-right')
  })

  it('pins recognition card content to the start of a stretched draft column', () => {
    expect(appStyles).toContain('.draft-raw-panel {\n  container: draft-raw-panel / inline-size;\n  display: grid;\n  grid-template-rows: auto minmax(0, 1fr);\n  min-height: 0;\n}')
    expect(appStyles).toContain('.multi-recognition-list {\n  min-width: 0;\n  min-height: 0;\n  display: grid;\n  gap: 8px;\n  align-content: start;\n  overflow: auto;\n}')
    expect(appStyles).toContain('.multi-recognition-list:has(> :only-child) {\n  grid-template-rows: minmax(0, 1fr);\n}')
    expect(appStyles).toContain('align-content: start;')
    expect(appStyles).toContain('.multi-recognition-list:has(> :only-child) .multi-recognition-card {\n  min-height: 0;\n  height: 100%;\n  grid-template-rows: auto minmax(0, 1fr);\n  align-content: stretch;\n}')
    expect(appStyles).toContain('.multi-recognition-card__header {\n  min-width: 0;\n  align-self: start;')
    expect(appStyles).toContain('grid-auto-rows: minmax(min-content, 1fr);')
    expect(appStyles).toContain('.multi-recognition-list:has(> :only-child) .recognition-cargo-input {\n  min-height: 0;\n  grid-template-rows: auto minmax(0, 1fr);\n}')
  })

  it('uses compact automatic recognition controls with a visible recognize icon', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByRole('heading', { name: '自动识别' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '复制模板' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '复制当前模板' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '复制模板' }).parentElement).toHaveClass('recognition-action-stack')

    const recognizeButton = screen.getByRole('button', { name: '识别填入' })
    expect(recognizeButton.parentElement).toHaveClass('recognition-action-stack')
    expect(recognizeButton.firstElementChild?.tagName.toLowerCase()).toBe('svg')
  })

  it('keeps the draft workspace split until the narrow content breakpoint', () => {
    expect(appStyles).toContain('grid-template-columns: minmax(260px, 0.36fr) minmax(500px, 1fr);')
    expect(appStyles).toContain('@container draft-workspace (max-width: 780px)')
    expect(appStyles).not.toContain('@container draft-workspace (max-width: 1320px)')
    expect(appStyles).toContain('@container draft-raw-panel (max-width: 640px)')
    expect(appStyles).toContain('container: draft-lines-panel / inline-size;')
    expect(appStyles).toContain('@container draft-lines-panel (max-width: 640px)')
    expect(appStyles).toContain('grid-template-columns: minmax(0, 1fr) auto;')
    expect(appStyles).toContain('justify-self: start;')
    expect(appStyles).toContain('grid-template-columns: repeat(2, minmax(118px, 1fr));')
    expect(appStyles).toMatch(/@container draft-raw-panel \(max-width: 640px\)[\s\S]*?\.recognition-action-stack\s*\{[^}]*grid-template-rows:\s*minmax\(var\(--trada-control-height\), auto\);/)
  })

  it('keeps nested work areas and narrow-screen tables in their original row structure', () => {
    expect(appStyles).not.toContain('signing-preset-card')
    expect(appStyles).toContain('.signing-preset-item')
    expect(appStyles).toContain('border-bottom: 1px solid var(--color-border-subtle);')
    expect(appStyles).not.toMatch(/\.data-table,\s*\.data-table thead,\s*\.data-table tbody,[\s\S]*?display:\s*block/)
    expect(workspaceSource).toContain('viewportClassName="settings-table-viewport"')
    expect(appStyles).toContain('background: transparent;')
  })

  it('offers a mobile menu with every navigation destination', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(mobileNavigation).getByRole('button', { name: '往来主体' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '印章与签名' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '偏好设置' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: 'FormDesk 设置' })).toBeInTheDocument()

    await userEvent.click(within(mobileNavigation).getByRole('button', { name: '往来主体' }))

    expect(await screen.findByRole('heading', { name: '往来主体' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })

  it('defines mobile-safe layout rules for headers, tables and signing settings', () => {
    expect(sharedShellStyles).toContain('grid-auto-rows: max-content;')
    expect(sharedShellStyles).toContain('align-content: start;')
    expect(appStyles).not.toMatch(/\.mobile-header\s*\{[^}]*z-index:/s)
    expect(appStyles).not.toMatch(/\.modal-backdrop\s*\{[^}]*z-index:/s)
    expect(appStyles).toContain('.settings-form-panel--signing')
    expect(appStyles).toContain('max-height: none;')
    expect(appStyles).toContain('.data-table__actions .table-action')
    expect(appStyles).toContain('.signing-preset-item__actions .table-action')
    expect(appStyles).toContain('grid-template-columns: repeat(3, minmax(0, 1fr));')
  })

  it('keeps mobile form controls at iOS-safe text size to prevent focus zoom', () => {
    expect(sharedInputStyles).toMatch(/@media \(max-width: 1023px\) \{[\s\S]*\.field input,[\s\S]*\.field textarea,[\s\S]*\.trada-search-field__input,[\s\S]*\.date-input__field\s*\{[\s\S]*font-size: 16px;/)
    expect(appStyles).toMatch(/\.line-item input,[\s\S]*\.line-item textarea,[\s\S]*\.raw-input,[\s\S]*\.paper-field-input,[\s\S]*\.paper-field-select\s*\{[\s\S]*font-size: 16px;/)
    expect(appStyles).not.toMatch(/\.field input,[\s\S]*\.choice-select-trigger\s*\{[\s\S]*font-size: 16px;/)
  })

  it('starts blank and applies customer header defaults only after selecting a customer while allowing manual edits', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            customerHeaderDefaults: { 'customer-zhengxin': { pickupServiceCompanyId: 'service-nanjing-hengwei', deliveryServiceCompanyId: 'service-hengwei-shichuang' } },
            currentUser: {
              ...bootstrap.currentUser,
              id: 'user-lizizhao',
              username: 'lizizhao',
              role: 'user',
              name: '李子钊',
              customerIds: ['customer-zhengxin', 'customer-tastient'],
            },
            masterData: {
              ...bootstrap.masterData,
              customers: [
                ...bootstrap.masterData.customers,
                {
                  id: 'customer-zhengxin',
                  name: '正新集团',
                  shortName: '正新',
                  pickupServiceCompanyId: 'service-nanjing-hengwei',
                  deliveryServiceCompanyId: 'service-hengwei-shichuang',
                },
              ],
              serviceCompanies: [
                ...bootstrap.masterData.serviceCompanies,
                {
                  id: 'service-nanjing-hengwei',
                  name: '南京恒伟供应链管理有限公司',
                  shortName: '南京恒伟',
                },
                {
                  id: 'service-hengwei-shichuang',
                  name: '恒伟实创（上海）食品科技有限公司',
                  shortName: '恒伟实创',
                },
              ],
            },
            documentDefaults: {
              operatorName: '李子钊',
              operatorPhone: '',
            },
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByRole('combobox', { name: '提货抬头' })).not.toHaveTextContent('南京恒伟')
    expect(screen.getByRole('combobox', { name: '送货抬头' })).not.toHaveTextContent('恒伟实创')
    expect(screen.getByRole('combobox', { name: '客户' })).not.toHaveTextContent('正新')

    selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-zhengxin')
    expect(screen.getByRole('combobox', { name: '提货抬头' })).toHaveTextContent('南京恒伟')
    expect(screen.getByRole('combobox', { name: '送货抬头' })).toHaveTextContent('恒伟实创')

    selectChoice(screen.getByRole('combobox', { name: '提货抬头' }), 'service-giverny')
    selectChoice(screen.getByRole('combobox', { name: '送货抬头' }), 'service-giverny')
    await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toBeEnabled())
    selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-tastient')
    expect(screen.queryByRole('button', { name: '切换并应用默认' })).not.toBeInTheDocument()

    expect(screen.getByRole('combobox', { name: '提货抬头' })).toHaveTextContent('吉维尼')
    expect(screen.getByRole('combobox', { name: '送货抬头' })).toHaveTextContent('吉维尼')
    expect(screen.getByRole('combobox', { name: '客户' })).toHaveTextContent('塔斯汀（塔斯汀餐饮管理有限公司）')
  })

  it('renders the original formal document preview with editable paper hints', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(container.querySelector('.paper-sheet.pickup-sheet')).toBeInTheDocument()
    expect(container.querySelector('.paper-sheet.delivery-sheet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提货单第1行产品：点击选择' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提货单第2行车牌号：点击填写' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提货单第5行车牌号：点击填写' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '送货单第2行备注：点击填写' })).toBeInTheDocument()
    const lineEditor = container.querySelector('.draft-lines-panel') as HTMLElement
    const lineEditorScope = within(lineEditor)
    expect(lineEditorScope.getByRole('heading', { name: '产品和运输信息' })).toBeInTheDocument()
    expect(lineEditorScope.getByLabelText('产品')).toBeInTheDocument()
    const lineItems = lineEditor.querySelectorAll('.line-item')
    expect(lineItems).toHaveLength(1)
    expect(lineItems[0]).toHaveClass('line-item--expanded')
    expect(lineEditorScope.getByRole('button', { name: '收起第1车明细' })).toHaveAttribute('aria-expanded', 'true')
    expect(lineEditorScope.getAllByPlaceholderText('车号')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('司机')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('提货吨数')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('送货吨数')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('提货件数')).toHaveLength(1)
    expect(lineEditorScope.getAllByPlaceholderText('送货件数')).toHaveLength(1)
    expect(within(lineItems[0] as HTMLElement).getByRole('group', { name: '第1车货物' })).toBeInTheDocument()
    expect(within(lineItems[0] as HTMLElement).queryByRole('button', { name: '选择第1车产品' })).not.toBeInTheDocument()
    const deliveryDetailHeader = container.querySelector('.delivery-sheet__detail thead')?.textContent ?? ''
    expect(container.querySelectorAll('.delivery-sheet__detail tbody tr:not(.delivery-sheet__total-row)')).toHaveLength(5)
    expect(deliveryDetailHeader).toContain('送货吨数')
    expect(deliveryDetailHeader).toContain('送货件数')
    expect(deliveryDetailHeader).toContain('批次')
    expect(deliveryDetailHeader).not.toContain('铅封号')
    expect(deliveryDetailHeader).not.toContain('司机')
    expect(deliveryDetailHeader).not.toContain('车型')
    expect(deliveryDetailHeader).not.toContain('车号')
    expect(deliveryDetailHeader).not.toContain('司机电话')
    expect(deliveryDetailHeader).toContain('备注')
    expect(deliveryDetailHeader).not.toContain('身份证')
    const pickupDetailHeader = container.querySelector('.pickup-sheet__table thead')?.textContent ?? ''
    expect(pickupDetailHeader).toContain('批次')
    expect(screen.getByRole('button', { name: '提货单第1行批次：点击填写' })).toBeInTheDocument()
    expect(screen.getByText('发运信息')).toBeInTheDocument()
    expect(container.querySelector('.delivery-sheet__meta--transport')).not.toBeInTheDocument()
    expect(container.querySelector('.delivery-sheet')).not.toHaveTextContent('司机身份证')
  })

  it('edits a recognized delivery quantity directly inside the document preview', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.type(screen.getByLabelText('原文识别'), '装运数量：1875件')
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    const preview = within(screen.getByRole('region', { name: '单据预览' }))
    await userEvent.click(preview.getByRole('button', { name: '送货单第1行送货件数：1875' }))

    const previewQuantity = preview.getByRole('textbox', { name: '快速填写-送货单第1行送货件数' })
    await userEvent.clear(previewQuantity)
    await userEvent.type(previewQuantity, '1666')
    await userEvent.tab()

    expect(within(container.querySelector('.draft-lines-panel') as HTMLElement).getByPlaceholderText('送货件数')).toHaveValue('1666')
    expect(preview.getByRole('button', { name: '送货单第1行送货件数：1666' })).toBeInTheDocument()
  })

  it('edits a delivery remark directly inside the document preview', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const preview = within(screen.getByRole('region', { name: '单据预览' }))
    await userEvent.click(preview.getByRole('button', { name: '送货单第1行备注：点击填写' }))

    const previewRemark = preview.getByRole('textbox', { name: '快速填写-送货单第1行备注' })
    await userEvent.type(previewRemark, '随货 COA 本车实装194件，需要换纸箱2个')
    await userEvent.tab()

    const remarkButton = preview.getByRole('button', { name: '送货单第1行备注：随货 COA 本车实装194件，需要换纸箱2个' })
    expect(remarkButton.closest('td')).toHaveClass('paper-cell--wrap')
    expect(container.querySelector('.pickup-sheet')).not.toHaveTextContent('随货 COA 本车实装194件，需要换纸箱2个')
  })

  it('edits a recognized delivery quantity inside the enlarged document preview', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const lineEditor = within(container.querySelector('.draft-lines-panel') as HTMLElement)
    await userEvent.type(lineEditor.getByPlaceholderText('送货件数'), '1875')
    await userEvent.click(screen.getByRole('button', { name: '放大送货单预览' }))

    const dialog = within(screen.getByRole('dialog', { name: '送货单放大审阅' }))
    await userEvent.click(dialog.getByRole('button', { name: '送货单第1行送货件数：1875' }))
    const previewQuantity = dialog.getByRole('textbox', { name: '快速填写-送货单第1行送货件数' })
    await userEvent.clear(previewQuantity)
    await userEvent.type(previewQuantity, '1666')
    await userEvent.tab()

    expect(lineEditor.getByPlaceholderText('送货件数')).toHaveValue('1666')
    expect(dialog.getByRole('button', { name: '送货单第1行送货件数：1666' })).toBeInTheDocument()
  })

  it('lets manual delivery detail quantities diverge from pickup detail quantities', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const lineEditor = container.querySelector('.draft-lines-panel') as HTMLElement
    const lineEditorScope = within(lineEditor)

    selectChoice(lineEditorScope.getByLabelText('产品'), 'product-butter')
    await userEvent.clear(lineEditorScope.getAllByPlaceholderText('提货件数')[0])
    await userEvent.type(lineEditorScope.getAllByPlaceholderText('提货件数')[0], '1875')
    await userEvent.clear(lineEditorScope.getAllByPlaceholderText('送货件数')[0])
    await userEvent.type(lineEditorScope.getAllByPlaceholderText('送货件数')[0], '1800')
    await userEvent.clear(lineEditorScope.getAllByPlaceholderText('送货吨数')[0])
    await userEvent.type(lineEditorScope.getAllByPlaceholderText('送货吨数')[0], '28.8吨')

    expect(lineEditorScope.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('30')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('30吨')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('1875 箱')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('28.8吨')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('1800')
    expect(container.querySelector('.delivery-sheet__detail')).not.toHaveTextContent('1875')
  })

  it('opens the original enlarged paper review mode from the preview sheet', async () => {
    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    await userEvent.click(container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement)

    expect(screen.getByRole('dialog', { name: '提货单放大审阅' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '关闭放大预览' })).toBeInTheDocument()
  })

  it('opens enlarged review from a dedicated keyboard button without making the sheet a composite button', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <DocumentPreview
        draft={createPreviewFixture().resolved}
        editableField={null}
        fieldOptions={{}}
        fieldValues={{} as PreviewFieldValues}
        zoom="fit"
        onActivateField={() => undefined}
        onChangeField={() => undefined}
      />,
    )
    const pickupSheet = container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement

    expect(pickupSheet).not.toHaveAttribute('tabindex')
    expect(pickupSheet).not.toHaveAttribute('role', 'button')
    const pickupOpenButton = screen.getByRole('button', { name: '放大提货单预览' })
    expect(screen.getByRole('button', { name: '放大送货单预览' })).toBeInTheDocument()

    pickupOpenButton.focus()
    await user.keyboard('{Enter}')

    expect(screen.getByRole('dialog', { name: '提货单放大审阅' })).toBeInTheDocument()
  })

  it('keeps enlarged preview focus inside the modal and restores the previous control on Escape', async () => {
    const user = userEvent.setup()
    render(
      <DocumentPreview
        draft={createPreviewFixture().resolved}
        editableField={null}
        fieldOptions={{}}
        fieldValues={{} as PreviewFieldValues}
        zoom="fit"
        onActivateField={() => undefined}
        onChangeField={() => undefined}
      />,
    )
    const opener = screen.getByRole('button', { name: '放大提货单预览' })

    await user.click(opener)

    const dialog = screen.getByRole('dialog', { name: '提货单放大审阅' })
    const closeButton = within(dialog).getByRole('button', { name: '关闭放大预览' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    await waitFor(() => expect(closeButton).toHaveFocus())

    await user.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '提货单放大审阅' })).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('gives each multi-delivery preview button and dialog a unique destination context', async () => {
    const user = userEvent.setup()
    const resolved = createPreviewFixture().resolved
    const firstDelivery = {
      ...resolved.deliveryDocument,
      destinationName: '徐州',
      receiverWarehouseName: '徐州仓',
    }
    const secondDelivery = {
      ...resolved.deliveryDocument,
      destinationName: '苏州',
      receiverWarehouseName: '苏州仓',
    }

    render(
      <DocumentPreview
        draft={{
          ...resolved,
          deliveryDocument: firstDelivery,
          deliveryDocuments: [firstDelivery, secondDelivery],
        }}
        editableField={null}
        fieldOptions={{}}
        fieldValues={{} as PreviewFieldValues}
        zoom="fit"
        onActivateField={() => undefined}
        onChangeField={() => undefined}
      />,
    )

    const firstOpener = screen.getByRole('button', { name: '放大送货单预览：第1份，徐州仓' })
    const secondOpener = screen.getByRole('button', { name: '放大送货单预览：第2份，苏州仓' })
    expect(firstOpener).toBeInTheDocument()

    secondOpener.focus()
    await user.keyboard('{Enter}')

    expect(screen.getByRole('dialog', { name: '送货单放大审阅：第2份，苏州仓' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(secondOpener).toHaveFocus()
  })

  it('opens shared-field editors on the selected delivery preview from the second through fifth sheet', async () => {
    const user = userEvent.setup()
    const resolved = createPreviewFixture().resolved
    const deliveryDocuments = Array.from({ length: 5 }, (_, index) => ({
      ...resolved.deliveryDocument,
      destinationName: `目的地${index + 1}`,
      receiverWarehouseName: `送达仓${index + 1}`,
      lineItems: resolved.deliveryDocument.lineItems.map((lineItem, lineIndex) => (
        lineIndex === 0 ? { ...lineItem, sourceLineIndex: index } : lineItem
      )),
    }))

    function MultiDeliveryPreviewHarness() {
      const [editableField, setEditableField] = useState<string | null>(null)

      return (
        <DocumentPreview
          draft={{
            ...resolved,
            deliveryDocument: deliveryDocuments[0],
            deliveryDocuments,
          }}
          editableField={editableField}
          fieldOptions={{
            customerId: [{ value: 'customer-tastient', label: '塔斯汀餐饮管理有限公司' }],
          }}
          fieldValues={{
            customerId: 'customer-tastient',
            downstreamContractNumber: '',
            shippingDate: resolved.deliveryDocument.shippingDate,
            arrivalDate: resolved.deliveryDocument.arrivalDate,
            originName: resolved.deliveryDocument.originName,
          } as PreviewFieldValues}
          zoom="fit"
          onActivateField={setEditableField}
          onChangeField={() => undefined}
        />
      )
    }

    const { container } = render(<MultiDeliveryPreviewHarness />)
    const deliverySheets = Array.from(container.querySelectorAll('.paper-sheet.delivery-sheet'))
    const cases = [
      { sheetIndex: 1, button: /客户：/, editor: '快速选择-客户' },
      { sheetIndex: 1, button: /下游销售合同编号：/, editor: '快速填写-下游销售合同编号' },
      { sheetIndex: 1, button: /发货日期：/, editor: '快速填写-发货日期' },
      { sheetIndex: 1, button: /到货日期：/, editor: '快速填写-到货日期' },
      { sheetIndex: 1, button: /发货仓：/, editor: '快速填写-发货仓' },
      { sheetIndex: 2, button: /发货日期：/, editor: '快速填写-发货日期' },
      { sheetIndex: 3, button: /到货日期：/, editor: '快速填写-到货日期' },
      { sheetIndex: 4, button: /发货仓：/, editor: '快速填写-发货仓' },
    ]

    for (const current of cases) {
      await user.click(within(deliverySheets[current.sheetIndex] as HTMLElement).getByRole('button', {
        name: current.button,
      }))

      const selectedEditor = within(deliverySheets[current.sheetIndex] as HTMLElement).getByLabelText(current.editor)
      expect(selectedEditor).toBeInTheDocument()
      for (const [sheetIndex, sheet] of deliverySheets.entries()) {
        if (sheetIndex !== current.sheetIndex) {
          expect(within(sheet as HTMLElement).queryByLabelText(current.editor)).not.toBeInTheDocument()
        }
      }

      if (current.editor === '快速选择-客户') {
        await user.click(selectedEditor)
        await screen.findByRole('option', { name: '塔斯汀餐饮管理有限公司' })
        await user.tab()
        await waitFor(() => {
          expect(within(deliverySheets[current.sheetIndex] as HTMLElement).queryByLabelText(current.editor)).not.toBeInTheDocument()
        })
        continue
      }

      fireEvent.blur(selectedEditor)
      await waitFor(() => {
        expect(within(deliverySheets[current.sheetIndex] as HTMLElement).queryByLabelText(current.editor)).not.toBeInTheDocument()
      })
    }
  })

  it('keeps invalid and partial preview date drafts local without changing linked dates', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const delivery = within(container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement)
    const originalShippingLabel = delivery.getByRole('button', { name: /^发货日期：/ }).getAttribute('aria-label') as string
    const originalArrivalLabel = delivery.getByRole('button', { name: /^到货日期：/ }).getAttribute('aria-label') as string

    for (const invalidDraft of ['2026-02-31', '2026-']) {
      await userEvent.click(delivery.getByRole('button', { name: originalShippingLabel }))
      const editor = delivery.getByLabelText('快速填写-发货日期')
      fireEvent.change(editor, { target: { value: invalidDraft } })
      expect(editor).toHaveValue(invalidDraft)
      fireEvent.blur(editor)

      await waitFor(() => {
        expect(delivery.queryByLabelText('快速填写-发货日期')).not.toBeInTheDocument()
      })
      expect(delivery.getByRole('button', { name: originalShippingLabel })).toBeInTheDocument()
      expect(delivery.getByRole('button', { name: originalArrivalLabel })).toBeInTheDocument()
    }
  })

  it('layers enlarged previews on the shared modal tier above the mobile header', () => {
    expect(appStyles).toMatch(/\.document-preview-modal\s*\{[^}]*z-index:\s*var\(--trada-z-modal\)/s)
    expect(appStyles).not.toMatch(/\.document-preview-modal\s*\{[^}]*z-index:\s*\d+/s)
    expect(sharedShellStyles).toMatch(
      /\.mobile-header\s*\{[^}]*z-index:\s*var\(--trada-z-mobile-header(?:,\s*120)?\)/s,
    )
  })

  it('keeps the enlarged paper and controls inside one centered dialog surface', () => {
    expect(appStyles).toMatch(
      /\.document-preview-modal__dialog\s*\{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)[^}]*overflow:\s*hidden[^}]*background:\s*var\(--color-surface-raised\)[^}]*box-shadow:\s*var\(--shadow-floating\)/s,
    )
    expect(appStyles).toMatch(
      /\.document-preview-modal__header\s*\{[^}]*border-bottom:[^}]*background:\s*var\(--color-surface-raised\)[^}]*border-radius:\s*0/s,
    )
    expect(appStyles).toMatch(
      /\.document-preview-modal__body\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/s,
    )
  })

  it('closes the enlarged paper review mode from empty modal space', async () => {
    const { container } = render(<DocumentPreview
      draft={createPreviewFixture().resolved}
      editableField={null}
      fieldOptions={{}}
      fieldValues={{} as PreviewFieldValues}
      zoom="fit"
      onActivateField={() => undefined}
      onChangeField={() => undefined}
    />)

    await userEvent.click(container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement)

    const dialog = screen.getByRole('dialog', { name: '提货单放大审阅' })
    await userEvent.click(dialog.querySelector('.document-preview-modal__body') as HTMLElement)

    expect(screen.queryByRole('dialog', { name: '提货单放大审阅' })).not.toBeInTheDocument()
  })


})
