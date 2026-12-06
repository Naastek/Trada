export interface LineageNodeRect {
  x: number
  y: number
  width: number
  height: number
}

export function computeLineageEdgePath(from: LineageNodeRect, to: LineageNodeRect): {
  d: string
  labelX: number
  labelY: number
} {
  const sameRow = Math.abs(from.y - to.y) < 12
  if (sameRow) {
    const goingRight = from.x < to.x
    const startX = Math.round(goingRight ? from.x + from.width : from.x)
    const endX = Math.round(goingRight ? to.x : to.x + to.width)
    const y = Math.round(from.y + from.height / 2)
    return {
      d: `M ${startX} ${y} L ${endX} ${y}`,
      labelX: Math.round((startX + endX) / 2),
      labelY: y - 8,
    }
  }

  const sameCol = Math.abs(from.x - to.x) < 12
  if (sameCol) {
    const x = Math.round(from.x + from.width / 2)
    const goingDown = from.y < to.y
    const startY = Math.round(goingDown ? from.y + from.height : from.y)
    const endY = Math.round(goingDown ? to.y : to.y + to.height)
    return {
      d: `M ${x} ${startY} L ${x} ${endY}`,
      labelX: x + 6,
      labelY: Math.round((startY + endY) / 2),
    }
  }

  const goingDown = from.y < to.y
  const startX = Math.round(from.x + from.width / 2)
  const startY = Math.round(goingDown ? from.y + from.height : from.y)
  const endX = Math.round(to.x + to.width / 2)
  const endY = Math.round(goingDown ? to.y : to.y + to.height)
  const midY = Math.round((startY + endY) / 2)
  return {
    d: `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`,
    labelX: Math.round((startX + endX) / 2),
    labelY: midY - 6,
  }
}
