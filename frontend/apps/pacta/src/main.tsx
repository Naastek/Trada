import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@trada/ui/toast'

import App from './App'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import '@trada/ui/toast.css'
import './styles.css'
import './paperPreview.css'

installMobileRefresh()

const previewController = createBrowserPreviewController()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider eventName="pacta:toast">
      <ReadOnlyPreviewBoundary controller={previewController} appKey="pacta">
        <App />
      </ReadOnlyPreviewBoundary>
    </ToastProvider>
  </StrictMode>,
)
