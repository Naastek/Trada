import assert from 'node:assert/strict'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'

const {
  defaultSummaryPreferences, parseSummaryPreferences, summaryPreferenceStorageKey,
  orderSummaryItems, summaryVisibleItems, moveSummaryPreference,
} = await tsImport('../src/summaryModel.ts', import.meta.url)

test('confirmed critical events outrank pins; same urgency uses deadlines before manual order', () => {
  const prefs = { ...defaultSummaryPreferences(), pinnedIds: ['normal'], order: ['normal', 'later', 'earlier'] }
  const items = [
    { id: 'normal' },
    { id: 'later', severity: 'warning', dueAt: '2026-09-18' },
    { id: 'earlier', severity: 'warning', dueAt: '2026-09-10' },
    { id: 'critical', severity: 'critical', dueAt: '2026-09-12' },
    { id: 'unknown', severity: 'critical', state: 'unknown' },
  ]
  assert.deepEqual(orderSummaryItems(items, prefs).map(({ id }) => id), ['critical', 'earlier', 'later', 'unknown', 'normal'])
  assert.deepEqual(items.map(({ id }) => id), ['normal', 'later', 'earlier', 'critical', 'unknown'])
})

test('inactive zero risk is demoted without treating unknown evidence as no activity', () => {
  const items = [
    { id: 'normal-zero', active: false, severity: 'critical' },
    { id: 'unknown', active: false, state: 'unknown' },
    { id: 'arrival', severity: 'info', active: true },
    { id: 'ordinary', active: true },
    { id: 'na', state: 'not-applicable' },
  ]
  assert.deepEqual(orderSummaryItems(items, defaultSummaryPreferences()).map(({ id }) => id), ['unknown', 'arrival', 'ordinary', 'normal-zero', 'na'])
})

test('routine pins and user ranking work independently of alert boosting', () => {
  const prefs = { ...defaultSummaryPreferences(), pinnedIds: ['pinned'], order: ['b', 'a'], urgentFirst: false, inactiveLast: false }
  assert.deepEqual(orderSummaryItems([{ id: 'critical', severity: 'critical' }, { id: 'a' }, { id: 'b' }, { id: 'pinned', active: false }], prefs).map(({ id }) => id), ['pinned', 'b', 'a', 'critical'])
})

test('details-only remains expandable; active critical and missing evidence cannot vanish behind it', () => {
  const prefs = { ...defaultSummaryPreferences(4), detailOnlyIds: ['hidden', 'critical', 'unknown'] }
  const items = orderSummaryItems([{ id: 'hidden' }, { id: 'zero', active: false }, { id: 'critical', severity: 'critical' }, { id: 'unknown', state: 'unknown' }, { id: 'na', state: 'not-applicable' }], prefs)
  assert.deepEqual(summaryVisibleItems(items, prefs, false).map(({ id }) => id), ['critical', 'unknown', 'zero'])
  assert.equal(summaryVisibleItems(items, prefs, true).length, 5)
})

test('missing, invalid and equal dates keep sorting finite, stable and deterministic', () => {
  const items = [{ id: 'a', severity: 'warning', dueAt: 'bad' }, { id: 'b', severity: 'warning' }, { id: 'c', severity: 'warning', dueAt: '2026-09-10' }, { id: 'd', severity: 'warning', dueAt: '2026-09-10' }]
  const ordered = orderSummaryItems(items, defaultSummaryPreferences()).map(({ id }) => id)
  assert.deepEqual(ordered, ['c', 'd', 'a', 'b'])
  assert.deepEqual(orderSummaryItems(items, defaultSummaryPreferences()).map(({ id }) => id), ordered)
})

test('preference schema drops data, invalid choices and excessive identifiers', () => {
  const input = { version: 1, visibleCount: 900, urgentFirst: 'yes', inactiveLast: false, order: ['a', 'a', {}, ...Array.from({ length: 300 }, (_, i) => `i${i}`)], pinnedIds: ['a', 'b'], detailOnlyIds: ['b'], metricValues: { profit: 900 }, token: 'never-store' }
  const result = parseSummaryPreferences(input, 4)
  assert.equal(result.visibleCount, 4)
  assert.equal(result.urgentFirst, true)
  assert.equal(result.inactiveLast, false)
  assert.equal(result.order.length, 200)
  assert.deepEqual(result.pinnedIds, ['a'])
  assert.equal(JSON.stringify(result).includes('never-store'), false)
  assert.equal(JSON.stringify(result).includes('profit'), false)
  assert.deepEqual(parseSummaryPreferences({ version: 2 }), defaultSummaryPreferences())
})

test('storage identity is isolated by actor, app and page and never falls back to anonymous persistence', () => {
  const key = summaryPreferenceStorageKey('app:a', 'user:a', 'page:a')
  assert.notEqual(key, summaryPreferenceStorageKey('app', 'a:user:a', 'page:a'))
  assert.notEqual(key, summaryPreferenceStorageKey('app:a', 'user:b', 'page:a'))
  assert.notEqual(key, summaryPreferenceStorageKey('app:a', 'user:a', 'page:b'))
  assert.equal(summaryPreferenceStorageKey('app', null, 'page'), null)
  assert.equal(summaryPreferenceStorageKey('app', ' ', 'page'), null)
})

test('keyboard and drag reordering moves both directions without losing any identifiers', () => {
  assert.deepEqual(moveSummaryPreference(['a', 'b', 'c'], 'a', 'c'), ['b', 'c', 'a'])
  assert.deepEqual(moveSummaryPreference(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b'])
  assert.deepEqual(moveSummaryPreference(['a', 'b'], 'unknown', 'a'), ['a', 'b'])
})
