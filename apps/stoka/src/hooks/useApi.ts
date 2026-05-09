import { useCallback, useEffect, useState } from 'react'
import { requestErrorMessage, requestJson } from '../api/client'

export function useApi<T>(url: string | null, initialValue: T) {
  const [data, setData] = useState<T>(initialValue)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    if (!url) {
      setLoading(false)
      setError('')
      setData(initialValue)
      return initialValue
    }
    setLoading(true)
    setError('')
    try {
      const payload = await requestJson<T>(url)
      setData(payload)
      return payload
    } catch (nextError) {
      setError(requestErrorMessage(nextError, '请求失败'))
      throw nextError
    } finally {
      setLoading(false)
    }
  }, [initialValue, url])

  useEffect(() => {
    void reload().catch(() => undefined)
  }, [reload])

  return { data, setData, loading, error, reload }
}
