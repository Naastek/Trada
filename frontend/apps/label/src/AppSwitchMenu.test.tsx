import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AppSwitchMenu, type AppSwitchMenuOption } from '@trada/ui/shell'

function option(
  key: AppSwitchMenuOption['key'],
  label: string,
  description: string,
  current = false,
): AppSwitchMenuOption {
  return { key, href: `/trada/${key}/`, label, description, current }
}

const allOptions = [
  option('formdesk', 'FormDesk', '制单'),
  option('calculator', 'Calculator', '盈利测算'),
  option('label', 'Label', '标签', true),
  option('expenses', 'Expenses', '报销'),
  option('seal', 'Seal', '用印'),
  option('stoka', 'Stoka', '计划'),
  option('richer', 'Richer', '管理会计'),
  option('folio', 'Folio', '资料'),
  option('passauth', 'PassAuth', '账号'),
]

afterEach(() => {
  window.history.replaceState(null, '', '/trada/label/')
})

function openMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: '所有应用' }), { key: 'ArrowDown' })
  return screen.findByRole('menu', { name: '所有应用' })
}

it('renders single-row overview header, places Flow in 基础服务, omits empty categories, and preserves permitted options', async () => {
  const { rerender } = render(<AppSwitchMenu options={allOptions} />)
  await openMenu()

  expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
    '所有应用',
    '效率工具',
    '流程办理',
    '业务管理',
    '基础服务',
  ])

  const overviewGroup = screen.getByRole('group', { name: '所有应用' })
  expect(within(overviewGroup).getAllByRole('menuitem')).toHaveLength(1)
  expect(within(overviewGroup).getByRole('menuitem', { name: '应用选择' })).toHaveAttribute('href', '/trada/')

  const foundationGroup = screen.getByRole('group', { name: '基础服务' })
  const flowItem = within(foundationGroup).getByRole('menuitem', { name: 'Flow 工作流' })
  expect(flowItem).toHaveAttribute('href', '/trada/?view=workflow')
  expect(flowItem.querySelector('.sidebar-app-switch__option-name')).toHaveTextContent('工作流')
  expect(flowItem.querySelector('.sidebar-app-switch__action')).toHaveTextContent('Flow')

  rerender(<AppSwitchMenu options={[
    option('label', 'Label', '标签', true),
    option('seal', 'Seal', '用印'),
  ]} />)

  expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
    '所有应用',
    '效率工具',
    '流程办理',
    '基础服务',
  ])
  expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label') ?? item.textContent)).toEqual([
    '应用选择',
    'Label 标签',
    'Seal 用印',
    'Flow 工作流',
  ])
  expect(screen.queryByRole('group', { name: '业务管理' })).not.toBeInTheDocument()
})

it('keeps keyboard navigation continuous across category boundaries', async () => {
  render(<AppSwitchMenu options={allOptions} />)
  const trigger = screen.getByRole('button', { name: '所有应用' })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })

  const overviewItem = await screen.findByRole('menuitem', { name: '应用选择' })
  await waitFor(() => expect(overviewItem).toHaveFocus())
  fireEvent.keyDown(overviewItem, { key: 'ArrowDown' })
  const formDesk = screen.getByRole('menuitem', { name: 'FormDesk 制单' })
  expect(formDesk).toHaveFocus()
  fireEvent.keyDown(formDesk, { key: 'ArrowDown' })
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(screen.getByRole('menuitem', { name: 'Expenses 报销' })).toHaveFocus()
})

it('marks Flow active without highlighting 应用选择 when on /trada/?view=workflow', async () => {
  window.history.replaceState(null, '', '/trada/?view=workflow')
  render(<AppSwitchMenu options={allOptions.map((item) => ({ ...item, current: false }))} />)
  await openMenu()

  const overviewItem = screen.getByRole('menuitem', { name: '应用选择' })
  const flowItem = screen.getByRole('menuitem', { name: 'Flow 工作流' })
  expect(overviewItem).not.toHaveAttribute('aria-current')
  expect(flowItem).toHaveAttribute('aria-current', 'page')
  expect(fireEvent.click(flowItem)).toBe(false)
  await waitFor(() => expect(screen.getByRole('button', { name: '所有应用' })).toHaveAttribute('aria-expanded', 'false'))
})

it('closes without navigation when the current app is chosen', async () => {
  render(<AppSwitchMenu options={allOptions} />)
  await openMenu()

  const current = screen.getByRole('menuitem', { name: 'Label 标签' })
  expect(fireEvent.click(current)).toBe(false)
  await waitFor(() => expect(screen.getByRole('button', { name: '所有应用' })).toHaveAttribute('aria-expanded', 'false'))
})
