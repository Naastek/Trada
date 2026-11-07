import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SidebarReleaseVersion } from '@trada/ui/shell'
import { RELEASE_METADATA } from '@trada/shared/releaseVersions'

afterEach(cleanup)
it('shows the version and full build identity without an interactive history', () => {
  render(<SidebarReleaseVersion version="1.0.1" appKey="passauth" />)
  expect(screen.getByLabelText('版本 v1.0.1')).toHaveAttribute('title', expect.stringContaining(RELEASE_METADATA.source.commit))
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
it('hides the version in a collapsed sidebar', () => {
  render(<SidebarReleaseVersion version="1.0.1" collapsed />)
  expect(screen.queryByLabelText('版本 v1.0.1')).not.toBeInTheDocument()
})
