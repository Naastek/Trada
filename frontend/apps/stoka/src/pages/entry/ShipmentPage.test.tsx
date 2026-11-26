// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData } from '../../types'
import { ShipmentPage } from './ShipmentPage'

describe('ShipmentPage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps legacy shipment links on the unified workspace without exposing a separate uploader', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    render(<ShipmentPage data={emptyData} reload={async () => undefined} canReadInventory={false} canReadTransit canEdit={false} />)

    expect(screen.getByRole('heading', { name: '库存与在途' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '周度到港' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上传周度船期' })).not.toBeInTheDocument()
  })
})
