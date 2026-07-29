import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@trada/ui/toast'

import App from './App'
import { EXPENSES_TOAST_EVENT } from './components/toastEvents'
import '@trada/ui/motion.css'
import '@trada/ui/toast.css'
import './App.css'

async function renderExpensesApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupExpensesDesignMode } = await import('./designMode')
    setupExpensesDesignMode()
  }

  createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider eventName={EXPENSES_TOAST_EVENT}><App /></ToastProvider></StrictMode>)
}

void renderExpensesApp()
