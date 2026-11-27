import type { AppData } from '../types'
import { Button } from './Primitives'
import './inventoryCalculationHelp.css'

export function InventoryCalculationHelp({ data, onOpenRules }: {
  data: AppData
  onOpenRules?: () => void
}) {
  const configured = Number(data.parameters.find((row) => row.key === 'demand_consumption_lookback_days')?.value_json ?? 30)
  const lookbackDays = Number.isInteger(configured) && configured >= 1 && configured <= 365 ? configured : 30

  return (
    <details className="stoka-inventory-calculation-help">
      <summary>库存计算口径</summary>
      <div className="stoka-inventory-calculation-help__body">
        <p><strong>消耗回看：{lookbackDays} 天。</strong>按港口大仓和 SKU 估算日均消耗，窗口包含基准日在内的最近 N 个自然日，优先用回看窗口内已过账的实际出库量除以天数；没有正数实际出库时，使用基准模型的分配量估算，不代表实际销量。矩阵以所选窗口起始日为回看基准。</p>
        <p><strong>可支撑天数。</strong>以库存余量和日均消耗估算；没有可用消耗记录时不推断天数。矩阵已识别周期内断货时，优先显示距断货的天数。</p>
        <p><strong>计划与库存预留。</strong>预测按当前计划模型综合库存、在途、订单与计划。通过“计划放大”按每条计划设置备货比例，120% 表示多备 20%；调整回看天数不会直接放大计划或扣减实际库存。</p>
        {onOpenRules ? <Button onClick={onOpenRules}>调整业务规则</Button> : <p>回看天数由具备业务规则管理权限的同事在「Stoka 设置 → 业务规则」维护。</p>}
      </div>
    </details>
  )
}
