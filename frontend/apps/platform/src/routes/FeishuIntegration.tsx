import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Receipt, Stamp } from 'lucide-react'
import { getTradaApp } from '@trada/shared/appManifest'
import { Button } from '@trada/ui/controls'
import { Page } from '@trada/ui/surfaces'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'
import { usePreviewChrome } from '@trada/ui/shell'
import { FeishuPersonalSettings } from '../../../../integrations/feishuIdentity'
import { FEISHU_EMBED_LEAVE_EVENT } from '../../../../integrations/feishuIdentity/navigation'
import type { CurrentAccount } from '../api'
import { detailHistoryIndex, markDetailHistoryEntry, pushPassAuthViewHistory } from './passAuthHistory'

type AdminFeishuIntegrationSection = 'seal' | 'expenses'

const adminSections = [
  { key: 'seal', label: `${getTradaApp('seal').label} ${getTradaApp('seal').chineseName}`, iframeTitle: `${getTradaApp('seal').label} 飞书集成`, icon: Stamp },
  { key: 'expenses', label: `${getTradaApp('expenses').label} ${getTradaApp('expenses').chineseName}`, iframeTitle: `${getTradaApp('expenses').label} 飞书集成`, icon: Receipt },
] as const

function selectedAdminSection(): AdminFeishuIntegrationSection {
  const requested = new URLSearchParams(window.location.search).get('integration')
  return adminSections.find(item => item.key === requested)?.key ?? 'seal'
}

function normalizeAdminSectionUrl(): AdminFeishuIntegrationSection {
  const selected = selectedAdminSection()
  const url = new URL(window.location.href)
  url.searchParams.set('view', 'feishu')
  url.searchParams.set('integration', selected)
  const destination = url.pathname + url.search + url.hash
  if (destination !== window.location.pathname + window.location.search + window.location.hash) {
    window.history.replaceState(window.history.state, '', destination)
  }
  return selected
}

function normalizePersonalAccountUrl() {
  const url = new URL(window.location.href)
  url.searchParams.set('view', 'feishu-account')
  url.searchParams.delete('integration')
  url.searchParams.delete('connection')
  url.searchParams.delete('integrationPage')
  const destination = url.pathname + url.search + url.hash
  if (destination !== window.location.pathname + window.location.search + window.location.hash) {
    window.history.replaceState(window.history.state, '', destination)
  }
}

function integrationRouteKey() {
  const query = new URLSearchParams(window.location.search)
  return [query.get('integration') ?? 'seal', query.get('integrationPage') ?? 'settings', query.get('connection') ?? ''].join(':')
}

function frameSource(section: AdminFeishuIntegrationSection) {
  const query = new URLSearchParams(window.location.search)
  const page = section === 'expenses' && query.get('integrationPage') === 'identities' ? 'feishu-identities' : 'feishu'
  const connection = query.get('connection')
  return `/trada/${section}/?view=${page}&integrationEmbed=1${connection ? `&connection=${encodeURIComponent(connection)}` : ''}`
}

export function FeishuAccountPage() {
  const preview = usePreviewChrome()
  useEffect(() => {
    normalizePersonalAccountUrl()
    const onHistory = () => {
      const view = new URLSearchParams(window.location.search).get('view')
      if (view === 'feishu' || view === 'feishu-account') normalizePersonalAccountUrl()
    }
    window.addEventListener('popstate', onHistory)
    return () => window.removeEventListener('popstate', onHistory)
  }, [])
  return <Page title="飞书账号" className="feishu-integration-page">
    {preview?.banner ? <EmptyState message="飞书账号不可在只读模拟中查看" /> : <FeishuPersonalSettings />}
  </Page>
}

function selectedIntegrationPage(section: AdminFeishuIntegrationSection): 'settings' | 'identities' {
  return section === 'expenses' && new URLSearchParams(window.location.search).get('integrationPage') === 'identities' ? 'identities' : 'settings'
}

export function FeishuIntegration({ account, onRegisterLeaveGuard }: {
  account: CurrentAccount
  onRegisterLeaveGuard: (guard: (() => Promise<boolean>) | null) => void
}) {
  const [leaveBlocked, setLeaveBlocked] = useState(false)
  const [section, setSection] = useState<AdminFeishuIntegrationSection>(() => selectedAdminSection())
  const [integrationPage, setIntegrationPage] = useState<'settings' | 'identities'>(() => selectedIntegrationPage(selectedAdminSection()))
  const [frameRevision, setFrameRevision] = useState(0)
  const acceptedLocation = useRef(window.location.pathname + window.location.search + window.location.hash)
  const acceptedHistoryIndex = useRef(detailHistoryIndex() ?? 0)
  const [source, setSource] = useState(() => frameSource(selectedAdminSection()))
  const currentRoute = useRef(integrationRouteKey())
  const frame = useRef<HTMLIFrameElement>(null)
  const pendingLeave = useRef<Promise<boolean> | null>(null)
  const preview = usePreviewChrome()
  const isAdmin = account.isPlatformAdmin

  const prepareLeave = useCallback(async () => {
    const child = frame.current?.contentWindow
    if (!child) return true
    if (pendingLeave.current) return pendingLeave.current
    const request = new Promise<boolean>((resolve) => {
      let responded = false
      try {
        child.dispatchEvent(new CustomEvent(FEISHU_EMBED_LEAVE_EVENT, { detail: { respond: (result: Promise<boolean>) => { responded = true; void result.then(resolve, () => resolve(false)) } } }))
      } catch { resolve(false); return }
      if (!responded) resolve(true)
    }).then(allowed => {
      setLeaveBlocked(!allowed)
      if (!allowed && window.location.pathname + window.location.search + window.location.hash !== acceptedLocation.current) {
        const currentIndex = detailHistoryIndex()
        const delta = currentIndex === null ? 0 : acceptedHistoryIndex.current - currentIndex
        if (delta !== 0) window.history.go(delta)
        else window.history.replaceState(window.history.state, '', acceptedLocation.current)
      }
      return allowed
    }).finally(() => { pendingLeave.current = null })
    pendingLeave.current = request
    return request
  }, [])

  useEffect(() => {
    onRegisterLeaveGuard(isAdmin ? prepareLeave : null)
    return () => onRegisterLeaveGuard(null)
  }, [isAdmin, onRegisterLeaveGuard, prepareLeave])

  useEffect(() => {
    if (!isAdmin) {
      normalizePersonalAccountUrl()
      return
    }
    if (detailHistoryIndex() === null) markDetailHistoryEntry(acceptedHistoryIndex.current)
    const next = normalizeAdminSectionUrl()
    if (next !== section) {
      setSection(next)
      setSource(frameSource(next))
    }
    setIntegrationPage(selectedIntegrationPage(next))
    currentRoute.current = integrationRouteKey()
    acceptedLocation.current = window.location.pathname + window.location.search + window.location.hash
    acceptedHistoryIndex.current = detailHistoryIndex() ?? acceptedHistoryIndex.current
  }, [isAdmin, section])

  useEffect(() => {
    if (!isAdmin) return
    const expired = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return
      if (event.data?.type === 'trada:feishu-integration-session-expired') notifySessionRevoked()
      if (event.data?.type !== 'trada:feishu-integration-navigation' || event.data.module !== section || !['seal', 'expenses'].includes(section) || !['settings', 'identities'].includes(event.data.page) || typeof event.data.connectionId !== 'string' || event.data.connectionId.length > 200) return
      const url = new URL(window.location.href)
      if (event.data.connectionId) url.searchParams.set('connection', event.data.connectionId)
      else url.searchParams.delete('connection')
      if (section === 'expenses' && event.data.page === 'identities') url.searchParams.set('integrationPage', 'identities')
      else url.searchParams.delete('integrationPage')
      setIntegrationPage(section === 'expenses' && event.data.page === 'identities' ? 'identities' : 'settings')
      const destination = url.pathname + url.search
      if (destination !== window.location.pathname + window.location.search) pushPassAuthViewHistory(url)
      currentRoute.current = integrationRouteKey()
      acceptedLocation.current = window.location.pathname + window.location.search + window.location.hash
      acceptedHistoryIndex.current = detailHistoryIndex() ?? acceptedHistoryIndex.current
    }
    const history = () => {
      if (new URLSearchParams(window.location.search).get('view') !== 'feishu') return
      if (currentRoute.current === integrationRouteKey()) return
      void prepareLeave().then(allowed => {
        if (!allowed) return
        const next = normalizeAdminSectionUrl()
        setSection(next)
        setIntegrationPage(selectedIntegrationPage(next))
        setSource(frameSource(next))
        setFrameRevision(value => value + 1)
        currentRoute.current = integrationRouteKey()
        acceptedLocation.current = window.location.pathname + window.location.search + window.location.hash
        acceptedHistoryIndex.current = detailHistoryIndex() ?? acceptedHistoryIndex.current
      })
    }
    window.addEventListener('message', expired)
    window.addEventListener('popstate', history)
    return () => { window.removeEventListener('message', expired); window.removeEventListener('popstate', history) }
  }, [isAdmin, prepareLeave, section])

  async function select(next: AdminFeishuIntegrationSection) {
    if (next === section || !await prepareLeave()) return
    const url = new URL(window.location.href)
    url.searchParams.set('integration', next)
    url.searchParams.delete('connection')
    url.searchParams.delete('integrationPage')
    pushPassAuthViewHistory(url)
    setSection(next)
    setIntegrationPage('settings')
    setSource(frameSource(next))
    currentRoute.current = integrationRouteKey()
    acceptedLocation.current = window.location.pathname + window.location.search + window.location.hash
    acceptedHistoryIndex.current = detailHistoryIndex() ?? acceptedHistoryIndex.current
  }

  async function returnToExpensesSettings() {
    if (section !== 'expenses' || integrationPage !== 'identities' || !await prepareLeave()) return
    const url = new URL(window.location.href)
    url.searchParams.delete('integrationPage')
    pushPassAuthViewHistory(url)
    setIntegrationPage('settings')
    setSource(frameSource('expenses'))
    setFrameRevision(value => value + 1)
    currentRoute.current = integrationRouteKey()
    acceptedLocation.current = window.location.pathname + window.location.search + window.location.hash
    acceptedHistoryIndex.current = detailHistoryIndex() ?? acceptedHistoryIndex.current
  }

  if (!isAdmin) {
    return <FeishuAccountPage />
  }

  if (preview?.banner) {
    return (
      <Page title="飞书集成" className="feishu-integration-page">
        <EmptyState message="飞书集成不可在只读模拟中查看" />
      </Page>
    )
  }

  return (
    <WorkspaceTabsPage
      title="飞书集成"
      label="飞书集成选项"
      value={section}
      onChange={(next) => void select(next)}
      actions={
        section === 'expenses' && integrationPage === 'identities' ? (
          <Button icon={<ArrowLeft size={15} />} onClick={() => void returnToExpensesSettings()}>
            返回飞书集成
          </Button>
        ) : undefined
      }
      options={adminSections.map(({ key, label, icon: Icon }) => ({
        value: key,
        label,
        icon: <Icon aria-hidden="true" size={16} />,
      }))}
    >
      {leaveBlocked ? <ErrorState message="请先保存或退出当前编辑。" /> : null}
      <iframe
        ref={frame}
        key={`${source}:${frameRevision}`}
        title={adminSections.find((item) => item.key === section)?.iframeTitle}
        className="feishu-integration-frame"
        src={source}
        sandbox="allow-same-origin allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
      />
    </WorkspaceTabsPage>
  )
}
