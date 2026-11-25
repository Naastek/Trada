// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import { selectChoice } from '../testChoice'
import { OrgRoleManager } from './OrgRoleManager'
import type { OrgTreeAccount, RoleTemplate } from '../api'

function buildAccounts(): OrgTreeAccount[] {
  const now = '2026-11-25T00:00:00.000Z'
  return [
    {
      id: 'acc-director',
      username: 'director',
      displayName: '王总监',
      status: 'active',
      isPlatformAdmin: true,
      mustChangePassword: false,
      managerAccountId: null,
      roleTemplateId: null,
      directSubordinateCount: 1,
      totalSubordinateCount: 1,
      grants: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc-sales',
      username: 'sales1',
      displayName: '李业务',
      status: 'active',
      isPlatformAdmin: false,
      mustChangePassword: false,
      managerAccountId: 'acc-director',
      roleTemplateId: 'tpl-sales',
      directSubordinateCount: 0,
      totalSubordinateCount: 0,
      grants: [{ accountId: 'acc-sales', moduleKey: 'richer', enabled: true }],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc-lead',
      username: 'lead1',
      displayName: '陈主管',
      status: 'active',
      isPlatformAdmin: false,
      mustChangePassword: false,
      managerAccountId: null,
      roleTemplateId: null,
      directSubordinateCount: 0,
      totalSubordinateCount: 0,
      grants: [],
      createdAt: now,
      updatedAt: now,
    },
  ]
}

function buildTemplates(): RoleTemplate[] {
  const now = '2026-11-25T00:00:00.000Z'
  return [
    {
      id: 'tpl-sales',
      name: '外贸业务员',
      description: '标准业务岗位',
      moduleKeys: ['richer', 'formdesk'],
      moduleRoles: { richer: 'sales', formdesk: 'user' },
      assignedAccountCount: 1,
      createdAt: now,
      updatedAt: now,
    },
  ]
}

function renderManager() {
  return render(
    <SummaryPreferencesProvider appId="passauth" userId="acc-director">
      <OrgRoleManager />
    </SummaryPreferencesProvider>,
  )
}

describe('OrgRoleManager', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('renders org tree, supports drag-and-drop manager reassignment, and assigns role templates', async () => {
    const accounts = buildAccounts()
    const templates = buildTemplates()
    const managerCalls: Array<{ accountId: string; managerAccountId: string | null }> = []
    const assignCalls: Array<{ accountId: string; roleTemplateId: string | null }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/org-tree') && method === 'GET') {
        return new Response(JSON.stringify({ accounts, templates }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      const managerMatch = url.match(/\/accounts\/([^/]+)\/manager$/)
      if (managerMatch && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { managerAccountId: string | null }
        managerCalls.push({ accountId: managerMatch[1], managerAccountId: body.managerAccountId })
        const target = accounts.find((a) => a.id === managerMatch[1])
        if (target) target.managerAccountId = body.managerAccountId
        return new Response(JSON.stringify({ account: target }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      const roleMatch = url.match(/\/accounts\/([^/]+)\/role-template$/)
      if (roleMatch && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { roleTemplateId: string | null }
        assignCalls.push({ accountId: roleMatch[1], roleTemplateId: body.roleTemplateId })
        const target = accounts.find((a) => a.id === roleMatch[1])
        if (target) target.roleTemplateId = body.roleTemplateId
        return new Response(JSON.stringify({
          account: target,
          syncResult: {
            applied: true,
            skippedForPlatformAdmin: false,
            enabledModules: ['richer', 'formdesk'],
            syncedRoles: [{ moduleKey: 'richer', role: 'sales' }],
            warnings: [],
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ message: 'not found' }), { status: 404 })
    })

    const user = userEvent.setup()
    renderManager()

    const tree = await screen.findByRole('list', { name: '组织架构树' })
    expect(within(tree).getByText('王总监')).toBeInTheDocument()
    expect(within(tree).getByText('李业务')).toBeInTheDocument()
    expect(within(tree).getByText('陈主管')).toBeInTheDocument()

    // Drag 李业务 onto 陈主管
    const salesCard = tree.querySelector('[data-account-id="acc-sales"]') as HTMLElement
    const leadCard = tree.querySelector('[data-account-id="acc-lead"]') as HTMLElement
    const dataTransfer = {
      effectAllowed: 'move',
      dropEffect: 'move',
      setData: vi.fn(),
      getData: () => 'acc-sales',
    }
    fireEvent.dragStart(salesCard, { dataTransfer })
    fireEvent.dragOver(leadCard, { dataTransfer })
    fireEvent.drop(leadCard, { dataTransfer })

    expect(await screen.findByText(/已调整「李业务」的直属上级为「陈主管」/)).toBeInTheDocument()
    expect(managerCalls).toEqual([{ accountId: 'acc-sales', managerAccountId: 'acc-lead' }])

    // Click 陈主管 card and assign 外贸业务员 role template
    await user.click(leadCard)
    selectChoice(screen.getByLabelText('所属岗位模板'), 'tpl-sales')
    await user.click(screen.getByRole('button', { name: '保存岗位分配' }))

    expect(await screen.findByText(/岗位模板已同步/)).toBeInTheDocument()
    expect(assignCalls).toEqual([{ accountId: 'acc-lead', roleTemplateId: 'tpl-sales' }])
  })
})
