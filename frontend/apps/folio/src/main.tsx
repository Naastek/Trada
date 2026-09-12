import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import '@trada/ui/motion.css'
import '@trada/ui/styles.css'
import './styles.css'

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
