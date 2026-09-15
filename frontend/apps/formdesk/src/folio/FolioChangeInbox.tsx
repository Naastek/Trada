import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell } from 'lucide-react'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { FloatingPopover, FloatingToolbar } from '@trada/ui/floating'

import { requestErrorMessage, requestJson } from '../api/client'
import { FolioLogoLink } from './FolioLogoLink'
import type { FolioChangeNotice } from './types'

const POLL_MS = 30_000

export function FolioChangeInbox({
  onToast,
  onCatalogChanged,
}: {
  onToast: (text: string, tone?: 'info' | 'success' | 'error') => void
  onCatalogChanged?: () => void
}) {
  const triggerRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [notices, setNotices] = useState<FolioChangeNotice[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)

  const loadNotices = useCallback(async (options: { silent?: boolean } = {}) => {
    try {
      const payload = await requestJson<{ notices?: FolioChangeNotice[] }>('/api/folio/notices')
      setNotices(Array.isArray(payload.notices) ? payload.notices : [])
    } catch (error) {
      if (!options.silent) {
        onToast(requestErrorMessage(error, '资料变更通知加载失败。'), 'error')
      }
    }
  }, [onToast])

  async function refreshCatalog() {
    try {
      await requestJson('/api/folio/sync', { method: 'POST' })
      await loadNotices()
      onCatalogChanged?.()
    } catch (error) {
      onToast(requestErrorMessage(error, 'Folio 资料刷新失败。'), 'error')
    }
  }

  useEffect(() => {
    if (!open) {
      return
    }
    void (async () => {
      try {
        await requestJson('/api/folio/sync', { method: 'POST' })
      } catch {
        // Keep any already-loaded notices; refresh still reports failures.
      }
      await loadNotices({ silent: true })
    })()
    const timer = window.setInterval(() => {
      void loadNotices({ silent: true })
    }, POLL_MS)
    const onFocus = () => {
      void loadNotices({ silent: true })
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [loadNotices, open])

  async function acknowledge(noticeId: string) {
    setBusyId(noticeId)
    try {
      await requestJson(`/api/folio/notices/${noticeId}/ack`, { method: 'POST' })
      setNotices((current) => current.filter((notice) => notice.id !== noticeId))
    } catch (error) {
      onToast(requestErrorMessage(error, '通知确认失败。'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  async function restore(notice: FolioChangeNotice) {
    setBusyId(notice.id)
    try {
      await requestJson(`/api/folio/notices/${notice.id}/restore`, { method: 'POST' })
      setNotices((current) => current.filter((item) => item.id !== notice.id))
      onCatalogChanged?.()
      onToast('资料已恢复。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '资料恢复失败。'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <FloatingToolbar label="资料通知">
        <div ref={triggerRef}>
          <IconButton
            aria-expanded={open}
            aria-haspopup="dialog"
            icon={<Bell aria-hidden="true" size={16} />}
            label="资料变更通知"
            light
            onClick={() => setOpen((current) => !current)}
          />
        </div>
      </FloatingToolbar>
      <FloatingPopover
        anchorRef={triggerRef}
        exclusiveGroup="formdesk-folio-notices"
        label="资料变更通知"
        open={open}
        placement="bottom-end"
        returnFocusRef={triggerRef}
        role="dialog"
        width={360}
        onClose={() => setOpen(false)}
      >
        <div className="folio-notice-panel">
          <div className="folio-notice-panel__header">
            <strong className="folio-notice-panel__title">资料变更通知</strong>
            <TextAction onClick={() => void refreshCatalog()}>刷新</TextAction>
          </div>
          {notices.length === 0 ? (
            <p className="folio-notice-panel__empty">暂无资料变更。</p>
          ) : (
            <ul className="folio-notice-list">
              {notices.map((notice) => (
                <li className="folio-notice-card" key={notice.id}>
                  <p className="folio-notice-card__title">{notice.title}</p>
                  <p className="folio-notice-card__subject">{notice.subjectLabel}</p>
                  {notice.impactLines.map((line) => (
                    <p className="folio-notice-card__impact" key={line}>{line}</p>
                  ))}
                  <div className="folio-notice-card__actions">
                    <Button disabled={busyId === notice.id} onClick={() => void acknowledge(notice.id)}>
                      已知晓
                    </Button>
                    {notice.eventType === 'deleted' && notice.restorePayload ? (
                      <Button
                        disabled={busyId === notice.id}
                        variant="primary"
                        onClick={() => void restore(notice)}
                      >
                        恢复资料
                      </Button>
                    ) : null}
                    <FolioLogoLink resource={notice.resource} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </FloatingPopover>
    </>
  )
}
