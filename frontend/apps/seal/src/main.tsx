import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import '@trada/ui/motion.css'
import './App.css'

async function renderSealApp() {
  if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true') {
    const { setupSealDesignMode } = await import('./designMode')
    setupSealDesignMode()
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void renderSealApp()
