import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@trada/ui/toast'

import App from './App'
import { FORMDESK_TOAST_EVENT } from './components/toastEvents'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './App.styles.css'

installMobileRefresh()

async function renderFormDeskApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupFormDeskDesignMode } = await import('./designMode')
    setupFormDeskDesignMode()
  }

  const previewController = import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true' ? null : createBrowserPreviewController({ onIdentityChange: () => { try { sessionStorage.removeItem('formdesk:bootstrap-cache') } catch { /* optional cache */ } } })
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider eventName={FORMDESK_TOAST_EVENT}>
        {previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="formdesk"><App /></ReadOnlyPreviewBoundary> : <App />}
      </ToastProvider>
    </StrictMode>,
  )
}

void renderFormDeskApp()
