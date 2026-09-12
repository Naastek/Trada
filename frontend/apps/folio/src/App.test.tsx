import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import App from './App'

describe("资料中心 disabled shell", () => {
  beforeEach(() => { window.history.replaceState(null, '', '/trada/folio/') })

  it('renders the shared shell and disabled state', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: "资料中心" })).toBeInTheDocument()
    expect(screen.getByText("资料中心 尚未启用")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /版本/ })).not.toBeInTheDocument()
  })

  it('keeps the current navigation value in the URL without losing unrelated state', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=retired&filter=mine#latest')

    render(<App />)

    expect(screen.getByRole('button', { name: '概览' })).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(window.location.search).toBe('?view=overview&filter=mine'))
    expect(window.location.hash).toBe('#latest')
  })
})
