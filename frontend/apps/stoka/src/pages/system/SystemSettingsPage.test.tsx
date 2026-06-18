import { render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { SystemSettingsPage } from './SystemSettingsPage'

const settingsStyles = readFileSync(resolve(__dirname, '../../styles/status-config.css'), 'utf8')

const user: User = {
  id: 'USER-001',
  username: 'planner',
  displayName: '计划员',
  role: 'admin',
}

const data: AppData = {
  ...emptyData,
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
  ],
  parameters: [
    {
      key: 'planning_buffer_pct',
      value_json: 120,
      label: '计划安全库存放大比例',
      category: 'inventory',
      updated_at: '2026-06-01T08:00:00.000Z',
    },
  ],
  backups: [
    {
      id: 'BACKUP-001',
      file_name: 'stoka-backup.json',
      file_size_bytes: '2048',
      backup_type: 'manual',
      status: 'completed',
      created_at: '2026-06-01T08:00:00.000Z',
      completed_at: '2026-06-01T08:00:02.000Z',
      message: null,
    },
  ],
}

function renderSettings() {
  return render(
    <SystemSettingsPage
      data={data}
      reload={vi.fn(async () => undefined)}
      user={user}
      onUserPreferencesChange={vi.fn()}
      theme="sage"
      onThemeChange={vi.fn()}
      sidebarCollapsed={false}
      onSidebarCollapsedChange={vi.fn()}
      canManageBackups
      canManageParameters
    />,
  )
}

describe('SystemSettingsPage', () => {
  it('groups settings into preference admin and guide sections', () => {
    const { container } = renderSettings()

    expect(screen.getByRole('heading', { name: '个人偏好' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '管理员维护' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '帮助指南' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '客户偏好' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '界面偏好' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '业务参数' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '备份管理' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Stoka 操作指南' })).toBeInTheDocument()

    const layout = container.querySelector('.app-settings-layout')
    expect(layout).toHaveClass('app-settings-layout--dashboard')
    expect(Array.from(layout?.children ?? []).map((node) => (node as HTMLElement).dataset.settingsSection)).toEqual([
      'preferences',
      'admin',
      'guide',
    ])
    expect(container.querySelector('[data-settings-section="preferences"]')).toHaveClass('settings-dashboard-group')
    expect(container.querySelector('[data-settings-section="admin"]')).toHaveClass('settings-dashboard-group')
    expect(settingsStyles).toMatch(/\.app-settings-layout--dashboard\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s)
  })
})
