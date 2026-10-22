export const explainableColumnTitlePattern = /日期|时间|吨|数量|箱|率|比例|天|周期|库存|缺口|需求|计划|覆盖|预警|大小|更新|创建|到仓|入仓|期末|期初/
export function shouldExplainTableCell(title: string, content: string | number) {
  const text = String(content).trim()
  if (!text || text === '-') return false
  return explainableColumnTitlePattern.test(title) && /\d/.test(text)
}

export function formulaForTableCell(title: string, content: string | number) {
  const text = String(content)
  if (/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}|^\d{2}\/\d{2}/.test(text) || /日期|时间|更新|创建|周期|到仓|入仓/.test(title)) {
    return `${title} = 当前记录日期字段；派生日期由服务端按业务日历和节点耗时计算后返回。`
  }
  return `${title} = 当前记录数值字段；如为汇总值，则为当前筛选范围内相关记录求和。`
}
