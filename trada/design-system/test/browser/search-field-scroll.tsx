import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SearchField } from '../../src/form'
import { Page } from '../../src/surfaces'
import '../../src/styles.css'

// Browser regression: a hidden absolute label below the fold must not escape
// the app's scroll container and make scrollIntoView scroll the entire shell.
// No API, login, storage or business data is used by this fixture.
const styles = document.createElement('style')
styles.textContent = `
  @media (min-width: 1024px) { html, body { height: 100%; overflow: hidden; } }
  .fixture-toolbar { height: 56px; }
  .fixture-spacer { height: 110vh; }
  .fixture-tail { height: 160px; }
  .fixture-result { position: fixed; bottom: 8px; left: 8px; max-width: 95vw;
    white-space: pre-wrap; background: white; color: black; padding: 8px; z-index: 10; }
`
// A negative control recreates the original bug without editing shared CSS.
if (new URLSearchParams(location.search).has('baseline')) {
  styles.textContent += '.trada-search-field { position: static; }'
}
document.head.append(styles)

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

function Fixture() {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState('Running browser assertions…')

  useEffect(() => {
    let cancelled = false
    async function checkScroll() {
      await nextFrame()
      await nextFrame()
      const shell = document.querySelector<HTMLElement>('.app-shell')!
      const main = document.querySelector<HTMLElement>('.main-area')!
      const target = document.getElementById('orders')!
      const search = target.querySelector<HTMLInputElement>('input')!
      const desktop = matchMedia('(min-width: 1024px)').matches
      const checks: Record<string, boolean> = {}
      const metrics: Record<string, number> = {}

      if (desktop) {
        checks.noOuterOverflow = document.documentElement.scrollHeight <= innerHeight + 1
        checks.initialShellAtTop = Math.abs(shell.getBoundingClientRect().top) <= 1
      }
      target.scrollIntoView({ block: 'start' })
      await nextFrame()
      if (desktop) {
        metrics.outerScrollAfterJump = scrollY
        metrics.mainScrollAfterJump = main.scrollTop
        checks.jumpScrollsOnlyMain = Math.abs(scrollY) <= 1 && main.scrollTop > 0
        checks.sidebarStaysAtTop = Math.abs(document.querySelector('.sidebar')!.getBoundingClientRect().top) <= 1
      } else {
        checks.mobileCanReachTarget = target.getBoundingClientRect().top >= 0
          && target.getBoundingClientRect().bottom <= innerHeight
      }
      search.focus()
      await nextFrame()
      checks.searchReceivesFocus = document.activeElement === search
      checks.searchIsVisible = search.getBoundingClientRect().top >= 0
        && search.getBoundingClientRect().bottom <= innerHeight
      checks.noHorizontalOverflow = document.documentElement.scrollWidth <= innerWidth + 1
      if (desktop) checks.focusKeepsShellAtTop = Math.abs(shell.getBoundingClientRect().top) <= 1

      const passed = Object.values(checks).every(Boolean)
      if (!cancelled) {
        document.documentElement.dataset.result = passed ? 'pass' : 'fail'
        setResult(JSON.stringify({ passed, desktop, checks, metrics }, null, 2))
      }
    }
    void checkScroll()
    return () => { cancelled = true }
  }, [])

  return <>
    <div className="app-shell">
      <aside className="sidebar">Sidebar must stay visible</aside>
      <header className="mobile-header">Mobile navigation</header>
      <main className="main-area">
        <div className="fixture-toolbar">Workspace tools</div>
        <Page title="Search scrolling regression">
          <SearchField ariaLabel="Search plans" value={query} onValueChange={setQuery} />
          <div className="fixture-spacer" />
          <section id="orders">
            <SearchField ariaLabel="Search orders" size="compact" value={query} onValueChange={setQuery} />
          </section>
          <div className="fixture-tail" />
        </Page>
      </main>
    </div>
    <output className="fixture-result" aria-label="Regression result">{result}</output>
  </>
}

createRoot(document.getElementById('root')!).render(<Fixture />)
