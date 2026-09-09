import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const source = readFileSync(new URL('../src/states.tsx', import.meta.url), 'utf8')

test('@trada/ui exports shared state and permission display helpers', () => {
  assert.deepEqual(packageJson.exports?.['./states'], {
    types: './src/states.tsx',
    default: './src/states.tsx',
  })

  for (const symbol of [
    'LoadingState',
    'EmptyState',
    'ErrorState',
    'SuccessState',
    'PermissionGate',
  ]) {
    assert.match(source, new RegExp(`export function ${symbol}\\b`))
  }
})

test('shared states keep the existing compact state class hooks', () => {
  assert.match(source, /export interface LoadingStateProps/)
  assert.match(source, /export interface EmptyStateProps/)
  assert.match(source, /export interface ErrorStateProps/)
  assert.match(source, /className=\{classNames\(\['loading-state'/)
  assert.match(source, /className=\{classNames\(\['empty-state'/)
  assert.match(source, /className=\{classNames\(\['error-message'/)
})

test('PermissionGate is display-only and preserves the caller supplied predicate', () => {
  assert.match(source, /export interface PermissionGateProps/)
  assert.match(source, /allowed: boolean/)
  assert.match(source, /children: ReactNode/)
  assert.match(source, /fallback\?: ReactNode/)
  assert.ok(source.includes('return allowed ? <>{children}</> : <>{fallback ?? null}</>'))
})
