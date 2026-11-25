// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SummaryPreferencesProvider } from '@trada/ui/dynamicSummary'
import { selectChoice } from '../testChoice'
import { OrgRoleManager } from './OrgRoleManager'
import { buildOrgForest, layoutOrgForest, partitionOrgAccounts } from './orgRoleModel'
import type { OrgTreeAccount, RoleTemplate } from '../api'

function buildAccounts(): OrgTreeAccount[] {
  const now = '2026-11-25T00:00:00.000Z'
  return [
    {
      id: 'acc-sysadmin',
      username: 'sysadmin',
      displayName: '系统管理员',
      status: 'active',
      isPlatformAdmin: true,
      mustChangePassword: false,
      managerAccountId: null,
      roleTemplateId: null,
      inOrgTree: false,
      directSubordinateCount: 0,
      totalSubordinateCount: 0,
      grants: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'acc-director',
      username: 'director',
      displayName: '王总监',
      status: 'active',
      isPlatformAdmin: false,
      mustChangePassword: false,
      managerAccountId: null,
      roleTemplateId: null,
      inOrgTree: true,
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
      inOrgTree: true,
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
      inOrgTree: true,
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
    <SummaryPreferencesProvider appId="passauth" userId="acc-sysadmin">
      <OrgRoleManager />
    </SummaryPreferencesProvider>,
  )
}

describe('OrgRoleManager', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('partitions standalone non-boss admins and computes non-overlapping auto-layout with SVG edges', () => {
    const accounts = buildAccounts()
    const { treeAccounts, standaloneAccounts } = partitionOrgAccounts(accounts)
    expect(standaloneAccounts.map((a) => a.id)).toEqual(['acc-sysadmin'])
    expect(treeAccounts.map((a) => a.id)).toEqual(['acc-director', 'acc-sales', 'acc-lead'])

    const forest = buildOrgForest(treeAccounts)
    // 王总监 has 1 subordinate so comes before 陈主管 (0 subordinates)
    expect(forest.map((root) => root.account.id)).toEqual(['acc-director', 'acc-lead'])

    const layout = layoutOrgForest(forest)
    expect(layout.nodes).toHaveLength(3)
    expect(layout.edges).toHaveLength(1)
    expect(layout.edges[0]).toMatchObject({
      parentId: 'acc-director',
      childId: 'acc-sales',
    })
    const directorNode = layout.nodes.find((n) => n.account.id === 'acc-director')!
    const leadNode = layout.nodes.find((n) => n.account.id === 'acc-lead')!
    expect(leadNode.x).toBeGreaterThan(directorNode.x + directorNode.width)
  })

  it('renders connected org canvas + standalone pool and updates silently without unmounting the canvas', async () => {
    const accounts = buildAccounts()
    const templates = buildTemplates()
    const managerCalls: Array<{ accountId: string; managerAccountId: string | null; inOrgTree?: boolean }> = []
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
        const body = JSON.parse(String(init?.body ?? '{}')) as { managerAccountId: string | null; inOrgTree?: boolean }
        managerCalls.push({
          accountId: managerMatch[1],
          managerAccountId: body.managerAccountId,
          inOrgTree: body.inOrgTree,
        })
        const target = accounts.find((a) => a.id === managerMatch[1])
        if (target) {
          target.managerAccountId = body.managerAccountId
          target.inOrgTree = body.managerAccountId ? true : body.inOrgTree !== false
        }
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

    const canvas = await screen.findByRole('region', { name: '组织架构画板' })
    const pool = screen.getByTestId('org-standalone-pool')

    // Non-boss platform admin is in the standalone pool, not crowding the boss top level
    expect(within(pool).getByText('系统管理员')).toBeInTheDocument()
    expect(within(canvas).queryByText('系统管理员')).not.toBeInTheDocument()
    expect(within(canvas).getByText('王总监')).toBeInTheDocument()
    expect(within(canvas).getByText('李业务')).toBeInTheDocument()
    expect(within(canvas).getByText('陈主管')).toBeInTheDocument()
    expect(canvas.querySelectorAll('svg.org-board-edges path')).toHaveLength(1)

    // Drag 李业务 onto 陈主管
    const salesCard = canvas.querySelector('[data-account-id="acc-sales"]') as HTMLElement
    const leadCard = canvas.querySelector('[data-account-id="acc-lead"]') as HTMLElement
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
    expect(managerCalls).toEqual([{ accountId: 'acc-sales', managerAccountId: 'acc-lead', inOrgTree: true }])

    // Canvas DOM element stayed mounted (no loading unmount that would reset scroll to top)
    expect(screen.getByRole('region', { name: '组织架构画板' })).toBe(canvas)

    // Click 陈主管 card and assign 外贸业务员 role template
    await user.click(leadCard)
    selectChoice(screen.getByLabelText('所属岗位模板'), 'tpl-sales')
    await user.click(screen.getByRole('button', { name: '保存岗位分配' }))

    expect(await screen.findByText(/岗位模板已同步/)).toBeInTheDocument()
    expect(assignCalls).toEqual([{ accountId: 'acc-lead', roleTemplateId: 'tpl-sales' }])
    expect(screen.getByRole('region', { name: '组织架构画板' })).toBe(canvas)

    // Selecting standalone non-boss admin shows guidance callout
    const adminPoolCard = pool.querySelector('[data-account-id="acc-sysadmin"]') as HTMLElement
    await user.click(adminPoolCard)
    expect(screen.getByText(/非老板平台管理员说明/)).toBeInTheDocument()
  })
})
