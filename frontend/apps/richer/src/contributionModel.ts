export type ContributionItem = {
  id: string
  label: string
  salesAmount: string
  profitAmount: string
}

export type ContributionSegment = ContributionItem & {
  members: string[]
  colorIndex: number
  sales: bigint
  profit: bigint
}

export function contributionCents(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value)
  if (!match) throw new Error('贡献金额格式无效')
  const cents = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'))
  return match[1] ? -cents : cents
}

export function contributionMoney(cents: bigint): string {
  const absolute = cents < 0n ? -cents : cents
  return `${cents < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
}

export function contributionRatio(value: bigint, total: bigint): number {
  if (total === 0n) return 0
  const numerator = value < 0n ? -value : value
  const denominator = total < 0n ? -total : total
  const sign = (value < 0n) !== (total < 0n) ? -1 : 1
  return sign * Number((numerator * 10000n + denominator / 2n) / denominator) / 100
}

export function buildContributionSegments(items: ContributionItem[], limit = 5): ContributionSegment[] {
  const rows = items.map(item => ({ ...item, sales: contributionCents(item.salesAmount), profit: contributionCents(item.profitAmount) }))
    .sort((left, right) => left.sales === right.sales ? left.id.localeCompare(right.id) : left.sales > right.sales ? -1 : 1)
  const segments = rows.slice(0, limit).map((row, colorIndex) => ({ ...row, colorIndex, members: [row.id] }))
  if (rows.length > limit) {
    const others = rows.slice(limit)
    const sales = others.reduce((sum, row) => sum + row.sales, 0n)
    const profit = others.reduce((sum, row) => sum + row.profit, 0n)
    segments.push({ id: '__others__', label: '其他', salesAmount: contributionMoney(sales), profitAmount: contributionMoney(profit), sales, profit, colorIndex: limit, members: others.map(row => row.id) })
  }
  return segments
}

export function contributionUsesSignedAmounts(items: ContributionItem[], metric: 'sales' | 'profit'): boolean {
  // Inspect ungrouped rows: netting a loss into the Other bucket must not hide it.
  return items.some(item => contributionCents(metric === 'sales' ? item.salesAmount : item.profitAmount) < 0n)
}
