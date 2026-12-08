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
  /** 泳道 C 与泳道 D 之间的水平走廊中心 Y 坐标（若可用） */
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
    // 标签置于两卡顶部空白走廊之上，绝不横跨相邻卡片内部文字
    const clearTopY = Math.round(Math.min(from.y, to.y) - 14)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y },
        { x: endX, y },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: clearTopY,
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

  if (route === 'elbow-down-right') {
    // 例：N1(Col1,A) -> N4(Col2,B) 或 N2(Col2,A) -> N5(Col3,B)
    // 从起点底偏右进入泳道 A-B 走廊，右行至终点顶偏左后垂直落入，完全避开其他卡
    const startX = from.x + from.width * 0.72
    const startY = from.y + from.height + pad
    const endX = to.x + to.width * 0.32
    const endY = to.y - pad
    const midY = Math.round((startY + endY) / 2 + offset)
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

  if (route === 'corridor-up-right') {
    // 例：N6(Col3,C) -> N9(Col4,B-bot)，走 Col3-Col4 走廊左侧通道，零穿卡
    const startX = from.x + from.width + pad
    const startY = from.y + from.height * 0.3
    const endX = to.x - pad
    const endY = to.y + to.height * 0.62
    const corridorX = Math.round(from.x + from.width + (to.x - (from.x + from.width)) * 0.36 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: corridorX, y: startY },
        { x: corridorX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: corridorX,
      labelY: Math.round((startY + endY) / 2),
    }
  }

  if (route === 'corridor-left-bypass-up') {
    // 例：N7(Col4,C) -> N8(Col4,B-top)，沿 Col3-Col4 走廊右侧上行，100% 绕开 N9！
    // 微标签落在 N8 正上方完全空白的泳道 A 区域，绝不压卡
    const startX = from.x - pad
    const startY = from.y + from.height * 0.32
    const endX = to.x - pad
    const endY = to.y + to.height * 0.58
    const bypassX = Math.round(from.x - 16 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: bypassX, y: startY },
        { x: bypassX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(to.x + to.width * 0.42),
      labelY: Math.round(to.y - 16),
    }
  }

  if (route === 'corridor-right-bypass-down') {
    // 例：N9(Col4,B-bot) -> N10(Col4,D)，沿 Col4-Col5 走廊左侧下行，100% 绕开 N7！
    const startX = from.x + from.width + pad
    const startY = from.y + from.height * 0.55
    const endX = to.x + to.width + pad
    const endY = to.y + to.height * 0.32
    const bypassX = Math.round(from.x + from.width + 16 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: bypassX, y: startY },
        { x: bypassX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: bypassX,
      labelY: Math.round((startY + endY) / 2),
    }
  }

  if (route === 'elbow-right-drop-top') {
    // 例：N8(Col4,B-top) -> N11(Col5,D-top)，横穿 Col5 全空区后垂直落入 N11 顶边，极舒展！
    const startX = from.x + from.width + pad
    const startY = from.y + from.height * 0.45
    const endX = to.x + to.width * 0.68 + offset
    const endY = to.y - pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: endX, y: startY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(endX),
      labelY: Math.round(startY + (endY - startY) * 0.38),
    }
  }

  if (route === 'step-right-up') {
    // 例：N10(Col4,D) -> N11(Col5,D-top)
    const startX = from.x + from.width + pad
    const startY = from.y + from.height * 0.42
    const endX = to.x - pad
    const endY = to.y + to.height * 0.54
    const midX = Math.round((startX + endX) / 2 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: midX, y: startY },
        { x: midX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: midX,
      labelY: Math.round(endY - 12),
    }
  }

  if (route === 'step-right-down') {
    // 例：N10(Col4,D) -> N12(Col5,D-bot)
    const startX = from.x + from.width + pad
    const startY = from.y + from.height * 0.66
    const endX = to.x - pad
    const endY = to.y + to.height * 0.5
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
    // 反向锁到 N8：从 N11 顶中出 -> 走泳道 C-D 走廊 -> 沿 Col4-Col5 走廊右道上行绕开 N7/N9 -> 左折入 N8 右下端口
    const startX = from.x + from.width * 0.44
    const startY = from.y - pad
    const endX = to.x + to.width + pad
    const endY = to.y + to.height * 0.76
    const corridorX = Math.round(to.x + to.width + 28 + offset)
    const busY = Math.round(options?.corridorCDY ?? from.y - 18)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: busY },
        { x: corridorX, y: busY },
        { x: corridorX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(corridorX + 44),
      labelY: Math.round(endY + 18),
    }
  }

  if (route === 'reverse-lock-bus' || options?.isReverseLock) {
    // 反向财务锁总线：从 N11 顶偏左出 -> 走泳道 C-D 水平走廊 -> 垂直向上进入 N7 / N6 / N4 底边（Col2泳道C全空零穿卡！）
    const startX = from.x + from.width * 0.24
    const startY = from.y - pad
    const endX = to.x + to.width * 0.56 + offset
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
