import { useLayoutEffect } from 'react'

/** Keep Stoka's sticky workspace tabs below its separate global plan toolbar. */
export function usePlanToolbarStack() {
  useLayoutEffect(() => {
    const toolbar = document.querySelector<HTMLElement>('.stoka-plan-toolbar')
    const main = toolbar?.closest<HTMLElement>('.main-area')
    if (!toolbar || !main) return

    const update = () => {
      main.style.setProperty('--stoka-plan-toolbar-height', `${toolbar.getBoundingClientRect().height}px`)
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(toolbar)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
      main.style.removeProperty('--stoka-plan-toolbar-height')
    }
  }, [])
}
