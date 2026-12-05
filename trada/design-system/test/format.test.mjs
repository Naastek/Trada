import assert from 'node:assert/strict'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'

const {
  MISSING_VALUE, formatOptionalText, formatDecimal, formatMoney, formatQuantity, formatPercent, isNegativeDecimal, toMinorUnits, sumSameCurrency, formatDate, formatDateTime,
} = await tsImport('../src/format.ts', import.meta.url)

const tz = 'Asia/Shanghai'

test('missing or unparsable values render as an em dash, never zero', () => {
  assert.equal(MISSING_VALUE, '—')
  assert.equal(formatOptionalText(null), '—')
  assert.equal(formatOptionalText(undefined), '—')
  assert.equal(formatOptionalText('   '), '—')
  assert.equal(formatOptionalText('JY131011500001'), 'JY131011500001')
  for (const value of [null, undefined, '', '  ', 'abc', '1,234', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(formatDecimal(value, { scale: 2 }), '—')
    assert.equal(formatQuantity(value, { scale: 3, unit: '吨' }), '—')
    assert.equal(formatPercent(value, { scale: 1, input: 'percent' }), '—')
    assert.equal(formatMoney(value, { currency: 'CNY' }), '—')
  }
  assert.equal(formatDecimal(null, { scale: 2, empty: '待确认' }), '待确认')
  assert.equal(formatDecimal('0', { scale: 2 }), '0.00')
})

test('decimals round half away from zero on the decimal string without float drift', () => {
  assert.equal(formatDecimal('1234.5', { scale: 2 }), '1,234.50')
  assert.equal(formatDecimal('1.005', { scale: 2 }), '1.01')
  assert.equal(formatDecimal(1.005, { scale: 2 }), '1.01')
  assert.equal(formatDecimal('-2.5', { scale: 0 }), '-3')
  assert.equal(formatDecimal('999999.995', { scale: 2 }), '1,000,000.00')
  assert.equal(formatDecimal('12345678901234567890.125', { scale: 2 }), '12,345,678,901,234,567,890.13')
  assert.equal(formatDecimal(1e-7, { scale: 8 }), '0.00000010')
  assert.equal(formatDecimal(1e21, { scale: 0 }), '1,000,000,000,000,000,000,000')
  assert.equal(formatDecimal('-0.004', { scale: 2 }), '0.00')
  assert.equal(formatDecimal('2026', { scale: 0, grouping: false }), '2026')
  assert.equal(formatDecimal('.5', { scale: 1 }), '0.5')
  assert.throws(() => formatDecimal('1', { scale: -1 }), RangeError)
})

test('trimZeros keeps a caller-owned minimum scale', () => {
  assert.equal(formatQuantity('12.500', { scale: 3, trimZeros: true, unit: '吨' }), '12.5 吨')
  assert.equal(formatQuantity('12.500', { scale: 3 }), '12.500')
  assert.equal(formatDecimal('1.5', { scale: 4, trimZeros: true, minScale: 2 }), '1.50')
  assert.equal(formatDecimal('1.23456', { scale: 4, trimZeros: true, minScale: 2 }), '1.2346')
  assert.equal(formatDecimal('3.000', { scale: 3, trimZeros: true }), '3')
})

test('bigint input is minor units at the given scale, so exact totals never pass through Number', () => {
  assert.equal(formatDecimal(123456n, { scale: 2 }), '1,234.56')
  assert.equal(formatDecimal(-5n, { scale: 2 }), '-0.05')
  const rows = ['0.10', '0.20', '1234.56']
  const total = rows.reduce((sum, amount) => sum + toMinorUnits(amount, 2), 0n)
  assert.equal(total, 123486n)
  assert.equal(formatMoney(total, { currency: 'CNY', currencyDisplay: 'none' }), '1,234.86')
  assert.equal(toMinorUnits('-1.5', 2), -150n)
  assert.equal(toMinorUnits('1.234', 2), null, 'refuses to silently drop precision')
  assert.equal(toMinorUnits('1.230', 2), 123n)
  assert.equal(toMinorUnits(null, 2), null)
})

test('money requires an explicit ISO currency and never defaults to CNY', () => {
  assert.equal(formatMoney('1234.5', { currency: 'USD' }), '1,234.50 USD')
  assert.equal(formatMoney('-1234.5', { currency: 'CNY', currencyDisplay: 'symbol' }), '-¥1,234.50')
  assert.equal(formatMoney('1234.5', { currency: 'cny', currencyDisplay: 'none' }), '1,234.50')
  assert.equal(formatMoney('1.23456', { currency: 'CNY', scale: 4, trimZeros: true, minScale: 2 }), '1.2346 CNY')
  assert.equal(formatMoney('-0.001', { currency: 'CNY' }), '0.00 CNY')
  for (const currency of [null, undefined, '', 'MIXED', '¥']) assert.equal(formatMoney('1', { currency }), '—')
})

test('percent keeps the sign tight and shifts ratios by decimal digits', () => {
  assert.equal(formatPercent('0.125', { scale: 1, input: 'ratio' }), '12.5%')
  assert.equal(formatPercent('0.0005', { scale: 2, input: 'ratio' }), '0.05%')
  assert.equal(formatPercent('12.345', { scale: 2, input: 'percent' }), '12.35%')
  assert.equal(formatPercent('-0.5', { scale: 0, input: 'ratio' }), '-50%')
  assert.equal(formatPercent('12', { scale: 1, input: 'ratio' }), '1200.0%')
  assert.equal(formatPercent('0.1', { scale: 2, input: 'ratio', trimZeros: true }), '10%')
})

test('negative detection can follow the displayed rounding', () => {
  assert.equal(isNegativeDecimal('-0.001'), true)
  assert.equal(isNegativeDecimal('-0.001', 2), false)
  assert.equal(isNegativeDecimal('-0.005', 2), true)
  assert.equal(isNegativeDecimal('0'), false)
  assert.equal(isNegativeDecimal(null), false)
  assert.equal(isNegativeDecimal(-1n), true)
})

test('dates use YYYY-MM-DD in the caller time zone; calendar dates are not shifted', () => {
  assert.equal(formatDate('2026-11-29', { timeZone: 'America/Los_Angeles' }), '2026-11-29')
  assert.equal(formatDate('2026-11', { timeZone: tz, precision: 'month' }), '2026-11')
  assert.equal(formatDate('2026-11', { timeZone: tz }), '—')
  assert.equal(formatDate('2026-11-28T16:30:00Z', { timeZone: tz }), '2026-11-29')
  assert.equal(formatDate(new Date('2026-11-28T16:30:00Z'), { timeZone: tz, precision: 'month' }), '2026-11')
  assert.equal(formatDate('not a date', { timeZone: tz }), '—')
  assert.equal(formatDate(null, { timeZone: tz }), '—')
})

test('date times use 24h YYYY-MM-DD HH:mm, converting only instants with an explicit offset', () => {
  assert.equal(formatDateTime('2026-11-29T01:05:09Z', { timeZone: tz }), '2026-11-29 09:05')
  assert.equal(formatDateTime('2026-11-29T01:05:09.123+00:00', { timeZone: tz, seconds: true }), '2026-11-29 09:05:09')
  assert.equal(formatDateTime('2026-11-29T15:30:00Z', { timeZone: tz }), '2026-11-29 23:30')
  assert.equal(formatDateTime(new Date('2026-11-29T16:00:00Z'), { timeZone: tz }), '2026-11-30 00:00')
  assert.equal(formatDateTime('2026-11-29 09:05:00', { timeZone: 'UTC' }), '2026-11-29 09:05', 'naive wall-clock text is not shifted')
  assert.equal(formatDateTime('2026-11-29', { timeZone: tz }), '—')
  assert.equal(formatDateTime('', { timeZone: tz, empty: '未同步' }), '未同步')
})

test('sumSameCurrency sums exact minor units for one currency, returns null on missing amounts, and rejects mixed currencies', () => {
  assert.equal(
    sumSameCurrency(
      [
        { currency: 'CNY', amount: '100.25' },
        { currency: 'cny', amount: '0.00' },
        { currency: 'CNY', amount: '-10.25' },
      ],
      'CNY',
    ),
    9000n,
  )
  assert.equal(
    sumSameCurrency(
      [
        { currency: 'CNY', amount: '100.00' },
        { currency: 'CNY', amount: null },
      ],
      'CNY',
    ),
    null,
  )
  assert.throws(
    () =>
      sumSameCurrency(
        [
          { currency: 'CNY', amount: '100.00' },
          { currency: 'USD', amount: '10.00' },
        ],
        'CNY',
      ),
    /mixed currencies/i,
  )
  assert.throws(() => sumSameCurrency([], ''), /3-letter ISO currency/i)
})
