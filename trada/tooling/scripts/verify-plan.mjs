// Full verification plan shared by verify.mjs and the CI coverage guard.
// Keep this list authoritative: every command here must also run in CI.
export const npm = (...parts) => ['npm', ...parts]

export const fullPlan = () => [
  npm('run', 'check:file-size'), npm('run', 'build:packages'), npm('run', 'check:architecture'), npm('run', 'check:boundaries'),
  npm('run', 'lint'), npm('run', 'test:packages'), npm('run', 'test:tooling'),
  npm('run', 'test:theme-integration'), npm('run', 'test:web'), npm('run', 'test:api'), npm('run', 'test:ops'),
  npm('run', 'build:web:apps'), npm('run', 'build:api:apps'),
]
