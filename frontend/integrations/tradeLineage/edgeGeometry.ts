import type { EdgeRouteHint } from './types'

export interface LineageNodeRect {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/**
 * 将正交折线顶点转为平滑圆角 SVG path（Q 二次贝塞尔转角，绝不出现生硬尖角）
 */
function buildRoundedOrthogonalPath(points: readonly Point[], radius = 8): string {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${Math.round(points[0]!.x)} ${Math.round(points[0]!.y)}`

  // 合并共线或重合点，防止短段反转
  const cleaned: Point[] = []
  for (const pt of points) {
    const p = { x: Math.round(pt.x), y: Math.round(pt.y) }
    const prev = cleaned[cleaned.length - 1]
    if (prev && Math.abs(prev.x - p.x) < 1 && Math.abs(prev.y - p.y) < 1) continue
    cleaned.push(p)
  }
  if (cleaned.length < 2) return ''

  let d = `M ${cleaned[0]!.x} ${cleaned[0]!.y}`
  for (let i = 1; i < cleaned.length - 1; i += 1) {
    const prev = cleaned[i - 1]!
    const curr = cleaned[i]!
    const next = cleaned[i + 1]!

    const v1x = curr.x - prev.x
    const v1y = curr.y - prev.y
    const len1 = Math.hypot(v1x, v1y)

    const v2x = next.x - curr.x
    const v2y = next.y - curr.y
    const len2 = Math.hypot(v2x, v2y)

    if (len1 < 2 || len2 < 2) {
      d += ` L ${curr.x} ${curr.y}`
      continue
    }

    const r = Math.min(radius, len1 / 2.2, len2 / 2.2)
    const p1x = curr.x - (v1x / len1) * r
    const p1y = curr.y - (v1y / len1) * r
    const p2x = curr.x + (v2x / len2) * r
    const p2y = curr.y + (v2y / len2) * r

    d += ` L ${Math.round(p1x)} ${Math.round(p1y)} Q ${curr.x} ${curr.y} ${Math.round(p2x)} ${Math.round(p2y)}`
  }
  const last = cleaned[cleaned.length - 1]!
  d += ` L ${last.x} ${last.y}`
  return d
}

export interface ComputeEdgeOptions {
  route?: EdgeRouteHint
  isReverseLock?: boolean
  laneOffset?: number
  /** 目标端口沿目标边宽度的比例（0~1） */
  targetPortRatio?: number
  /** 泳道 A 与泳道 B 之间的水平走廊中心 Y 坐标 */
  corridorABY?: number
  /** 泳道 B 与泳道 C 之间的水平走廊中心 Y 坐标（反向锁总线） */
  corridorBCY?: number
  /** 底层泳道 D 下沿水平托轨 Y 坐标 */
  corridorBottomY?: number
}

export function computeLineageEdgePath(
  from: LineageNodeRect,
  to: LineageNodeRect,
  options?: ComputeEdgeOptions,
): {
  d: string
  labelX: number
  labelY: number
} {
  const pad = 4
  const offset = options?.laneOffset ?? 0
  const route = options?.route

  if (route === 'straight-h') {
    const goingRight = from.x < to.x
    const startX = goingRight ? from.x + from.width + pad : from.x - pad
    const endX = goingRight ? to.x - pad : to.x + to.width + pad
    const y = Math.round((from.y + from.height / 2 + to.y + to.height / 2) / 2 + offset)
    const span = Math.abs(endX - startX)
    // 跨空列长直线标签居中于线正上方；顶行或正偏移短直线放卡片下方走廊，其余放卡片上方净空
    const placeBelow = offset > 0 || from.y < 105
    const labelY =
      span > 120
        ? Math.round(y - 13)
        : placeBelow
          ? Math.round(Math.max(from.y + from.height, to.y + to.height) + 14)
          : Math.round(Math.min(from.y, to.y) - 14)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y },
        { x: endX, y },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY,
    }
  }

  if (route === 'straight-v') {
    const goingDown = from.y < to.y
    const x = Math.round((from.x + from.width / 2 + to.x + to.width / 2) / 2 + offset)
    const startY = goingDown ? from.y + from.height + pad : from.y - pad
    const endY = goingDown ? to.y - pad : to.y + to.height + pad
    return {
      d: buildRoundedOrthogonalPath([
        { x, y: startY },
        { x, y: endY },
      ]),
      labelX: x,
      labelY: Math.round((startY + endY) / 2),
    }
  }

  if (route === 'bottom-rail-up-into-bottom') {
    // Folio(D,1) -> Richer(C,4)：从 N1 底偏右进入底座下沿水平托轨，越过 N2 下方净空至 Col4，穿过全空 [D,4] 垂直上入 N10 底中
    const startX = Math.round(from.x + from.width * 0.68 + offset)
    const startY = from.y + from.height + pad
    const railY = Math.round(options?.corridorBottomY ?? from.y + from.height + 14)
    const endX = Math.round(to.x + to.width * 0.5)
    const endY = to.y + to.height + pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: railY },
        { x: endX, y: railY },
        { x: endX, y: endY },
      ]),
      labelX: endX,
      labelY: Math.round((endY + railY) / 2),
    }
  }

  if (route === 'corridor-over-to-right') {
    // 订单下达与排车(B,2) -> 业务按订单交票(B,4)：
    // 从 N6 右偏上出 -> Col2-3 走廊上升至 A-B 走廊（上方 [A,3] 全空）-> 越过 N7 顶 -> 下折入 N9 左偏下
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.28)
    const corridor1X = Math.round(from.x + from.width + 18 + offset)
    const corridorABY = Math.round(options?.corridorABY ?? from.y - 18)
    const corridor2X = Math.round(to.x - 18)
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.66)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: corridor1X, y: startY },
        { x: corridor1X, y: corridorABY },
        { x: corridor2X, y: corridorABY },
        { x: corridor2X, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(corridor1X + (corridor2X - corridor1X) * 0.34),
      labelY: Math.round(corridorABY - 13),
    }
  }

  if (route === 'corridor-up-right') {
    // 订单实收归拢(B,3) -> 订单与合同费用(A,4)：
    // 从 N7 顶偏右垂直穿越全空 [A,3] -> 右折入 N8 左中，微标签落于 [A,3] 净空处
    const startX = Math.round(from.x + from.width * 0.72 + offset)
    const startY = from.y - pad
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.5)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2 - 4),
      labelY: Math.round(endY - 13),
    }
  }

  if (route === 'elbow-down-right') {
    // 订单实收归拢(B,3) -> 发票拆挂与归拢(C,4)：
    // 从 N7 底偏右 (0.72) 垂直穿过全空 [C,3] -> 右折入 N10 左偏上
    const startX = Math.round(from.x + from.width * 0.72 + offset)
    const startY = from.y + from.height + pad
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.34)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: Math.round(endY - 13),
    }
  }

  if (route === 'elbow-right-down') {
    const startX = from.x + from.width + pad
    const startY = from.y + from.height * 0.5
    const endX = to.x + to.width * 0.5 + offset
    const endY = to.y - pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: endX, y: startY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: Math.round(startY - 12),
    }
  }

  if (route === 'elbow-right-drop-top') {
    // 订单与合同费用(A,4) -> 跨单打包对账单(C,5-top)：从 N8 右偏上横跨全空 [A,5]、[B,5] 垂直落入 N11 顶偏右 (0.72)
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.34)
    const endX = Math.round(to.x + to.width * (options?.targetPortRatio ?? 0.72) + offset)
    const endY = to.y - pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: endX, y: startY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(to.x + to.width * 0.56),
      labelY: Math.round(startY - 13),
    }
  }

  if (route === 'step-right-up') {
    // N10(C,4) -> N11(C,5-top)：微标签落于 N10 右上方与 N11 左侧之间的开阔净空区，零压 N10/N11
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.38)
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.52)
    const midX = Math.round((startX + endX) / 2 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: midX, y: startY },
        { x: midX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(from.x + from.width - 8),
      labelY: Math.round(from.y - 16),
    }
  }

  if (route === 'step-right-down') {
    // N10(C,4) -> N12(C,5-bot)：微标签落于 N10 右下方与 N12 左侧之间的开阔净空区，零压 N10/N12
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.68)
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.52)
    const midX = Math.round((startX + endX) / 2 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: midX, y: startY },
        { x: midX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(from.x + from.width - 8),
      labelY: Math.round(from.y + from.height + 16),
    }
  }

  if (route === 'reverse-lock-up-right') {
    // 反向锁到 N8：从 N11 顶中部 (0.44) 向上穿过全空 [B,5] 左折入 N8 右偏下（嵌套在 e-n8-n11 内圈，0 穿 N9、0 交叉）
    const startX = Math.round(from.x + from.width * 0.44 + offset)
    const startY = from.y - pad
    const endX = to.x + to.width + pad
    const endY = Math.round(to.y + to.height * 0.72)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: startX,
      labelY: Math.round(endY + (startY - endY) * 0.56),
    }
  }

  if (route === 'reverse-lock-bus' || options?.isReverseLock) {
    // 反向财务锁总线：从 N11 顶偏左 (0.22) 经泳道 B-C 水平走廊向左，按各自端口比例上入 N7(0.36) / N6(0.72) / N4(0.68)
    const startX = Math.round(from.x + from.width * 0.22)
    const startY = from.y - pad
    const portRatio = options?.targetPortRatio ?? 0.5
    const endX = Math.round(to.x + to.width * portRatio + offset)
    const endY = to.y + to.height + pad
    const busY = Math.round(options?.corridorBCY ?? from.y - 18)
    const isLongVerticalClimb = busY - endY > 60
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: busY },
        { x: endX, y: busY },
        { x: endX, y: endY },
      ]),
      labelX: endX,
      labelY: isLongVerticalClimb ? Math.round((endY + busY) / 2) : Math.round(busY + 14),
    }
  }

  // 默认智能正交回退
  const sameRow = Math.abs(from.y - to.y) < 24
  if (sameRow) {
    const goingRight = from.x < to.x
    const startX = goingRight ? from.x + from.width + pad : from.x - pad
    const endX = goingRight ? to.x - pad : to.x + to.width + pad
    const y = Math.round(from.y + from.height / 2)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y },
        { x: endX, y },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: y - 12,
    }
  }

  const goingDown = from.y < to.y
  const startX = from.x + from.width * 0.5
  const startY = goingDown ? from.y + from.height + pad : from.y - pad
  const endX = to.x + to.width * 0.5
  const endY = goingDown ? to.y - pad : to.y + to.height + pad
  const midY = Math.round((startY + endY) / 2)
  return {
    d: buildRoundedOrthogonalPath([
      { x: startX, y: startY },
      { x: startX, y: midY },
      { x: endX, y: midY },
      { x: endX, y: endY },
    ]),
    labelX: Math.round((startX + endX) / 2),
    labelY: midY - 11,
  }
}
