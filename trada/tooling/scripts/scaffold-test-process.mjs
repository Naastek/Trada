// Test-only lifecycle for detached scaffold subprocesses. No handlers remain
// installed when idle; signals retain their normal failing exit after cleanup.
import { spawn } from 'node:child_process'

const activeChildren = new Set()
let exitingSignal
const onInterrupt = () => stopWorker('SIGINT')
const onTerminate = () => stopWorker('SIGTERM')
function installSignalHandlers() {
  process.on('SIGINT', onInterrupt)
  process.on('SIGTERM', onTerminate)
}
function removeSignalHandlers() {
  process.off('SIGINT', onInterrupt)
  process.off('SIGTERM', onTerminate)
}
function stopWorker(signal) {
  if (exitingSignal) return
  exitingSignal = signal
  const active = [...activeChildren]
  for (const child of active) child.stop(new Error(`Scaffold test worker received ${signal}`))
  void Promise.all(active.map(child => child.stopped)).then(() => {
    removeSignalHandlers()
    process.kill(process.pid, signal)
  })
}

function terminateScaffoldChild(child, signal) {
  if (!Number.isInteger(child.pid) || child.pid <= 0) return
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if (error?.code !== 'ESRCH') child.kill(signal)
  }
}

export async function runScaffoldChild(arguments_, { env = process.env, signal } = {}) {
  if (exitingSignal) throw new Error(`Scaffold test worker is stopping after ${exitingSignal}`)
  if (signal?.aborted) throw signal.reason ?? new Error('Scaffold child was cancelled before it started')
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, arguments_, {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let forceKillTimer
    let cancelled = false
    let cancellationReason
    let markStopped
    const entry = { stop: reason => abort(reason), stopped: new Promise(resolve => { markStopped = resolve }) }
    activeChildren.add(entry)
    if (activeChildren.size === 1) installSignalHandlers()
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const cleanup = () => {
      if (forceKillTimer) clearTimeout(forceKillTimer)
      signal?.removeEventListener('abort', abortFromContext)
      activeChildren.delete(entry)
      markStopped()
      if (activeChildren.size === 0 && !exitingSignal) removeSignalHandlers()
    }
    const abortFromContext = () => abort(signal?.reason)
    const abort = reason => {
      if (cancelled) return
      cancelled = true
      cancellationReason = reason ?? new Error('Scaffold child was cancelled')
      terminateScaffoldChild(child, 'SIGTERM')
      forceKillTimer = setTimeout(() => terminateScaffoldChild(child, 'SIGKILL'), 2_000)
      forceKillTimer.unref()
    }
    child.once('error', (error) => {
      cleanup()
      if (!exitingSignal) reject(error)
    })
    child.once('close', (status, terminationSignal) => {
      if (cancelled) {
        terminateScaffoldChild(child, 'SIGKILL')
        cleanup()
        // Keep the enclosing test pending during worker shutdown. Rejecting
        // the first child can finish Promise.all and let Node's file worker
        // exit before the other detached groups reach their KILL fallback.
        if (!exitingSignal) reject(cancellationReason)
        return
      }
      cleanup()
      resolve({ status, signal: terminationSignal, stdout, stderr })
    })
    signal?.addEventListener('abort', abortFromContext, { once: true })
    if (signal?.aborted) abortFromContext()
  })
}
