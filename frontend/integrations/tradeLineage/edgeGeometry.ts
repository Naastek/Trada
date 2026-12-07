export interface LineageNodeRect {
  x: number
  y: number
  width: number
  height: number
}

export function computeLineageEdgePath(
  from: LineageNodeRect,
  to: LineageNodeRect,
  options?: { isReverseLock?: boolean },
): {
  d: string
  labelX: number
  labelY: number
} {
  const pad = 3
  const sameRow = Math.abs(from.y - to.y) < 24
  if (sameRow) {
    const goingRight = from.x < to.x
    const startX = Math.round(goingRight ? from.x + from.width + pad : from.x - pad)
    const endX = Math.round(goingRight ? to.x - pad : to.x + to.width + pad)
    const y = Math.round(from.y + from.height / 2)
    return {
      d: `M ${startX} ${y} L ${endX} ${y}`,
      labelX: Math.round((startX + endX) / 2),
      labelY: y - 9,
    }
  }

  const goingDown = from.y < to.y

  if (options?.isReverseLock && !goingDown) {
    // 反向锁账边：走泳道间空白沟槽，清晰避开泳道标题与正文
    const startX = Math.round(from.x + from.width * 0.22)
    const startY = Math.round(from.y - pad)
    const endX = Math.round(to.x + to.width * 0.35)
    const endY = Math.round(to.y + to.height + pad)
    const gutterY = Math.round(endY + (startY - endY) * 0.28)
    return {
      d: `M ${startX} ${startY} C ${startX} ${gutterY}, ${endX} ${gutterY}, ${endX} ${endY}`,
      labelX: Math.round((startX + endX) / 2),
      labelY: gutterY - 6,
    }
  }

  const sameCol = Math.abs(from.x - to.x) < 24
  if (sameCol) {
    const x = Math.round(from.x + from.width / 2)
    const startY = Math.round(goingDown ? from.y + from.height + pad : from.y - pad)
    const endY = Math.round(goingDown ? to.y - pad : to.y + to.height + pad)
    const labelY = Math.round(startY + (endY - startY) * 0.32)
    return {
      d: `M ${x} ${startY} L ${x} ${endY}`,
      labelX: x + 42,
      labelY,
    }
  }

  const startX = Math.round(from.x + from.width * 0.54)
  const startY = Math.round(goingDown ? from.y + from.height + pad : from.y - pad)
  const endX = Math.round(to.x + to.width * 0.46)
  const endY = Math.round(goingDown ? to.y - pad : to.y + to.height + pad)
  const gutterY = Math.round(startY + (endY - startY) * 0.28)
  return {
    d: `M ${startX} ${startY} C ${startX} ${gutterY}, ${endX} ${gutterY}, ${endX} ${endY}`,
    labelX: Math.round((startX + endX) / 2),
    labelY: gutterY - 6,
  }
}
