import { installMobileRefresh } from '@trada/ui/mobileRefresh'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ToastProvider } from '@trada/ui/toast'

import App from './App'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import '@trada/ui/toast.css'
import './styles.css'
import './paperPreview.css'

installMobileRefresh()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider eventName="pacta:toast">
      <App />
    </ToastProvider>
  </StrictMode>,
)
