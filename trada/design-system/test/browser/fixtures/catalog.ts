// Shared synthetic content for both native Ant and Trada comparisons.
const names = ['北岸燕麦食品集团', '澄海植物原料供应链有限公司', '川原冷链与食品配送集团']
const requested = Number(new URLSearchParams(location.search).get('rows') ?? '3')
export const SAMPLE_ROWS = Array.from({ length: Number.isInteger(requested) && requested >= 1 && requested <= 1000 ? requested : 3 }, (_, index) => ({
  id: `fixture-${index}`,
  code: `QA-G${String(index + 1).padStart(3, '0')}`,
  name: `${names[index % names.length]}${index >= names.length ? `（样例 ${index + 1}）` : ''}`,
  status: index % 3 === 2 ? '停用' : '使用中',
}))
