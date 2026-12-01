import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

// Reviewed application reads; existing target role/customer checks still apply.
export function readonlyPreviewRead(requestPath: string): PreviewReadAuthorization {
  const path = requestPath.replace(/^\/api(?=\/|$)/, '')
  const classified = /^\/(?:me|products|product-units|customers|product-customer-bindings|warehouses|parameters|business-calendar|user-preferences\/(?:customer-directory|customer-scope)|customer-plans|customer-plan-matrix|customer-orders|inventories|inventory-matrix|shipments(?:\/snapshots)?|allocations|shortages|alerts|coverage\/(?:overview|period-detail|drill)|shortage-worklist|calculation-history(?:\/diff)?|warehouse-inventory\/overview|warehouses\/[^/]+\/inventory-history|plan-order-comparison|plan-analysis|plan-amplifications(?:\/[^/]+\/preview)?|inspection\/(?:risk-badges|full-matrix|full-matrix-detail|sku-trend|dynamic-inventory|supply-demand-table\/(?:query|detail)))$/.test(path)
  const queryMethod = path === '/inspection/supply-demand-table/query' ? 'POST' as const : undefined
  return { sideEffectFree: classified, actorCanRead: classified, targetCanRead: true, containsCredentials: false, ...(queryMethod ? { queryMethod } : {}) }
}
