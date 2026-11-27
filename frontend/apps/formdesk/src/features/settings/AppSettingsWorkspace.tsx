import { Download } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { HelpTip, Page } from '@trada/ui/surfaces'
import type { ToastTone } from '@trada/ui/toast'

import type { BootstrapPayload, UserRecord } from '../../../shared/types'
import { useMasterDataPreferences } from '../../components/masterDataPreferences'

function canExportSavedDataForUser(user: UserRecord): boolean {
  const permissionKeys = user.modulePermissions?.effectivePermissionKeys
  return !Array.isArray(permissionKeys) || (
    permissionKeys.includes('formdesk.page.settings') &&
    permissionKeys.includes('formdesk.settings.exportData')
  )
}

function buildSavedDataExport(bootstrap: BootstrapPayload) {
  return {
    exportedAt: new Date().toISOString(),
    exportedBy: {
      id: bootstrap.currentUser.id,
      username: bootstrap.currentUser.username,
      name: bootstrap.currentUser.name,
      phone: bootstrap.currentUser.phone,
      customerIds: bootstrap.currentUser.customerIds ?? [],
      signatureImage: bootstrap.currentUser.signatureImage ?? '',
    },
    formdeskData: {
      contracts: bootstrap.masterData.contracts,
      customerSettings: bootstrap.masterData.customers.map((customer) => ({
        id: customer.id,
        pickupServiceCompanyId: customer.pickupServiceCompanyId ?? '',
        deliveryServiceCompanyId: customer.deliveryServiceCompanyId ?? '',
      })),
      productSettings: bootstrap.masterData.products.map((product) => ({
        id: product.id,
        aliasName: product.aliasName,
        unit: product.unit,
        requiresContract: product.requiresContract,
      })),
      warehouseSettings: bootstrap.masterData.warehouses.map((warehouse) => ({
        id: warehouse.id,
        customerId: warehouse.customerId,
      })),
    },
    signingPresets: bootstrap.signingPresets,
  }
}

function downloadJsonFile(fileName: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
}

export function AppSettingsWorkspace({ bootstrap, onToast, embedded = false }: {
  bootstrap: BootstrapPayload
  onToast: (text: string, tone?: ToastTone) => void
  embedded?: boolean
}) {
  const { readOnly } = useMasterDataPreferences()
  const exportCounts = [
    ['合同', bootstrap.masterData.contracts.length],
    ['客户配置', bootstrap.masterData.customers.length],
    ['产品配置', bootstrap.masterData.products.length],
    ['仓库配置', bootstrap.masterData.warehouses.length],
    ['签章', bootstrap.signingPresets.length],
  ] as const
  const canExportSavedData = canExportSavedDataForUser(bootstrap.currentUser)

  function handleExport() {
    if (!canExportSavedData || readOnly) return
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)
    downloadJsonFile(`formdesk-local-data-${bootstrap.currentUser.username}-${stamp}.json`, buildSavedDataExport(bootstrap))
    onToast('数据已导出。', 'success')
  }

  const content = (
    <div className="app-settings-layout">
      {canExportSavedData ? (
        <section className="panel app-settings-panel">
          <div className="panel-heading">
            <div className="panel-title-row">
              <h2>数据导出</h2>
              <HelpTip content="导出 FormDesk 保存的合同、制单配置与签章素材。共同资料请在 Folio 导出。" label="数据导出说明" />
            </div>
            <Button disabled={readOnly} variant="primary" className="settings-export-button" icon={<Download aria-hidden="true" size={16} />} onClick={handleExport}>
              导出合同、业务配置与签章
            </Button>
          </div>
          <div className="export-summary" aria-label="导出范围">
            {exportCounts.map(([label, count]) => <span key={label}>{`${label} ${count}`}</span>)}
          </div>
        </section>
      ) : null}
    </div>
  )

  return embedded ? content : <Page title="FormDesk 设置">{content}</Page>
}
