import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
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

function openMenu() {
  fireEvent.keyDown(screen.getByRole('button', { name: '所有应用' }), { key: 'ArrowDown' })
  return screen.findByRole('menu', { name: '所有应用' })
}

it('renders fixed category order, omits empty categories, and preserves the permitted options', async () => {
  const { rerender } = render(<AppSwitchMenu options={allOptions} />)
  await openMenu()

  expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
    '所有应用',
    '效率工具',
    '流程办理',
    '业务管理',
    '基础服务',
  ])

  rerender(<AppSwitchMenu options={[
    option('label', 'Label', '标签', true),
    option('seal', 'Seal', '用印'),
  ]} />)

  expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
    '所有应用',
    '效率工具',
    '流程办理',
  ])
  expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label') ?? item.textContent)).toEqual([
    '应用选择',
    '工作流与数据流',
    'Label 标签',
    'Seal 用印',
  ])
  expect(screen.queryByRole('group', { name: '业务管理' })).not.toBeInTheDocument()
  expect(screen.queryByRole('group', { name: '基础服务' })).not.toBeInTheDocument()
})

it('keeps keyboard navigation continuous across category boundaries', async () => {
  render(<AppSwitchMenu options={allOptions} />)
  const trigger = screen.getByRole('button', { name: '所有应用' })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })

  const overviewItem = await screen.findByRole('menuitem', { name: /应用选择/ })
  await waitFor(() => expect(overviewItem).toHaveFocus())
  fireEvent.keyDown(overviewItem, { key: 'ArrowDown' })
  const workflowItem = screen.getByRole('menuitem', { name: /工作流与数据流/ })
  expect(workflowItem).toHaveFocus()
  fireEvent.keyDown(workflowItem, { key: 'ArrowDown' })
  const formDesk = screen.getByRole('menuitem', { name: 'FormDesk 制单' })
  expect(formDesk).toHaveFocus()
  fireEvent.keyDown(formDesk, { key: 'ArrowDown' })
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(screen.getByRole('menuitem', { name: 'Expenses 报销' })).toHaveFocus()
})

it('closes without navigation when the current app is chosen', async () => {
  render(<AppSwitchMenu options={allOptions} />)
  await openMenu()

  const current = screen.getByRole('menuitem', { name: 'Label 标签' })
  expect(fireEvent.click(current)).toBe(false)
  await waitFor(() => expect(screen.getByRole('button', { name: '所有应用' })).toHaveAttribute('aria-expanded', 'false'))
})
