import { useEffect, useMemo, useRef, type ComponentType, type MouseEvent } from 'react'
import {
  Calculator,
  FileSignature,
  FileText,
  FolderOpen,
  LayoutGrid,
  LogOut,
  ReceiptText,
  ShieldCheck,
  Stamp,
  Tag,
  TrendingUp,
  UserCircle2,
  Workflow,
} from 'lucide-react'
import type { RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { Button } from '@trada/ui/controls'
import { CharWaveCanvas, useRimTrace } from '@trada/ui/motion'
import {
  extractAppEntryAssetHints,
  prefetchTradaAppAssets,
  resetTradaAppAssetPrefetchForTest,
  shouldSkipAppAssetPrefetch,
} from '@trada/shared/appPrefetch'
import {
  WORKFLOW_DATAFLOW_DISPLAY_NAME,
  buildWorkflowDataflowHref,
} from '../../../../integrations/tradeLineage/sandboxLinks'
import type { CurrentAccount } from '../api'
import { useDocumentThemeScheme } from '../components/useDocumentThemeScheme'
import {
  TRADA_APP_ENTRY_BY_KEY,
  TRADA_APP_GROUPS,
} from './tradaGuideCatalog'

interface TradaOverviewPageProps {
  account: CurrentAccount
  loggingOut: boolean
  onOpenWorkflowPage?: () => void
  onOpenAccountCenter: () => void
  onLogout: () => void
}

const OVERVIEW_HOVER_PREFETCH_DELAY_MS = 60
const OVERVIEW_IDLE_PREFETCH_FALLBACK_MS = 600
const WORKFLOW_ENTRY_HREF = buildWorkflowDataflowHref()

export {
  extractAppEntryAssetHints,
  prefetchTradaAppAssets,
  resetTradaAppAssetPrefetchForTest,
}

function accountDisplayName(account: CurrentAccount) {
  return account.displayName?.trim() || account.username
}

const APP_ICON_BY_KEY: Record<RuntimeEnabledAppKey, ComponentType<{ size?: number; strokeWidth?: number }>> = {
  formdesk: FileText,
  calculator: Calculator,
  label: Tag,
  expenses: ReceiptText,
  seal: Stamp,
  stoka: LayoutGrid,
  pacta: FileSignature,
  richer: TrendingUp,
  folio: FolderOpen,
  passauth: ShieldCheck,
}

function AppGlyph({ appKey, size = 16 }: { appKey: RuntimeEnabledAppKey; size?: number }) {
  const Icon = APP_ICON_BY_KEY[appKey] ?? FileText
  return <Icon size={size} strokeWidth={1.6} />
}

function canAccessApp(account: CurrentAccount, appKey: RuntimeEnabledAppKey): boolean {
  if (appKey === 'passauth') return account.status === 'active'
  if (account.isPlatformAdmin) return account.status === 'active'
  return account.grants.some((grant) => grant.moduleKey === appKey && grant.enabled)
}

export function TradaOverviewPage({
  account,
  loggingOut,
  onOpenWorkflowPage,
  onOpenAccountCenter,
  onLogout,
}: TradaOverviewPageProps) {
  const scheme = useDocumentThemeScheme()
  const overviewRef = useRef<HTMLDivElement | null>(null)
  useRimTrace(overviewRef)

  const hoverPrefetchTimerRef = useRef<number | null>(null)

  const cancelHoverPrefetch = () => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current)
      hoverPrefetchTimerRef.current = null
    }
  }

  const scheduleHoverPrefetch = (href: string) => {
    cancelHoverPrefetch()
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null
      prefetchTradaAppAssets(href)
    }, OVERVIEW_HOVER_PREFETCH_DELAY_MS)
  }

  const idlePrefetchHrefs = useMemo(() => {
    const ordered: string[] = []
    const seen = new Set<string>()
    const addKey = (appKey: RuntimeEnabledAppKey) => {
      if (appKey === 'passauth' || !canAccessApp(account, appKey)) return
      const entry = TRADA_APP_ENTRY_BY_KEY.get(appKey)
      if (!entry || seen.has(entry.href)) return
      seen.add(entry.href)
      ordered.push(entry.href)
    }
    for (const group of TRADA_APP_GROUPS) {
      for (const entry of group.apps) {
        addKey(entry.key)
      }
    }
    return ordered
  }, [account])

  useEffect(() => {
    return () => cancelHoverPrefetch()
  }, [])

  useEffect(() => {
    if (idlePrefetchHrefs.length === 0 || shouldSkipAppAssetPrefetch()) return undefined
    let cancelled = false
    const startWarmup = () => {
      if (cancelled || shouldSkipAppAssetPrefetch()) return
      for (const href of idlePrefetchHrefs) {
        prefetchTradaAppAssets(href)
      }
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(startWarmup, { timeout: 2000 })
      return () => {
        cancelled = true
        win.cancelIdleCallback?.(idleId)
      }
    }
    const timer = window.setTimeout(startWarmup, OVERVIEW_IDLE_PREFETCH_FALLBACK_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [idlePrefetchHrefs])

  const totalAppsCount = useMemo(
    () => TRADA_APP_GROUPS.reduce((sum, group) => sum + group.apps.length, 0),
    [],
  )
  const accessibleAppsCount = useMemo(
    () =>
      TRADA_APP_GROUPS.reduce(
        (sum, group) => sum + group.apps.filter((entry) => canAccessApp(account, entry.key)).length,
        0,
      ),
    [account],
  )

  const handleWorkflowCardClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      !onOpenWorkflowPage ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    event.preventDefault()
    onOpenWorkflowPage()
  }

  return (
    <div className="trada-overview-shell" ref={overviewRef}>
      <CharWaveCanvas className="trada-overview-shell__wave" mode="flow" scheme={scheme} />
      <header className="trada-overview-header" data-bg-shield="true">
        <div className="trada-overview-header__inner">
          <div className="trada-overview-brand">
            <span aria-hidden="true" className="trada-overview-brand__mark">
              <LayoutGrid size={16} />
            </span>
            <div className="trada-overview-brand__text">
              <strong>Trada</strong>
              <span>所有应用</span>
            </div>
          </div>
          <div className="trada-overview-header__actions">
            <span className="trada-overview-user">{accountDisplayName(account)}</span>
            <Button
              icon={<UserCircle2 aria-hidden="true" size={15} />}
              variant="secondary"
              onClick={onOpenAccountCenter}
            >
              账号
            </Button>
            <Button
              disabled={loggingOut}
              icon={<LogOut aria-hidden="true" size={15} />}
              variant="secondary"
              onClick={onLogout}
            >
              退出登录
            </Button>
          </div>
        </div>
      </header>

      <main className="trada-overview-main">
        <section aria-label="所有应用入口" className="trada-overview-section">
          <div className="trada-overview-section__head">
            <h1>所有应用</h1>
            <span className="trada-overview-section__meta">
              {accessibleAppsCount} / {totalAppsCount} 已授权
            </span>
          </div>
          <div className="trada-overview-groups">
            {TRADA_APP_GROUPS.map((group) => (
              <section aria-label={group.label} className="trada-overview-group" key={group.key}>
                <h2>{group.label}</h2>
                <div className="trada-overview-grid">
                  {group.apps.map((entry) => {
                    const accessible = canAccessApp(account, entry.key)
                    return accessible ? (
                      <a
                        className="trada-overview-card trada-specular-card"
                        data-bg-shield="true"
                        href={entry.href}
                        key={entry.key}
                        onMouseEnter={() => scheduleHoverPrefetch(entry.href)}
                        onMouseLeave={cancelHoverPrefetch}
                        onFocus={() => prefetchTradaAppAssets(entry.href)}
                        onPointerDown={() => prefetchTradaAppAssets(entry.href)}
                      >
                        <span aria-hidden="true" className="trada-overview-card__icon">
                          <AppGlyph appKey={entry.key} />
                        </span>
                        <span className="trada-overview-card__copy">
                          <strong className="trada-overview-card__en">{entry.label}</strong>
                          <span className="trada-overview-card__cn">{entry.chineseName}</span>
                        </span>
                      </a>
                    ) : (
                      <div className="trada-overview-card trada-specular-card is-locked" data-bg-shield="true" key={entry.key}>
                        <span aria-hidden="true" className="trada-overview-card__icon">
                          <AppGlyph appKey={entry.key} />
                        </span>
                        <span className="trada-overview-card__copy">
                          <strong className="trada-overview-card__en">{entry.label}</strong>
                          <span className="trada-overview-card__cn">{entry.chineseName} · 未开通</span>
                        </span>
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}

            <section aria-label="全景与协作" className="trada-overview-group">
              <h2>全景与协作</h2>
              <div className="trada-overview-grid">
                <a
                  className="trada-overview-card trada-overview-card--workflow trada-specular-card"
                  data-bg-shield="true"
                  href={WORKFLOW_ENTRY_HREF}
                  onClick={handleWorkflowCardClick}
                >
                  <span aria-hidden="true" className="trada-overview-card__icon trada-overview-card__icon--workflow">
                    <Workflow size={16} strokeWidth={1.7} />
                  </span>
                  <span className="trada-overview-card__copy">
                    <strong className="trada-overview-card__en">{WORKFLOW_DATAFLOW_DISPLAY_NAME}</strong>
                    <span className="trada-overview-card__cn">业务流转、数据汇入与核算规则</span>
                  </span>
                </a>
              </div>
            </section>
          </div>
        </section>
      </main>
    </div>
  )
}
