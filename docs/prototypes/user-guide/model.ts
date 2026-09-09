/** Review prototype only. No production app imports this module. */
export type GuideStep = { id: string; target: string; title: string; body: string }
export type Announcement = {
  appKey: string
  id: string
  versionLabel: string
  origin: 'app' | 'shared'
  status: 'draft' | 'published'
  items: { title: string; body: string }[]
  steps: GuideStep[]
}
export type Receipt = { dismissed: boolean; tour: 'unstarted' | 'skipped' | 'completed' }
export type Receipts = Record<string, Receipt>
export const receiptKey = (userId: string, entry: Announcement) => JSON.stringify([userId, entry.appKey, entry.id])

// Catalog is an explicit deployed snapshot, not a semver or commit diff comparison.
export function currentAnnouncement(catalog: Announcement[], appKey: string) {
  return catalog.find(entry => entry.appKey === appKey && entry.origin === 'app'
    && entry.status === 'published' && entry.items.length > 0) ?? null
}

export function shouldAnnounce(entry: Announcement | null, userId: string, receipts: Receipts, ready: boolean) {
  return !!(ready && userId && entry && !receipts[receiptKey(userId, entry)]?.dismissed)
}

export function recordReceipt(receipts: Receipts, userId: string, entry: Announcement, tour?: Receipt['tour']): Receipts {
  const key = receiptKey(userId, entry)
  return { ...receipts, [key]: { dismissed: true, tour: tour ?? receipts[key]?.tour ?? 'unstarted' } }
}

const stoka: Announcement = {
  appKey: 'stoka', id: 'demo-stoka-01', versionLabel: '演示版 01', origin: 'app', status: 'published',
  items: [
    { title: '从全盘透视开始', body: '在同一工作区切换总览、矩阵与供需明细。' },
    { title: '先查看缺口与待确认项', body: '找到需要关注的仓库和 SKU，再查看明细。' },
    { title: '按步骤认识页面', body: '用 3 个步骤熟悉入口、视角切换与明细位置。' },
  ],
  steps: [
    { id: 'entry', target: 'entry', title: '进入全盘透视', body: '从左侧进入工作台，集中查看当前供需情况。' },
    { id: 'views', target: 'views', title: '切换查看方式', body: '总览看重点，矩阵看分布，供需明细看具体记录。' },
    { id: 'records', target: 'records', title: '先看需要关注的项', body: '从缺口或待确认项继续查看。数据待确认时，先核对来源。' },
  ],
}
const expenses: Announcement = {
  appKey: 'expenses', id: 'demo-expenses-01', versionLabel: '演示版 01', origin: 'app', status: 'published',
  items: [{ title: '认识报销工作台', body: '按步骤找到入口、查看方式与记录列表。' }],
  steps: [
    { id: 'entry', target: 'entry', title: '进入报销工作台', body: '从左侧打开工作台。' },
    { id: 'views', target: 'views', title: '选择查看范围', body: '按当前任务选择需要查看的记录。' },
    { id: 'records', target: 'records', title: '查看记录', body: '在列表中找到需要处理的项目。' },
  ],
}
export const scenarios = [
  { key: 'stoka-only', label: '仅 Stoka 更新' },
  { key: 'stoka-next', label: 'Stoka 下一次更新' },
  { key: 'shared-only', label: '仅共享组件更新' },
  { key: 'two-apps', label: 'Stoka + Expenses 更新' },
  { key: 'draft', label: '内容尚未发布' },
] as const
export function demoCatalog(scenario: string): Announcement[] {
  if (scenario === 'stoka-next') return [{ ...stoka, id: 'demo-stoka-02', versionLabel: '演示版 02' }]
  if (scenario === 'shared-only') return [{ ...stoka, id: 'demo-shared-01', origin: 'shared' }]
  if (scenario === 'two-apps') return [stoka, expenses]
  if (scenario === 'draft') return [{ ...stoka, status: 'draft' }]
  return [stoka]
}
