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
  /** 泳道 B 与泳道 C 之间的水平走廊中心 Y 坐标 */
  corridorBCY?: number
  /** 泳道 C 与泳道 D 之间的水平走廊中心 Y 坐标 */
  corridorCDY?: number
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
    // 跨空列长直线（如 Folio -> Stoka）标签居中于线正上方；相邻短直线按 offset 错开放置在卡片上下空白走廊
    const labelY =
      span > 120
        ? Math.round(y - 13)
        : offset > 0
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

  if (route === 'left-rail-drop-right') {
    // Folio(Col1,A) -> Richer(Col4,D)：沿 Col1 左侧空白走廊下至泳道 D 偏下，穿越空白的 Col1..3 直入 N10 左下
    const startX = from.x - pad
    const startY = Math.round(from.y + from.height * 0.68)
    const railX = Math.round(from.x - 14 + offset)
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.72)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: railX, y: startY },
        { x: railX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(from.x + (to.x - from.x) * 0.42),
      labelY: Math.round(endY - 13),
    }
  }

  if (route === 'corridor-up-into-bottom') {
    // Pacta排车订单(Col2,C) -> Stoka库存计划(Col3,A)：
    // 从 N6 右偏上出 -> Col2-Col3 走廊左道上行至空白的 (Col3,B) -> 右折至 N2 正中 -> 垂直入 N2 底边
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.24)
    const corridorX = Math.round(from.x + from.width + 14 + offset)
    const endX = Math.round(to.x + to.width * 0.5)
    const endY = to.y + to.height + pad
    const midY = Math.round(endY + (from.y - endY) * 0.34)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: corridorX, y: startY },
        { x: corridorX, y: midY },
        { x: endX, y: midY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((corridorX + endX) / 2),
      labelY: Math.round(midY - 12),
    }
  }

  if (route === 'corridor-over-to-right') {
    // Pacta排车订单(Col2,C) -> 业务按单交票(Col4,B-bot)：
    // 从 N6 右中出 -> Col2-Col3 走廊右道上至 B-C 走廊 -> 越过 N7 顶空白区 -> 上折入 N9 左偏下
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.48)
    const corridor1X = Math.round(from.x + from.width + 28 + offset)
    const corridorBCY = Math.round(options?.corridorBCY ?? from.y - 16)
    const corridor2X = Math.round(to.x - 16)
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.66)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: corridor1X, y: startY },
        { x: corridor1X, y: corridorBCY },
        { x: corridor2X, y: corridorBCY },
        { x: corridor2X, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(corridor1X + (corridor2X - corridor1X) * 0.34),
      labelY: Math.round(corridorBCY - 12),
    }
  }

  if (route === 'corridor-up-right') {
    // 实收与少收(Col3,C) -> 统一业务费用(Col4,B-top)：
    // 从 N7 顶偏右垂直穿越空白的 (Col3,B) -> 右折进入 N8 左中，微标签落于空白区上方
    const startX = Math.round(from.x + from.width * 0.68 + offset)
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
    // 实收与少收(Col3,C) -> 发票核验拆挂(Col4,D)：
    // 从 N7 底偏右下行至 N10 左偏上 -> 水平进入 N10 左上，与 N1->N10(左下) 零交叉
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
    // 统一业务费用(Col4,B-top) -> 打包对账核销(Col5,D-top)：横穿 Col5 全空区后垂直落入 N11 顶偏右
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.45)
    const endX = Math.round(to.x + to.width * 0.68 + offset)
    const endY = to.y - pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: endX, y: startY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(endX),
      labelY: Math.round(startY + (endY - startY) * 0.42),
    }
  }

  if (route === 'step-right-up') {
    // N10(Col4,D) -> N11(Col5,D-top)
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.4)
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.54)
    const midX = Math.round((startX + endX) / 2 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: midX, y: startY },
        { x: midX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: midX,
      labelY: Math.round(endY - 13),
    }
  }

  if (route === 'step-right-down') {
    // N10(Col4,D) -> N12(Col5,D-bot)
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
      labelX: midX,
      labelY: Math.round(endY + 14),
    }
  }

  if (route === 'reverse-lock-up-right') {
    // 反向锁到 N8：从 N11 顶中出 -> 走泳道 C-D 走廊 -> 沿 Col4-Col5 走廊绕开 N9 右侧上行 -> 左折入 N8 右下端口
    const startX = Math.round(from.x + from.width * 0.44)
    const startY = from.y - pad
    const endX = to.x + to.width + pad
    const endY = Math.round(to.y + to.height * 0.76)
    const corridorX = Math.round(to.x + to.width + 26 + offset)
    const busY = Math.round(options?.corridorCDY ?? from.y - 18)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: busY },
        { x: corridorX, y: busY },
        { x: corridorX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(corridorX + 46),
      labelY: Math.round(endY + 18),
    }
  }

  if (route === 'reverse-lock-bus' || options?.isReverseLock) {
    // 反向财务锁总线：从 N11 顶偏左出 -> 走泳道 C-D 水平走廊 -> 垂直向上进入 N7 / N6 / N4 底边（Col1 泳道 C 全空零穿卡）
    const startX = Math.round(from.x + from.width * 0.24)
    const startY = from.y - pad
    const endX = Math.round(to.x + to.width * 0.44 + offset)
    const endY = to.y + to.height + pad
    const busY = Math.round(options?.corridorCDY ?? from.y - 18)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: busY },
        { x: endX, y: busY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: busY - 12,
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
