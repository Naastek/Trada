import { lazy, Suspense, useEffect, useState } from 'react'
import { ChartNoAxesCombined, Warehouse } from 'lucide-react'
import { EmptyState, LoadingState } from '@trada/ui/states'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { replaceSearchParams } from '@trada/shared/navigationState'
import type { AppData } from '../../types'
import { Page, Stack } from '../../components/Primitives'
import { InventoryMatrixWorkspace } from './InventoryMatrixWorkspace'
import { TransitSchedulePanel } from './TransitSchedulePanel'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'

const DynamicInventoryPanel = lazy(() => import('../inventory/DynamicInventoryPanel').then((module) => ({ default: module.DynamicInventoryPanel })))

export function InventoryPage({
  data,
  reload,
  canEdit = false,
  canEditTransit = false,
  canReadInventory = true,
  canReadTransit = true,
  canReadDynamicInventory = false,
  planModel = DEFAULT_PLAN_MODEL,
}: {
  data: AppData
  reload: () => Promise<void>
  canEdit?: boolean
  canEditTransit?: boolean
  canReadInventory?: boolean
  canReadTransit?: boolean
  canUploadInventoryTransit?: boolean
  canReadDynamicInventory?: boolean
  planModel?: PlanModel
}) {
  const [requestedView, setRequestedView] = useState(() => new URLSearchParams(window.location.search).get('invView') ?? 'snapshot')
  const canForecast = canReadInventory && canReadDynamicInventory
  const tabs = [
    ...(canReadInventory || canReadTransit ? [{ value: 'snapshot', label: '库存与船期', icon: <Warehouse size={16} /> }] : []),
    ...(canForecast ? [{ value: 'dynamic', label: '库存预测', icon: <ChartNoAxesCombined size={16} /> }] : []),
  ]
  const activeView = tabs.some((tab) => tab.value === requestedView) ? requestedView : tabs[0]?.value
  useEffect(() => {
    const read = () => setRequestedView(new URLSearchParams(window.location.search).get('invView') ?? 'snapshot')
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [])
  useEffect(() => {
    replaceSearchParams({ invView: activeView ?? null })
    if (activeView && requestedView !== activeView) setRequestedView(activeView)
  }, [activeView, requestedView])

  if (!activeView) return <Page title="库存与在途"><EmptyState title="暂无库存与在途查看权限" /></Page>

  return (
    <WorkspaceTabsPage title="库存与在途" label="库存视图" options={tabs} value={activeView} onChange={setRequestedView}>
      {activeView === 'dynamic' ? (
        <Suspense fallback={<LoadingState variant="page" message="正在加载库存预测…" />}>
          <DynamicInventoryPanel data={data} planModel={planModel} />
        </Suspense>
      ) : (
        <Stack>
          <InventoryMatrixWorkspace
            canReadInventory={canReadInventory}
            canWriteInventory={canEdit}
            canReadTransit={canReadTransit}
            canWriteTransit={canEditTransit}
            onSaved={reload}
          />
          {canReadTransit ? <TransitSchedulePanel data={data} canRead canEdit={canEditTransit} /> : null}
        </Stack>
      )}
    </WorkspaceTabsPage>
  )
}
