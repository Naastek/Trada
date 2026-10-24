import '@testing-library/jest-dom/vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { FeishuIntegration } from './FeishuIntegration'
import { createPassAuthFixture } from '../App.testFixture'
import type { CurrentAccount } from '../api'

const { operatorAccount } = createPassAuthFixture()
const granted: CurrentAccount = { ...operatorAccount, status: 'active', mustChangePassword: false, grants: [{ accountId: operatorAccount.id, moduleKey: 'seal' as const, enabled: true }] }
const ungranted: CurrentAccount = { ...operatorAccount, status: 'active', mustChangePassword: false, grants: [] }
const expectPersonalLocation = () => {
  const query = new URLSearchParams(window.location.search)
  expect(query.get('view')).toBe('feishu')
  expect(query.get('integration')).toBe('personal')
  expect(query.get('connection')).toBeNull()
  expect(query.get('integrationPage')).toBeNull()
  expect(screen.getByRole('button', { name: '我的飞书账号' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByTitle('用印归档飞书集成')).not.toBeInTheDocument()
}
beforeEach(() => window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=seal&connection=example&integrationPage=identities'))

describe('Feishu permitted URL state', () => {
  it('normalizes a direct ungranted section and retains that fallback after remount', () => {
    const initial = render(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    expectPersonalLocation()
    initial.unmount()
    render(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    expectPersonalLocation()
  })
  it('removes an active management frame and its URL context when its grant is revoked', async () => {
    const view = render(<FeishuIntegration account={granted} onRegisterLeaveGuard={() => undefined} />)
    expect(screen.getByTitle('用印归档飞书集成')).toBeInTheDocument()
    view.rerender(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    await waitFor(expectPersonalLocation)
  })
  it('normalizes an ungranted section entered through browser history', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=personal')
    render(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    await act(async () => {
      window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=seal&connection=example')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(expectPersonalLocation)
  })
})
