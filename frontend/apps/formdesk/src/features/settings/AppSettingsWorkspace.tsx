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
    masterData: bootstrap.masterData,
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

export function AppSettingsWorkspace({ bootstrap, onToast }: {
  bootstrap: BootstrapPayload
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const { readOnly } = useMasterDataPreferences()
  const exportCounts = [
    ['客户', bootstrap.masterData.customers.length],
    ['主体', bootstrap.masterData.serviceCompanies.length],
    ['上游', bootstrap.masterData.upstreamCompanies.length],
    ['产品', bootstrap.masterData.products.length],
    ['合同', bootstrap.masterData.contracts.length],
    ['仓库', bootstrap.masterData.warehouses.length],
    ['签章', bootstrap.signingPresets.length],
  ] as const
  const canExportSavedData = canExportSavedDataForUser(bootstrap.currentUser)

  function handleExport() {
    if (!canExportSavedData || readOnly) return
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)
    downloadJsonFile(`formdesk-saved-data-${bootstrap.currentUser.username}-${stamp}.json`, buildSavedDataExport(bootstrap))
    onToast('数据已导出。', 'success')
  }

  return (
    <Page title="设置">
      <div className="app-settings-layout">
        {canExportSavedData ? (
          <section className="panel app-settings-panel">
            <div className="panel-heading">
              <div className="panel-title-row">
                <h2>数据导出</h2>
                <HelpTip content="导出当前账号可见的已保存基础资料和签章素材，不包含历史单据导出记录。" label="数据导出说明" />
              </div>
              <Button disabled={readOnly} variant="primary" className="settings-export-button" icon={<Download aria-hidden="true" size={16} />} onClick={handleExport}>
                导出基础资料与签章
              </Button>
            </div>
            <div className="export-summary" aria-label="导出范围">
              {exportCounts.map(([label, count]) => <span key={label}>{`${label} ${count}`}</span>)}
            </div>
          </section>
        ) : null}
      </div>
    </Page>
  )
}
