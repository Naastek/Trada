// Chrome's native reload is disabled by the shared base stylesheet so one
// release can produce at most one refresh, including inside a standalone PWA.
export function installMobileRefresh(refresh = confirmPageRefresh) {
  let pull: { target: Element; clientX: number; clientY: number; ready: boolean } | undefined
  let indicator: HTMLDivElement | undefined
  const reset = () => {
    pull = undefined
    indicator?.remove()
  }
  const atTop = (element: Element) => {
    if (!element.isConnected || window.scrollY > 0 || (window.visualViewport?.scale ?? 1) > 1.01) return false
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (node.scrollTop > 0) return false
    }
    return true
  }

  document.addEventListener('touchstart', event => {
    reset()
    const target = event.target
    if (event.touches.length !== 1 || !(target instanceof Element) ||
        target.closest('input, textarea, select, button, a, [contenteditable], [draggable="true"]') ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
        window.getSelection()?.isCollapsed === false || !atTop(target)) return
    const { clientX, clientY } = event.touches[0]
    pull = { target, clientX, clientY, ready: false }
  }, { passive: true })

  document.addEventListener('touchmove', event => {
    if (!pull) return
    if (event.touches.length !== 1 || event.defaultPrevented || !atTop(pull.target)) return reset()
    const touch = event.touches[0]
    const distance = touch.clientY - pull.clientY
    const sideways = Math.abs(touch.clientX - pull.clientX)
    if (distance < -8 || sideways > Math.max(10, distance * 0.6)) return reset()
    if (distance < 12 && !indicator?.isConnected) return
    if (!event.cancelable) return reset()
    event.preventDefault()
    pull.ready = distance >= 80
    if (!indicator) {
      indicator = document.createElement('div')
      indicator.className = 'trada-pull-refresh'
      indicator.setAttribute('aria-hidden', 'true')
    }
    if (!indicator.isConnected) document.body.append(indicator)
    indicator.textContent = pull.ready ? '松开刷新' : '继续下拉刷新'
  }, { passive: false })

  document.addEventListener('touchend', event => {
    const ready = pull?.ready && !event.touches.length && atTop(pull.target)
    reset()
    if (ready) refresh()
  }, { passive: true })
  document.addEventListener('touchcancel', reset, { passive: true })
  window.addEventListener('pagehide', reset)
}

function confirmPageRefresh() {
  if (document.querySelector('.trada-refresh-dialog')) return
  const dialog = document.createElement('dialog')
  dialog.className = 'trada-refresh-dialog'
  const form = document.createElement('form')
  form.method = 'dialog'
  const message = document.createElement('p')
  message.id = 'trada-refresh-message'
  const canRefresh = window.dispatchEvent(new Event('trada:before-page-refresh', { cancelable: true }))
  message.textContent = canRefresh ? '刷新本页？请先保存未提交的内容。' : '请先保存或取消草稿，再刷新本页。'
  dialog.setAttribute('aria-labelledby', message.id)
  const cancel = document.createElement('button')
  cancel.textContent = canRefresh ? '取消' : '返回编辑'
  cancel.autofocus = true
  const confirm = document.createElement('button')
  confirm.textContent = '刷新本页'
  confirm.value = 'refresh'
  form.append(message, cancel)
  if (canRefresh) form.append(confirm)
  dialog.append(form)
  document.body.append(dialog)
  dialog.addEventListener('close', () => {
    dialog.remove()
    if (dialog.returnValue === 'refresh') window.location.reload()
  }, { once: true })
  dialog.showModal()
}
