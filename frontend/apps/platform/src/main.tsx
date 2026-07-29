import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { PASSAUTH_TOAST_EVENT } from './components/toastEvents'
import { ToastProvider } from '@trada/ui/toast'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './styles.css'

async function renderPlatformApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupPlatformDesignMode } = await import('./designMode')
    setupPlatformDesignMode()
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider eventName={PASSAUTH_TOAST_EVENT}>
        <App />
      </ToastProvider>
    </StrictMode>,
  )
}

void renderPlatformApp()
