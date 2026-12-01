import { useState } from 'react'
import { render as renderWithTestingLibrary, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach } from 'vitest'
import { clearAllSwrCaches } from '@trada/ui/sessionDataCache'
import { Modal, useConfirmDialog } from '@trada/ui/surfaces'
import { AppShell } from '@trada/ui/shell'
import { ToastProvider } from '@trada/ui/toast'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'

afterEach(() => {
  clearAllSwrCaches()
})

export function render(
  ui: Parameters<typeof renderWithTestingLibrary>[0],
  options?: Parameters<typeof renderWithTestingLibrary>[1],
) {
  return renderWithTestingLibrary(
    <ToastProvider eventName={PASSAUTH_TOAST_EVENT}>{ui}</ToastProvider>,
    options,
  )
}

export function ConfirmDialogOverlapHarness({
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

export function NestedModalHarness({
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

export function SharedMobileNavigationHarness() {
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

export async function openPermissionManagement(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: /我的账号/i })
  await user.click(screen.getByRole('button', { name: /成员目录/i }))
  await screen.findByRole('table', { name: /^成员目录$/i })
}

export function getAccountRow(username: string) {
  return within(screen.getByRole('table', { name: /^成员目录$/i })).getByRole('row', {
    name: new RegExp(username, 'i'),
  })
}

export function getAccountSettingsButton(username: string) {
  return within(getAccountRow(username)).getByRole('button', {
    name: new RegExp(`配置角色与权限.*${username}`, 'i'),
  })
}

export async function openAccountDetail(user: ReturnType<typeof userEvent.setup>, username: string, section: 'profile' | 'modules' | 'business' | 'audit' = 'profile') {
  await user.click(getAccountSettingsButton(username))
  const dialog = await screen.findByRole('dialog')
  if (section === 'profile') {
    await user.click(within(dialog).getByRole('tab', { name: '账号与归属' }))
  } else if (section === 'audit') {
    await user.click(within(dialog).getByRole('tab', { name: '生效核查' }))
  }
  return dialog
}

export function rolePicker(scope: HTMLElement, moduleLabel: string) {
  return within(scope).getByRole('radiogroup', { name: `${moduleLabel} 角色` })
}

export function selectedRadio(scope: HTMLElement, label: string) {
  return within(scope).getByRole('radio', { checked: true, name: new RegExp(label) })
}
