import { useEffect, useRef, useState, type ReactNode } from 'react'
import { requestJson, requestErrorMessage } from '../api/client'
import { emptyHiddenKeys, MasterDataPreferencesContext, parseHiddenKeys, type PreferenceResource } from './masterDataPreferences'
import { previewUserId } from '../api/userPreview'

// The provider is keyed by the effective FormDesk user, so switching accounts cannot reuse preferences.
export function MasterDataPreferencesProvider({ children, canManage = false }: { children: ReactNode; canManage?: boolean }) {
  const readOnly = Boolean(previewUserId())
  const [options, setOptions] = useState<import('./masterDataPreferences').PreferencesState['options']>()
  const [hiddenKeys, setHiddenKeys] = useState(emptyHiddenKeys)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const busy = useRef(false)
  useEffect(() => {
    let active = true
    void requestJson('/api/master-data-preferences').then(payload => {
      const next = parseHiddenKeys(payload)
      if (active) { setHiddenKeys(next); setOptions((payload as { options?: typeof options }).options); setError('') }
    }).catch(cause => {
      if (active) setError(requestErrorMessage(cause, '显示偏好加载失败，请重试。'))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [reloadToken])
  async function setVisible(resource: PreferenceResource, keys: string[], visible: boolean) {
    if (busy.current || loading || readOnly) return
    busy.current = true
    setSaving(true)
    try {
      // Clearing all aliases prevents a previously hidden direct Folio record staying hidden after binding.
      for (const key of visible ? keys : keys.slice(0, 1)) {
        const payload = await requestJson(`/api/master-data-preferences/${resource}`, {
          method: 'PUT', body: JSON.stringify({ key, visible }),
        })
        setHiddenKeys(parseHiddenKeys(payload))
      }
      setError('')
    } catch (cause) {
      setError(requestErrorMessage(cause, '显示偏好保存失败，请重试。'))
    } finally { busy.current = false; setSaving(false) }
  }
  return <MasterDataPreferencesContext.Provider value={{ options, hiddenKeys, loading, error, saving, showAll, setShowAll, canManage, readOnly,
    reload: () => { setLoading(true); setReloadToken(value => value + 1) }, setVisible }}>{children}</MasterDataPreferencesContext.Provider>
}
