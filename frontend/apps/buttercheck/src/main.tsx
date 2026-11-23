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

installMobileRefresh()

const previewController = createBrowserPreviewController()
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider eventName="buttercheck:toast">{previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="buttercheck" blockedReason="核对原件和结果只属于原登录会话，不能在模拟中查看。"><App /></ReadOnlyPreviewBoundary> : <App />}</ToastProvider></StrictMode>)
