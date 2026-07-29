import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@trada/ui/toast'

import App from './App'
import { FORMDESK_TOAST_EVENT } from './components/toastEvents'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './App.css'

async function renderFormDeskApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupFormDeskDesignMode } = await import('./designMode')
    setupFormDeskDesignMode()
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider eventName={FORMDESK_TOAST_EVENT}>
        <App />
      </ToastProvider>
    </StrictMode>,
  )
}

void renderFormDeskApp()
