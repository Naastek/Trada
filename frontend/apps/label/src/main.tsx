import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import { ToastProvider } from '@trada/ui/toast'
import { TOAST_EVENT } from './api'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import './styles.css'

createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider eventName={TOAST_EVENT}><App /></ToastProvider></StrictMode>)
