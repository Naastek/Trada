import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContractEntryPage, createEmptyContractForm } from '../../../integrations/contractEntry'
import type { ContractEditorBootstrap, ContractEditorDraft } from '../../../integrations/contractEntry'

const mockBootstrap: ContractEditorBootstrap = {
  nextCode: 'FC-000021',
  nextSequence: 21,
  currencies: ['CNY', 'USD'],
  recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
  permissions: { canCreate: true, canEdit: true, canUpload: true },
  groups: [],
  entities: [
    {
      id: 'ent-own',
      code: 'E-01',
      name: '恒伟实创',
      shortName: '恒伟',
      taxId: null,
      usage: ['我方主体'],
      roles: ['买方'],
      groupIds: [],
    },
    {
      id: 'ent-sup',
      code: 'E-02',
      name: '上海正新',
      shortName: '正新',
      taxId: null,
      usage: ['往来单位'],
      roles: ['供应商'],
      groupIds: [],
    },
  ],
  products: [],
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('ContractEntryPage multi-tab concurrent entry', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens multiple blank contract tabs, syncs tab labels with title/original number/code fallback, and isolates drafts across tabs', async () => {
    const savedDrafts: ContractEditorDraft[] = [
      {
        id: 'draft-existing',
        ownerAuthUserId: 'user-1',
        originApp: 'pacta',
        title: '历史未完成采购合同',
        contractKind: 'purchase',
        status: 'editing',
        payload: {
          ...createEmptyContractForm('purchase'),
          title: '历史未完成采购合同',
          originalContractNumber: 'OLD-2026-01',
        } as unknown as Record<string, unknown>,
        completedContractId: null,
        version: 1,
        createdAt: '2026-04-10T08:00:00Z',
        updatedAt: '2026-04-10T08:00:00Z',
      },
    ]
    let draftCounter = 1
    const saveDraftCalls: Array<{ id?: string | null; title?: string }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url.includes('/contract-editor/bootstrap')) {
        return jsonResponse(mockBootstrap)
      }
      if (url.includes('/contract-editor/drafts') && method === 'GET') {
        return jsonResponse({ drafts: savedDrafts })
      }
      if (url.includes('/contract-editor/drafts') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          id?: string | null
          title?: string
          contractKind?: ContractEditorDraft['contractKind']
          payload?: Record<string, unknown>
        }
        saveDraftCalls.push({ id: body.id ?? null, title: body.title })
        const draftId = body.id || `draft-auto-${draftCounter++}`
        const record: ContractEditorDraft = {
          id: draftId,
          ownerAuthUserId: 'user-1',
          originApp: 'pacta',
          title: body.title || '未命名合同草稿',
          contractKind: body.contractKind ?? 'purchase',
          status: 'editing',
          payload: body.payload ?? {},
          completedContractId: null,
          version: 1,
          createdAt: '2026-04-10T09:00:00Z',
          updatedAt: '2026-04-10T09:05:00Z',
        }
        const idx = savedDrafts.findIndex((d) => d.id === draftId)
        if (idx >= 0) savedDrafts[idx] = record
        else savedDrafts.unshift(record)
        return jsonResponse({ draft: record })
      }
      return jsonResponse({})
    })

    const user = userEvent.setup()
    const { container } = render(<ContractEntryPage apiBasePath="/trada/pacta/api" />)

    // Initial single blank tab shows Folio nextCode and is not closable
    const firstTab = await screen.findByRole('tab', { name: 'FC-000021' })
    expect(firstTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('button', { name: '关闭 FC-000021' })).toBeNull()
    const tabBarActions = container.querySelector('.trada-workspace-tabs__actions')
    expect(tabBarActions).not.toBeNull()
    expect(within(tabBarActions as HTMLElement).getByRole('button', { name: /^草稿/ })).toBeInTheDocument()
    expect(container.querySelector('.workspace-header')).toBeNull()

    // Typing title updates first tab label live
    const firstTitleInput = screen.getByPlaceholderText('请填写合同名称')
    expect(firstTitleInput).toHaveValue('')
    await user.type(firstTitleInput, '华东冻品采购')
    expect(await screen.findByRole('tab', { name: /^华东冻品采购/ })).toHaveAttribute('aria-selected', 'true')

    // Click '+' opens a second blank tab (no prefilled demo data) with numbered Folio code fallback
    await user.click(screen.getByRole('button', { name: '新建合同录入' }))
    const secondTab = await screen.findByRole('tab', { name: 'FC-000021 #2' })
    expect(secondTab).toHaveAttribute('aria-selected', 'true')

    const visibleTitleInput2 = screen.getAllByPlaceholderText('请填写合同名称')[1]!
    const visibleOrigNoInput2 = screen.getAllByPlaceholderText('纸质或对方编号，留空沿用 Folio 编号')[1]!
    expect(visibleTitleInput2).toHaveValue('')
    expect(visibleOrigNoInput2).toHaveValue('')

    // Filling only originalContractNumber updates second tab label; clearing falls back to FC-000021 #2
    await user.type(visibleOrigNoInput2, 'CG-2026-088')
    expect(await screen.findByRole('tab', { name: /^CG-2026-088/ })).toHaveAttribute('aria-selected', 'true')
    await user.clear(visibleOrigNoInput2)
    expect(await screen.findByRole('tab', { name: 'FC-000021 #2' })).toHaveAttribute('aria-selected', 'true')

    // Type a distinct title in tab 2 so both tabs autosave independently without cross-talk
    await user.type(visibleTitleInput2, '华南冷链框架')
    expect(await screen.findByRole('tab', { name: /^华南冷链框架/ })).toHaveAttribute('aria-selected', 'true')

    await waitFor(
      () => {
        const titles = saveDraftCalls.map((c) => c.title)
        expect(titles).toContain('华东冻品采购')
        expect(titles).toContain('华南冷链框架')
      },
      { timeout: 3000 },
    )
    const tab1Save = saveDraftCalls.find((c) => c.title === '华东冻品采购')
    const tab2Save = saveDraftCalls.find((c) => c.title === '华南冷链框架')
    expect(tab1Save?.id).toBeNull()
    expect(tab2Save?.id).toBeNull()

    // Open drafts modal and resume an existing draft -> opens a new tab instead of overwriting tab 2
    await user.click(screen.getByRole('button', { name: /^草稿/ }))
    const resumeButtons = await screen.findAllByRole('button', { name: '继续填写' })
    // Find the row for '历史未完成采购合同'
    const existingRow = screen.getByText('历史未完成采购合同').closest('article')!
    const existingResumeBtn = existingRow.querySelector('button')!
    expect(resumeButtons.length).toBeGreaterThanOrEqual(1)
    await user.click(existingResumeBtn)

    expect(await screen.findByRole('tab', { name: '历史未完成采购合同' })).toHaveAttribute('aria-selected', 'true')
    // Both previous tabs remain intact
    expect(screen.getByRole('tab', { name: /^华东冻品采购/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^华南冷链框架/ })).toBeInTheDocument()

    // Resuming the same already-open draft focuses existing tab instead of duplicating
    await user.click(screen.getByRole('tab', { name: /^华东冻品采购/ }))
    await user.click(screen.getByRole('button', { name: /^草稿/ }))
    const dialog = await screen.findByRole('dialog')
    const existingRowAgain = within(dialog).getByText('历史未完成采购合同').closest('article')!
    await user.click(existingRowAgain.querySelector('button')!)
    expect(screen.getAllByRole('tab', { name: '历史未完成采购合同' })).toHaveLength(1)
    expect(screen.getByRole('tab', { name: '历史未完成采购合同' })).toHaveAttribute('aria-selected', 'true')

    // Closing a clean resumed draft tab closes directly without confirmation; closing dirty tab 2 prompts confirm
    await user.click(screen.getByRole('button', { name: '关闭 历史未完成采购合同' }))
    expect(screen.queryByRole('tab', { name: '历史未完成采购合同' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '关闭 华南冷链框架' }))
    expect(await screen.findByText('关闭未保存的合同录入？')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '放弃内容并关闭' }))
    expect(screen.queryByRole('tab', { name: /^华南冷链框架/ })).toBeNull()
    expect(screen.getByRole('tab', { name: /^华东冻品采购/ })).toHaveAttribute('aria-selected', 'true')
  })
})
