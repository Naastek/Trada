import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App'
import { DraftWorkbench } from './DraftWorkbench'
import { resolveDocument } from '../../../shared/documentResolver'
import { createBlankDraftValues } from '../../../shared/draftModel'
import { createPreviewReturnFixture } from '../../../test/fixtures/previewReturnFixture'
import { emptyHiddenKeys, MasterDataPreferencesContext } from '../../components/masterDataPreferences'

// Controlled public props only. No mocks of the workbench, document, resolver or permissions.
function DraftFlow({ blank = false, readOnly = false }: { blank?: boolean; readOnly?: boolean }) {
  const [fixture] = useState(createPreviewReturnFixture)
  const [draft, setDraft] = useState(() => blank
    ? createBlankDraftValues(fixture.bootstrap, new Date('2026-10-22T00:00:00+08:00'))
    : fixture.draft)
  const [bootstrap, setBootstrap] = useState(fixture.bootstrap)
  const [signatureLayers, setSignatureLayers] = useState(fixture.signatureLayers)
  return (
    <MasterDataPreferencesContext.Provider value={{
      hiddenKeys: emptyHiddenKeys(), loading: false, error: '', saving: false, showAll: false,
      readOnly, setShowAll: () => undefined, reload: () => undefined, setVisible: async () => undefined,
    }}>
      <DraftWorkbench
        bootstrap={bootstrap} draft={draft} resolved={resolveDocument(bootstrap, draft, signatureLayers)}
        signatureLayers={signatureLayers} onDraftChange={setDraft} onBootstrapChange={setBootstrap}
        onSignatureLayersChange={setSignatureLayers} onDraftReset={() => undefined}
        onRawInputDirtyChange={() => undefined} onToast={() => undefined}
      />
    </MasterDataPreferencesContext.Provider>
  )
}

const originalInput = () => screen.getByRole('textbox', { name: '原文识别' }) as HTMLTextAreaElement
const openPreview = async () => {
  await userEvent.click(screen.getByRole('button', { name: '放大提货单预览' }))
  return screen.getByRole('dialog', { name: '提货单放大审阅' })
}
const closePreview = async () => {
  await userEvent.click(screen.getByRole('button', { name: '关闭放大预览' }))
  expect(screen.queryByRole('dialog', { name: '提货单放大审阅' })).not.toBeInTheDocument()
}

async function renderDraft(options: { blank?: boolean; readOnly?: boolean } = {}) {
  const result = render(<DraftFlow {...options} />)
  await act(async () => undefined)
  return result
}

beforeEach(() => {
  window.history.replaceState(null, '', '/trada/formdesk/')
  window.sessionStorage?.clear?.()
  window.localStorage?.clear?.()
  // Only HTTP is replaced. Unexpected HTTP is an error rather than fake success.
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/folio-catalog') || url.endsWith('/api/draft-customer-catalog')) return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }))
    if (url.includes('/api/master-data-preferences')) return new Response(JSON.stringify({ hiddenKeys: emptyHiddenKeys() }))
    if (url.includes('/api/deletion-notices')) return new Response(JSON.stringify({ notices: [] }))
    return new Response(JSON.stringify({ message: '合成测试未配置此请求' }), { status: 404 })
  }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('组1：现有放大预览返回继续编辑', () => {
  it('关闭放大审阅恢复此前原文控件焦点、选区与内部滚动', async () => {
    await renderDraft()
    const input = originalInput()
    fireEvent.change(input, { target: { value: createPreviewReturnFixture().rawInput } })
    input.focus()
    input.setSelectionRange(4, 12)
    input.scrollTop = 96
    await openPreview()
    await closePreview()
    expect(originalInput()).toHaveValue(createPreviewReturnFixture().rawInput)
    expect(originalInput().selectionStart).toBe(4)
    expect(originalInput().selectionEnd).toBe(12)
    expect(originalInput().scrollTop).toBe(96)
    expect(originalInput()).toHaveFocus()
    fireEvent.change(originalInput(), { target: { value: '继续编辑合成原文' } })
    expect(originalInput()).toHaveValue('继续编辑合成原文')
  })

  it('为寻找放大入口滚离编辑位置后，关闭恢复此前编辑视口而非入口位置', async () => {
    await renderDraft()
    const rawInput = createPreviewReturnFixture().rawInput
    const input = originalInput()
    const scroller = input.closest<HTMLElement>('.draft-layout')
    if (!scroller) throw new Error('原文编辑控件应位于实际制单工作区中')
    fireEvent.change(input, { target: { value: rawInput } })
    scroller.scrollTop = 120
    input.focus()
    input.setSelectionRange(4, 12)
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    scroller.scrollTop = 900
    fireEvent.scroll(scroller)
    await openPreview()
    await closePreview()
    expect(originalInput()).toHaveValue(rawInput)
    expect(originalInput()).toHaveFocus()
    expect(originalInput().selectionStart).toBe(4)
    expect(originalInput().selectionEnd).toBe(12)
    expect(scroller.scrollTop).toBe(120)
  })

  it('原文仍聚焦可见时滚动更新编辑视口，随后滚出屏幕不覆盖返回位置', async () => {
    await renderDraft()
    const input = originalInput()
    const scroller = input.closest<HTMLElement>('.draft-layout')
    if (!scroller) throw new Error('原文编辑控件应位于实际制单工作区中')
    const inputRect = vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(24, 80, 400, 200))
    fireEvent.change(input, { target: { value: createPreviewReturnFixture().rawInput } })
    scroller.scrollTop = 120
    input.focus()
    input.setSelectionRange(4, 12)
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    scroller.scrollTop = 160
    fireEvent.scroll(scroller)
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    inputRect.mockReturnValue(new DOMRect(24, -1000, 400, 200))
    scroller.scrollTop = 900
    fireEvent.scroll(scroller)
    await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    await openPreview()
    await closePreview()
    expect(originalInput()).toHaveFocus()
    expect(originalInput().selectionStart).toBe(4)
    expect(originalInput().selectionEnd).toBe(12)
    expect(scroller.scrollTop).toBe(160)
  })

  it.each(['Escape', '遮罩'])('%s 关闭放大审阅恢复此前原文控件与选区', async method => {
    await renderDraft()
    const rawInput = createPreviewReturnFixture().rawInput
    fireEvent.change(originalInput(), { target: { value: rawInput } })
    originalInput().focus()
    originalInput().setSelectionRange(6, 15)
    originalInput().scrollTop = 72
    const dialog = await openPreview()
    if (method === 'Escape') await userEvent.keyboard('{Escape}')
    else await userEvent.click(dialog)
    expect(screen.queryByRole('dialog', { name: '提货单放大审阅' })).not.toBeInTheDocument()
    expect(originalInput()).toHaveValue(rawInput)
    expect(originalInput()).toHaveFocus()
    expect(originalInput().selectionStart).toBe(6)
    expect(originalInput().selectionEnd).toBe(15)
    expect(originalInput().scrollTop).toBe(72)
  })

  it('没有此前编辑控件时关闭仍回到放大预览按钮', async () => {
    await renderDraft()
    const trigger = screen.getByRole('button', { name: '放大提货单预览' })
    await openPreview()
    await closePreview()
    expect(trigger).toHaveFocus()
  })

  it('在放大审阅实际快速填写件数后保留新值，返回此前原文焦点和选区', async () => {
    await renderDraft()
    const rawInput = createPreviewReturnFixture().rawInput
    fireEvent.change(originalInput(), { target: { value: rawInput } })
    originalInput().focus()
    originalInput().setSelectionRange(4, 12)
    const dialog = await openPreview()
    await userEvent.click(within(dialog).getByRole('button', { name: '提货单第1行提货件数：0012.00 箱' }))
    const quantity = within(dialog).getByRole('textbox', { name: '快速填写-提货单第1行提货件数' })
    await userEvent.clear(quantity)
    await userEvent.type(quantity, '0009.250')
    await closePreview()
    expect(screen.getByRole('textbox', { name: '第1车货物1提货件数' })).toHaveValue('0009.250')
    expect(originalInput()).toHaveValue(rawInput)
    expect(originalInput()).toHaveFocus()
    expect(originalInput().selectionStart).toBe(4)
    expect(originalInput().selectionEnd).toBe(12)
  })

})

describe('组2：空白草稿与已有原文', () => {
  it('空白草稿预览来回保留有意留白，并回到此前原文控件', async () => {
    await renderDraft({ blank: true })
    originalInput().focus()
    await openPreview()
    await closePreview()
    expect(originalInput()).toHaveValue('')
    expect(screen.getByRole('textbox', { name: '第1车货物1提货件数' })).toHaveValue('')
    expect(originalInput()).toHaveFocus()
  })

  it('两次放大来回保留原文空格、空行和手动修改，回到原编辑位置', async () => {
    await renderDraft()
    const rawInput = createPreviewReturnFixture().rawInput
    fireEvent.change(originalInput(), { target: { value: rawInput } })
    originalInput().focus()
    await openPreview()
    await closePreview()
    expect(originalInput()).toHaveValue(rawInput)
    fireEvent.change(originalInput(), { target: { value: `${rawInput}\n  新增合成备注  ` } })
    originalInput().focus()
    await openPreview()
    await closePreview()
    expect(originalInput()).toHaveValue(`${rawInput}\n  新增合成备注  `)
    expect(originalInput()).toHaveFocus()
  })

  it('已有原文输入本身保留有意空白（基线不变量）', async () => {
    await renderDraft()
    const rawInput = createPreviewReturnFixture().rawInput
    fireEvent.change(originalInput(), { target: { value: rawInput } })
    expect(originalInput()).toHaveValue(rawInput)
  })
})

describe('组3：件数与吨数原始格式（用户确认范围）', () => {
  it('放大返回保留手填件数前导零、吨数尾零并回到原数字控件', async () => {
    await renderDraft()
    const quantity = screen.getByRole('textbox', { name: '第1车货物1提货件数' })
    const tonnage = screen.getByRole('textbox', { name: '第1车货物1提货吨数' })
    fireEvent.change(quantity, { target: { value: '0007.500' } })
    fireEvent.change(tonnage, { target: { value: '0.07500' } })
    quantity.focus()
    const dialog = await openPreview()
    expect(within(dialog).getByRole('button', { name: '提货单第1行提货件数：0007.500 箱' })).toBeInTheDocument()
    await closePreview()
    expect(screen.getByRole('textbox', { name: '第1车货物1提货件数' })).toHaveValue('0007.500')
    expect(screen.getByRole('textbox', { name: '第1车货物1提货吨数' })).toHaveValue('0.07500')
    expect(screen.getByRole('textbox', { name: '第1车货物1提货件数' })).toHaveFocus()
  })

  it('既有数字格式在编辑和文档中保留（基线不变量）', async () => {
    await renderDraft()
    expect(screen.getByRole('textbox', { name: '第1车货物1提货件数' })).toHaveValue('0012.00')
    expect(screen.getByRole('textbox', { name: '第1车货物1提货吨数' })).toHaveValue('0.1200')
    const dialog = await openPreview()
    expect(within(dialog).getByRole('button', { name: '提货单第1行提货件数：0012.00 箱' })).toBeInTheDocument()
    expect(within(dialog).getAllByText('0.1200').length).toBeGreaterThan(0)
    await closePreview()
  })
})

describe('组4：双 A4 页数语义，几何由浏览器另行验收', () => {
  it.each([{ width: 1366, height: 900 }, { width: 390, height: 900 }])(
    '$width × $height 放大来回仍为两页，并恢复原编辑控件',
    async ({ width, height }) => {
      vi.stubGlobal('innerWidth', width)
      vi.stubGlobal('innerHeight', height)
      await renderDraft()
      const preview = screen.getByRole('region', { name: '单据预览' })
      expect(within(preview).getAllByRole('article')).toHaveLength(2)
      originalInput().focus()
      const dialog = await openPreview()
      expect(within(dialog).getAllByRole('article')).toHaveLength(1)
      await closePreview()
      expect(within(preview).getAllByRole('article')).toHaveLength(2)
      expect(originalInput()).toHaveFocus()
    },
  )

  it('既有预览具有一张提货委托书和一张送货单（基线不变量）', async () => {
    await renderDraft()
    const preview = screen.getByRole('region', { name: '单据预览' })
    expect(within(preview).getAllByRole('article')).toHaveLength(2)
    expect(within(preview).getByRole('heading', { name: '提货委托书（汽车自提）' })).toBeInTheDocument()
    expect(within(preview).getByText('送货单', { exact: true })).toBeInTheDocument()
  })
})

describe('组5：鉴权错误与只读预览', () => {
  it.each([401, 403])('App bootstrap %i 如实显示门禁，不显示成功或草稿预览', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      message: status === 401 ? '登录已过期' : '合成账号无制单权限',
    }), { status })))
    render(<App />)
    if (status === 403) {
      expect(await screen.findByRole('heading', { name: '尚未开通 FormDesk 访问权限' })).toBeInTheDocument()
      expect(screen.getByText('合成账号无制单权限')).toBeInTheDocument()
    } else {
      expect(await screen.findByRole('link', { name: /PassAuth|登录|账号中心/ })).toBeInTheDocument()
    }
    expect(screen.queryByRole('region', { name: '单据预览' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '放大提货单预览' })).not.toBeInTheDocument()
    expect(screen.queryByText(/保存成功|导出成功|预览成功/)).not.toBeInTheDocument()
  })

  it('只读用户可放大和返回原只读控件，始终不解锁编辑或导出', async () => {
    await renderDraft({ readOnly: true })
    originalInput().focus()
    expect(originalInput()).toHaveAttribute('readonly')
    expect(screen.queryByRole('button', { name: '制单导出' })).not.toBeInTheDocument()
    await openPreview()
    await closePreview()
    expect(originalInput()).toHaveAttribute('readonly')
    expect(screen.queryByRole('button', { name: '制单导出' })).not.toBeInTheDocument()
    expect(screen.queryByText(/保存成功|导出成功/)).not.toBeInTheDocument()
    expect(originalInput()).toHaveFocus()
  })

  it('只读放大审阅点击数据不生成可编辑但不能保存的快速填写框', async () => {
    await renderDraft({ readOnly: true })
    const dialog = await openPreview()
    await userEvent.click(within(dialog).getByText('0012.00 箱', { exact: true }))
    expect(within(dialog).queryByRole('textbox', { name: '快速填写-提货单第1行提货件数' })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '第1车货物1提货件数' })).toHaveAttribute('readonly')
    expect(screen.queryByText(/保存成功|导出成功/)).not.toBeInTheDocument()
  })

  it('只读内联与放大纸张展示静态值，不保留可点击的快速编辑入口', async () => {
    await renderDraft({ readOnly: true })
    const preview = screen.getByRole('region', { name: '单据预览' })
    expect(preview.querySelectorAll('button[data-preview-editable]')).toHaveLength(0)
    expect(within(preview).getAllByText('0012.00 箱', { exact: true }).length).toBeGreaterThan(0)
    const pickup = await openPreview()
    expect(pickup.querySelectorAll('button[data-preview-editable]')).toHaveLength(0)
    expect(within(pickup).getByText('0012.00 箱', { exact: true })).toBeInTheDocument()
    await closePreview()
    await userEvent.click(screen.getByRole('button', { name: '放大送货单预览' }))
    const delivery = screen.getByRole('dialog', { name: '送货单放大审阅' })
    expect(delivery.querySelectorAll('button[data-preview-editable]')).toHaveLength(0)
    expect(within(delivery).getByText('0012.00', { exact: true })).toBeInTheDocument()
  })

  it('编辑中的纸内字段切换为只读时立即退出编辑并保留原格式', async () => {
    const view = await renderDraft()
    const preview = screen.getByRole('region', { name: '单据预览' })
    await userEvent.click(within(preview).getByRole('button', { name: '提货单第1行提货件数：0012.00 箱' }))
    expect(screen.getByRole('textbox', { name: '快速填写-提货单第1行提货件数' })).toBeInTheDocument()
    view.rerender(<DraftFlow readOnly />)
    await act(async () => undefined)
    expect(screen.queryByRole('textbox', { name: '快速填写-提货单第1行提货件数' })).not.toBeInTheDocument()
    expect(preview.querySelectorAll('button[data-preview-editable]')).toHaveLength(0)
    expect(within(preview).getAllByText('0012.00 箱', { exact: true }).length).toBeGreaterThan(0)
  })

  it('只读输入和导出门禁在原实现已生效（基线不变量）', async () => {
    await renderDraft({ readOnly: true })
    expect(originalInput()).toHaveAttribute('readonly')
    expect(screen.getByRole('textbox', { name: '第1车货物1提货件数' })).toHaveAttribute('readonly')
    expect(screen.queryByRole('button', { name: '制单导出' })).not.toBeInTheDocument()
  })
})
