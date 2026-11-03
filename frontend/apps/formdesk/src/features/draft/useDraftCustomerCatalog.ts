import { useEffect, useState } from 'react'
import type { FolioCatalogPayload } from '../../components/folioCatalog'
import { observeFolioCatalog } from '../../components/observeFolioCatalog'

export function useDraftCustomerCatalog(userId: string) {
  const [state, setState] = useState<{ userId: string; catalog: FolioCatalogPayload | null; error: string }>({ userId, catalog: null, error: '' })
  useEffect(() => observeFolioCatalog('customers',
    catalog => setState({ userId, catalog, error: '' }),
    () => setState({ userId, catalog: null, error: '客户身份加载失败，正在重试。' }),
    '/api/draft-customer-catalog',
  ), [userId])
  return state.userId === userId ? state : { catalog: null, error: '' }
}
