// @vitest-environment node
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { describe, expect, it } from 'vitest'
import { build, type Rollup } from 'vite'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('Platform production bundle', () => {
  it('does not include Design Mode fixtures', async () => {
    const result = await build({
      root: appRoot,
      configFile: false,
      mode: 'production',
      logLevel: 'silent',
      plugins: [react()],
      build: { write: false },
    }) as Rollup.RollupOutput
    const bundledText = result.output
      .map((item) => item.type === 'chunk' ? item.code : String(item.source))
      .join('\n')

    expect(bundledText).not.toContain('DESIGN-PASSAUTH-ADMIN')
    expect(bundledText).not.toContain('design.passauth')
    expect(result.output.some((item) => item.fileName.includes('designMode'))).toBe(false)
  })
})
