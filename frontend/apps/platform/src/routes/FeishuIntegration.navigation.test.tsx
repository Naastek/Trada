import '@testing-library/jest-dom/vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { FeishuIntegration } from './FeishuIntegration'
import { createPassAuthFixture } from '../App.testFixture'
import type { CurrentAccount } from '../api'

const { adminAccount, operatorAccount } = createPassAuthFixture()
const admin: CurrentAccount = { ...adminAccount, status: 'active', mustChangePassword: false, grants: [] }
const ungranted: CurrentAccount = { ...operatorAccount, status: 'active', mustChangePassword: false, grants: [] }
const expectPersonalLocation = () => {
  const query = new URLSearchParams(window.location.search)
  expect(query.get('view')).toBe('feishu-account')
  expect(query.get('integration')).toBeNull()
  expect(query.get('connection')).toBeNull()
  expect(query.get('integrationPage')).toBeNull()
  expect(screen.getByRole('heading', { name: '飞书账号' })).toBeInTheDocument()
  expect(screen.queryByTitle('Seal 飞书集成')).not.toBeInTheDocument()
}
beforeEach(() => window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=seal&connection=example&integrationPage=identities'))

describe('Feishu permitted URL state', () => {
  it('normalizes a direct admin section to personal Feishu account for ordinary users and retains that fallback after remount', () => {
    const initial = render(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    expectPersonalLocation()
    initial.unmount()
    render(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    expectPersonalLocation()
  })
  it('removes an active management frame and its URL context when admin privilege is revoked', async () => {
    const view = render(<FeishuIntegration account={admin} onRegisterLeaveGuard={() => undefined} />)
    expect(screen.getByTitle('Seal 飞书集成')).toBeInTheDocument()
    view.rerender(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    await waitFor(expectPersonalLocation)
  })
  it('normalizes an admin section entered through browser history for ordinary users', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=feishu-account')
    render(<FeishuIntegration account={ungranted} onRegisterLeaveGuard={() => undefined} />)
    await act(async () => {
      window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=seal&connection=example')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(expectPersonalLocation)
  })
})
