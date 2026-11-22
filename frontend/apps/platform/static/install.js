/* global navigator, console */

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/trada/service-worker.js').catch((error) => {
    console.warn('Trada 离线入口暂不可用', error)
  })
}
