import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { STOKA_TOAST_EVENT } from './components/toastEvents'
import { ToastProvider } from '@trada/ui/toast'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './App.css'

async function renderStokaApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupStokaDesignMode } = await import('./designMode')
    setupStokaDesignMode()
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider eventName={STOKA_TOAST_EVENT}>
        <App />
      </ToastProvider>
    </StrictMode>,
  )
}

void renderStokaApp()
