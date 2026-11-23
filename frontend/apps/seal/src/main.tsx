import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import { ToastProvider } from '@trada/ui/toast'
import { SEAL_TOAST_EVENT } from './components/toastEvents'
import './App.styles.css'

installMobileRefresh()

async function renderSealApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupSealDesignMode } = await import('./designMode')
    setupSealDesignMode()
  }

  const previewController = import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true' ? null : createBrowserPreviewController()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider eventName={SEAL_TOAST_EVENT}>
        {previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="seal"><App /></ReadOnlyPreviewBoundary> : <App />}
      </ToastProvider>
    </StrictMode>,
  )
}

void renderSealApp()
