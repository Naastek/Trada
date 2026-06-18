import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const compose = readFileSync(new URL('../../backend/apps/stoka/docker-compose.yml', import.meta.url), 'utf8')
const envExample = readFileSync(new URL('../../backend/apps/stoka/.env.example', import.meta.url), 'utf8')

test('Stoka compose port follows the centralized topology default through STOKA_PORT', () => {
  assert.match(compose, /PORT:\s+\$\{STOKA_PORT:-3000\}/)
  assert.match(compose, /"127\.0\.0\.1:\$\{STOKA_PORT:-3000\}:\$\{STOKA_PORT:-3000\}"/)
  assert.match(envExample, /^STOKA_PORT=3000$/m)
})
