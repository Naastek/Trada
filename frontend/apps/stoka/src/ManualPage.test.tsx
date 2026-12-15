import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { canAccessView } from './navigation'
import type { User } from './types'
import {
  appFetchFallback,
  installAppTestEnvironment,
  jsonResponse,
  render,
} from '../tests/fixtures/appTestFixtures'

const minimalNonAdminUser: User = {
  id: 'USER-MINIMAL',
  authUserId: 'auth-minimal-1',
  username: 'viewer1',
  displayName: '普通查看员',
  role: 'dashboard_viewer',
  isPlatformAdmin: false,
  modulePermissions: {
    effectivePermissionKeys: ['workbench.full_matrix.read'],
  },
}

describe('Stoka 操作指南', () => {
  let resizeObserverFixture: ReturnType<typeof installAppTestEnvironment>

  beforeEach(() => {
    resizeObserverFixture = installAppTestEnvironment()
    window.localStorage?.clear?.()
    window.history.replaceState(null, '', '/trada/stoka/?view=manual')
  })

  afterEach(() => {
    try {
      cleanup()
      expect(resizeObserverFixture.activeTargets()).toHaveLength(0)
    } finally {
      window.localStorage?.clear?.()
      window.history.replaceState(null, '', '/trada/stoka/')
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('always allows manual view regardless of permission keys', () => {
    expect(canAccessView('manual', minimalNonAdminUser)).toBe(true)
    expect(canAccessView('manual', { ...minimalNonAdminUser, modulePermissions: { effectivePermissionKeys: [] } })).toBe(true)
  })

  it('shows 操作指南 for non-admin without settings group, hides PlanDock, renders stage focus accordion, and respects node permissions', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: minimalNonAdminUser })
      return appFetchFallback(url)
    })

    render(<App />)

    await waitFor(() => {
      expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    })
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(window.location.search).toContain('view=manual')

    // 隐藏底部 PlanDock 浮坞
    expect(document.querySelector('.stoka-plan-dock')).toBeNull()

    // 左侧托盘最底部独立单行按钮，即使没有设置与管理权限也可见
    const desktopNav = screen.getByRole('navigation', { name: '主导航' })
    const lastChild = desktopNav.lastElementChild
    expect(lastChild?.tagName).toBe('BUTTON')
    expect(lastChild?.textContent).toContain('操作指南')
    expect(lastChild).toHaveAttribute('aria-current', 'page')
    expect(lastChild).toHaveAttribute('title', '操作指南')
    expect(within(desktopNav).queryByText('设置与管理')).not.toBeInTheDocument()

    // 右上角提供全景工作流 (Flow) ↗ 链接
    const flowLink = screen.getByRole('link', { name: '全景工作流 (Flow) ↗' })
    expect(flowLink).toHaveAttribute('href', '/trada/?view=workflow&from=stoka')

    // 阶段 01 展开呈现单次放大再扣订单算式与基础底座档案，不串台供需矩阵图解
    expect(document.querySelector('[data-anatomy-preset]')).toBeNull()
    expect(screen.getByText('单次放大再扣订单算式')).toBeInTheDocument()

    // 切换至阶段 02（三路供需输入）：无权访问的「库存与在途」节点降级为 readonly
    fireEvent.click(document.querySelector('[data-manual-stage="1"] .trada-manual-rail') as HTMLElement)
    const inventoryNode = document.querySelector('[data-flow-node-id="inventory"]')
    expect(inventoryNode).toHaveAttribute('data-flow-node-kind', 'readonly')
    expect(inventoryNode).toHaveAttribute('aria-disabled', 'true')

    // 切换至阶段 03（供需汇聚）：精准匹配呈现供需矩阵工作台图解，有权的「全盘透视」节点可点击跳转并清理 manualTab
    fireEvent.click(document.querySelector('[data-manual-stage="2"] .trada-manual-rail') as HTMLElement)
    expect(screen.getByText('供需矩阵与计划放大工作台')).toBeInTheDocument()
    const matrixNode = document.querySelector('button[data-flow-node-id="full_matrix"]') as HTMLButtonElement
    expect(matrixNode).toBeTruthy()
    expect(matrixNode).toHaveAttribute('data-flow-node-kind', 'interactive')
    fireEvent.click(matrixNode)

    await waitFor(() => {
      expect(window.location.search).toContain('view=full_matrix')
      expect(window.location.search).not.toContain('manualTab=')
    })
  })
})
