import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

// Package preparation builds dist before this suite. Node must be able to load
// every published ESM entry without TypeScript or bundler resolution hooks.
describe('contracts production exports', () => {
  it('loads the root barrel and every public subpath in plain Node', () => {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
      const root = await import('@trada/contracts');
      for (const name of ['platform', 'formdesk', 'stoka', 'passauth']) {
        await import('@trada/contracts/' + name);
      }
      console.log(JSON.stringify(Object.keys(root).sort()));
    `], { encoding: 'utf8' })
    expect(JSON.parse(output)).toEqual(['formdeskContracts', 'passauthContracts', 'platformContracts', 'stokaContracts'])
  })
})
