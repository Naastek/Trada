import type { EdgeRouteHint, WorkflowTrackRow } from './types'

export interface LineageNodeRect {
  x: number
  y: number
  width: number
  height: number
  trackRow?: WorkflowTrackRow
}

export interface TrackCorridors {
  corridorTopRailY?: number
  corridorUpperMainY?: number
  corridorMainLowerY?: number
  corridorBottomRailY?: number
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

/**
 * 按当前画布实际渲染节点的轨道位置（upper / main / lower）实时测量全部水平走廊坐标。
 */
export function measureTrackCorridors(
  rects: ReadonlyMap<string, LineageNodeRect>,
): TrackCorridors {
  const bounds: Partial<Record<WorkflowTrackRow, { minY: number; maxY: number }>> = {}
  let overallMinY = Number.POSITIVE_INFINITY
  let overallMaxY = 0

  for (const rect of rects.values()) {
    const bottom = rect.y + rect.height
    if (rect.y < overallMinY) overallMinY = rect.y
    if (bottom > overallMaxY) overallMaxY = bottom
    if (!rect.trackRow) continue
    const existing = bounds[rect.trackRow]
    if (!existing) {
      bounds[rect.trackRow] = { minY: rect.y, maxY: bottom }
    } else {
      if (rect.y < existing.minY) existing.minY = rect.y
      if (bottom > existing.maxY) existing.maxY = bottom
    }
  }

  const upper = bounds.upper
  const main = bounds.main
  const lower = bounds.lower

  const corridorTopRailY = Number.isFinite(overallMinY)
    ? Math.round(overallMinY - 22)
    : undefined

  const corridorUpperMainY =
    upper && main
      ? Math.round((upper.maxY + main.minY) / 2)
      : main
        ? Math.round(main.minY - 22)
        : upper
          ? Math.round(upper.maxY + 22)
          : undefined

  const corridorMainLowerY =
    main && lower
      ? Math.round((main.maxY + lower.minY) / 2)
      : lower
        ? Math.round(lower.minY - 22)
        : main
          ? Math.round(main.maxY + 22)
          : undefined

  const corridorBottomRailY = overallMaxY > 0 ? Math.round(overallMaxY + 22) : undefined

  return {
    corridorTopRailY,
    corridorUpperMainY,
    corridorMainLowerY,
    corridorBottomRailY,
  }
}

export interface ComputeEdgeOptions {
  route?: EdgeRouteHint
  isReverseLock?: boolean
  laneOffset?: number
  sourcePortRatio?: number
  targetPortRatio?: number
  corridorTopRailY?: number
  corridorUpperMainY?: number
  corridorMainLowerY?: number
  corridorBottomRailY?: number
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
    const placeBelow = offset > 0 || (offset === 0 && from.y < 90)
    const labelY =
      span > 110
        ? Math.round(y - 14)
        : placeBelow
          ? Math.round(Math.max(from.y + from.height, to.y + to.height) + 15)
          : Math.round(Math.min(from.y, to.y) - 15)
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
    const srcRatio = options?.sourcePortRatio ?? 0.5
    const tgtRatio = options?.targetPortRatio ?? srcRatio
    const x = Math.round((from.x + from.width * srcRatio + to.x + to.width * tgtRatio) / 2 + offset)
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

  if (route === 'elbow-right-down') {
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * (options?.sourcePortRatio ?? 0.5))
    const endX = Math.round(to.x + to.width * (options?.targetPortRatio ?? 0.5) + offset)
    const endY = to.y - pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: endX, y: startY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: Math.round(startY - 14),
    }
  }

  if (route === 'elbow-right-up') {
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * (options?.sourcePortRatio ?? 0.5))
    const endX = Math.round(to.x + to.width * (options?.targetPortRatio ?? 0.5) + offset)
    const endY = to.y + to.height + pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: endX, y: startY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: Math.round(startY + 14),
    }
  }

  if (route === 'corridor-up-right') {
    const startX = Math.round(from.x + from.width * (options?.sourcePortRatio ?? 0.68) + offset)
    const startY = from.y - pad
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * (options?.targetPortRatio ?? 0.5))
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: Math.round(endY - 14),
    }
  }

  if (route === 'elbow-down-right') {
    const startX = Math.round(from.x + from.width * (options?.sourcePortRatio ?? 0.68) + offset)
    const startY = from.y + from.height + pad
    const tgtRatio = options?.targetPortRatio ?? 0.5
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * tgtRatio)
    const labelOffsetY = tgtRatio > 0.55 ? 14 : -14
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: Math.round(endY + labelOffsetY),
    }
  }

  if (route === 'step-col-up') {
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * (options?.sourcePortRatio ?? 0.3))
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * (options?.targetPortRatio ?? 0.72))
    const midX = Math.round((startX + endX) / 2 + offset)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: midX, y: startY },
        { x: midX, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round(to.x + to.width * 0.25),
      labelY: Math.round((startY + endY) / 2),
    }
  }

  if (route === 'over-upper-main-corridor') {
    const startX = from.x + from.width + pad
    const startY = Math.round(from.y + from.height * 0.28)
    const corridor1X = Math.round(from.x + from.width + 18 + offset)
    const corridorY = Math.round(options?.corridorUpperMainY ?? from.y - 22)
    const corridor2X = Math.round(to.x - 18)
    const endX = to.x - pad
    const endY = Math.round(to.y + to.height * 0.3)
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: corridor1X, y: startY },
        { x: corridor1X, y: corridorY },
        { x: corridor2X, y: corridorY },
        { x: corridor2X, y: endY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((corridor1X + corridor2X) / 2),
      labelY: Math.round(corridorY - 14),
    }
  }

  if (route === 'bottom-rail-up-into-bottom') {
    const startX = Math.round(from.x + from.width * (options?.sourcePortRatio ?? 0.5) + offset)
    const startY = from.y + from.height + pad
    const railY = Math.round(options?.corridorBottomRailY ?? Math.max(from.y + from.height, to.y + to.height) + 22)
    const endX = Math.round(to.x + to.width * (options?.targetPortRatio ?? 0.5))
    const endY = to.y + to.height + pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: railY },
        { x: endX, y: railY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: railY,
    }
  }

  if (route === 'top-rail-down-into-top') {
    const startX = Math.round(from.x + from.width * (options?.sourcePortRatio ?? 0.5) + offset)
    const startY = from.y - pad
    const railY = Math.round(options?.corridorTopRailY ?? Math.min(from.y, to.y) - 22)
    const endX = Math.round(to.x + to.width * (options?.targetPortRatio ?? 0.5))
    const endY = to.y - pad
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: railY },
        { x: endX, y: railY },
        { x: endX, y: endY },
      ]),
      labelX: Math.round((startX + endX) / 2),
      labelY: railY,
    }
  }

  if (route === 'reverse-lock-main-lower-bus' || options?.isReverseLock) {
    const startX = Math.round(from.x + from.width * (options?.sourcePortRatio ?? 0.24))
    const startY = from.y + from.height + pad
    const endX = Math.round(to.x + to.width * (options?.targetPortRatio ?? 0.5) + offset)
    const endY = to.y + to.height + pad
    const busY = Math.round(options?.corridorMainLowerY ?? from.y + from.height + 22)
    const isLongVerticalClimb = busY - endY > 80
    return {
      d: buildRoundedOrthogonalPath([
        { x: startX, y: startY },
        { x: startX, y: busY },
        { x: endX, y: busY },
        { x: endX, y: endY },
      ]),
      labelX: endX,
      labelY: isLongVerticalClimb ? Math.round((endY + busY) / 2) : busY,
    }
  }

  // 智能正交兜底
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
      labelY: y - 14,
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
    labelY: midY - 12,
  }
}
