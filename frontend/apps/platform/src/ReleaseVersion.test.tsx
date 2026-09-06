import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { SidebarReleaseVersion } from '@trada/ui/shell'
import { getAppReleaseVersion, getReleaseHistory, RELEASE_METADATA } from '@trada/shared/releaseVersions'

afterEach(cleanup)

describe('shared sidebar release history', () => {
  it('opens real app-filtered history with a traceable commit and returns keyboard focus on close', async () => {
    const user = userEvent.setup()
    const version = getAppReleaseVersion('stoka')
    const { container } = render(<aside><SidebarReleaseVersion version={version} appKey="stoka" /></aside>)
    const trigger = screen.getByRole('button', { name: `版本 v${version}` })
    if (RELEASE_METADATA.source.dirty) expect(trigger).toHaveAccessibleDescription('本地开发，尚未发布')
    await user.tab()
    expect(trigger).toHaveFocus()
    await user.keyboard('{Enter}')
    const dialog = screen.getByRole('dialog')
    expect(container).not.toContainElement(dialog)
    expect(within(dialog).getByText(RELEASE_METADATA.source.commit)).toBeInTheDocument()
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(getReleaseHistory({ appKey: 'stoka' }).length)
    expect(within(dialog).getByText(/提交记录不代表已部署/)).toBeInTheDocument()
    expect(within(dialog).queryByText(/历史未编号/)).not.toBeInTheDocument()
    for (const entry of getReleaseHistory({ appKey: 'stoka' })) {
      expect(entry.subject).toMatch(/\p{Script=Han}/u)
      expect(within(dialog).getByText(entry.subject)).toBeInTheDocument()
    }
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(trigger).toHaveFocus()
  })

  it('does not expose version or history in the collapsed sidebar', () => {
    render(<SidebarReleaseVersion version="1.0.1" appKey="passauth" collapsed />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
