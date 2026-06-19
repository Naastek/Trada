import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { setupPlatformDesignMode } from './designMode'
import '@trada/ui/motion.css'
import './styles.css'

setupPlatformDesignMode()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
