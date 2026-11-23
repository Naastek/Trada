import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import { ToastProvider } from '@trada/ui/toast'
import { TOAST_EVENT } from './api'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import '@trada/ui/toast.css'
import './styles.css'

installMobileRefresh()

const previewController = createBrowserPreviewController()
createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider eventName={TOAST_EVENT}>{previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="label" blockedReason="保存的标签模板属于个人资料，不能在模拟中查看。"><App /></ReadOnlyPreviewBoundary> : <App />}</ToastProvider></StrictMode>)
