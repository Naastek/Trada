import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { verifyPrototype } from './verification-prototypes.mjs'

test('prototype verification isolates its output and preserves failure exit status', () => {
  for (const status of [0, 19, null]) {
    let output
    assert.equal(verifyPrototype('user-guide', {
      root: '/synthetic checkout',
      run: (command, args, options) => {
        assert.equal(command, process.execPath)
        assert.equal(options.cwd, '/synthetic checkout')
        assert.ok(args.includes('/synthetic checkout/docs/prototypes/user-guide/vite.config.mjs'))
        output = args[args.indexOf('--outDir') + 1]
        assert.ok(existsSync(output))
        writeFileSync(path.join(output, 'index.html'), 'synthetic artifact')
        return { status }
      },
    }), status ?? 1)
    assert.equal(existsSync(output), false)
  }
})

test('prototype startup errors clean output and unknown prototypes never execute', () => {
  let output
  assert.throws(() => verifyPrototype('user-guide', {
    run: (_command, args) => {
      output = args[args.indexOf('--outDir') + 1]
      throw new Error('synthetic startup failure')
    },
  }), /synthetic startup failure/)
  assert.equal(existsSync(output), false)
  assert.throws(() => verifyPrototype('../unregistered', {
    run: () => assert.fail('must not execute'),
  }), /Unknown prototype/)
})
