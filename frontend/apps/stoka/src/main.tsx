import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { STOKA_TOAST_EVENT } from './components/toastEvents'
import { ToastProvider } from '@trada/ui/toast'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './App.css'

installMobileRefresh()

async function renderStokaApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupStokaDesignMode } = await import('./designMode')
    setupStokaDesignMode()
  }

  const previewController = import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true' ? null : createBrowserPreviewController()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider eventName={STOKA_TOAST_EVENT}>
        {previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="stoka"><App /></ReadOnlyPreviewBoundary> : <App />}
      </ToastProvider>
    </StrictMode>,
  )
}

void renderStokaApp()
