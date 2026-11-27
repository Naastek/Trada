import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { initialBrowserIdentityMode, syncBrowserIdentity } from './browserIdentity'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'
import { ToastProvider } from '@trada/ui/toast'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './styles.entry.css'

installMobileRefresh()
syncBrowserIdentity(initialBrowserIdentityMode(window.location))

async function renderPlatformApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupPlatformDesignMode } = await import('./designMode')
    setupPlatformDesignMode()
  }

  const previewController = import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true' ? null : createBrowserPreviewController()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider eventName={PASSAUTH_TOAST_EVENT}>
        {previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="passauth" blockedReason="当前按目标用户展示应用入口；账号、密码和安全设置不在模拟范围。"><App /></ReadOnlyPreviewBoundary> : <App />}
      </ToastProvider>
    </StrictMode>,
  )
}

void renderPlatformApp()
