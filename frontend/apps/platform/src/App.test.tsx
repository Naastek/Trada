// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState } from 'react'
import { act, fireEvent, render as renderWithTestingLibrary, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAppReleaseVersion, formatAppReleaseVersionLabel, formatTradaReleaseVersionLabel, TRADA_RELEASE_VERSION } from '@trada/shared/releaseVersions'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { groupAppSwitchOptions, TRADA_APP_SWITCH_OPTIONS } from '@trada/ui/appSwitch'
import { Modal, useConfirmDialog } from '@trada/ui/surfaces'
import { AppShell } from '@trada/ui/shell'
import { ToastProvider } from '@trada/ui/toast'

import { PreviewChromeContext } from '../../../../trada/design-system/src/previewContext'
import { App } from './App'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'
import { safeNextPath } from './routes/loginNextPath'
import { selectChoice } from './testChoice'

const appStyles = readFileSync(resolve(__dirname, 'styles.css'), 'utf8')
const sharedShellStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/shell.css'), 'utf8')
const sharedComponentStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/components.css'), 'utf8')
const sharedFloatingStyles = readFileSync(resolve(__dirname, '../../../../trada/design-system/src/styles/floating.css'), 'utf8')
const appSource = readFileSync(resolve(__dirname, 'App.tsx'), 'utf8')
const loginSource = readFileSync(resolve(__dirname, 'routes/Login.tsx'), 'utf8')
const changeOwnPasswordPanelSource = readFileSync(resolve(__dirname, 'components/ChangeOwnPasswordPanel.tsx'), 'utf8')
const idManagerSource = readFileSync(resolve(__dirname, 'routes/IdManager.tsx'), 'utf8')
const businessPermissionSource = readFileSync(resolve(__dirname, 'routes/BusinessPermissionPanel.tsx'), 'utf8')
const accountTableSource = readFileSync(resolve(__dirname, 'components/AccountTable.tsx'), 'utf8')
const permissionDebugSource = readFileSync(resolve(__dirname, 'routes/PermissionDebug.tsx'), 'utf8')

function render(
  ui: Parameters<typeof renderWithTestingLibrary>[0],
  options?: Parameters<typeof renderWithTestingLibrary>[1],
) {
  return renderWithTestingLibrary(
    <ToastProvider eventName={PASSAUTH_TOAST_EVENT}>{ui}</ToastProvider>,
    options,
  )
}

function cssBlock(source: string, selector: string) {
  const start = source.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Missing CSS selector: ${selector}`)
  const bodyStart = source.indexOf('{', start) + 1
  const bodyEnd = source.indexOf('}', bodyStart)
  return source.slice(bodyStart, bodyEnd)
}

function cssDeclaration(block: string, property: string) {
  const match = block.match(new RegExp(`${property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^;]+);`))
  if (!match) throw new Error(`Missing CSS declaration: ${property}`)
  return match[1].trim()
}

function relativeLuminance(hexColor: string) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hexColor)
  if (!match) throw new Error(`Expected six-digit hex color, received: ${hexColor}`)
  const channels = match.slice(1).map((hex) => Number.parseInt(hex, 16) / 255)
  const linear = channels.map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ))
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
}

function contrastRatio(first: string, second: string) {
  const firstLuminance = relativeLuminance(first)
  const secondLuminance = relativeLuminance(second)
  const lighter = Math.max(firstLuminance, secondLuminance)
  const darker = Math.min(firstLuminance, secondLuminance)
  return (lighter + 0.05) / (darker + 0.05)
}

function ConfirmDialogOverlapHarness({
  onSettled,
}: {
  onSettled: (request: 'first' | 'second', confirmed: boolean) => void
}) {
  const { confirm, confirmDialog } = useConfirmDialog()

  function start(
    request: 'first' | 'second',
    options: { title: string; requiredText: string },
  ) {
    void confirm({
      ...options,
      message: `${request} request`,
      confirmLabel: '执行',
    }).then((confirmed) => onSettled(request, confirmed))
  }

  return (
    <>
      <button type="button" onClick={() => start('first', { title: '第一个确认', requiredText: 'FIRST' })}>
        打开第一个确认
      </button>
      <button type="button" onClick={() => start('second', { title: '第二个确认', requiredText: 'SECOND' })}>
        打开第二个确认
      </button>
      {confirmDialog}
    </>
  )
}

function NestedModalHarness({
  onInnerClose,
  onInnerTabBubble = () => undefined,
  onOuterClose,
}: {
  onInnerClose: () => void
  onInnerTabBubble?: () => void
  onOuterClose: () => void
}) {
  return (
    <Modal open title="外层弹窗" onClose={onOuterClose}>
      <div onKeyDown={(event) => event.key === 'Tab' && onInnerTabBubble()}>
        <Modal closeOnEscape={false} hideCloseButton open title="不可关闭的内层弹窗" onClose={onInnerClose}>
          <button type="button">内层操作</button>
          <button type="button">内层末项</button>
        </Modal>
      </div>
    </Modal>
  )
}

function SharedMobileNavigationHarness() {
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <AppShell
      appSwitchOptions={[]}
      brand={{ title: '测试应用', subtitle: '移动导航' }}
      collapsed={false}
      footer={<span>测试用户</span>}
      version="1.0.0"
      mobile={{
        menuOpen,
        onToggleMenu: () => setMenuOpen((current) => !current),
        menu: (
          <>
            <button type="button">第一个入口</button>
            <button type="button">第二个入口</button>
          </>
        ),
      }}
      nav={<span>桌面导航</span>}
      onToggleCollapsed={() => undefined}
    >
      <button type="button">页面操作</button>
    </AppShell>
  )
}

const adminAccount = {
  id: 'auth-user-admin',
  username: 'admin',
  displayName: '管理员',
  status: 'active',
  isPlatformAdmin: true,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-admin', moduleKey: 'formdesk', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'stoka', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'seal', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'expenses', enabled: true },
    { accountId: 'auth-user-admin', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'folio', enabled: false },
  ],
}

const adminListAccount = {
  ...adminAccount,
  grants: [
    { accountId: 'auth-user-admin', moduleKey: 'formdesk', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'stoka', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'seal', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'expenses', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-admin', moduleKey: 'folio', enabled: false },
  ],
}

const operatorAccount = {
  id: 'auth-user-operator',
  username: 'operator',
  displayName: '运营账号',
  status: 'active',
  isPlatformAdmin: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: true, roleLabel: '制单员' },
    { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'seal', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'expenses', enabled: true },
    { accountId: 'auth-user-operator', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-operator', moduleKey: 'folio', enabled: false },
  ],
}

const disabledAccount = {
  id: 'auth-user-disabled',
  username: 'disabled-user',
  displayName: '停用账号',
  status: 'disabled',
  isPlatformAdmin: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  grants: [
    { accountId: 'auth-user-disabled', moduleKey: 'formdesk', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'stoka', enabled: true },
    { accountId: 'auth-user-disabled', moduleKey: 'seal', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'expenses', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'richer', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'calculator', enabled: false },
    { accountId: 'auth-user-disabled', moduleKey: 'folio', enabled: false },
  ],
}

const formDeskPagePermissions = {
  catalog: [
    { key: 'documents.read', label: '查看单据', group: '单据' },
    { key: 'documents.export', label: '导出单据', group: '单据' },
    { key: 'settings.manage', label: '资料设置', group: '设置' },
  ],
  role: 'user',
  roleLabel: '普通用户',
  roleDefaultPermissionKeys: ['documents.read'],
  overrides: { allow: ['documents.export'], deny: ['settings.manage'] },
  effectivePermissionKeys: ['documents.read', 'documents.export'],
  locked: false,
}

const stokaPagePermissions = {
  catalog: [
    { key: 'inventory.view', label: '库存查看', group: '库存' },
    { key: 'inventory.write', label: '库存编辑', group: '库存' },
    { key: 'settings.manage', label: '系统设置', group: '系统' },
    {
      key: 'system.backups.manage',
      label: '备份恢复',
      group: '系统',
      overrideable: false,
      overrideReason: '仅随角色控制',
    },
  ],
  role: 'planner',
  roleLabel: '计划员',
  roleDefaultPermissionKeys: ['inventory.view'],
  overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
  effectivePermissionKeys: ['inventory.view', 'inventory.write'],
  locked: false,
}

const sealPagePermissions = {
  catalog: [
    { key: 'cases.view', label: '查看用印', group: '用印' },
    { key: 'cases.archive', label: '归档用印', group: '用印' },
    { key: 'assets.manage', label: '印章维护', group: '资产' },
  ],
  role: 'operator',
  roleLabel: '用印员',
  roleDefaultPermissionKeys: ['cases.view'],
  overrides: { allow: ['cases.archive'], deny: ['assets.manage'] },
  effectivePermissionKeys: ['cases.view', 'cases.archive'],
  locked: false,
}

const richerPagePermissions = {
  catalog: [
    { key: 'master_data.parties.create', label: '往来单位：新增单一角色单位', group: '基础资料' },
    { key: 'contracts.manage', label: '合同：新建、修订与执行依据维护', group: '业务与合同' },
    { key: 'settlements.manage', label: '结算：核对、确认、重开与调整', group: '结算与分析' },
  ],
  role: 'sales',
  roleLabel: '业务员',
  roleDefaultPermissionKeys: ['master_data.parties.create', 'contracts.manage'],
  overrides: { allow: [], deny: [] },
  effectivePermissionKeys: ['master_data.parties.create', 'contracts.manage'],
  locked: false,
}

const richerRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: richerPagePermissions.catalog.map((item) => item.key) },
  { role: 'finance', label: '财务', defaultPermissionKeys: richerPagePermissions.catalog.map((item) => item.key) },
  { role: 'sales', label: '业务员', defaultPermissionKeys: richerPagePermissions.roleDefaultPermissionKeys },
]

const formDeskRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: formDeskPagePermissions.catalog.map((item) => item.key) },
  { role: 'user', label: '普通用户', defaultPermissionKeys: formDeskPagePermissions.roleDefaultPermissionKeys },
]

const stokaRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: stokaPagePermissions.catalog.map((item) => item.key) },
  { role: 'planner', label: '计划员', defaultPermissionKeys: stokaPagePermissions.roleDefaultPermissionKeys },
  { role: 'sales_assistant', label: '销售助理', defaultPermissionKeys: ['inventory.view', 'inventory.write'] },
  { role: 'key_account', label: 'KA', defaultPermissionKeys: ['inventory.view'] },
  { role: 'upstream_china', label: '库存更新员', defaultPermissionKeys: ['inventory.view', 'inventory.write'] },
  { role: 'upstream_singapore', label: '船期计划员', defaultPermissionKeys: [] },
  { role: 'dashboard_viewer', label: '总览看板', defaultPermissionKeys: ['inventory.view'] },
]

const sealRolePermissionDefaults = [
  { role: 'admin', label: '管理员', defaultPermissionKeys: sealPagePermissions.catalog.map((item) => item.key) },
  { role: 'operator', label: '用印员', defaultPermissionKeys: sealPagePermissions.roleDefaultPermissionKeys },
]

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json' },
  })
}

function mockedPassAuthApiPath(input: RequestInfo | URL): string {
  const url = typeof input === 'string' ? input : input.toString()

  return url.startsWith('/trada/passauth/api') ? `/api${url.slice('/trada/passauth/api'.length)}` : url
}

function mockFetchForAdmin() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    const method = init?.method ?? 'GET'

    if (url === '/api/auth/me') {
      return jsonResponse({ account: adminAccount })
    }

    if (url === '/api/passauth/accounts' && method === 'GET') {
      return jsonResponse({ accounts: [operatorAccount, disabledAccount, adminListAccount] })
    }

    if (url === '/api/passauth/system/connections' && method === 'GET') {
      return jsonResponse({
        connections: [
          {
            moduleKey: 'formdesk',
            label: 'FormDesk',
            configured: true,
            baseUrl: {
              origin: 'http://127.0.0.1:8791',
              path: '/internal/platform',
            },
            status: 'ok',
            errorCategory: null,
            message: '连接正常',
            checkedAt: '2026-05-05T00:00:00.000Z',
          },
          {
            moduleKey: 'stoka',
            label: 'Stoka',
            configured: false,
            baseUrl: {
              origin: 'http://127.0.0.1:3000',
              path: '/internal/platform',
            },
            status: 'unconfigured',
            errorCategory: 'unconfigured',
            message: 'TRADA_INTERNAL_TOKEN 未配置',
            checkedAt: '2026-05-05T00:00:00.000Z',
          },
          {
            moduleKey: 'seal',
            label: 'Seal',
            configured: true,
            baseUrl: {
              origin: 'http://127.0.0.1:8792',
              path: '/internal/platform',
            },
            status: 'ok',
            errorCategory: null,
            message: '连接正常',
            checkedAt: '2026-05-05T00:00:00.000Z',
          },
        ],
      })
    }

    if (url === '/api/passauth/login-records' && method === 'GET') {
      return jsonResponse({
        records: [
          {
            id: 'login-operator',
            accountId: 'auth-user-operator',
            username: 'operator',
            displayName: '运营账号',
            loggedInAt: '2026-05-06T08:30:00.000Z',
            userAgent: 'Operator Browser',
          },
          {
            id: 'login-admin',
            accountId: 'auth-user-admin',
            username: 'admin',
            displayName: '管理员',
            loggedInAt: '2026-05-06T08:00:00.000Z',
            userAgent: 'Admin Browser',
          },
        ],
      })
    }

    if (url === '/api/passauth/accounts' && method === 'POST') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse(
        {
          account: {
            id: 'auth-user-created',
            username: body.username,
            displayName: body.displayName || body.username,
            status: 'active',
            isPlatformAdmin: body.accountType === 'platform_admin',
            createdAt: '2026-05-02T00:00:00.000Z',
            updatedAt: '2026-05-02T00:00:00.000Z',
            mustChangePassword: true,
            grants: [
              { accountId: 'auth-user-created', moduleKey: 'formdesk', enabled: false },
              { accountId: 'auth-user-created', moduleKey: 'stoka', enabled: false },
              { accountId: 'auth-user-created', moduleKey: 'seal', enabled: false },
              { accountId: 'auth-user-created', moduleKey: 'expenses', enabled: false },
            ],
          },
          credential: {
            username: body.username,
            password: 'Generated-Password_123456',
          },
        },
        { status: 201 },
      )
    }

    if (url === '/api/passauth/accounts/auth-user-operator/profile' && method === 'PATCH') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        account: {
          ...operatorAccount,
          displayName: body.displayName,
          isPlatformAdmin: body.accountType === 'platform_admin',
        },
      })
    }

    const displayNoteMatch = url.match(/^\/api\/passauth\/accounts\/(auth-user-[^/]+)\/module-grants\/([^/]+)\/role-label$/)
    if (displayNoteMatch && method === 'PUT') {
      const [, accountId, moduleKey] = displayNoteMatch
      const body = JSON.parse(String(init?.body))
      return jsonResponse({ grant: { accountId, moduleKey, enabled: true, roleLabel: body.roleLabel } })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/stoka' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/formdesk' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-grants/expenses' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-operator', moduleKey: 'expenses', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-disabled/module-grants/stoka' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        grant: { accountId: 'auth-user-disabled', moduleKey: 'stoka', enabled: body.enabled, roleLabel: body.roleLabel },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-admin/platform-role-label' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        account: {
          ...adminListAccount,
          platformRoleLabel: body.roleLabel,
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/password-reset' && method === 'POST') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        account: {
          ...operatorAccount,
          mustChangePassword: body.mustChangePassword ?? true,
          updatedAt: '2026-05-04T00:00:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/temporary-password' && method === 'POST') {
      return jsonResponse({
        account: {
          ...operatorAccount,
          mustChangePassword: true,
          updatedAt: '2026-05-03T00:00:00.000Z',
        },
        credential: {
          username: 'operator',
          password: 'TempPass-123456',
        },
      })
    }

    if (url === '/api/auth/password' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (url === '/api/auth/logout' && method === 'POST') {
      return jsonResponse({ ok: true })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/status' && method === 'PATCH') {
      return jsonResponse({
        account: { ...operatorAccount, status: 'disabled' },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/module-access-status' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          moduleKey: 'formdesk',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        stoka: {
          moduleKey: 'stoka',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: 'Stoka 共享访问开关未打开',
        },
        seal: {
          moduleKey: 'seal',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: 'Seal 共享访问开关未打开',
        },
        expenses: {
          moduleKey: 'expenses',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        richer: {
          moduleKey: 'richer',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: '管理会计共享访问开关未打开',
        },
        folio: {
          moduleKey: 'folio',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: 'Folio 共享访问开关未打开',
        },
        buttercheck: {
          moduleKey: 'buttercheck',
          grantEnabled: false,
          profileLinked: true,
          localStatus: 'active',
          canOpen: false,
          blockingReason: '为了黄油！ 共享访问开关未打开',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-admin/module-access-status' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          moduleKey: 'formdesk',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        stoka: {
          moduleKey: 'stoka',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        seal: {
          moduleKey: 'seal',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        expenses: {
          moduleKey: 'expenses',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        richer: {
          moduleKey: 'richer',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        folio: {
          moduleKey: 'folio',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
        buttercheck: {
          moduleKey: 'buttercheck',
          grantEnabled: true,
          profileLinked: true,
          localStatus: 'active',
          canOpen: true,
          blockingReason: null,
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/permission-debug/formdesk' && method === 'POST') {
      return jsonResponse({
        debug: {
          actorAccountId: 'auth-user-admin',
          targetAccountId: 'auth-user-operator',
          moduleKey: 'formdesk',
          launchUrl: '/trada/formdesk/?passauthDebug=operator',
          expiresAt: '2026-05-01T00:30:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-operator',
              id: 'fd-operator',
              username: 'operator',
              displayName: '运营账号',
              role: 'user',
              customerIds: ['customer-a'],
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customers: [
              { id: 'customer-a', name: 'Customer A', shortName: 'A', status: 'active' },
              { id: 'customer-b', name: 'Customer B', shortName: 'B', status: 'active' },
            ],
            pagePermissions: formDeskPagePermissions,
            rolePermissionDefaults: formDeskRolePermissionDefaults,
          },
        },
        stoka: {
          ok: true,
          data: {
            rolePermissions: [
              {
                role: 'planner',
                label: '计划员',
                permissions: [
                  { label: '需求、分配、缺口处理', access: '读写' },
                  { label: '库存和船期安排', access: '读写' },
                ],
              },
              {
                role: 'dashboard_viewer',
                label: '总览看板',
                permissions: [
                  { label: '总览、缺口、预警', access: '只读' },
                  { label: '业务数据维护', access: '无权限' },
                ],
              },
            ],
            customers: [
              { id: 'CUST-001', name: '塔斯汀', status: 'active' },
              { id: 'CUST-002', name: '正新', status: 'active' },
            ],
            profile: {
              authUserId: 'auth-user-operator',
              id: 'sk-operator',
              username: 'operator',
              displayName: 'Operator',
              role: 'planner',
              status: 'active',
              defaultManagedCustomerIds: ['CUST-001'],
              modulePermissions: {
                mode: 'role-only',
                role: 'planner',
                permissions: [
                  { label: '需求、分配、缺口处理', access: '读写' },
                  { label: '库存和船期安排', access: '读写' },
                ],
                defaultPermissionKeys: ['inventory.view'],
                overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
                effectivePermissionKeys: ['inventory.view', 'inventory.write'],
              },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customerScope: { customerIds: ['CUST-001'], locked: false },
            pagePermissions: stokaPagePermissions,
            rolePermissionDefaults: stokaRolePermissionDefaults,
          },
        },
        seal: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-operator',
              username: 'operator',
              displayName: '运营账号',
              role: 'operator',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: sealPagePermissions,
            rolePermissionDefaults: sealRolePermissionDefaults,
            note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
          },
        },
        richer: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-operator',
              id: 'richer-operator',
              displayName: '运营账号',
              role: 'sales',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            effectiveRole: 'sales',
            pagePermissions: richerPagePermissions,
            rolePermissionDefaults: richerRolePermissionDefaults,
            note: '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。',
          },
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-admin/business-permissions' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-admin',
              id: 'fd-admin',
              username: 'admin',
              displayName: '管理员',
              role: 'admin',
              customerIds: [],
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customers: [],
            pagePermissions: {
              ...formDeskPagePermissions,
              role: 'admin',
              roleLabel: '管理员',
            },
          },
        },
        stoka: {
          ok: true,
          data: {
            rolePermissions: [],
            customers: [],
            profile: {
              authUserId: 'auth-user-admin',
              id: 'sk-admin',
              username: 'admin',
              displayName: '管理员',
              role: 'admin',
              status: 'active',
              defaultManagedCustomerIds: [],
              modulePermissions: {
                mode: 'role-only',
                role: 'admin',
                permissions: [],
              },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customerScope: { customerIds: [], locked: false },
            pagePermissions: {
              ...stokaPagePermissions,
              role: 'admin',
              roleLabel: '管理员',
            },
          },
        },
        seal: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-admin',
              username: 'admin',
              displayName: '管理员',
              role: 'admin',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            pagePermissions: {
              ...sealPagePermissions,
              role: 'admin',
              roleLabel: '管理员',
            },
            note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
          },
        },
        richer: {
          ok: true,
          data: {
            profile: {
              authUserId: 'auth-user-admin',
              id: 'richer-admin',
              displayName: '管理员',
              role: 'admin',
              status: 'active',
              createdAt: '2026-05-01T00:00:00.000Z',
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            effectiveRole: 'admin',
            pagePermissions: { ...richerPagePermissions, role: 'admin', roleLabel: '管理员', locked: true },
            rolePermissionDefaults: richerRolePermissionDefaults,
            note: '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。',
          },
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-disabled/business-permissions' && method === 'GET') {
      return jsonResponse({
        formdesk: {
          ok: false,
          error: { status: 404, message: '未初始化', category: 'not_found' },
        },
        stoka: {
          ok: true,
          data: {
            rolePermissions: [],
            customers: [],
            profile: {
              authUserId: 'auth-user-disabled',
              id: 'sk-disabled',
              username: 'disabled-user',
              displayName: '停用账号',
              role: 'upstream_china',
              status: 'active',
              defaultManagedCustomerIds: [],
              modulePermissions: {
                mode: 'role-only',
                role: 'upstream_china',
                permissions: [],
              },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
            customerScope: { customerIds: [], locked: false },
            pagePermissions: { ...stokaPagePermissions, role: 'upstream_china', roleLabel: '库存更新员' },
          },
        },
        seal: {
          ok: false,
          error: { status: 404, message: '未初始化', category: 'not_found' },
        },
        richer: {
          ok: false,
          error: { status: 404, message: '未初始化', category: 'not_found' },
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/customer-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'fd-operator',
          username: 'operator',
          displayName: '运营账号',
          customerIds: body.customerIds,
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'fd-operator',
          username: 'operator',
          displayName: '运营账号',
          role: body.role,
          customerIds: ['customer-a', 'customer-b'],
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        pagePermissions: {
          ...formDeskPagePermissions,
          role: body.role,
          roleLabel: body.role === 'guest' ? '访客' : body.role === 'admin' ? '管理员' : '制单员',
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...formDeskPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: ['documents.read', ...body.allowKeys].filter((key) => !body.denyKeys.includes(key)),
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'sk-operator',
          username: 'operator',
          displayName: 'Operator',
          role: body.role,
          status: body.status ?? 'active',
          defaultManagedCustomerIds: ['CUST-001'],
          modulePermissions: {
            mode: 'role-only',
            role: body.role,
            permissions: [
              { label: body.role === 'dashboard_viewer' ? '总览、缺口、预警' : '需求、分配、缺口处理', access: body.role === 'dashboard_viewer' ? '只读' : '读写' },
            ],
            defaultPermissionKeys: body.role === 'dashboard_viewer' ? ['inventory.view'] : ['inventory.view', 'inventory.write'],
            overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
            effectivePermissionKeys: body.role === 'dashboard_viewer' ? ['inventory.view'] : ['inventory.view', 'inventory.write'],
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        pagePermissions: {
          ...stokaPagePermissions,
          role: body.role,
          roleLabel: body.role === 'dashboard_viewer' ? '总览看板' : '计划员',
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/customer-scope' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        customerScope: { customerIds: body.customerIds, locked: false },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...stokaPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: ['inventory.view', ...body.allowKeys].filter((key) => !body.denyKeys.includes(key)),
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/default-managed-customers' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'sk-operator',
          username: 'operator',
          displayName: 'Operator',
          role: 'dashboard_viewer',
          status: 'active',
          defaultManagedCustomerIds: body.customerIds,
          modulePermissions: {
            mode: 'role-only',
            role: 'dashboard_viewer',
            permissions: [
              { label: '总览、缺口、预警', access: '只读' },
            ],
            defaultPermissionKeys: ['inventory.view'],
            overrides: { allow: ['inventory.write'], deny: ['settings.manage'] },
            effectivePermissionKeys: ['inventory.view', 'inventory.write'],
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/seal/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          username: 'operator',
          displayName: '运营账号',
          role: body.role,
          status: 'active',
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        pagePermissions: {
          ...sealPagePermissions,
          role: body.role,
          roleLabel: body.role === 'admin' ? '管理员' : '用印员',
        },
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/seal/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...sealPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: ['cases.view', ...body.allowKeys].filter((key) => !body.denyKeys.includes(key)),
        },
      })
    }

    if (url === '/api/passauth/accounts/auth-user-operator/business-permissions/richer/role' && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        profile: {
          authUserId: 'auth-user-operator',
          id: 'richer-operator',
          displayName: '运营账号',
          role: body.role,
          status: body.status,
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        effectiveRole: body.role,
        pagePermissions: { ...richerPagePermissions, role: body.role },
        rolePermissionDefaults: richerRolePermissionDefaults,
      })
    }

    if (
      url === '/api/passauth/accounts/auth-user-operator/business-permissions/richer/page-permissions' &&
      method === 'PUT'
    ) {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({
        pagePermissions: {
          ...richerPagePermissions,
          overrides: { allow: body.allowKeys, deny: body.denyKeys },
          effectivePermissionKeys: richerPagePermissions.roleDefaultPermissionKeys
            .filter((key) => !body.denyKeys.includes(key))
            .concat(body.allowKeys),
        },
      })
    }

    throw new Error(`Unexpected request: ${method} ${url}`)
  })

  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => fetchMock(mockedPassAuthApiPath(input), init))
  return fetchMock
}

async function openPermissionManagement(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: /我的账号/i })
  await user.click(screen.getByRole('button', { name: /用户与权限/i }))
  await screen.findByRole('heading', { name: /用户与权限/i })
}

function getAccountRow(username: string) {
  return within(screen.getByRole('table', { name: /^账号$/i })).getByRole('row', {
    name: new RegExp(username, 'i'),
  })
}

function getAccountSettingsButton(username: string) {
  return within(getAccountRow(username)).getByRole('button', {
    name: new RegExp(`配置角色与权限.*${username}`, 'i'),
  })
}

async function openAccountDetail(user: ReturnType<typeof userEvent.setup>, username: string) {
  await user.click(getAccountSettingsButton(username))
  return screen.findByRole('dialog', { name: new RegExp(`账号设置.*${username}`, 'i') })
}

function softwarePicker() {
  return screen.getByRole('radiogroup', { name: '软件选择' })
}

function rolePicker(scope: HTMLElement, moduleLabel: string) {
  return within(scope).getByRole('radiogroup', { name: `${moduleLabel} 角色` })
}

function selectedRadio(scope: HTMLElement, label: string) {
  return within(scope).getByRole('radio', { checked: true, name: new RegExp(label) })
}

describe('PassAuth UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const localStorageStore = new Map<string, string>()
    const localStorageMock: Storage = {
      get length() {
        return localStorageStore.size
      },
      clear: vi.fn(() => localStorageStore.clear()),
      getItem: vi.fn((key: string) => localStorageStore.get(key) ?? null),
      key: vi.fn((index: number) => Array.from(localStorageStore.keys())[index] ?? null),
      removeItem: vi.fn((key: string) => {
        localStorageStore.delete(key)
      }),
      setItem: vi.fn((key: string, value: string) => {
        localStorageStore.set(key, value)
      }),
    }
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
    window.history.replaceState(null, '', '/')
  })

  it.each(['admin', ' ADMIN ', '管理员', '平台管理员', 'platform_admin', '  '])('suppresses redundant platform sidebar remark %j without hiding account data', async (remark) => {
    const fetchMock = mockFetchForAdmin()
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/auth/me') return jsonResponse({ account: { ...adminAccount, platformRoleLabel: remark } })
      return original(input, init)
    })
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: /我的账号/i })
    const footer = container.querySelector('.passauth-sidebar-footer')
    expect(footer).toHaveTextContent('admin · 平台管理员')
    expect(footer).not.toHaveTextContent('备注：')
    if (remark.trim()) expect(screen.getByText('显示备注')).toBeInTheDocument()
  })

  it('keeps summaries in account management without duplicating the personal account page', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    expect(screen.queryByRole('group', { name: '账号摘要' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /用户与权限/i }))
    const summary = await screen.findByRole('group', { name: '账号与访问摘要' })
    expect(summary).toBeInTheDocument()
    await waitFor(() => expect(within(summary).getByText(`${MODULE_KEYS.length + 2} 项`)).toBeInTheDocument())
    expect(within(summary).queryByText(`${MODULE_KEYS.length + 1} 项`)).not.toBeInTheDocument()
  })

  it('receives the App-owned toast event through the real workspace listener', async () => {
    mockFetchForAdmin()
    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    expect(document.querySelector('.trada-toast-viewport')).toHaveAttribute('aria-live', 'polite')

    act(() => {
      window.dispatchEvent(new CustomEvent(PASSAUTH_TOAST_EVENT, {
        detail: { message: 'PassAuth 真实事件通知', tone: 'success' },
      }))
    })

    expect(screen.getByText('PassAuth 真实事件通知')).toHaveClass('trada-toast--success')
  })

  it('uses semantic shared column geometry without hiding direct App grants or password actions', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)

    const table = screen.getByRole('table', { name: /^账号$/i })
    const columns = table.querySelectorAll('colgroup col')
    const operatorRow = getAccountRow('operator')

    expect(table).toHaveClass('trada-data-table')
    expect(columns).toHaveLength(MODULE_KEYS.length + 7)
    expect(columns[0]).toHaveClass('trada-data-table__column--identity')
    expect(columns[2]).toHaveClass('trada-data-table__column--status')
    expect([...columns].filter((column) => column.classList.contains('trada-data-table__column--compact-control'))).toHaveLength(MODULE_KEYS.length)
    expect(columns[MODULE_KEYS.length + 4]).toHaveClass('trada-data-table__column--date')
    expect(columns[MODULE_KEYS.length + 5]).toHaveClass('trada-data-table__column--wide-actions')
    expect(columns[MODULE_KEYS.length + 6]).toHaveClass('trada-data-table__column--wide-actions')
    expect(table).toHaveStyle({ '--trada-data-table-min-width': '84rem' })
    expect(within(operatorRow).getAllByRole('checkbox')).toHaveLength(MODULE_KEYS.length)
    expect(within(operatorRow).getByRole('checkbox', { name: /Folio/ })).not.toBeChecked()
    expect(within(operatorRow).getByRole('checkbox', { name: /Label/ })).not.toBeChecked()
    const resetPasswordAction = within(operatorRow).getByRole('button', { name: /重置 operator 密码/i })
    expect(resetPasswordAction).toHaveClass('text-action--danger')
    expect(resetPasswordAction.closest('.table-actions')).not.toBeNull()
    expect(within(operatorRow).getByRole('button', { name: /配置角色与权限.*operator/i })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '角色与权限' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '密码' })).toBeInTheDocument()
    expect(appStyles).not.toContain('.table-action-button')
  })

  it('platform admin lands on their own account before opening permission management', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.getAllByText('管理员').length).toBeGreaterThan(0)
    expect(screen.getByText('显示名')).toBeInTheDocument()
    expect(screen.queryByText(/当前登录：admin/i)).not.toBeInTheDocument()
    const appSwitch = screen.getByRole('button', { name: '切换软件' })
    expect(appSwitch).toHaveAttribute('aria-expanded', 'false')
    await user.click(appSwitch)
    const switchMenu = await screen.findByRole('menu', { name: '切换软件' })
    expect(within(switchMenu).getByRole('menuitem', { name: /FormDesk 制单/i })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(switchMenu).getByRole('menuitem', { name: /Stoka 计划/i })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(switchMenu).getByRole('menuitem', { name: /PassAuth 账号/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByLabelText('Expenses 已开通')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /用户与权限/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /权限调试/i })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /^账号$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /切换平台/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())

    await user.click(screen.getByRole('button', { name: /用户与权限/i }))

    expect(await screen.findByRole('heading', { name: /用户与权限/i })).toBeInTheDocument()
    const table = screen.getByRole('table', { name: /^账号$/i })
    expect(table).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '账号类型' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '显示名' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '用户名' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'Expenses' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '平台管理员' })).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '角色与权限' })).toBeInTheDocument()

    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('admin')
    expect(rows[0]).toHaveTextContent('管理员')
    expect(rows[0]).toHaveTextContent('平台管理员')
    expect(rows.slice(1).every((row) => row.textContent?.includes('普通账号'))).toBe(true)

    const operatorRow = getAccountRow('operator')
    const disabledRow = getAccountRow('disabled-user')

    expect(within(operatorRow).getByRole('checkbox', { name: /为 operator 收回 Expenses/i })).toBeChecked()
    expect(within(disabledRow).getByRole('checkbox', { name: /为 disabled-user 开通 Expenses/i })).not.toBeChecked()
    expect(within(operatorRow).getByRole('checkbox', { name: /为 operator 收回 FormDesk/i })).toBeChecked()
    expect(within(operatorRow).getByRole('checkbox', { name: /为 operator 开通 Stoka/i })).not.toBeChecked()
    expect(within(operatorRow).getByRole('checkbox', { name: /为 operator 开通 Seal/i })).not.toBeChecked()
    expect(within(disabledRow).getByRole('checkbox', { name: /为 disabled-user 收回 Stoka/i })).toBeChecked()
    expect(within(table).queryByText(/已开通|未开通/)).not.toBeInTheDocument()

    const moduleAccessFilter = screen.getByRole('combobox', { name: '模块访问' })
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '已开通 Expenses' }))
    expect(getAccountRow('operator')).toBeInTheDocument()
    expect(screen.queryByText('disabled-user')).not.toBeInTheDocument()
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '全部模块' }))

    expect(operatorRow).not.toHaveAttribute('tabindex')
    expect(operatorRow).not.toHaveAttribute('aria-selected')
    await user.click(getAccountSettingsButton('operator'))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*运营账号.*operator/i })
    expect(within(dialog).getByLabelText(/^显示名$/i)).toHaveValue('运营账号')

    await user.click(screen.getByRole('button', { name: /我的账号/i }))
    expect(screen.getByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /^账号$/i })).not.toBeInTheDocument()
  })

  it('keeps the current page selected when the app reloads', async () => {
    window.history.replaceState(null, '', '/trada/account-center?view=permissions&filter=active#accounts')
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('button', { name: /用户与权限/i })).toHaveClass('nav-item--active')
    expect(await screen.findByRole('heading', { name: /用户与权限/i })).toBeInTheDocument()
    expect(window.location.search).toBe('?view=permissions&filter=active')
    expect(window.location.hash).toBe('#accounts')
  })

  it('falls back from an inaccessible refreshed page without losing other URL state', async () => {
    window.history.replaceState(null, '', '/trada/account-center?view=permissions&filter=mine#account')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ account: operatorAccount })))

    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: /我的账号/i })).toHaveClass('nav-item--active'))
    expect(window.location.search).toBe('?view=account&filter=mine')
    expect(window.location.hash).toBe('#account')
  })

  it('renders compact sr-only Page headers for the three PassAuth sidebar views', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    const { container } = render(<App />)

    const accountHeader = await waitFor(() => {
      const header = container.querySelector('.account-dashboard > .workspace-header')
      expect(header).toBeInTheDocument()
      return header as HTMLElement
    })
    expect(accountHeader).toHaveClass('workspace-header--actionbar')
    expect(within(accountHeader).getByRole('heading', { name: '我的账号' })).toHaveClass('sr-only')
    expect(screen.queryByText('查看账号状态、模块访问和安全设置。')).not.toBeInTheDocument()
    expect(within(accountHeader).getByRole('button', { name: /管理所有账号/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /用户与权限/i }))
    const managerHeader = await waitFor(() => {
      const header = container.querySelector('.manager-screen > .workspace-header')
      expect(header).toBeInTheDocument()
      return header as HTMLElement
    })
    expect(managerHeader).toHaveClass('workspace-header--actionbar')
    expect(within(managerHeader).getByRole('heading', { name: '用户与权限' })).toHaveClass('sr-only')
    expect(screen.queryByText(/管理账号状态、模块访问和业务权限入口。/i)).not.toBeInTheDocument()
    expect(within(managerHeader).getByRole('button', { name: /新增账号/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /权限调试/i }))
    const debugHeader = await waitFor(() => {
      const header = container.querySelector('.permission-debug-screen > .workspace-header')
      expect(header).toBeInTheDocument()
      return header as HTMLElement
    })
    expect(debugHeader).toHaveClass('workspace-header--actionbar')
    expect(within(debugHeader).getByRole('heading', { name: '权限调试' })).toHaveClass('sr-only')
    expect(screen.queryByText(/查看目标账号的模块入口和业务权限结果。/i)).not.toBeInTheDocument()
    expect(within(debugHeader).getByText('临时模拟')).toBeInTheDocument()
  })

  it('keeps module-access background rules behind the panel help control', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    const helpText = '显示共享 App 开通开关。实际能否进入还取决于账号状态、密码修改要求和模块资料状态。'
    expect(screen.queryByText(helpText)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '平台开通状态说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(helpText)
  })

  it('keeps diagnostics below the account table so filters and table stay the first workflow', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    const table = screen.getByRole('table', { name: /^账号$/i })
    const systemDiagnostics = await screen.findByRole('region', { name: /系统连接/i })
    const loginDiagnostics = await screen.findByRole('region', { name: /登录记录/i })

    expect(table.compareDocumentPosition(systemDiagnostics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(systemDiagnostics.compareDocumentPosition(loginDiagnostics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('locks the cached PassAuth workspace after 1 hour idle and blocks page actions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      const fetchMock = mockFetchForAdmin()
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

      render(<App />)

      expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

      await act(async () => undefined)
      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000 + 1)
      })

      const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
      expect(dialog).toHaveTextContent('登录已过期，可能因超过 1 小时没有操作或已在其他标签页退出')
      const reloginLink = within(dialog).getByRole('link', { name: '重新登录' })
      expect(reloginLink).toHaveAttribute(
        'href',
        '/trada/login?next=/trada/passauth/',
      )
      expect(document.activeElement).toBe(reloginLink)

      await user.tab()
      expect(dialog).toContainElement(document.activeElement as HTMLElement)

      await user.keyboard('{Escape}')
      expect(screen.getByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: /用户与权限/i }))

      expect(screen.getByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: /用户与权限/i })).not.toBeInTheDocument()
      expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the login panel centered without reserving a top offset', () => {
    expect(appStyles).toContain('place-items: center;')
    expect(appStyles).toContain('min-height: 100dvh;')
    expect(appStyles).not.toContain('place-items: start center;')
    expect(appStyles).not.toContain('padding-top: 72px;')
  })

  it('keeps a stable login error row before and after validation errors', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    const loginPanel = document.querySelector('.login-panel')
    const stableErrorRow = loginPanel?.querySelector('.login-error-message')

    expect(stableErrorRow).toBeInTheDocument()
    expect(stableErrorRow).toHaveClass('login-error-message--empty')

    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(stableErrorRow).toHaveTextContent('请输入用户名和密码')
    expect(stableErrorRow).not.toHaveClass('login-error-message--empty')
  })

  it('shows the software picker only after credentials are verified, and disables unavailable Apps', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/stoka/?view=inventory')
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: authenticated ? operatorAccount : null })
      }

      if (String(input) === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: operatorAccount })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: /软件选择/i })).not.toBeInTheDocument()
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(await screen.findByRole('heading', { name: /选择要打开的软件/i })).toBeInTheDocument()
    expect(screen.getByText('当前账号：运营账号（operator）')).toBeInTheDocument()
    const destinationGroup = softwarePicker()
    const stokaOption = within(destinationGroup).getByRole('radio', { name: /Stoka.*未开通/i })

    expect(stokaOption).toBeDisabled()
    expect(stokaOption).toHaveAttribute('data-radio-value', '/trada/stoka/?view=inventory')
    expect(within(destinationGroup).getAllByRole('radio')).toHaveLength(TRADA_APP_SWITCH_OPTIONS.length)
    expect(within(destinationGroup).getByRole('radio', { name: /FormDesk.*制单/i })).toBeChecked()
    expect(within(destinationGroup).getByRole('radio', { name: /Seal.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Expenses.*报销/i })).toBeEnabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Richer.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Calculator.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Folio.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Buttercheck.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /Label.*未开通/i })).toBeDisabled()
    expect(within(destinationGroup).getByRole('radio', { name: /PassAuth.*账号/i })).toBeEnabled()

    const categorySections = within(destinationGroup).getAllByRole('group')
    expect(categorySections.map((section) => section.getAttribute('aria-labelledby'))).toHaveLength(4)
    expect(categorySections.map((section) => section.textContent)).toEqual([
      expect.stringMatching(/^效率工具Tools/),
      expect.stringMatching(/^流程办理Workflows/),
      expect.stringMatching(/^业务管理Management/),
      expect.stringMatching(/^基础服务Foundation/),
    ])
    expect(within(categorySections[0]).getAllByRole('radio').map((radio) => radio.getAttribute('data-radio-value'))).toEqual([
      '/trada/formdesk/',
      '/trada/calculator/',
      '/trada/buttercheck/',
      '/trada/label/',
    ])

    const formDeskRadio = within(destinationGroup).getByRole('radio', { name: /FormDesk.*制单/i })
    const expensesRadio = within(destinationGroup).getByRole('radio', { name: /Expenses.*报销/i })
    formDeskRadio.focus()
    await user.keyboard('{ArrowDown}')

    expect(expensesRadio).toHaveFocus()
    expect(expensesRadio).toBeChecked()
    expect(within(destinationGroup).getAllByRole('radio').filter((radio) => radio.tabIndex === 0)).toEqual([expensesRadio])
  })

  it('groups an authorized App subset in presentation order and omits empty categories', () => {
    const authorizedSubset = TRADA_APP_SWITCH_OPTIONS.filter(({ key }) => (
      key === 'formdesk' || key === 'expenses' || key === 'passauth'
    ))
    const groups = groupAppSwitchOptions(authorizedSubset)

    expect(groups.map((group) => group.key)).toEqual(['tools', 'workflows', 'foundation'])
    expect(groups.flatMap((group) => group.options.map((option) => option.key))).toEqual([
      'formdesk',
      'expenses',
      'passauth',
    ])
  })

  it('lets platform administrators choose every App regardless of individual grant rows', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: authenticated ? adminAccount : null })
      }

      if (String(input) === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: adminAccount })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'admin')
    await user.type(screen.getByLabelText(/^密码$/i), 'admin-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })

    expect(within(destinationGroup).getByRole('radio', { name: /FormDesk.*制单/i })).toBeChecked()
    expect(within(destinationGroup).getAllByRole('radio')).toHaveLength(TRADA_APP_SWITCH_OPTIONS.length)
    expect(within(destinationGroup).getAllByRole('radio').filter((radio) => radio.hasAttribute('disabled'))).toHaveLength(0)
  })

  it('opens a reloadable software picker after credential verification from a non-login route', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=account#security')
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/me') return jsonResponse({ account: authenticated ? operatorAccount : null })
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: operatorAccount })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    const mounted = render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(screen.queryByRole('heading', { name: /我的账号/i })).not.toBeInTheDocument()
    expect(window.location.pathname).toBe(TRADA_LOGIN_PATH)
    expect(window.location.hash).toBe('#security')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('account')
    expect(safeNextPath(new URLSearchParams(window.location.search).get('next'))).toBe('/trada/passauth/?view=account#security')
    expect(within(destinationGroup).getByRole('radio', { name: /PassAuth.*账号/i })).toBeChecked()

    mounted.unmount()
    render(<App />)

    const restoredDestinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(restoredDestinationGroup).getByRole('radio', { name: /PassAuth.*账号/i })).toBeChecked()
  })

  it('keeps PassAuth available to a zero-grant account and lets it switch accounts safely', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    const zeroGrantAccount = {
      ...operatorAccount,
      grants: operatorAccount.grants.map((grant) => ({ ...grant, enabled: false })),
    }
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/me') return jsonResponse({ account: authenticated ? zeroGrantAccount : null })
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: zeroGrantAccount })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        authenticated = false
        return jsonResponse({ ok: true })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getAllByRole('radio').filter((radio) => radio.hasAttribute('disabled'))).toHaveLength(TRADA_APP_SWITCH_OPTIONS.length - 1)
    expect(within(destinationGroup).getByRole('radio', { name: /PassAuth.*账号/i })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: /切换账号/i }))

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/logout', expect.objectContaining({ method: 'POST' }))
  })

  it('rechecks the session and grant before opening a selected App', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    let authenticated = false
    let formDeskEnabled = true
    let deferLaunchVerification = false
    let resolveLaunchVerification: (response: Response) => void = () => {
      throw new Error('软件启动校验尚未开始')
    }
    const launchVerification = new Promise<Response>((resolve) => {
      resolveLaunchVerification = resolve
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const account = {
        ...operatorAccount,
        grants: operatorAccount.grants.map((grant) => (
          grant.moduleKey === 'formdesk' ? { ...grant, enabled: formDeskEnabled } : grant
        )),
      }

      if (url === '/trada/passauth/api/auth/me') {
        if (authenticated && deferLaunchVerification) {
          return launchVerification
        }
        return jsonResponse({ account: authenticated ? account : null })
      }
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))
    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    const formDeskRadio = within(destinationGroup).getByRole('radio', { name: /FormDesk.*制单/i })
    formDeskRadio.focus()
    expect(formDeskRadio).toHaveFocus()

    formDeskEnabled = false
    deferLaunchVerification = true
    await user.click(screen.getByRole('button', { name: /打开软件/i }))
    expect(screen.getByRole('button', { name: /^正在确认$/i })).toBeDisabled()
    expect(formDeskRadio).toBeDisabled()
    expect(formDeskRadio).toHaveAttribute('aria-disabled', 'true')
    expect(formDeskRadio).toHaveAttribute('tabindex', '-1')
    expect(formDeskRadio).not.toHaveFocus()

    deferLaunchVerification = false
    resolveLaunchVerification(jsonResponse({ account: {
      ...operatorAccount,
      grants: operatorAccount.grants.map((grant) => (
        grant.moduleKey === 'formdesk' ? { ...grant, enabled: false } : grant
      )),
    } }))

    expect(await screen.findByText('该软件尚未开通，请选择已开通的软件')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /FormDesk.*未开通/i })).toBeDisabled()
  })

  it('requires a fresh choice when the verified session changes to another account', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    let authenticated = false
    let currentAccount = operatorAccount
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/trada/passauth/api/auth/me') return jsonResponse({ account: authenticated ? currentAccount : null })
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: operatorAccount })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: /^登录$/i })
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'operator-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))
    await screen.findByRole('radiogroup', { name: /软件选择/i })

    currentAccount = adminAccount
    await user.click(screen.getByRole('button', { name: /打开软件/i }))

    expect(await screen.findByText('登录身份已变更，请重新选择软件')).toBeInTheDocument()
    expect(screen.getByText('当前账号：管理员（admin）')).toBeInTheDocument()
  })

  it('shows the Trada platform version with the credential form', async () => {
    window.history.replaceState(null, '', TRADA_LOGIN_PATH)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    }))

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    const version = screen.getByLabelText(`Trada 版本 ${formatAppReleaseVersionLabel(TRADA_RELEASE_VERSION)}`)

    expect(version).toHaveTextContent(formatTradaReleaseVersionLabel())
    expect(screen.queryByRole('radiogroup', { name: /软件选择/i })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(`版本 ${formatAppReleaseVersionLabel(getAppReleaseVersion('passauth'))}`)).not.toBeInTheDocument()
    expect(loginSource).toContain('TRADA_RELEASE_VERSION')
    expect(loginSource).toContain('formatTradaReleaseVersionLabel')
    expect(loginSource).not.toContain('getAppReleaseVersion')
  })

  it('admin can inspect another account permission debug view without impersonating it', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /权限调试/i }))

    expect(await screen.findByRole('heading', { name: /权限调试/i })).toBeInTheDocument()
    const debugBoundaryHelp = '仅为当前管理员生成临时调试入口；实际界面由目标账号在 FormDesk、Stoka 或 Seal 的本地权限决定，不会把业务权限写入 PassAuth。'
    expect(screen.queryByText(debugBoundaryHelp)).not.toBeInTheDocument()
    expect(screen.getByText('不修改模块权限；进入应用后，实际操作按目标账号权限校验。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '调试边界说明' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(debugBoundaryHelp)
    expect(screen.getByLabelText('选择调试账号')).toHaveValue('auth-user-operator')
    expect(await screen.findByText(/正在查看：运营账号（operator）/i)).toBeInTheDocument()
    expect(screen.getByText('Stoka 共享访问开关未打开')).toBeInTheDocument()
    expect(screen.getByText('Customer A')).toBeInTheDocument()
    expect(screen.queryByText('Customer B')).not.toBeInTheDocument()
    expect(screen.getByText('当前角色', { selector: 'dt' }).nextElementSibling).toHaveTextContent('计划员')
    expect(screen.getByText('需求、分配、缺口处理')).toBeInTheDocument()
    expect(screen.getAllByText('读写').length).toBeGreaterThan(0)
    expect(screen.getByRole('checkbox', { name: /塔斯汀/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /正新/i })).not.toBeChecked()
    expect(screen.getByRole('region', { name: /FormDesk 有效页面权限/i })).toHaveTextContent('导出单据命中')
    expect(screen.getByRole('region', { name: /FormDesk 有效页面权限/i })).toHaveTextContent('资料设置未命中')
    expect(screen.getByRole('region', { name: /Stoka 有效页面权限/i })).toHaveTextContent('库存编辑命中')
    expect(screen.getByRole('region', { name: /Stoka 有效页面权限/i })).toHaveTextContent('系统设置未命中')
    expect(screen.getByRole('region', { name: /Seal 有效页面权限/i })).toHaveTextContent('归档用印命中')
    expect(screen.getByRole('region', { name: /Seal 有效页面权限/i })).toHaveTextContent('印章维护未命中')

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-access-status',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(fetchMock).not.toHaveBeenCalledWith('/api/auth/login', expect.anything())
    const mutatingOperatorRequests = fetchMock.mock.calls.filter(([input, init]) => {
      const method = init?.method ?? 'GET'
      return String(input).includes('/api/passauth/accounts/auth-user-operator') && method !== 'GET'
    })
    expect(mutatingOperatorRequests).toHaveLength(0)
  })

  it('admin can launch an enabled module from permission debug while blocked modules stay disabled', async () => {
    const fetchMock = mockFetchForAdmin()
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.click(screen.getByRole('button', { name: /权限调试/i }))
    await screen.findByText(/正在查看：运营账号（operator）/i)

    const openFormDesk = screen.getByRole('button', { name: /以 运营账号 身份打开 FormDesk/i })
    expect(openFormDesk).toBeEnabled()
    expect(screen.getByRole('button', { name: /以 运营账号 身份打开 Stoka/i })).toBeDisabled()

    await user.click(openFormDesk)

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/permission-debug/formdesk',
      expect.objectContaining({
        credentials: 'same-origin',
        method: 'POST',
      }),
    )
    expect(openSpy).toHaveBeenCalledWith('/trada/formdesk/?passauthDebug=operator', '_self', 'noopener')
  })

  it('normal user sees their own account and platform switch without PassAuth admin controls', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = mockedPassAuthApiPath(input)

      if (url === '/api/auth/me') {
        return jsonResponse({
          account: {
            ...adminAccount,
            id: 'auth-user-normal',
            username: 'normal-user',
            displayName: '普通用户',
            isPlatformAdmin: false,
            grants: [
              { accountId: 'auth-user-normal', moduleKey: 'formdesk', enabled: true },
              { accountId: 'auth-user-normal', moduleKey: 'stoka', enabled: false },
              { accountId: 'auth-user-normal', moduleKey: 'seal', enabled: false },
              { accountId: 'auth-user-normal', moduleKey: 'expenses', enabled: false },
            ],
          },
        })
      }

      if (url === '/api/auth/password') {
        return jsonResponse({ ok: true })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(screen.getAllByText(/normal-user/i).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/普通用户/i).length).toBeGreaterThan(0)
    const appSwitch = screen.getByRole('button', { name: '切换软件' })
    await user.click(appSwitch)
    const switchMenu = await screen.findByRole('menu', { name: '切换软件' })
    expect(within(switchMenu).getByRole('menuitem', { name: /FormDesk 制单/i })).toHaveAttribute('href', '/trada/formdesk/')
    expect(within(switchMenu).getByRole('menuitem', { name: /Stoka 计划/i })).toHaveAttribute('href', '/trada/stoka/')
    expect(within(switchMenu).getByRole('menuitem', { name: /PassAuth 账号/i })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { name: /修改密码/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /用户与权限/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /权限调试/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /^账号$/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
  })

  it.each([
    ['/trada/formdesk/', 'FormDesk'],
    ['/trada/stoka/', 'Stoka'],
    ['/trada/seal/', 'Seal'],
    ['/trada/expenses/', 'Expenses'],
  ])('forces temporary-password users to change their password before opening %s', async (nextPath) => {
    window.history.replaceState(null, '', `/trada/login?next=${nextPath}`)
    const temporaryAccount = {
      ...adminAccount,
      id: 'auth-user-operator',
      username: 'operator',
      displayName: '运营账号',
      isPlatformAdmin: false,
      mustChangePassword: true,
      grants: [
        { accountId: 'auth-user-operator', moduleKey: 'formdesk', enabled: true },
        { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: true },
        { accountId: 'auth-user-operator', moduleKey: 'seal', enabled: true },
        { accountId: 'auth-user-operator', moduleKey: 'expenses', enabled: true },
      ],
    }
    let isAuthenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/trada/passauth/api/auth/me' && method === 'GET') {
        return jsonResponse({ account: isAuthenticated ? temporaryAccount : null })
      }

      if (url === '/trada/passauth/api/auth/login' && method === 'POST') {
        isAuthenticated = true
        return jsonResponse({ account: temporaryAccount })
      }

      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'temporary-password')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(await screen.findByRole('heading', { name: /请先修改临时密码/i })).toBeInTheDocument()
    expect(screen.getByText(/修改完成并重新登录后，将继续打开所选软件/i)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /我的账号/i })).not.toBeInTheDocument()
  })

  it('returns to the software picker after a required password change and re-login', async () => {
    window.history.replaceState(null, '', '/trada/passauth/')
    const temporaryAccount = {
      ...operatorAccount,
      mustChangePassword: true,
    }
    const readyAccount = {
      ...temporaryAccount,
      mustChangePassword: false,
    }
    let passwordChanged = false
    let authenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: authenticated ? readyAccount : passwordChanged ? readyAccount : temporaryAccount })
      }
      if (url === '/trada/passauth/api/auth/password' && init?.method === 'POST') {
        passwordChanged = true
        return jsonResponse({ ok: true })
      }
      if (url === '/trada/passauth/api/auth/login' && init?.method === 'POST') {
        authenticated = true
        return jsonResponse({ account: readyAccount })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('heading', { name: /请先修改临时密码/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText('当前密码'), 'temporary-password')
    await user.type(screen.getByLabelText('新密码'), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: '修改密码' }))

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^用户名$/i), 'operator')
    await user.type(screen.getByLabelText(/^密码$/i), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: /^登录$/i }))

    expect(await screen.findByRole('radiogroup', { name: /软件选择/i })).toBeInTheDocument()
  })

  it('submits browser-autofilled login fields that did not trigger React change events', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/passauth/')
    let isAuthenticated = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/trada/passauth/api/auth/me' && method === 'GET') {
        return jsonResponse({ account: isAuthenticated ? adminAccount : null })
      }

      if (url === '/trada/passauth/api/auth/login' && method === 'POST') {
        isAuthenticated = true
        return jsonResponse({ account: adminAccount })
      }

      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    const refreshIdentity = vi.fn(async () => {})
    render(<PreviewChromeContext.Provider value={{ action: null, banner: null, refreshIdentity }}><App /></PreviewChromeContext.Provider>)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    const usernameInput = screen.getByLabelText(/^用户名$/i) as HTMLInputElement
    const passwordInput = screen.getByLabelText(/^密码$/i) as HTMLInputElement
    const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

    nativeValueSetter?.call(usernameInput, 'admin')
    nativeValueSetter?.call(passwordInput, 'admin-password')

    const loginButton = screen.getByRole('button', { name: /^登录$/i })
    expect(loginButton).toBeEnabled()
    await user.click(loginButton)

    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getByRole('radio', { name: /PassAuth.*账号/i })).toBeChecked()
    await user.click(screen.getByRole('button', { name: /打开软件/i }))

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    expect(refreshIdentity).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'admin-password' }),
      }),
    )
  })

  it('uses the PassAuth API prefix on public PassAuth routes', async () => {
    window.history.replaceState(null, '', '/trada/passauth/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything())
  })

  it('uses the PassAuth API prefix when the platform app is opened from the root shell', async () => {
    window.history.replaceState(null, '', '/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({ account: null })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything())
  })

  it('login next path only allows Trada module destinations', () => {
    expect(safeNextPath('/')).toBeNull()
    expect(safeNextPath('/trada/')).toBe('/trada/')
    expect(safeNextPath('/trada/formdesk/')).toBe('/trada/formdesk/')
    expect(safeNextPath('/trada/stoka/?view=inventory')).toBe('/trada/stoka/?view=inventory')
    expect(safeNextPath('/trada/passauth/')).toBe('/trada/passauth/')
    expect(safeNextPath('https://example.com')).toBeNull()
    expect(safeNextPath('//example.com/path')).toBeNull()
    expect(safeNextPath('/api/auth/logout')).toBeNull()
  })

  it('restores the software picker for an existing session on the login route', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/stoka/')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({
          account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
        })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything()))
    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getByRole('radio', { name: /Stoka.*计划/i })).toBeChecked()
    expect(fetchMock).not.toHaveBeenCalledWith('/api/passauth/accounts', expect.anything())
  })

  it('does not auto-open an unavailable requested deep link for an existing session', async () => {
    window.history.replaceState(null, '', `${TRADA_LOGIN_PATH}?next=/trada/richer/?view=contracts`)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/trada/passauth/api/auth/me') {
        return jsonResponse({
          account: { ...adminAccount, id: 'auth-user-normal', username: 'normal-user', isPlatformAdmin: false },
        })
      }

      throw new Error(`Unexpected request: ${String(input)}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/passauth/api/auth/me', expect.anything()))
    const destinationGroup = await screen.findByRole('radiogroup', { name: /软件选择/i })
    expect(within(destinationGroup).getByRole('radio', { name: /FormDesk.*制单/i })).toBeChecked()
    expect(within(destinationGroup).getByRole('radio', { name: /Richer.*未开通/i })).toBeDisabled()
  })

  it('admin can enable App access directly from the account list', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = screen.getByRole('row', { name: /运营账号.*operator/i })
    const stokaCheckbox = within(operatorRow).getByRole('checkbox', { name: /为 operator 开通 Stoka/i })

    expect(stokaCheckbox).not.toBeChecked()
    await user.click(stokaCheckbox)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/stoka',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      }),
    ))
    expect(stokaCheckbox).toBeChecked()
  })

  it('restores the account-list checkbox and reports the error when App access cannot be saved', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/passauth/accounts/auth-user-operator/module-grants/stoka') {
        return jsonResponse({ message: 'Stoka 平台权限保存失败' }, { status: 500 })
      }
      return baseImplementation(input, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    const stokaCheckbox = within(operatorRow).getByRole('checkbox', { name: /为 operator 开通 Stoka/i })
    await user.click(stokaCheckbox)

    expect(await screen.findByText('Stoka 平台权限保存失败')).toBeInTheDocument()
    expect(stokaCheckbox).not.toBeChecked()
  })

  it('tracks concurrent account-list App updates independently', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let resolveStoka!: (response: Response) => void
    let resolveSeal!: (response: Response) => void
    const stokaResponse = new Promise<Response>((resolve) => { resolveStoka = resolve })
    const sealResponse = new Promise<Response>((resolve) => { resolveSeal = resolve })
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/passauth/accounts/auth-user-operator/module-grants/stoka') return stokaResponse
      if (url === '/api/passauth/accounts/auth-user-operator/module-grants/seal') return sealResponse
      return baseImplementation(input, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    const stokaCheckbox = within(operatorRow).getByRole('checkbox', { name: /为 operator 开通 Stoka/i })
    const sealCheckbox = within(operatorRow).getByRole('checkbox', { name: /为 operator 开通 Seal/i })
    await user.click(stokaCheckbox)
    await user.click(sealCheckbox)

    await waitFor(() => {
      expect(stokaCheckbox).toBeDisabled()
      expect(sealCheckbox).toBeDisabled()
    })
    resolveStoka(jsonResponse({ grant: { accountId: 'auth-user-operator', moduleKey: 'stoka', enabled: true } }))
    await waitFor(() => expect(stokaCheckbox).not.toBeDisabled())
    expect(sealCheckbox).toBeDisabled()

    resolveSeal(jsonResponse({ grant: { accountId: 'auth-user-operator', moduleKey: 'seal', enabled: true } }))
    await waitFor(() => expect(sealCheckbox).not.toBeDisabled())
  })

  it('admin can revoke App access from the account list with username confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = screen.getByRole('row', { name: /运营账号.*operator/i })
    await user.click(within(operatorRow).getByRole('checkbox', { name: /为 operator 收回 Expenses/i }))

    const confirmDialog = await screen.findByRole('dialog', { name: /收回 Expenses 平台权限/i })
    expect(screen.queryByRole('dialog', { name: /账号设置.*operator/i })).not.toBeInTheDocument()
    await user.type(within(confirmDialog).getByRole('textbox'), 'operator')
    await user.click(within(confirmDialog).getByRole('button', { name: /确认收回/i }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/expenses',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ enabled: false, confirmation: 'operator' }),
      }),
    ))
  })

  it('does not show App access controls inside account details', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')

    expect(within(dialog).queryByRole('region', { name: /^模块访问$/i })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('switch', { name: /模块访问/i })).not.toBeInTheDocument()
  })

  it('shows every App as permanently enabled for a platform admin in the account list', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const adminRow = getAccountRow('admin')

    for (const label of ['FormDesk', 'Stoka', 'Seal', 'Expenses']) {
      const moduleCheckbox = within(adminRow).getByRole('checkbox', { name: new RegExp(`admin 的 ${label} 平台权限`, 'i') })
      expect(moduleCheckbox).toBeChecked()
      expect(moduleCheckbox).toBeDisabled()
      expect(moduleCheckbox).toHaveAccessibleDescription('平台管理员始终开通全部 App')
    }
  })

  it('orders account modal sections from summary to business permissions, danger, and shared save actions', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const summaryRegion = within(dialog).getByRole('region', { name: /^账号摘要$/i })
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const dangerRegion = within(dialog).getByRole('region', { name: /^危险操作$/i })
    const saveActions = dialog.querySelector('.account-detail-dialog-actions')

    expect(summaryRegion).toHaveTextContent('账号类型')
    expect(summaryRegion).toHaveTextContent('状态')
    expect(summaryRegion.compareDocumentPosition(businessRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(businessRegion.compareDocumentPosition(dangerRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(saveActions).toHaveClass('modal-actions')
    expect(saveActions).toHaveTextContent('确认保存')
  })

  it('opens account settings through unique row actions and restores the action focus', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    const operatorSettings = getAccountSettingsButton('operator')
    expect(operatorRow).not.toHaveAttribute('tabindex')
    expect(operatorRow).not.toHaveAttribute('aria-selected')
    operatorSettings.focus()
    await user.keyboard('{Enter}')
    let dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/i })

    expect(dialog).toHaveAttribute('aria-modal', 'true')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /账号设置/i })).not.toBeInTheDocument())
    expect(operatorSettings).toHaveFocus()

    const disabledRow = getAccountRow('disabled-user')
    const disabledSettings = getAccountSettingsButton('disabled-user')
    expect(disabledSettings).not.toHaveAccessibleName(operatorSettings.getAttribute('aria-label') ?? '')
    await user.click(disabledSettings)
    dialog = await screen.findByRole('dialog', { name: /账号设置.*disabled-user/i })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /账号设置/i })).not.toBeInTheDocument())
    expect(disabledRow).not.toHaveFocus()
    expect(disabledSettings).toHaveFocus()
  })

  it('admin opens a dialog to bulk edit PassAuth and module sidebar role labels', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    expect(screen.queryByRole('region', { name: /^显示备注$/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^编辑显示备注$/i }))

    const roleLabelDialog = await screen.findByRole('dialog', { name: /^批量编辑显示备注$/i })
    expect(roleLabelDialog).toHaveClass('modal-panel')
    expect(roleLabelDialog.closest('.modal-backdrop')).not.toBeNull()
    const roleLabelRegion = within(roleLabelDialog).getByRole('region', { name: /^显示备注$/i })
    const adminPassAuthInput = within(roleLabelRegion).getByLabelText('admin 的 PassAuth 显示备注')
    const operatorFormDeskInput = within(roleLabelRegion).getByLabelText('operator 的 FormDesk 显示备注')
    const disabledStokaInput = within(roleLabelRegion).getByLabelText('disabled-user 的 Stoka 显示备注')

    expect(within(roleLabelRegion).getByRole('columnheader', { name: 'PassAuth' })).toBeInTheDocument()
    expect(within(roleLabelRegion).getAllByText('实际角色：平台管理员')[0]).toBeInTheDocument()
    expect(await within(roleLabelRegion).findByText('实际角色：计划员')).toBeInTheDocument()
    expect(within(roleLabelRegion).getByText('实际角色：库存更新员')).toBeInTheDocument()
    expect(within(roleLabelRegion).getAllByText('实际角色：普通用户').length).toBeGreaterThanOrEqual(1)
    expect(within(roleLabelRegion).queryByText(/模块默认文字/i)).not.toBeInTheDocument()
    expect(within(roleLabelRegion).queryByText(/按 Stoka 角色显示/i)).not.toBeInTheDocument()
    expect(adminPassAuthInput).toHaveValue('')
    expect(operatorFormDeskInput).toHaveValue('制单员')
    expect(disabledStokaInput).toHaveValue('')

    await user.type(adminPassAuthInput, 'PassAuth 管理员')
    await user.clear(operatorFormDeskInput)
    await user.type(operatorFormDeskInput, '制单主管')
    await user.type(disabledStokaInput, '库存看板')
    await user.click(within(roleLabelDialog).getByRole('button', { name: /^保存显示备注$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-admin/platform-role-label',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ roleLabel: 'PassAuth 管理员' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/module-grants/formdesk/role-label',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ roleLabel: '制单主管' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-disabled/module-grants/stoka/role-label',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ roleLabel: '库存看板' }),
      }),
    )
    expect(await within(roleLabelRegion).findByText('已保存 3 项显示备注')).toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: /^PassAuth 侧边栏$/i })).getByText('admin · 平台管理员')).toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: /^PassAuth 侧边栏$/i })).getByLabelText(`版本 ${formatAppReleaseVersionLabel(getAppReleaseVersion('passauth'))}`)).toBeInTheDocument()

    expect(operatorFormDeskInput).toHaveValue('制单主管')
  })

  it('shows sanitized system connection diagnostics to platform admins', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    const connections = await screen.findByRole('region', { name: /系统连接/i })
    expect(within(connections).getByText('FormDesk')).toBeInTheDocument()
    expect(within(connections).getAllByText('连接正常')).toHaveLength(2)
    expect(within(connections).getByText('Stoka')).toBeInTheDocument()
    expect(within(connections).getByText('Seal')).toBeInTheDocument()
    expect(within(connections).getByText('TRADA_INTERNAL_TOKEN 未配置')).toBeInTheDocument()
    expect(within(connections).getByText(/http:\/\/127\.0\.0\.1:8791/)).toBeInTheDocument()
    expect(within(connections).queryByText(/internal-secret/i)).not.toBeInTheDocument()
  })

  it('shows all users login records to platform admins', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    const records = await screen.findByRole('region', { name: /登录记录/i })
    expect(within(records).getByRole('columnheader', { name: '登录时间' })).toBeInTheDocument()
    expect(within(records).getByRole('columnheader', { name: '账号' })).toBeInTheDocument()
    expect(within(records).getByText('运营账号')).toBeInTheDocument()
    expect(within(records).getByText('operator')).toBeInTheDocument()
    expect(within(records).getByText('Operator Browser')).toBeInTheDocument()
    expect(within(records).getAllByText(/2026/).length).toBeGreaterThan(0)
  })

  it('keeps diagnostics and account creation behind explicit admin actions', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)

    expect(screen.queryByRole('region', { name: /系统连接/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /登录记录/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /^新增账号$/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /打开诊断/i }))

    expect(await screen.findByRole('region', { name: /系统连接/i })).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: /登录记录/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^新增账号$/i }))

    const dialog = await screen.findByRole('dialog', { name: /^新增账号$/i })
    expect(dialog).toHaveClass('modal-panel')
    expect(dialog.closest('.modal-backdrop')).not.toBeNull()
    expect(within(dialog).getByLabelText(/^用户名$/i)).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/初始密码/i)).not.toBeInTheDocument()
    expect(within(dialog).getByText(/系统将在创建时随机生成初始密码/i)).toBeInTheDocument()
  })

  it('admin can create an account and copy its generated temporary password', async () => {
    const fetchMock = mockFetchForAdmin()
    const writeText = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    render(<App />)

    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: /^新增账号$/i }))
    const createDialog = await screen.findByRole('dialog', { name: /^新增账号$/i })
    expect(screen.queryByRole('checkbox', { name: /平台管理员/i })).not.toBeInTheDocument()
    await user.type(within(createDialog).getByLabelText(/^用户名$/i), 'new-operator')
    await user.type(within(createDialog).getByLabelText(/^显示名$/i), '新运营')
    selectChoice(within(createDialog).getByLabelText('账号类型'), 'platform_admin')
    await user.click(within(createDialog).getByRole('button', { name: /创建账号/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          username: 'new-operator',
          displayName: '新运营',
          accountType: 'platform_admin',
        }),
      }),
    )
    expect(await within(createDialog).findByText(/账号已创建/i)).toBeInTheDocument()
    expect(within(createDialog).getByText(/username: new-operator/)).toBeInTheDocument()
    expect(within(createDialog).getByText(/password: Generated-Password_123456/)).toBeInTheDocument()

    await user.click(within(createDialog).getByRole('button', { name: /一键复制/i }))

    expect(writeText).toHaveBeenCalledWith('username: new-operator\npassword: Generated-Password_123456')
    expect(within(createDialog).getByText(/已复制/i)).toBeInTheDocument()

    writeText.mockRejectedValueOnce(new Error('clipboard denied'))
    await user.click(within(createDialog).getByRole('button', { name: /一键复制/i }))

    expect(await within(createDialog).findByRole('alert')).toHaveTextContent('无法复制初始密码，请手动复制')
  })

  it('admin can edit an existing account display name and account type', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '运营负责人')
    selectChoice(within(dialog).getByLabelText('账号类型'), 'platform_admin')
    await user.type(within(dialog).getByLabelText(/输入 operator 确认账号设置变更/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/profile',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          displayName: '运营负责人',
          accountType: 'platform_admin',
          confirmation: 'operator',
        }),
      }),
    )
    expect(await screen.findByText(/账号设置已保存/i)).toBeInTheDocument()
  })

  it('disables account detail closing controls while a shared save is in progress', async () => {
    const baseFetch = mockFetchForAdmin()
    let resolveProfileSave: (response: Response) => void = () => {
      throw new Error('账号保存尚未开始')
    }
    const profileSave = new Promise<Response>((resolve) => {
      resolveProfileSave = resolve
    })
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = mockedPassAuthApiPath(input)
      if (url === '/api/passauth/accounts/auth-user-operator/profile' && init?.method === 'PATCH') {
        return profileSave
      }
      return baseFetch(url, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '保存中的运营账号')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(within(dialog).queryByRole('button', { name: '关闭弹窗' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: /^确认保存$/i })).toBeDisabled()

    resolveProfileSave(jsonResponse({
      account: { ...operatorAccount, displayName: '保存中的运营账号' },
    }))

    expect(await screen.findByText(/账号设置已保存/i)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '关闭' })).toBeEnabled()
    expect(within(dialog).getByRole('button', { name: '关闭弹窗' })).toBeInTheDocument()
  })

  it('shows the real backend error when shared account save fails', async () => {
    const baseFetch = mockFetchForAdmin()
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = mockedPassAuthApiPath(input)
      const method = init?.method ?? 'GET'

      if (url === '/api/passauth/accounts/auth-user-operator/profile' && method === 'PATCH') {
        return jsonResponse({ message: '显示名保存失败：后端拒绝' }, { status: 500 })
      }

      return baseFetch(url, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '错误显示名')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(await screen.findByText('显示名保存失败：后端拒绝')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: /账号设置.*operator/i })).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/^显示名$/i)).toHaveValue('错误显示名')
    expect(screen.queryByText(/账号设置已保存|模块访问开关已保存/i)).not.toBeInTheDocument()
  })

  it('shows the committed outcome when account synchronization fails after saving', async () => {
    const baseFetch = mockFetchForAdmin()
    let writes = 0
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = mockedPassAuthApiPath(input)
      if (url === '/api/passauth/accounts/auth-user-operator/profile' && init?.method === 'PATCH') {
        writes += 1
        return jsonResponse({
          message: '账号资料同步需要人工核对，请稍后重试',
          committed: true,
          retryable: false,
        }, { status: 503 })
      }
      return baseFetch(url, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '已提交显示名')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(await screen.findByText(/账号操作已提交.*请勿重复保存/)).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/^显示名$/i)).toHaveValue('已提交显示名')
    expect(screen.queryByText(/账号设置已保存/)).not.toBeInTheDocument()
    expect(writes).toBe(1)
  })

  it('prompts before switching accounts with unsaved shared changes', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.clear(within(dialog).getByLabelText(/^显示名$/i))
    await user.type(within(dialog).getByLabelText(/^显示名$/i), '新的运营账号')
    await user.click(getAccountSettingsButton('disabled-user'))

    const confirmDialog = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    expect(confirmSpy).not.toHaveBeenCalled()
    await user.click(within(confirmDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: /账号设置.*operator/i })).toBeInTheDocument()
  })

  it('prompts before switching accounts with unsaved business permission changes', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')

    await screen.findByRole('heading', { name: /FormDesk 客户权限/i })
    await user.click(within(dialog).getByRole('checkbox', { name: /Customer B/i }))
    await user.click(getAccountSettingsButton('disabled-user'))

    const confirmDialog = await screen.findByRole('dialog', { name: '保存修改后继续？' })
    expect(confirmSpy).not.toHaveBeenCalled()
    await user.click(within(confirmDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: /账号设置.*operator/i })).toBeInTheDocument()
  })

  it('admin can disable accounts from PassAuth after username confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    selectChoice(within(dialog).getByLabelText('账号状态'), 'disabled')
    await user.type(within(dialog).getByLabelText(/输入 operator 确认账号设置变更/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /^确认保存$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled', confirmation: 'operator' }),
      }),
    )
    expect(await screen.findByText(/账号设置已保存/i)).toBeInTheDocument()
  })

  it('password reset requires confirmation', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    await user.click(within(dialog).getByRole('button', { name: /重置密码/i }))
    await user.type(within(dialog).getByLabelText(/新密码/i), 'NewPassword123')

    expect(within(dialog).getByRole('button', { name: /确认重置/i })).toBeDisabled()
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.anything(),
    )

    await user.type(within(dialog).getByLabelText(/^输入 operator 确认$/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /确认重置/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          newPassword: 'NewPassword123',
          confirmation: 'operator',
          mustChangePassword: true,
        }),
      }),
    )
  })

  it('admin can generate and copy a table row temporary password', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const fetchMock = mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    await user.click(within(operatorRow).getByRole('button', { name: /重置 operator 密码/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/temporary-password',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(
      await within(operatorRow).findByText((text) =>
        text.includes('username: operator') && text.includes('password: TempPass-123456'),
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('table', { name: /^账号$/i })).toHaveStyle({ '--trada-data-table-min-width': '84rem' })
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'white-space')).toBe('pre')
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'word-break')).toBe('normal')
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'overflow-wrap')).toBe('normal')
    expect(cssDeclaration(cssBlock(appStyles, '.temporary-password-result pre'), 'overflow-x')).toBe('auto')
    expect(within(operatorRow).getByRole('checkbox', { name: /为 operator 收回 Expenses/i })).toBeChecked()

    const moduleAccessFilter = screen.getByRole('combobox', { name: '模块访问' })
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '已开通 Expenses' }))
    expect(getAccountRow('operator')).toBeInTheDocument()
    await user.click(moduleAccessFilter)
    await user.click(within(screen.getByRole('dialog', { name: '模块访问选择器' })).getByRole('option', { name: '全部模块' }))

    await user.click(getAccountSettingsButton('operator'))
    const dialog = await screen.findByRole('dialog', { name: /账号设置.*operator/i })
    expect(within(dialog).queryByRole('region', { name: /^模块访问$/i })).not.toBeInTheDocument()
    expect(dialog).toHaveTextContent('需用户修改密码')
    await user.click(within(dialog).getByRole('button', { name: '关闭弹窗' }))

    await user.click(within(getAccountRow('operator')).getByRole('button', { name: /复制 operator 临时密码/i }))

    expect(writeText).toHaveBeenCalledWith('username: operator\npassword: TempPass-123456')
    expect(await within(getAccountRow('operator')).findByText(/已复制/i)).toBeInTheDocument()
  })

  it('admin can set a permanent reset password so a standard account can use Expenses immediately', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/passauth/accounts' && method === 'GET') {
        return jsonResponse({
          accounts: [
            { ...operatorAccount, mustChangePassword: true },
            disabledAccount,
            adminListAccount,
          ],
        })
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    expect(within(getAccountRow('operator')).getByRole('checkbox', { name: /为 operator 收回 Expenses/i })).toBeChecked()
    expect(dialog).toHaveTextContent('需用户修改密码')
    await user.click(within(dialog).getByRole('button', { name: /重置密码/i }))
    await user.type(within(dialog).getByLabelText(/新密码/i), 'NewPermanent123')
    const requirePasswordChange = within(dialog).getByRole('checkbox', { name: /要求用户下次登录修改密码/i })
    expect(requirePasswordChange).toBeChecked()
    await user.click(requirePasswordChange)
    await user.type(within(dialog).getByLabelText(/^输入 operator 确认$/i), 'operator')
    await user.click(within(dialog).getByRole('button', { name: /确认重置/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/password-reset',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          newPassword: 'NewPermanent123',
          confirmation: 'operator',
          mustChangePassword: false,
        }),
      }),
    )
    await waitFor(() => expect(dialog).toHaveTextContent('可直接登录'))
    expect(within(getAccountRow('operator')).getByRole('checkbox', { name: /为 operator 收回 Expenses/i })).toBeChecked()
  })

  it('does not select an account row when Enter activates its nested password action', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const operatorRow = getAccountRow('operator')
    const resetButton = within(operatorRow).getByRole('button', { name: /重置 operator 密码/i })
    resetButton.focus()

    await user.keyboard('{Enter}')

    expect(fetchMock.mock.calls.filter(([input]) => input === '/api/passauth/accounts/auth-user-operator/temporary-password')).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: /账号设置.*operator/i })).not.toBeInTheDocument()
  })

  it('treats shared mobile navigation as a disclosure with focus, Escape, and outside-click behavior', async () => {
    const user = userEvent.setup()
    render(<SharedMobileNavigationHarness />)

    const toggle = screen.getByRole('button', { name: '打开导航菜单' })
    await user.click(toggle)

    const navigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(navigation).getByRole('button', { name: '第一个入口' })).toHaveFocus()
    expect(within(navigation).queryByRole('menuitem')).not.toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()

    await user.click(toggle)
    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '页面操作' }))
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })

  it('gives the Platform mobile disclosure the same focus and dismissal behavior', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()
    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    const toggle = screen.getByRole('button', { name: '打开导航菜单' })
    await user.click(toggle)

    const navigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(navigation).getByRole('button', { name: '我的账号' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()
  })

  it('closes a shared Modal on Escape and restores focus to its opener', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const createButton = screen.getByRole('button', { name: /新增账号/i })
    await user.click(createButton)
    expect(await screen.findByRole('dialog', { name: '新增账号' })).toBeInTheDocument()

    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '新增账号' })).not.toBeInTheDocument()
    })
    expect(createButton).toHaveFocus()
  })

  it('closes a shared Modal from its backdrop without treating panel clicks as outside clicks', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Modal open title="遮罩关闭测试" onClose={onClose}><button type="button">弹窗操作</button></Modal>)

    const dialog = screen.getByRole('dialog', { name: '遮罩关闭测试' })
    await user.click(within(dialog).getByRole('button', { name: '弹窗操作' }))
    expect(onClose).not.toHaveBeenCalled()

    await user.click(dialog.parentElement!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not close a non-dismissible shared Modal from its backdrop', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Modal hideCloseButton open title="不可关闭测试" onClose={onClose}><button type="button">继续处理</button></Modal>)

    const dialog = screen.getByRole('dialog', { name: '不可关闭测试' })
    await user.click(dialog.parentElement!)

    expect(onClose).not.toHaveBeenCalled()
  })

  it('gives overlapping confirmation requests fresh text state, identity, focus, and settlement', async () => {
    const user = userEvent.setup()
    const onSettled = vi.fn()
    const { unmount } = render(<ConfirmDialogOverlapHarness onSettled={onSettled} />)

    await user.click(screen.getByRole('button', { name: '打开第一个确认' }))
    const firstDialog = await screen.findByRole('dialog', { name: '第一个确认' })
    const firstInput = within(firstDialog).getByRole('textbox')
    await user.type(firstInput, 'FIRST')
    expect(within(firstDialog).getByRole('button', { name: '执行' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '打开第二个确认' }))

    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('first', false))
    const secondDialog = await screen.findByRole('dialog', { name: '第二个确认' })
    const secondInput = within(secondDialog).getByRole('textbox')
    expect(secondInput).not.toBe(firstInput)
    expect(secondInput).toHaveValue('')
    expect(within(secondDialog).getByRole('button', { name: '执行' })).toBeDisabled()
    expect(secondInput).toHaveFocus()

    unmount()
    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('second', false))
  })

  it('contains Escape at a non-dismissible nested Modal boundary', () => {
    const onInnerClose = vi.fn()
    const onOuterClose = vi.fn()
    render(<NestedModalHarness onInnerClose={onInnerClose} onOuterClose={onOuterClose} />)

    const innerControl = within(
      screen.getByRole('dialog', { name: '不可关闭的内层弹窗' }),
    ).getByRole('button', { name: '内层操作' })
    innerControl.focus()
    const escapeEvent = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Escape',
    })

    act(() => {
      innerControl.dispatchEvent(escapeEvent)
    })

    expect(escapeEvent.defaultPrevented).toBe(true)
    expect(onInnerClose).not.toHaveBeenCalled()
    expect(onOuterClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '外层弹窗' })).toBeInTheDocument()
  })

  it('contains Tab at a nested Modal boundary so the outer dialog cannot handle it', async () => {
    const user = userEvent.setup()
    const onInnerTabBubble = vi.fn()
    render(
      <NestedModalHarness
        onInnerClose={() => undefined}
        onInnerTabBubble={onInnerTabBubble}
        onOuterClose={() => undefined}
      />,
    )

    const innerDialog = screen.getByRole('dialog', { name: '不可关闭的内层弹窗' })
    within(innerDialog).getByRole('button', { name: '内层末项' }).focus()
    await user.tab()

    expect(within(innerDialog).getByRole('button', { name: '内层操作' })).toHaveFocus()
    expect(onInnerTabBubble).not.toHaveBeenCalled()
  })

  it('suppresses a logout failure banner when the session-expired hard gate opens', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    const user = userEvent.setup()
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/logout' && init?.method === 'POST') {
        return jsonResponse({ message: 'logout unavailable' }, { status: 503 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '用户菜单' }))
    await user.click(screen.getByRole('menuitem', { name: /退出登录/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/退出失败|请重试/)

    act(() => window.dispatchEvent(new Event('passauth:session-expired')))

    expect(await screen.findByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('forces an existing temporary-password session into password change before following next', async () => {
    window.history.replaceState(null, '', '/trada/login?next=/trada/expenses/')
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/me' && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ account: { ...adminAccount, mustChangePassword: true } })
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: /请先修改临时密码/i })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /我的账号/i })).not.toBeInTheDocument()
  })

  it('users can change their own password in PassAuth', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.type(screen.getByLabelText(/当前密码/i), 'old-password')
    await user.type(screen.getByLabelText(/^新密码$/i), 'NewPassword123')
    await user.click(screen.getByRole('button', { name: /修改密码/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/password',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ currentPassword: 'old-password', newPassword: 'NewPassword123' }),
      }),
    )
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })

  it('sidebar logout exits PassAuth back to login', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await user.click(screen.getByRole('button', { name: '用户菜单' }))
    await user.click(screen.getByRole('menuitem', { name: /退出登录/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
      }),
    )
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })

  it('blocks duplicate desktop and mobile logout attempts while logout is in flight', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let logoutAttempts = 0
    let finishLogout!: () => void
    const pendingLogout = new Promise<Response>((resolve) => {
      finishLogout = () => resolve(jsonResponse({ ok: true }))
    })
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/logout' && init?.method === 'POST') {
        logoutAttempts += 1
        return pendingLogout
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    await screen.findByRole('heading', { name: /我的账号/i })
    await userEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    act(() => { screen.getByRole('button', { name: '用户菜单' }).click() })
    const desktopLogout = screen.getByRole('menuitem', { name: '退出登录' })
    const mobileLogout = within(screen.getByRole('navigation', { name: '手机导航' }))
      .getByRole('button', { name: '退出' })

    act(() => {
      mobileLogout.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      desktopLogout.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(logoutAttempts).toBe(1)
    if (screen.getByRole('button', { name: '用户菜单' }).getAttribute('aria-expanded') === 'false') fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.getByRole('menuitem', { name: '退出登录' })).toBeDisabled()
    expect(mobileLogout).toBeDisabled()

    finishLogout()
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })

  it('keeps the current account visible and offers retry when logout fails', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    const user = userEvent.setup()
    let logoutAttempts = 0
    fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/auth/logout' && init?.method === 'POST') {
        logoutAttempts += 1
        if (logoutAttempts === 1) {
          return jsonResponse({ message: 'logout unavailable' }, { status: 503 })
        }
      }
      return baseImplementation(input, init)
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: /我的账号/i })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '用户菜单' }))
    await user.click(screen.getByRole('menuitem', { name: /退出登录/i }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/退出失败|请重试/)
    expect(screen.getByRole('heading', { name: /我的账号/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /重试退出/i }))
    expect(await screen.findByRole('heading', { name: /^登录$/i })).toBeInTheDocument()
  })

  it('admin can manage FormDesk customer permissions and Stoka role from PassAuth', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    await openAccountDetail(user, 'operator')

    expect(await screen.findByRole('heading', { name: /FormDesk 客户权限/i })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Customer A/i })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Customer B/i })).not.toBeChecked()
    expect(selectedRadio(rolePicker(document.body, 'Stoka'), '计划员')).toHaveAttribute('data-radio-value', 'planner')
    expect(screen.getByRole('heading', { name: /角色权限明细/i })).toBeInTheDocument()
    expect(screen.getByText('需求、分配、缺口处理')).toBeInTheDocument()
    expect(screen.getAllByText('读写').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('checkbox', { name: /Customer B/i }))
    await user.type(screen.getByLabelText(/输入 operator 确认 FormDesk/i), 'operator')
    await user.click(screen.getByRole('button', { name: /保存 FormDesk/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/customer-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ customerIds: ['customer-a', 'customer-b'], confirmation: 'operator' }),
      }),
    )

    await user.click(within(rolePicker(document.body, 'Stoka')).getByRole('radio', { name: /总览看板/ }))
    await user.click(screen.getByRole('checkbox', { name: /默认管理客户：正新/i }))
    expect(selectedRadio(rolePicker(document.body, 'Stoka'), '总览看板')).toHaveAttribute('data-radio-value', 'dashboard_viewer')
    expect(screen.getByText('总览、缺口、预警')).toBeInTheDocument()
    expect(screen.getAllByText('只读').length).toBeGreaterThan(0)
    await user.type(screen.getByLabelText(/输入 operator 确认 Stoka/i), 'operator')
    await user.click(screen.getByRole('button', { name: /保存 Stoka/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ role: 'dashboard_viewer', status: 'active', confirmation: 'operator' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/default-managed-customers',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ customerIds: ['CUST-001', 'CUST-002'], confirmation: 'operator' }),
      }),
    )
  })

  it('recomputes effective permissions from the newly selected Stoka role before saving overrides', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const inventoryWrite = within(stokaModule).getByRole('checkbox', { name: /Stoka 权限：库存编辑/i })

    await user.click(within(rolePicker(stokaModule, 'Stoka')).getByRole('radio', { name: /销售助理/ }))
    expect(inventoryWrite).toBeChecked()

    await user.click(inventoryWrite)
    expect(inventoryWrite).not.toBeChecked()

    await user.type(within(stokaModule).getByLabelText(/输入 operator 确认 Stoka/i), 'operator')
    await user.click(within(stokaModule).getByRole('button', { name: /保存 Stoka/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/role',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ role: 'sales_assistant', status: 'active', confirmation: 'operator' }),
      }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/stoka/page-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          allowKeys: [],
          denyKeys: ['settings.manage', 'inventory.write'],
          confirmation: 'operator',
        }),
      }),
    )
  })

  it('supports keyboard role selection and announces the one-role-per-App rule', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const roleGroup = rolePicker(stokaModule, 'Stoka')
    const stokaRolePicker = rolePicker(stokaModule, 'Stoka')

    expect(roleGroup).toHaveAccessibleDescription('每个 App 只能选择一个角色；勾选新角色会替换当前角色。')
    expect(selectedRadio(stokaRolePicker, '计划员')).toHaveAttribute('data-radio-value', 'planner')

    within(stokaRolePicker).getByRole('radio', { name: /^计划员/ }).focus()
    await user.keyboard('{ArrowDown}')

    expect(selectedRadio(stokaRolePicker, '销售助理')).toHaveAttribute('data-radio-value', 'sales_assistant')
  })

  it('renders per-app role, customer scope, and grouped page permission editors in the account drawer', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const sealModule = within(businessRegion).getByRole('region', { name: /^Seal 模块$/i })

    expect(selectedRadio(rolePicker(formDeskModule, 'FormDesk'), '普通用户')).toHaveAttribute('data-radio-value', 'user')
    expect(within(formDeskModule).getByRole('group', { name: /单据 页面权限/i })).toHaveTextContent('角色默认')
    expect(within(formDeskModule).getByText(/当前勾选权限：查看单据、导出单据/i)).toBeInTheDocument()
    expect(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：导出单据/i })).toBeChecked()
    expect(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i })).not.toBeChecked()

    expect(within(stokaModule).getByRole('group', { name: /Stoka 客户范围/i })).toBeInTheDocument()
    expect(within(stokaModule).getByRole('checkbox', { name: /客户范围：塔斯汀/i })).toBeChecked()
    expect(within(stokaModule).getByRole('checkbox', { name: /客户范围：正新/i })).not.toBeChecked()
    expect(within(stokaModule).getByRole('checkbox', { name: /默认管理客户：塔斯汀/i })).toBeChecked()
    expect(within(stokaModule).getByRole('group', { name: /库存 页面权限/i })).toHaveTextContent('库存编辑')
    expect(within(stokaModule).getByText(/当前勾选权限：库存查看、库存编辑/i)).toBeInTheDocument()
    const protectedBackupPermission = within(stokaModule).getByRole('checkbox', { name: /Stoka 权限：备份恢复/i })
    expect(protectedBackupPermission).toBeDisabled()
    expect(protectedBackupPermission).toHaveAccessibleDescription('仅随角色控制')
    expect(within(stokaModule).getByText('仅随角色控制')).toBeInTheDocument()
    expect(within(dialog).getByText('当前已保存角色：计划员')).toBeInTheDocument()

    expect(selectedRadio(rolePicker(sealModule, 'Seal'), '用印员')).toHaveAttribute('data-radio-value', 'operator')
    expect(within(sealModule).getByRole('group', { name: /用印 页面权限/i })).toHaveTextContent('归档用印')
    expect(within(sealModule).getByText(/当前勾选权限：查看用印、归档用印/i)).toBeInTheDocument()
  })

  it('edits page permission overrides as allow/deny changes and refreshes the module after saving', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })

    await user.click(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i }))

    expect(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i })).toBeChecked()
    expect(within(formDeskModule).getByText(/当前勾选权限：查看单据、导出单据、资料设置/i)).toBeInTheDocument()

    await user.type(within(formDeskModule).getByLabelText(/输入 operator 确认 FormDesk/i), 'operator')
    await user.click(within(formDeskModule).getByRole('button', { name: /保存 FormDesk/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          allowKeys: ['documents.export', 'settings.manage'],
          denyKeys: [],
          confirmation: 'operator',
        }),
      }),
    )
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input) === '/api/passauth/accounts/auth-user-operator/business-permissions')
        .length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('shows real module save errors without claiming success', async () => {
    const fetchMock = mockFetchForAdmin()
    const defaultImplementation = fetchMock.getMockImplementation()
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (
        input === '/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions' &&
        method === 'PUT'
      ) {
        return jsonResponse({ message: 'FormDesk override proxy failed' }, { status: 502 })
      }

      return defaultImplementation!(input, init)
    })
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })

    await user.click(within(formDeskModule).getByRole('checkbox', { name: /FormDesk 权限：资料设置/i }))
    await user.type(within(formDeskModule).getByLabelText(/输入 operator 确认 FormDesk/i), 'operator')
    await user.click(within(formDeskModule).getByRole('button', { name: /保存 FormDesk/i }))

    expect(await within(formDeskModule).findByText('FormDesk override proxy failed')).toBeInTheDocument()
    expect(within(formDeskModule).queryByText('FormDesk 权限已保存')).not.toBeInTheDocument()
  })

  it('locks platform-admin business permissions even when a module response omits its lock', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'admin')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })

    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const sealModule = within(businessRegion).getByRole('region', { name: /^Seal 模块$/i })
    const richerModule = within(businessRegion).getByRole('region', { name: /^管理会计模块$/i })

    for (const module of [formDeskModule, stokaModule, sealModule, richerModule]) {
      expect(within(module).getByText('模块返回锁定权限，不可修改')).toBeInTheDocument()
      for (const role of within(module).getAllByRole('radio')) expect(role).toBeDisabled()
      for (const permission of within(module).getAllByRole('checkbox')) expect(permission).toBeDisabled()
    }
    expect(selectedRadio(rolePicker(formDeskModule, 'FormDesk'), '管理员')).toHaveAttribute('data-radio-value', 'admin')
    expect(selectedRadio(rolePicker(stokaModule, 'Stoka'), '管理员')).toHaveAttribute('data-radio-value', 'admin')
    expect(selectedRadio(rolePicker(sealModule, 'Seal'), '管理员')).toHaveAttribute('data-radio-value', 'admin')
    expect(within(formDeskModule).getByRole('button', { name: /保存 FormDesk/i })).toBeDisabled()
    expect(within(stokaModule).getByRole('button', { name: /保存 Stoka/i })).toBeDisabled()
    expect(within(sealModule).getByRole('button', { name: /保存 Seal/i })).toBeDisabled()
  })

  it('preserves drafts in other apps when saving one app and stops save-all on its first failure', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let rejectFormDesk = false
    fetchMock.mockImplementation(async (input, init) => {
      if (rejectFormDesk && String(input).endsWith('/formdesk/page-permissions') && init?.method === 'PUT') {
        return jsonResponse({ message: 'FormDesk 保存失败' }, { status: 503 })
      }
      return baseImplementation(input, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const formdesk = within(business).getByRole('region', { name: 'FormDesk 模块' })
    const stoka = within(business).getByRole('region', { name: 'Stoka 模块' })
    const richer = within(business).getByRole('region', { name: '管理会计模块' })

    await user.click(within(rolePicker(richer, '管理会计')).getByRole('radio', { name: /财务/ }))
    await user.click(within(rolePicker(stoka, 'Stoka')).getByRole('radio', { name: /销售助理/ }))
    await user.type(within(stoka).getByLabelText(/输入 operator 确认 Stoka/), 'operator')
    await user.click(within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：资料设置/ }))
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(formdesk).getByRole('button', { name: '保存 FormDesk' }))
    expect(await within(formdesk).findByText('FormDesk 权限已保存')).toBeInTheDocument()
    expect(selectedRadio(rolePicker(richer, '管理会计'), '财务')).toHaveAttribute('data-radio-value', 'finance')
    expect(selectedRadio(rolePicker(stoka, 'Stoka'), '销售助理')).toHaveAttribute('data-radio-value', 'sales_assistant')
    expect(within(stoka).getByLabelText(/输入 operator 确认 Stoka/)).toHaveValue('operator')

    rejectFormDesk = true
    await user.click(within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：资料设置/ }))
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(dialog).getByRole('button', { name: '确认保存' }))
    expect(await within(formdesk).findByText('FormDesk 保存失败')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/stoka/role') && init?.method === 'PUT')).toBe(false)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/richer/role') && init?.method === 'PUT')).toBe(false)
    expect(selectedRadio(rolePicker(richer, '管理会计'), '财务')).toHaveAttribute('data-radio-value', 'finance')
  })

  it('edits and reads back Seal local status without changing the app grant or discarding another app draft', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let sealStatus = 'active'
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/business-permissions/seal/status') && init?.method === 'PUT') {
        sealStatus = JSON.parse(String(init.body)).status
        return jsonResponse({ ok: true })
      }
      const response = await baseImplementation(input, init)
      if (url === '/api/passauth/accounts/auth-user-operator/business-permissions') {
        const body = await response.json()
        body.seal.data.profile.status = sealStatus
        return jsonResponse(body)
      }
      if (url === '/api/passauth/accounts/auth-user-operator/module-access-status') {
        const body = await response.json()
        body.seal.localStatus = sealStatus
        body.seal.canOpen = sealStatus === 'active'
        body.seal.blockingReason = sealStatus === 'inactive' ? 'Seal 本地账号已停用' : null
        return jsonResponse(body)
      }
      return response
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const seal = within(business).getByRole('region', { name: 'Seal 模块' })
    const richer = within(business).getByRole('region', { name: '管理会计模块' })
    await user.click(within(rolePicker(richer, '管理会计')).getByRole('radio', { name: /财务/ }))
    selectChoice(within(seal).getByLabelText('Seal 本地状态'), 'inactive')
    await user.type(within(seal).getByLabelText(/输入 operator 确认 Seal/), 'operator')
    await user.click(within(seal).getByRole('button', { name: '保存 Seal' }))
    expect(await within(seal).findByText('Seal 权限已保存')).toBeInTheDocument()
    expect(within(seal).getByText('Seal 本地账号已停用')).toBeInTheDocument()
    expect(selectedRadio(rolePicker(richer, '管理会计'), '财务')).toHaveAttribute('data-radio-value', 'finance')
    expect(fetchMock).toHaveBeenCalledWith('/api/passauth/accounts/auth-user-operator/business-permissions/seal/status', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ status: 'inactive', confirmation: 'operator' }),
    }))
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/module-grants/') && init?.method === 'PUT')).toBe(false)

    selectChoice(within(seal).getByLabelText('Seal 本地状态'), 'active')
    await user.type(within(seal).getByLabelText(/输入 operator 确认 Seal/), 'operator')
    await user.click(within(seal).getByRole('button', { name: '保存 Seal' }))
    await waitFor(() => expect(within(seal).queryByText('Seal 本地账号已停用')).not.toBeInTheDocument())
  })

  it('shows authoritative roles separately from display notes and keeps unsupported notes read-only', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: '编辑显示备注' }))
    const dialog = await screen.findByRole('dialog', { name: '批量编辑显示备注' })
    const note = within(dialog).getByLabelText('operator 的 FormDesk 显示备注')
    expect(note).toHaveValue('制单员')
    await waitFor(() => expect(note.closest('label')).toHaveTextContent('实际角色：普通用户'))
    expect(within(dialog).getByLabelText('operator 的 Richer 显示备注')).toBeDisabled()
    expect(within(dialog).getByLabelText('operator 的 Expenses 显示备注')).toBeDisabled()
    expect(within(dialog).getByLabelText('operator 的 Calculator 显示备注')).toBeDisabled()
    expect(within(dialog).getByLabelText('operator 的 Richer 显示备注').closest('label')).toHaveTextContent('实际角色：业务员')
    expect(within(dialog).getByLabelText('operator 的 Seal 显示备注').closest('label')).toHaveTextContent('实际角色：用印员')
  })

  it('preserves the saved baseline and draft when a write succeeds but module readback fails', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let written = false
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/formdesk/page-permissions') && init?.method === 'PUT') written = true
      const response = await baseImplementation(input, init)
      if (written && url === '/api/passauth/accounts/auth-user-operator/business-permissions') {
        const body = await response.json()
        body.formdesk = { ok: false, error: { status: 503, message: 'readback unavailable', category: 'connection' } }
        return jsonResponse(body)
      }
      return response
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const formdesk = within(business).getByRole('region', { name: 'FormDesk 模块' })
    const setting = within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：资料设置/ })
    await user.click(setting)
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(formdesk).getByRole('button', { name: '保存 FormDesk' }))
    expect(await within(formdesk).findByText(/暂时无法核对该 App 的实际权限/)).toBeInTheDocument()
    expect(setting).toBeChecked()
    expect(setting).toBeEnabled()
    expect(within(formdesk).getByText('待保存')).toBeInTheDocument()
    expect(within(formdesk).queryByText('FormDesk 权限已保存')).not.toBeInTheDocument()
    expect(within(formdesk).getByRole('button', { name: '重新读取实际权限' })).toBeEnabled()
  })

  it('rejects an older role snapshot after the display-note dialog loads newer roles', async () => {
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    let reads = 0
    let releaseOld!: (response: Response) => void
    let oldResponse!: Response
    const oldRequest = new Promise<Response>((resolve) => { releaseOld = resolve })
    fetchMock.mockImplementation(async (input, init) => {
      const response = await baseImplementation(input, init)
      if (String(input) === '/api/passauth/accounts/auth-user-operator/business-permissions') {
        reads += 1
        if (reads === 1) {
          oldResponse = response
          return oldRequest
        }
        const body = await response.json()
        body.richer.data.pagePermissions = { ...body.richer.data.pagePermissions, role: 'finance', roleLabel: '财务' }
        return jsonResponse(body)
      }
      return response
    })
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    await user.click(screen.getByRole('button', { name: '编辑显示备注' }))
    let dialog = await screen.findByRole('dialog', { name: '批量编辑显示备注' })
    await waitFor(() => expect(reads).toBe(1))
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    await user.click(screen.getByRole('button', { name: '编辑显示备注' }))
    dialog = await screen.findByRole('dialog', { name: '批量编辑显示备注' })
    const noteCell = within(dialog).getByLabelText('operator 的 Richer 显示备注').closest('label')
    await waitFor(() => expect(noteCell).toHaveTextContent('实际角色：财务'))
    await act(async () => { releaseOld(oldResponse); await oldRequest })
    expect(noteCell).toHaveTextContent('实际角色：财务')
  })

  it('restores a role default only as a draft and keeps per-user overrides until saved', async () => {
    const fetchMock = mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const formdesk = within(business).getByRole('region', { name: 'FormDesk 模块' })
    const exportPermission = within(formdesk).getByRole('checkbox', { name: /FormDesk 权限：导出单据/ })
    expect(exportPermission).toBeChecked()
    await user.click(within(formdesk).getByRole('button', { name: '恢复角色默认' }))
    expect(exportPermission).not.toBeChecked()
    expect(within(formdesk).getByText('待保存')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
    await user.type(within(formdesk).getByLabelText(/输入 operator 确认 FormDesk/), 'operator')
    await user.click(within(formdesk).getByRole('button', { name: '保存 FormDesk' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/passauth/accounts/auth-user-operator/business-permissions/formdesk/page-permissions', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ allowKeys: [], denyKeys: [], confirmation: 'operator' }),
    }))
  })

  it('restores the selected account from the URL and clears it on close without losing other URL state', async () => {
    window.history.replaceState({}, '', '/?view=permissions&account=auth-user-operator&keep=1#profile')
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: /运营账号/ })
    expect(await within(dialog).findByRole('region', { name: /^业务权限$/ })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    const url = new URL(window.location.href)
    expect(url.searchParams.has('account')).toBe(false)
    expect(url.searchParams.get('view')).toBe('permissions')
    expect(url.searchParams.get('keep')).toBe('1')
    expect(url.hash).toBe('#profile')
  })

  it('keeps the account deep link when the account list is temporarily unavailable', async () => {
    window.history.replaceState({}, '', '/?view=permissions&account=auth-user-operator&keep=1#profile')
    const fetchMock = mockFetchForAdmin()
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => String(input) === '/api/passauth/accounts'
      ? jsonResponse({ message: '账号列表暂时不可用' }, { status: 503 })
      : baseImplementation(input, init))
    render(<App />)
    expect(await screen.findByText('账号列表暂时不可用')).toBeInTheDocument()
    expect(new URL(window.location.href).searchParams.get('account')).toBe('auth-user-operator')
    expect(new URL(window.location.href).searchParams.get('keep')).toBe('1')
    expect(window.location.hash).toBe('#profile')
  })

  it('keeps Richer role-fixed data and governance limits separate from editable permissions', async () => {
    mockFetchForAdmin()
    const user = userEvent.setup()
    render(<App />)
    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const business = await within(dialog).findByRole('region', { name: /^业务权限$/ })
    const richer = within(business).getByRole('region', { name: '管理会计模块' })
    const limits = within(richer).getByRole('region', { name: '管理会计角色固定能力' })
    expect(limits).toHaveTextContent('仅本人负责的业务')
    expect(limits).toHaveTextContent('不可分配')
    await user.click(within(rolePicker(richer, '管理会计')).getByRole('radio', { name: /财务/ }))
    expect(limits).toHaveTextContent('全局业务')
    expect(limits).toHaveTextContent('仅管理员可管理')
    expect(limits).not.toHaveTextContent('不可分配')
    await user.click(within(richer).getByRole('checkbox', { name: /管理会计 权限：合同/ }))
    expect(limits).toHaveTextContent('全局业务')
    expect(limits).toHaveTextContent('仅管理员可管理')
  })

  it('organizes account business permissions as a summary followed by all profile-backed modules', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const summaryRegion = within(businessRegion).getByRole('region', { name: /权限总览/i })
    const formDeskModule = within(businessRegion).getByRole('region', { name: /^FormDesk 模块$/i })
    const stokaModule = within(businessRegion).getByRole('region', { name: /^Stoka 模块$/i })
    const sealModule = within(businessRegion).getByRole('region', { name: /^Seal 模块$/i })
    const richerModule = within(businessRegion).getByRole('region', { name: /^管理会计模块$/i })
    const expensesModule = within(businessRegion).getByRole('region', { name: /^Expenses 模块$/i })
    const calculatorModule = within(businessRegion).getByRole('region', { name: /^Calculator 模块$/i })
    const folioModule = within(businessRegion).getByRole('region', { name: /^资料中心 模块$/i })
    const butterCheckModule = within(businessRegion).getByRole('region', { name: /^为了黄油！ 模块$/i })
    const labelModule = within(businessRegion).getByRole('region', { name: /^Label 模块$/i })

    expect(summaryRegion).toHaveTextContent(`可进入模块2/${MODULE_KEYS.length}`)
    expect(summaryRegion).toHaveTextContent('FormDesk 客户1/2')
    expect(summaryRegion).toHaveTextContent('Stoka计划员 · 启用')
    expect(summaryRegion).toHaveTextContent('Seal用印员 · 启用')
    expect(summaryRegion).toHaveTextContent('管理会计业务员 · 启用')
    expect(summaryRegion.compareDocumentPosition(formDeskModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(formDeskModule.compareDocumentPosition(stokaModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(stokaModule.compareDocumentPosition(sealModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(sealModule.compareDocumentPosition(richerModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(richerModule.compareDocumentPosition(expensesModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(expensesModule.compareDocumentPosition(calculatorModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(calculatorModule.compareDocumentPosition(folioModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(folioModule.compareDocumentPosition(butterCheckModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(butterCheckModule.compareDocumentPosition(labelModule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(formDeskModule).getByRole('heading', { name: /^FormDesk 客户权限$/i })).toBeInTheDocument()
    expect(within(stokaModule).getByRole('heading', { name: /^Stoka 角色权限$/i })).toBeInTheDocument()
    expect(within(sealModule).getByRole('heading', { name: /^Seal 角色与页面权限$/i })).toBeInTheDocument()
    expect(within(richerModule).getByRole('heading', { name: /^管理会计角色与业务权限$/i })).toBeInTheDocument()
    expect(within(expensesModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(calculatorModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(folioModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(butterCheckModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(within(labelModule).getByText(/普通用户（由 PassAuth 派生）/i)).toBeInTheDocument()
    expect(folioModule).toHaveTextContent('Folio 共享访问开关未打开')
    expect(summaryRegion).toHaveTextContent('共享资料；已开通账号可维护联系人')
    expect(butterCheckModule).toHaveTextContent('为了黄油！ 共享访问开关未打开')
    expect(labelModule).toHaveTextContent('进入状态暂未返回')
  })

  it('saves Richer user function overrides through the account center', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const richerModule = within(businessRegion).getByRole('region', { name: /^管理会计模块$/i })

    expect(within(richerModule).getByRole('region', { name: /^管理会计 页面\/功能权限$/i })).toBeInTheDocument()
    await user.click(within(richerModule).getByRole('checkbox', { name: /管理会计 权限：往来单位：新增单一角色单位/i }))
    await user.type(within(richerModule).getByLabelText(/输入 operator 确认管理会计/i), 'operator')
    await user.click(within(richerModule).getByRole('button', { name: /^保存管理会计$/i }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/passauth/accounts/auth-user-operator/business-permissions/richer/page-permissions',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          allowKeys: [],
          denyKeys: ['master_data.parties.create'],
          confirmation: 'operator',
        }),
      }),
    )
    expect(await within(richerModule).findByText('管理会计权限已保存')).toBeInTheDocument()
  })

  it('keeps account business permission drawer copy and save controls compact', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'operator')
    const businessRegion = await within(dialog).findByRole('region', { name: /^业务权限$/i })
    const saveRows = businessRegion.querySelectorAll('.permission-save-row')

    expect(saveRows).toHaveLength(4)
    expect(within(businessRegion).getByRole('button', { name: /^保存 FormDesk$/i })).toBeInTheDocument()
    expect(within(businessRegion).getByRole('button', { name: /^保存 Stoka$/i })).toBeInTheDocument()
    expect(within(businessRegion).getByRole('button', { name: /^保存 Seal$/i })).toBeInTheDocument()
    expect(within(businessRegion).getByRole('button', { name: /^保存管理会计$/i })).toBeInTheDocument()
    expect(screen.queryByText(/先看共享入口和模块资料状态/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/共享开关、模块资料和本地状态同时满足/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/输入 operator 确认 Stoka 权限变更/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /确认保存 Stoka 权限/i })).not.toBeInTheDocument()
  })

  it('shows module entry blockers separately from module business permission editors', async () => {
    const blockedAccount = {
      ...operatorAccount,
      id: 'auth-user-blocked',
      username: 'blocked-user',
      displayName: '受阻账号',
      grants: [
        { accountId: 'auth-user-blocked', moduleKey: 'formdesk', enabled: true },
        { accountId: 'auth-user-blocked', moduleKey: 'stoka', enabled: true },
        { accountId: 'auth-user-blocked', moduleKey: 'seal', enabled: true },
        { accountId: 'auth-user-blocked', moduleKey: 'expenses', enabled: true },
      ],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = mockedPassAuthApiPath(input)

      if (url === '/api/auth/me') {
        return jsonResponse({ account: adminAccount })
      }

      if (url === '/api/passauth/accounts') {
        return jsonResponse({ accounts: [blockedAccount, adminListAccount] })
      }

      if (url === '/api/passauth/accounts/auth-user-blocked/module-access-status') {
        return jsonResponse({
          formdesk: {
            moduleKey: 'formdesk',
            grantEnabled: true,
            profileLinked: false,
            localStatus: null,
            canOpen: false,
            blockingReason: 'FormDesk 模块资料未初始化',
          },
          stoka: {
            moduleKey: 'stoka',
            grantEnabled: true,
            profileLinked: true,
            localStatus: 'inactive',
            canOpen: false,
            blockingReason: 'Stoka 本地状态停用，模块仍不可进入',
          },
          seal: {
            moduleKey: 'seal',
            grantEnabled: true,
            profileLinked: true,
            localStatus: 'active',
            canOpen: true,
            blockingReason: null,
          },
          expenses: {
            moduleKey: 'expenses',
            grantEnabled: true,
            profileLinked: true,
            localStatus: 'active',
            canOpen: true,
            blockingReason: null,
          },
        })
      }

      if (url === '/api/passauth/accounts/auth-user-blocked/business-permissions') {
        return jsonResponse({
          formdesk: {
            ok: true,
            data: {
              profile: null,
              customers: [],
            },
          },
          stoka: {
            ok: true,
            data: {
              rolePermissions: [],
              customers: [],
              profile: {
                authUserId: 'auth-user-blocked',
                id: 'sk-blocked',
                username: 'blocked-user',
                displayName: 'Blocked User',
                role: 'planner',
                status: 'inactive',
                modulePermissions: {
                  mode: 'role-only',
                  role: 'planner',
                  permissions: [],
                },
                updatedAt: '2026-05-01T00:00:00.000Z',
              },
            },
          },
          seal: {
            ok: true,
            data: {
              profile: {
                authUserId: 'auth-user-blocked',
                username: 'blocked-user',
                displayName: '受阻账号',
                status: 'active',
                createdAt: '2026-05-01T00:00:00.000Z',
                updatedAt: '2026-05-01T00:00:00.000Z',
              },
              note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
            },
          },
        })
      }

      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'blocked-user')
    const entryStatus = await within(dialog).findByRole('region', { name: /模块可进入状态/i })

    expect(within(entryStatus).getByText('FormDesk')).toBeInTheDocument()
    expect(within(entryStatus).getByText('Stoka')).toBeInTheDocument()
    expect(within(entryStatus).getAllByText('不可进入')).toHaveLength(2)
    expect(within(entryStatus).getByText('FormDesk 模块资料未初始化')).toBeInTheDocument()
    expect(
      within(entryStatus).getByText('PassAuth 会自动初始化模块资料；如果持续出现，请检查模块内部管理连接'),
    ).toBeInTheDocument()
    expect(within(entryStatus).getByText('Stoka 本地状态停用，模块仍不可进入')).toBeInTheDocument()
  })

  it('self-admin destructive controls are not offered in the UI', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    const dialog = await openAccountDetail(user, 'admin')

    expect(within(dialog).getByText(/当前登录管理员不能在这里修改自己的账号状态/i)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /^重置密码$/i })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /^停用账号$/i })).not.toBeInTheDocument()
  })

  it('PassAuth business permission UI does not expose FormDesk profile fields or raw Stoka permission JSON', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    await openPermissionManagement(user)
    await openAccountDetail(user, 'operator')
    await screen.findByRole('heading', { name: /FormDesk 客户权限/i })

    expect(screen.queryByLabelText(/phone/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/signature/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/raw permissions/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/role-only/i)).not.toBeInTheDocument()
  })

  it('uses the unified sidebar width tokens for PassAuth', async () => {
    expect(appStyles).toContain('--sidebar-width: 184px;')
    expect(appStyles).toContain('--sidebar-collapsed-width: 72px;')
    expect(appStyles).toContain('grid-template-columns: var(--sidebar-width) minmax(0, 1fr);')
  })

  it('imports shared Trada UI stylesheet layers before PassAuth overrides', () => {
    expect(appStyles).toContain("@import '@trada/ui/styles/foundation.css';")
    expect(appStyles).toContain("@import '@trada/ui/styles/shell.css';")
    expect(appStyles).toContain("@import '@trada/ui/styles/components.css';")
  })

  it('supports the unified desktop sidebar collapse control for PassAuth', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '折叠菜单' })).toBeInTheDocument()
    expect(container.querySelector('.passauth-layout--sidebar-collapsed')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '折叠菜单' }))

    expect(container.querySelector('.passauth-layout--sidebar-collapsed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '展开菜单' })).toBeInTheDocument()
  })

  it('uses the fixed turquoise-green theme without account theme controls', async () => {
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '主题' })).not.toBeInTheDocument()
    expect(screen.queryByText('主题会按当前账号保存。')).not.toBeInTheDocument()
    expect(appSource).not.toContain('ThemeChoiceGroup')
    expect(appStyles).not.toContain('data-theme')
  })

  it('renders PassAuth desktop shell chrome through shared shell components', () => {
    expect(appSource).toContain('SidebarCollapseButton')
    expect(appSource).toContain('AppSwitchMenu')
    expect(appSource).toContain("from '@trada/ui/shell'")
    expect(appSource).not.toContain('PanelLeftClose')
    expect(appSource).not.toContain('PanelLeftOpen')
    expect(appSource).not.toContain('<details aria-hidden={collapsed ?')
  })

  it('does not offer unsupported Seal roles in account business permissions', () => {
    expect(idManagerSource).not.toContain("value: 'archivist'")
    expect(idManagerSource).not.toContain('归档员')
    expect(idManagerSource).not.toContain("value: 'viewer'")
    expect(idManagerSource).not.toContain('查阅员')
  })

  it('renders PassAuth top-level action controls through shared control components', () => {
    const checkedSources = [appSource, loginSource, changeOwnPasswordPanelSource]

    expect(appSource).toContain("from '@trada/ui/controls'")
    expect(loginSource).toContain("from '@trada/ui/controls'")
    expect(changeOwnPasswordPanelSource).toContain("from '@trada/ui/controls'")

    for (const source of checkedSources) {
      expect(source).not.toMatch(/className="(?:primary|secondary|icon)-button/)
    }
  })

  it('includes username context in PassAuth password-change forms for browser password managers', () => {
    expect(appSource.match(/username=\{account\.username\}/g)).toHaveLength(2)

    const { container } = render(<ChangeOwnPasswordPanel username="juny" />)
    expect(container.querySelector('input[autocomplete="username"][name="username"][readonly]')).toHaveValue('juny')
    expect(screen.getByLabelText('当前密码')).toHaveAttribute('id', 'own-current-password')
    expect(screen.getByLabelText('当前密码')).toHaveAttribute('name', 'currentPassword')
    expect(screen.getByLabelText('新密码')).toHaveAttribute('id', 'own-new-password')
    expect(screen.getByLabelText('新密码')).toHaveAttribute('name', 'newPassword')
    expect(screen.getByRole('button', { name: '修改密码' })).toHaveClass('secondary-button')
  })

  it('does not hand-code shared button classes in Platform page components', () => {
    const platformControlSources = [
      ['App.tsx', appSource],
      ['routes/Login.tsx', loginSource],
      ['components/ChangeOwnPasswordPanel.tsx', changeOwnPasswordPanelSource],
      ['routes/IdManager.tsx', idManagerSource],
      ['routes/BusinessPermissionPanel.tsx', businessPermissionSource],
      ['components/AccountTable.tsx', accountTableSource],
      ['routes/PermissionDebug.tsx', permissionDebugSource],
    ]
    const violations = platformControlSources.flatMap(([file, source]) =>
      Array.from(source.matchAll(/className=["'](?:primary|secondary|danger|icon)-button/g)).map(
        (match) => `${file}: ${match[0]}`,
      ),
    )

    expect(violations).toEqual([])
  })

  it('renders real Platform loading, error, and empty states through shared state components', () => {
    const platformStateSources = [
      ['App.tsx', appSource],
      ['routes/IdManager.tsx', idManagerSource],
      ['routes/BusinessPermissionPanel.tsx', businessPermissionSource],
      ['routes/PermissionDebug.tsx', permissionDebugSource],
    ] as const

    for (const [file, source] of platformStateSources) {
      expect(source, file).toMatch(/from ['"]@trada\/ui\/states['"]/)
      expect(source, file).not.toMatch(/<p className="(?:loading-state|error-message|empty-state)"/)
    }

    expect(appSource).toContain('<LoadingState message="正在加载 PassAuth..." />')
    expect(appSource).toContain('<ErrorState title="PassAuth 暂不可用" message={error} />')
    expect(appSource).toContain('<FullscreenState loading>')
    expect(accountTableSource).toMatch(/from '@trada\/ui\/table'/)
    expect(accountTableSource).toContain('<TableEmptyState')
    expect(accountTableSource).toContain('colSpan={ACCOUNT_TABLE_COLUMNS.length}')
    expect(accountTableSource).not.toContain('<EmptyState')

    const roleLabelMatrixSource = idManagerSource.slice(idManagerSource.indexOf('function ModuleRoleLabelMatrix'))
    expect(roleLabelMatrixSource).toContain('<TableEmptyState')
    expect(roleLabelMatrixSource).toContain('colSpan={1 + ROLE_LABEL_PROJECTS.length}')
    expect(roleLabelMatrixSource).not.toContain('<EmptyState title={null} message="暂无账号可编辑。" />')
  })

  it('uses theme surface tokens for the desktop software switch menu', async () => {
    expect(sharedShellStyles).toContain('.sidebar-app-switch__menu')
    expect(sharedShellStyles).toContain('background: var(--color-surface);')
    expect(sharedShellStyles).toContain('color: var(--color-text);')
    expect(sharedShellStyles).toContain('border: 1px solid var(--color-border-medium);')
    expect(sharedShellStyles).toContain('background: color-mix(in srgb, var(--color-brand) 12%, var(--color-surface));')
    expect(appStyles).not.toContain('.sidebar-app-switch__menu {')
    expect(appStyles).not.toContain('background: #0d2821;')
  })

  it('uses the shared nav item active indicator for PassAuth sidebar items', () => {
    expect(appSource).toContain('className={`nav-item passauth-nav-item ${view ===')
    expect(sharedShellStyles).toContain('.nav-item--active::before,')
    expect(sharedShellStyles).toContain('background: var(--color-sidebar-active-bar);')
    expect(appStyles).not.toContain('.passauth-nav-item.is-active')
  })

  it('keeps the PassAuth software switch from stretching inside the sidebar', () => {
    expect(appStyles).toContain('display: flex;\n  flex-direction: column;')
    expect(appStyles).not.toContain('grid-template-rows: auto auto minmax(0, 1fr) auto auto;')
    expect(appStyles).not.toContain('.sidebar-app-switch__menu {')
  })

  it('shows the PassAuth sub-version above the software switch', async () => {
    mockFetchForAdmin()
    render(<App />)

    const sidebar = await screen.findByRole('complementary', { name: /^PassAuth 侧边栏$/i })
    const version = within(sidebar).getByLabelText(`版本 ${formatAppReleaseVersionLabel(getAppReleaseVersion('passauth'))}`)
    const switchLabel = within(sidebar).getByText('切换软件')

    expect(version).toHaveTextContent(formatAppReleaseVersionLabel(getAppReleaseVersion('passauth')))
    expect(version.compareDocumentPosition(switchLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeGreaterThan(0)
    expect(within(sidebar).queryByText(formatTradaReleaseVersionLabel())).not.toBeInTheDocument()
    expect(appSource).toContain('sidebar-switch-cluster')
  })

  it('uses shared motion for account modals and floating menus', () => {
    expect(appStyles).toContain('.mobile-menu {\n    animation: trada-motion-popover-enter var(--trada-motion-duration-fast) var(--trada-motion-ease-enter);')
    expect(appStyles).not.toContain('.sidebar-app-switch[open] .sidebar-app-switch__menu')
    expect(sharedFloatingStyles).toContain(".trada-floating-layer[data-state='open'] > .trada-floating-surface")
    expect(sharedFloatingStyles).toContain('animation: trada-floating-enter var(--trada-motion-duration-fast) var(--trada-motion-ease-enter) both;')
    expect(appStyles).toContain('animation: trada-motion-popover-enter var(--trada-motion-duration-fast)')
    expect(sharedComponentStyles).toContain('.modal-backdrop')
    expect(sharedComponentStyles).toContain('.modal-panel')
    expect(idManagerSource).toContain('className="account-detail-dialog"')
    expect(idManagerSource).toContain('<Modal')
    expect(appStyles).not.toContain('.account-dialog-layer {')
    expect(appStyles).not.toContain('trada-motion-surface--drawer')
  })

  it('keeps PassAuth page layout rules compact and even', () => {
    expect(appStyles).toMatch(/\.passauth-main\s*\{\s*min-width:\s*0;\s*\}/)
    expect(appStyles).not.toContain('.passauth-main > .workspace')
    expect(appStyles).not.toContain('.section-title-row')
    expect(appStyles).not.toMatch(
      /\.passauth-main \.workspace-header,\s*\.admin-shell > \.workspace \.workspace-header\s*\{[^}]*padding-bottom:\s*16px/s,
    )
    expect(appStyles).toMatch(
      /\.account-summary-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*380px\),\s*1fr\)\)/s,
    )
    expect(appStyles).not.toMatch(/\.password-panel\s*\{[^}]*width:\s*min\(720px,\s*100%\)/s)
    expect(appStyles).toMatch(/\.password-panel\s*\{[^}]*container-type:\s*inline-size/s)
    expect(appStyles).toMatch(
      /@container\s*\(max-width:\s*480px\)\s*\{[^}]*\.inline-form-grid\s*\{[^}]*grid-template-columns:\s*1fr/s,
    )
    expect(appStyles).toMatch(/\.inline-form-grid \.secondary-button\s*\{[^}]*justify-self:\s*stretch/s)
    expect(appStyles).toMatch(/\.permission-debug-boundary\s*\{[^}]*width:\s*100%/s)
    expect(appStyles).toMatch(/\.permission-debug-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s)
  })

  it('uses the shared RadioGroup for role cards and retains compact permission rows', () => {
    expect(businessPermissionSource).toContain('from "@trada/ui/radio"')
    expect(loginSource).toContain("from '@trada/ui/radio'")
    expect(appStyles).not.toContain('.role-checklist-option')
    expect(appStyles).toMatch(/\.page-permission-row\s*\{[^}]*min-height:\s*44px/s)

    const narrowMedia = appStyles.slice(appStyles.indexOf('@media (max-width: 640px)'))
    expect(narrowMedia).not.toContain('.role-checklist-options')
    expect(narrowMedia).toMatch(/\.page-permission-row\s*\{[^}]*grid-template-columns:\s*18px minmax\(0,\s*1fr\)/s)
  })

  it('uses the unified mobile top menu for PassAuth instead of a full-width mobile sidebar', async () => {
    const user = userEvent.setup()
    mockFetchForAdmin()

    render(<App />)

    expect(await screen.findByRole('heading', { name: '我的账号' })).toBeInTheDocument()
    expect(appStyles).toContain('@media (max-width: 1023px)')
    expect(appStyles).toContain('.mobile-header')
    expect(appStyles).toContain('.passauth-sidebar {\n    display: none;')

    const mobileToggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(mobileToggle).not.toHaveClass('icon-button--light')
    await user.click(mobileToggle)

    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    expect(within(mobileNavigation).getByRole('button', { name: '我的账号' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '用户与权限' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '权限调试' })).toBeInTheDocument()
    expect(within(mobileNavigation).getByRole('button', { name: '退出' })).toBeInTheDocument()
  })

  it('resolves the Platform mobile toggle to a dark background with contrast-safe light foreground', async () => {
    mockFetchForAdmin()
    render(<App />)

    await screen.findByRole('heading', { name: '我的账号' })
    const mobileToggle = screen.getByRole('button', { name: '打开导航菜单' })
    expect(mobileToggle).toHaveClass('mobile-menu-toggle')

    const mobileMedia = appStyles.slice(appStyles.indexOf('@media (max-width: 1023px)'))
    const toggleRule = cssBlock(mobileMedia, '.mobile-menu-toggle')
    expect(cssDeclaration(toggleRule, 'background')).toBe('var(--color-brand-strong)')
    expect(cssDeclaration(toggleRule, 'color')).toBe('var(--color-brand-contrast)')

    const themeBlock = cssBlock(appStyles, ':root')
    const background = cssDeclaration(themeBlock, '--color-brand-strong')
    const foreground = cssDeclaration(themeBlock, '--color-brand-contrast')

    expect(relativeLuminance(background)).toBeLessThan(0.1)
    expect(relativeLuminance(foreground)).toBeGreaterThan(0.85)
    expect(contrastRatio(background, foreground)).toBeGreaterThanOrEqual(4.5)
  })
})
