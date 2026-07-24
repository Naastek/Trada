import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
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
      <App />
    </StrictMode>,
  )
}

void renderPlatformApp()
