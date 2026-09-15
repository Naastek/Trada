import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

describe('@trada/ui package metadata', () => {
  it('declares direct runtime imports as peer and development dependencies', () => {
    for (const dependencyName of ['react', 'react-dom', 'lucide-react']) {
      assert.equal(typeof packageJson.peerDependencies?.[dependencyName], 'string')
      assert.equal(typeof packageJson.devDependencies?.[dependencyName], 'string')
    }
  })

  it('declares its own build and type tooling dependencies', () => {
    for (const dependencyName of ['typescript', '@types/react', '@types/react-dom']) {
      assert.equal(typeof packageJson.devDependencies?.[dependencyName], 'string')
    }
  })

  it('strips TypeScript when sessionGuard runtime tests import source files', () => {
    assert.match(packageJson.scripts.test, /(?:^|\s)--experimental-strip-types(?:\s|$)/)
  })
})
