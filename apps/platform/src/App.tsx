import { useEffect, useState } from 'react'

import { getCurrentAccount, type PublicAccount } from './api'
import { IdManager } from './routes/IdManager'
import { Login } from './routes/Login'

export function App() {
  const [account, setAccount] = useState<PublicAccount | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    async function loadSession() {
      setIsLoading(true)
      setError('')

      try {
        const response = await getCurrentAccount()
        setAccount(response.account)
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : 'Unable to load PassAuth session')
      } finally {
        setIsLoading(false)
      }
    }

    void loadSession()
  }, [])

  if (isLoading) {
    return (
      <main className="admin-shell">
        <p className="loading-state">Loading PassAuth...</p>
      </main>
    )
  }

  if (error) {
    return (
      <main className="admin-shell">
        <section className="message-panel">
          <h1>PassAuth unavailable</h1>
          <p>{error}</p>
        </section>
      </main>
    )
  }

  if (!account) {
    return <Login onAuthenticated={setAccount} />
  }

  if (!account.isPlatformAdmin) {
    return (
      <main className="admin-shell">
        <section className="message-panel" aria-labelledby="access-denied-title">
          <p className="eyebrow">PassAuth</p>
          <h1 id="access-denied-title">Access denied</h1>
          <p>Only PassAuth 管理员 can open account administration controls.</p>
        </section>
      </main>
    )
  }

  return <IdManager currentAccount={account} />
}
