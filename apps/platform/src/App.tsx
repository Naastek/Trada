import { useEffect, useState } from 'react'

import { getCurrentAccount, type PublicAccount } from './api'
import { ChangeOwnPasswordPanel } from './components/ChangeOwnPasswordPanel'
import { IdManager } from './routes/IdManager'
import { Login } from './routes/Login'
import { safeNextPath } from './routes/loginNextPath'

function nextModuleLabel(nextPath: string): string {
  if (nextPath.startsWith('/formdesk')) return 'FormDesk'
  if (nextPath.startsWith('/stoka')) return 'Stoka'
  return 'PassAuth'
}

function NextRedirect({ nextPath }: { nextPath: string }) {
  const moduleLabel = nextModuleLabel(nextPath)

  useEffect(() => {
    window.location.assign(nextPath)
  }, [nextPath])

  return (
    <main className="admin-shell module-launcher-shell">
      <section className="message-panel module-launcher-panel" aria-labelledby="next-redirect-title">
        <p className="eyebrow">PassAuth</p>
        <h1 id="next-redirect-title">Opening {moduleLabel}</h1>
        <p>Your PassAuth session is ready.</p>
        <a className="primary-button" href={nextPath}>
          Open {moduleLabel}
        </a>
      </section>
    </main>
  )
}

function ModuleLauncher({ account }: { account: PublicAccount }) {
  return (
    <main className="admin-shell module-launcher-shell">
      <section className="message-panel module-launcher-panel" aria-labelledby="module-launcher-title">
        <p className="eyebrow">Trada</p>
        <h1 id="module-launcher-title">Trada Apps</h1>
        <p>Signed in as {account.username}. Choose a module to continue.</p>
        <div className="module-launcher-grid">
          <a className="module-launcher-link" href="/formdesk/">
            <span>FormDesk</span>
            <strong>Open FormDesk</strong>
          </a>
          <a className="module-launcher-link" href="/stoka/">
            <span>Stoka</span>
            <strong>Open Stoka</strong>
          </a>
        </div>
      </section>
      <ChangeOwnPasswordPanel />
    </main>
  )
}

export function App() {
  const [account, setAccount] = useState<PublicAccount | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const nextPath = safeNextPath(new URLSearchParams(window.location.search).get('next'))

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

  if (nextPath) {
    return <NextRedirect nextPath={nextPath} />
  }

  if (!account.isPlatformAdmin) {
    return <ModuleLauncher account={account} />
  }

  return <IdManager currentAccount={account} />
}
