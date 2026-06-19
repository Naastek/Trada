import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import { setupFormDeskDesignMode } from './designMode'
import '@trada/ui/motion.css'
import './App.css'

setupFormDeskDesignMode()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
