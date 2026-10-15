// Optional observer for the unchanged npm lifecycle tree. No stdout/env capture.
import { appendFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

const output = process.env.TRADA_VERIFICATION_TIMING_FILE
const root = process.env.TRADA_VERIFICATION_TIMING_ROOT
const args = process.argv.slice(2)
if (output && root && /(?:^|\/)npm(?:-cli\.js)?$/.test(process.argv[1] ?? '') && args[0] === 'run' && /^[a-zA-Z0-9:_-]+$/.test(args[1] ?? '')) {
  try {
    if (realpathSync(process.cwd()) === realpathSync(root)) {
      const started = performance.now()
      const common = { pid: process.pid, parentPid: process.ppid, stage: args[1] }
      const record = event => {
        try { appendFileSync(path.resolve(output), `${JSON.stringify({ ...common, ...event })}\n`, { mode: 0o600 }) } catch { /* Missing events are reported as incomplete, never a pass. */ }
      }
      record({ event: 'start', at: Date.now() })
      process.on('exit', code => record({ event: 'end', at: Date.now(), durationMs: performance.now() - started, exitCode: code }))
    }
  } catch { /* The parent detects absent instrumentation. */ }
}
