import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Stable root CLI entries only dispatch. Canonical modules own all policy.
export async function forwardCli(entryUrl, targetUrl) {
  if (!process.argv[1]) return
  let invokedPath
  try { invokedPath = realpathSync(process.argv[1]) } catch { return }
  if (invokedPath !== fileURLToPath(entryUrl)) return
  const child = spawn(process.execPath, [fileURLToPath(targetUrl), ...process.argv.slice(2)], {
    cwd: process.cwd(), env: process.env, stdio: 'inherit', detached: process.platform !== 'win32',
  })
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM']
  const handlers = signals.map((signal) => {
    const handler = () => {
      if (!child.pid) return
      try {
        if (process.platform === 'win32') child.kill(signal)
        else process.kill(-child.pid, signal)
      } catch (error) { if (error.code !== 'ESRCH') throw error }
    }
    process.on(signal, handler)
    return [signal, handler]
  })
  const cleanup = () => { for (const [signal, handler] of handlers) process.off(signal, handler) }
  await new Promise((resolve) => {
    child.once('error', (error) => { cleanup(); console.error(error.message); process.exitCode = 1; resolve() })
    child.once('exit', (code, signal) => {
      cleanup()
      if (signal) process.kill(process.pid, signal)
      else process.exitCode = code ?? 1
      resolve()
    })
  })
}
