import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@trada/ui/toast'
import App from './App'
import { RICHER_TOAST_EVENT } from './toast'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import '@trada/ui/toast.css'
import './styles.css'
import './styles/arAp.css'

installMobileRefresh()
const previewController = createBrowserPreviewController()
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider eventName={RICHER_TOAST_EVENT}>{previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="richer"><App /></ReadOnlyPreviewBoundary> : <App />}</ToastProvider></StrictMode>)
