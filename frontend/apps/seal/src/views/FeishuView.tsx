import { TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button } from '@trada/ui/controls'
import { EmptyState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import { ToastMessage } from '@trada/ui/toast'
import { Plus } from 'lucide-react'
import type { ComponentProps,ReactNode,RefObject } from 'react'
import { feishuIntegrationHref } from '../../../../integrations/feishuIdentity/navigation'
import type { BootstrapPayload } from '../api/client'
import { dispatchToast } from '../components/toastEvents'
import { FeishuAdminWorkspace,type FeishuAdminWorkspaceHandle } from '../workspaces/FeishuAdminWorkspace'

type WorkspaceProps = ComponentProps<typeof FeishuAdminWorkspace>
type FeishuViewProps = Pick<WorkspaceProps, 'assetFolders' | 'stampLibraryAssets' | 'isSaving' | 'setIsSaving' | 'setError' | 'loadBootstrap' | 'confirm'> & {
  canOpenFeishu: boolean
  bootstrap: BootstrapPayload
  feishuWorkspaceRef: RefObject<FeishuAdminWorkspaceHandle | null>
  error: string
  confirmDialog: ReactNode
  sessionExpired: boolean
}

export function FeishuView({ canOpenFeishu, bootstrap, isSaving, feishuWorkspaceRef, assetFolders, stampLibraryAssets, setIsSaving, setError, loadBootstrap, confirm, error, confirmDialog, sessionExpired }: FeishuViewProps) {
  return (
      <main className="seal-integration-embed">
        {canOpenFeishu && !bootstrap.restrictedContent ? <Page title="Seal 飞书集成" action={<Button disabled={isSaving} icon={<Plus size={15} />} variant="primary" onClick={() => void feishuWorkspaceRef.current?.startNewConnection()}>新建飞书连接</Button>}>
          <FeishuAdminWorkspace ref={feishuWorkspaceRef} active assetFolders={assetFolders} stampLibraryAssets={stampLibraryAssets} isSaving={isSaving} setIsSaving={setIsSaving} setError={setError} loadBootstrap={loadBootstrap} confirm={confirm} />
        </Page> : <EmptyState message={bootstrap.restrictedContent ? '飞书集成不可在只读模拟中查看' : '仅系统管理员可以管理飞书集成。'} />}
        <ToastMessage dispatch={dispatchToast} message={error} tone="error" />{confirmDialog}
        <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${encodeURIComponent(feishuIntegrationHref('seal'))}`} />
      </main>
  )
}
