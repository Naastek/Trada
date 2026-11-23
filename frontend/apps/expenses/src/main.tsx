import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@trada/ui/toast'

import App from './App'
import { EXPENSES_TOAST_EVENT } from './components/toastEvents'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './App.css'

installMobileRefresh()

async function renderExpensesApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupExpensesDesignMode } = await import('./designMode')
    setupExpensesDesignMode()
  }

  const previewController = import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true' ? null : createBrowserPreviewController()
  createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider eventName={EXPENSES_TOAST_EVENT}>{previewController ? <ReadOnlyPreviewBoundary controller={previewController} appKey="expenses" blockedReason="个人报销、发票、附件及收款账户不在双方已有权限的交集内，未加载目标用户的私人工作台。"><App /></ReadOnlyPreviewBoundary> : <App />}</ToastProvider></StrictMode>)
}

void renderExpensesApp()
