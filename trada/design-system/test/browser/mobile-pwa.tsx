import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Switch } from '@trada/ui/checkbox'
import { Button, CopyButton, InlineEdit, SegmentedControl } from '@trada/ui/controls'
import { DocumentViewportToolbar, useDocumentTouchZoom } from '@trada/ui/evidence'
import { FloatingPopover } from '@trada/ui/floating'
import { Field, NumericField, SearchField } from '@trada/ui/form'
import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { Drawer, Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { THEME_PRESETS, ThemeProvider, type ThemeId, type ThemeScheme } from '@trada/ui/theme'
import { ToastProvider, createToastDispatcher } from '@trada/ui/toast'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import '@trada/ui/styles/workspaceTabs.css'
import '@trada/ui/toast.css'

const TOAST_EVENT = 'mobile-pwa:toast'
const notify = createToastDispatcher(TOAST_EVENT)

const TABS = [
  { value: 'overview', label: '全盘透视' },
  { value: 'orders', label: '客户订单' },
  { value: 'schedule', label: '船期与到港' },
  { value: 'inventory', label: '港口大仓' },
  { value: 'settlement', label: '对账结算' },
  { value: 'evidence', label: '单据证据' },
  { value: 'settings', label: '系统参数' },
] as const

const SEGMENTS = [
  { value: 'all', label: '全部状态' },
  { value: 'pending', label: '待核对' },
  { value: 'approved', label: '已通过' },
  { value: 'archived', label: '已归档' },
  { value: 'flagged', label: '异常项' },
  { value: 'draft', label: '草稿箱' },
] as const

function MobilePwaWorkbench() {
  const params = new URLSearchParams(window.location.search)
  const initialScheme: ThemeScheme = params.get('scheme') === 'dark' ? 'dark' : 'light'
  const initialTheme = (THEME_PRESETS.find((p) => p.id === params.get('theme'))?.id ?? 'turquoise') as ThemeId

  const [theme, setTheme] = useState<ThemeId>(initialTheme)
  const [scheme, setScheme] = useState<ThemeScheme>(initialScheme)
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('overview')
  const [segment, setSegment] = useState<(typeof SEGMENTS)[number]['value']>('all')
  const [drawerOpen, setDrawerOpen] = useState(params.get('open') === 'drawer')
  const [modalOpen, setModalOpen] = useState(params.get('open') === 'modal')
  const [popoverOpen, setPopoverOpen] = useState(params.get('open') === 'popover')
  const [switched, setSwitched] = useState(true)
  const [qty, setQty] = useState('2')
  const [search, setSearch] = useState('')
  const [email, setEmail] = useState('ops@trada.example')
  const [warehouse, setWarehouse] = useState('上海洋山冷链一库')
  const [zoom, setZoom] = useState(1)
  const [page, setPage] = useState(1)
  const [refreshCount, setRefreshCount] = useState(0)
  const filterAnchorRef = useRef<HTMLButtonElement | null>(null)
  const touchZoom = useDocumentTouchZoom({ zoom, onZoomChange: setZoom })

  useEffect(() => {
    installMobileRefresh(async () => {
      setRefreshCount((count) => count + 1)
      notify('已刷新当前工作区', 'success')
    })
  }, [])

  return (
    <ThemeProvider theme={theme} scheme={scheme} onThemeChange={setTheme}>
      <ToastProvider eventName={TOAST_EVENT}>
        <WorkspaceTabsPage
          title="Trada 手机与 PWA 交互验收集"
          label="业务工作区"
          options={TABS}
          value={tab}
          onChange={setTab}
          actions={(
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button id="toggle-scheme" onClick={() => setScheme((s) => (s === 'light' ? 'dark' : 'light'))}>
                {scheme === 'light' ? '切换深色' : '切换浅色'}
              </Button>
              <Button id="cycle-theme" onClick={() => {
                const idx = THEME_PRESETS.findIndex((p) => p.id === theme)
                setTheme(THEME_PRESETS[(idx + 1) % THEME_PRESETS.length].id)
              }}>
                品牌：{THEME_PRESETS.find((p) => p.id === theme)?.label}
              </Button>
            </div>
          )}
        >
          <Panel title="触控弹层与轻扫通知" hint={`已下拉刷新 ${refreshCount} 次`}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <Button id="open-drawer" variant="primary" onClick={() => setDrawerOpen(true)}>底部抽屉</Button>
              <Button id="open-modal" onClick={() => setModalOpen(true)}>底部表单弹窗</Button>
              <Button id="open-popover" ref={filterAnchorRef} onClick={() => setPopoverOpen(true)}>列筛选弹层</Button>
              <Button id="show-toast" onClick={() => notify('操作已同步，向上轻扫可关闭', 'success', { durationMs: 12000 })}>弹出轻提示</Button>
            </div>
          </Panel>

          <Panel title="横向溢出分段与关键触点">
            <div className="stack">
              <SegmentedControl ariaLabel="状态分段" options={SEGMENTS} value={segment} onChange={setSegment} />
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                <Switch ariaLabel="自动同步" checked={switched} onCheckedChange={setSwitched}>自动同步</Switch>
                <CopyButton value="TRD-2026-0891" label="复制单号" />
                <InlineEdit ariaLabel="仓库名称" value={warehouse} onCommit={setWarehouse} />
              </div>
              <SearchField ariaLabel="搜索单据" placeholder="输入合同号或提单号" value={search} onValueChange={setSearch} clearable />
              <div className="form-grid">
                <Field label="联系邮箱" type="email" value={email} onChange={setEmail} />
                <NumericField label="订购箱数" value={qty} onChange={setQty} integer min={0} max={5} showStepper />
              </div>
            </div>
          </Panel>

          <Panel title="单据原件预览与双指缩放">
            <div className="stack">
              <DocumentViewportToolbar
                page={page}
                pageCount={3}
                onPageChange={setPage}
                zoom={zoom}
                onZoomChange={setZoom}
                onFitWidth={() => setZoom(1)}
              />
              <div
                id="doc-touch-viewport"
                ref={(node) => { touchZoom.viewportRef.current = node }}
                {...touchZoom.touchHandlers}
                style={{
                  height: 180,
                  overflow: 'auto',
                  border: '1px solid var(--color-border-panel)',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--color-surface-subtle)',
                  padding: 12,
                }}
              >
                <div style={{
                  width: `${Math.round(280 * zoom)}px`,
                  height: `${Math.round(140 * zoom)}px`,
                  border: '1px solid var(--color-border-medium)',
                  borderRadius: 6,
                  background: 'var(--color-surface)',
                  padding: 12,
                  display: 'grid',
                  alignContent: 'space-between',
                }}>
                  <strong>商业发票样本 #{page}</strong>
                  <span>当前缩放：{Math.round(zoom * 100)}%（支持双指缩放与双击切换）</span>
                </div>
              </div>
            </div>
          </Panel>
        </WorkspaceTabsPage>

        <Drawer
          open={drawerOpen}
          side="bottom"
          title="底部详情抽屉"
          onClose={() => setDrawerOpen(false)}
          footer={<ModalActions align="end"><Button variant="primary" onClick={() => setDrawerOpen(false)}>完成</Button></ModalActions>}
        >
          <p style={{ margin: 0 }}>向下拖拽顶部把手或标题栏可跟手关闭，遮罩将随距离渐淡。</p>
        </Drawer>

        <Modal
          open={modalOpen}
          mobilePresentation="sheet"
          title="编辑单据参数"
          onClose={() => setModalOpen(false)}
          footer={<ModalActions align="end"><Button onClick={() => setModalOpen(false)}>取消</Button><Button variant="primary" onClick={() => setModalOpen(false)}>保存</Button></ModalActions>}
        >
          <div className="stack">
            <Field label="单据备注" value={warehouse} onChange={setWarehouse} />
            <NumericField label="件数" value={qty} onChange={setQty} integer min={0} max={5} showStepper />
          </div>
        </Modal>

        <FloatingPopover
          open={popoverOpen}
          onClose={() => setPopoverOpen(false)}
          anchorRef={filterAnchorRef}
          label="状态筛选"
          mobileSheet
        >
          <div className="stack">
            <SearchField ariaLabel="筛选选项" placeholder="搜索状态" value={search} onValueChange={setSearch} clearable />
            <Button onClick={() => setPopoverOpen(false)}>应用筛选</Button>
          </div>
        </FloatingPopover>
      </ToastProvider>
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root')!).render(<MobilePwaWorkbench />)
