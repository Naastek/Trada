import { useCallback, useEffect, useRef, useState } from 'react'
import { Link2, Receipt, Stamp, Truck } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Page, Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'
import { usePreviewChrome } from '@trada/ui/shell'
import { useFeishuSettings } from '../../../../integrations/feishuIdentity'
import { FEISHU_EMBED_LEAVE_EVENT, type FeishuIntegrationSection } from '../../../../integrations/feishuIdentity/navigation'
import type { CurrentAccount } from '../api'
import { detailHistoryIndex, markDetailHistoryEntry, pushPassAuthViewHistory } from './passAuthHistory'

const sections = [
  { key: 'personal', label: '我的飞书账号', icon: Link2 },
  { key: 'seal', label: '用印归档', icon: Stamp },
  { key: 'expenses', label: '费用报销', icon: Receipt },
  { key: 'stoka', label: '供应链', icon: Truck },
] as const
function allowedSections(account: CurrentAccount) {
  return sections.filter(item => item.key === 'personal' || account.isPlatformAdmin || account.grants.some(grant => grant.moduleKey === item.key && grant.enabled))
}
function selectedSection(account: CurrentAccount): FeishuIntegrationSection {
  const requested = new URLSearchParams(window.location.search).get('integration')
  return allowedSections(account).find(item => item.key === requested)?.key ?? 'personal'
}
function normalizeSectionUrl(account: CurrentAccount): FeishuIntegrationSection {
  const selected = selectedSection(account)
  const url = new URL(window.location.href)
  url.searchParams.set('integration', selected)
  if (selected === 'personal') {
    url.searchParams.delete('connection')
    url.searchParams.delete('integrationPage')
  }
  const destination = url.pathname + url.search + url.hash
  if (destination !== window.location.pathname + window.location.search + window.location.hash) {
    window.history.replaceState(window.history.state, '', destination)
  }
  return selected
}
function integrationRouteKey() {
  const query = new URLSearchParams(window.location.search)
  return [query.get('integration') ?? 'personal', query.get('integrationPage') ?? 'settings', query.get('connection') ?? ''].join(':')
}
function frameSource(section: FeishuIntegrationSection) {
  const query = new URLSearchParams(window.location.search)
  const page = section === 'expenses' && query.get('integrationPage') === 'identities' ? 'feishu-identities' : 'feishu'
  const connection = query.get('connection')
  return section === 'personal' ? '' : `/trada/${section}/?view=${section === 'stoka' ? 'settings&section=feishu' : page}&integrationEmbed=1${connection ? `&connection=${encodeURIComponent(connection)}` : ''}`
}
export function FeishuIntegration({ account, onRegisterLeaveGuard }: {
  account: CurrentAccount
  onRegisterLeaveGuard: (guard: (() => Promise<boolean>) | null) => void
}) {
  const [leaveBlocked, setLeaveBlocked] = useState(false)
  const [section, setSection] = useState(() => selectedSection(account))
  const [frameRevision, setFrameRevision] = useState(0)
  const acceptedLocation = useRef(window.location.pathname + window.location.search + window.location.hash)
  const acceptedHistoryIndex = useRef(detailHistoryIndex() ?? 0)
  const [source, setSource] = useState(() => frameSource(selectedSection(account)))
  const currentRoute = useRef(integrationRouteKey())
  const frame = useRef<HTMLIFrameElement>(null)
  const pendingLeave = useRef<Promise<boolean> | null>(null)
  const settings = useFeishuSettings()
  const preview = usePreviewChrome()
  const available = allowedSections(account)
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
  useEffect(() => { onRegisterLeaveGuard(prepareLeave); return () => onRegisterLeaveGuard(null) }, [onRegisterLeaveGuard, prepareLeave])
  useEffect(() => {
    if (detailHistoryIndex() === null) markDetailHistoryEntry(acceptedHistoryIndex.current)
    const next = normalizeSectionUrl(account)
    if (next !== section) {
      setSection(next)
      setSource(frameSource(next))
    }
    currentRoute.current = integrationRouteKey()
    acceptedLocation.current = window.location.pathname + window.location.search + window.location.hash
    acceptedHistoryIndex.current = detailHistoryIndex() ?? acceptedHistoryIndex.current
  }, [account, section])

  useEffect(() => {
    const expired = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return
      if (event.data?.type === 'trada:feishu-integration-session-expired') notifySessionRevoked()
      if (event.data?.type !== 'trada:feishu-integration-navigation' || event.data.module !== section || !['seal', 'expenses'].includes(section) || !['settings', 'identities'].includes(event.data.page) || typeof event.data.connectionId !== 'string' || event.data.connectionId.length > 200) return
      const url = new URL(window.location.href)
      if (event.data.connectionId) url.searchParams.set('connection', event.data.connectionId)
      else url.searchParams.delete('connection')
      if (section === 'expenses' && event.data.page === 'identities') url.searchParams.set('integrationPage', 'identities')
      else url.searchParams.delete('integrationPage')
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
        const next = normalizeSectionUrl(account)
        setSection(next)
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
  }, [account, prepareLeave, section])
  async function select(next: FeishuIntegrationSection) {
    if (next === section || !await prepareLeave()) return
    const url = new URL(window.location.href)
    url.searchParams.set('integration', next)
    url.searchParams.delete('connection')
    url.searchParams.delete('integrationPage')
    pushPassAuthViewHistory(url)
    setSection(next)
    setSource(frameSource(next))
    currentRoute.current = integrationRouteKey()
    acceptedLocation.current = window.location.pathname + window.location.search + window.location.hash
    acceptedHistoryIndex.current = detailHistoryIndex() ?? acceptedHistoryIndex.current
  }
  return <Page title="飞书集成" className="feishu-integration-page">
    {leaveBlocked ? <ErrorState message="请先保存或关闭当前配置窗口。" /> : null}
    {preview?.banner ? <EmptyState message="飞书配置不可在模拟中查看" /> : <div className="feishu-integration-layout">
      <nav className="feishu-integration-options" aria-label="飞书集成选项">
        {available.map(({ key, label, icon: Icon }) => <button type="button" key={key} aria-current={section === key ? 'page' : undefined} className={`feishu-integration-option${section === key ? ' feishu-integration-option--active' : ''}`} onClick={() => void select(key)}><Icon aria-hidden="true" size={16} /><span>{label}</span></button>)}
      </nav>
      {section === 'personal' ? <Panel title="我的飞书账号"><Button disabled={!settings} onClick={() => settings?.open()}>管理绑定</Button></Panel> : <iframe ref={frame} key={`${source}:${frameRevision}`} title={`${sections.find(item => item.key === section)?.label}飞书集成`} className="feishu-integration-frame" src={source} sandbox="allow-same-origin allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads" />}
    </div>}
  </Page>
}
