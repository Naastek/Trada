import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { createBrowserPreviewController } from '@trada/shared/browserTransport'
import { ReadOnlyPreviewBoundary } from '@trada/ui/shell'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'
import { ToastProvider } from '@trada/ui/toast'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './styles.entry.css'

installMobileRefresh()

function syncRootPortalBrowserIdentity() {
  const path = window.location.pathname
  if (path !== '/trada' && path !== '/trada/' && path !== '/trada/login') return
  const icon = document.querySelector('link[rel~="icon"]')
  if (icon) icon.setAttribute('href', '/trada/assets/trada-favicon.svg')
  const manifest = document.querySelector('link[rel="manifest"]')
  if (manifest) manifest.setAttribute('href', '/trada/manifest.webmanifest')
  const appleIcon = document.querySelector('link[rel="apple-touch-icon"]')
  if (appleIcon) appleIcon.setAttribute('href', '/trada/install-192.png')
  const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]')
  if (appleTitle) appleTitle.setAttribute('content', 'Trada')
}

syncRootPortalBrowserIdentity()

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
