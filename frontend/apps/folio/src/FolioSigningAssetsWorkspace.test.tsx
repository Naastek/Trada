// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolioSigningAssetsWorkspace, clearFolioSigningAssetsCache } from '../../../integrations/folioCatalog'

describe('FolioSigningAssetsWorkspace', () => {
  afterEach(() => {
    clearFolioSigningAssetsCache()
    vi.restoreAllMocks()
  })

  it('renders public stamps and admin full-team signatures from Folio API', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/signing-assets')) {
        return new Response(
          JSON.stringify({
            assets: [
              {
                id: 'ver-stamp-1',
                assetId: 'asset-stamp-1',
                kind: 'stamp',
                name: '亚太合同章',
                folderId: 'folder-1',
                entityId: 'ent-own-1',
                ownerAuthUserId: '',
                imageHash: 'hash1',
                imageSizeBytes: 120,
                widthPx: 100,
                heightPx: 100,
                defaultRotation: 0,
                documentSides: ['pickup', 'delivery'],
                defaultLayers: null,
                isDefault: true,
                enabled: true,
                canRestoreCrop: false,
                sourceApp: 'folio',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
              {
                id: 'ver-sig-1',
                assetId: 'asset-sig-1',
                kind: 'signature',
                name: '张三签名',
                folderId: '',
                entityId: '',
                ownerAuthUserId: 'auth-zhangsan',
                imageHash: 'hash2',
                imageSizeBytes: 100,
                widthPx: 120,
                heightPx: 60,
                defaultRotation: 0,
                documentSides: ['pickup', 'delivery'],
                defaultLayers: null,
                isDefault: true,
                enabled: true,
                canRestoreCrop: false,
                sourceApp: 'folio',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
            folders: [
              {
                id: 'folder-1',
                kind: 'stamp',
                name: '亚太公司',
                entityId: 'ent-own-1',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
            owners: [
              { id: 'auth-admin', displayName: '管理员', isPlatformAdmin: true },
              { id: 'auth-zhangsan', displayName: '张三', isPlatformAdmin: false },
            ],
            actor: {
              authUserId: 'auth-admin',
              displayName: '管理员',
              isPlatformAdmin: true,
              canEditStamps: true,
              readonlyPreview: false,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.includes('/bootstrap')) {
        return new Response(
          JSON.stringify({
            actor: { authUserId: 'auth-admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true },
            catalogs: [],
            records: [
              {
                id: 'ent-own-1',
                kind: 'entities',
                code: 'FE-000001',
                fields: { 全名: '亚太供应链有限公司', 简称: '亚太供应链', 主体用途: ['我方主体'] },
                version: 1,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                syncStatus: 'synced',
                availability: 'available',
                readonlyFields: [],
              },
            ],
            sync: { configured: false, running: false, lastRun: null, counts: {}, conflicts: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    })

    render(<FolioSigningAssetsWorkspace title="印章与签名" sourceApp="folio" />)

    // Default table view shows stamp name, bound own entity, inferred stamp type, and scope
    expect(await screen.findByText('亚太合同章')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '公共印章绑定总览' })).toBeInTheDocument()
    expect(screen.getAllByText('亚太供应链').length).toBeGreaterThan(0)
    expect(screen.getByText('合同专用章')).toBeInTheDocument()
    expect(screen.getByText('仅用印（Seal）')).toBeInTheDocument()

    // Switch to card view
    await userEvent.click(screen.getByRole('button', { name: '卡片视图' }))
    expect(screen.getByText('我方主体：亚太供应链')).toBeInTheDocument()

    // Switch back to table view and open admin full-team signatures tab
    await userEvent.click(screen.getByRole('button', { name: '表格视图' }))
    await userEvent.click(screen.getByRole('tab', { name: /全员签名/ }))
    expect(await screen.findByRole('table', { name: '个人签名绑定总览' })).toBeInTheDocument()
    expect(screen.getByText('张三签名')).toBeInTheDocument()
    expect(screen.getByText('已绑定')).toBeInTheDocument()
    expect(screen.getByText('未绑定')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传签名' })).toBeInTheDocument()

    // Toolbar uses single-layer controls + shared SearchField on one rail (no double-layer .field)
    const toolbar = screen.getByRole('toolbar', { name: '签章筛选与切换' })
    expect(toolbar.querySelector('.field')).toBeNull()
    expect(toolbar.querySelector('.trada-search-field')).not.toBeNull()
  })

  it('reuses cached signing assets immediately on remount while revalidating in the background', async () => {
    const deferred: { resolve: ((response: Response) => void) | null } = { resolve: null }
    let listCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/signing-assets')) {
        listCalls += 1
        if (listCalls === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                assets: [
                  {
                    id: 'ver-stamp-1',
                    assetId: 'asset-stamp-1',
                    kind: 'stamp',
                    name: '缓存印章A',
                    folderId: '',
                    entityId: '',
                    ownerAuthUserId: '',
                    imageHash: 'hash1',
                    imageSizeBytes: 120,
                    widthPx: 100,
                    heightPx: 100,
                    defaultRotation: 0,
                    documentSides: ['pickup'],
                    defaultLayers: null,
                    isDefault: false,
                    enabled: true,
                    canRestoreCrop: false,
                    sourceApp: 'folio',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                  },
                ],
                folders: [],
                owners: [],
                actor: {
                  authUserId: 'auth-admin',
                  displayName: '管理员',
                  isPlatformAdmin: true,
                  canEditStamps: true,
                },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          )
        }
        return new Promise<Response>((resolve) => {
          deferred.resolve = resolve
        })
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            actor: { authUserId: 'auth-admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true },
            catalogs: [],
            records: [],
            sync: { configured: false, running: false, lastRun: null, counts: {}, conflicts: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
    })

    const first = render(<FolioSigningAssetsWorkspace title="印章与签名" sourceApp="folio" />)
    expect(await screen.findByText('缓存印章A')).toBeInTheDocument()
    first.unmount()

    render(<FolioSigningAssetsWorkspace title="印章与签名" sourceApp="folio" />)
    // Immediately shows cached content without loading flash even while background refresh is pending
    expect(screen.getByText('缓存印章A')).toBeInTheDocument()
    expect(screen.queryByText('正在加载 Folio 签章库…')).not.toBeInTheDocument()
    expect(listCalls).toBe(2)

    deferred.resolve?.(
      new Response(
        JSON.stringify({
          assets: [
            {
              id: 'ver-stamp-2',
              assetId: 'asset-stamp-2',
              kind: 'stamp',
              name: '后台刷新印章B',
              folderId: '',
              entityId: '',
              ownerAuthUserId: '',
              imageHash: 'hash2',
              imageSizeBytes: 120,
              widthPx: 100,
              heightPx: 100,
              defaultRotation: 0,
              documentSides: ['pickup'],
              defaultLayers: null,
              isDefault: false,
              enabled: true,
              canRestoreCrop: false,
              sourceApp: 'folio',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
          folders: [],
          owners: [],
          actor: {
            authUserId: 'auth-admin',
            displayName: '管理员',
            isPlatformAdmin: true,
            canEditStamps: true,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    expect(await screen.findByText('后台刷新印章B')).toBeInTheDocument()
  })
})
