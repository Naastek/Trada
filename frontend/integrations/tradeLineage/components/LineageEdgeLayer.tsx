import type { LineageEdgeData, LineageEdgeStyle } from '../types'
import { computeLineageEdgePath, type LineageNodeRect } from '../edgeGeometry'

interface ComputedEdgePath {
  id: string
  d: string
  labelX: number
  labelY: number
  style: LineageEdgeStyle
  label?: string
  reverseArrow?: boolean
}

export interface LineageEdgeLayerProps {
  width: number
  height: number
  edges: readonly LineageEdgeData[]
  rects: ReadonlyMap<string, LineageNodeRect>
  idPrefix?: string
}

export function LineageEdgeLayer({
  width,
  height,
  edges,
  rects,
  idPrefix = 'tl-edge',
}: LineageEdgeLayerProps) {
  const paths: ComputedEdgePath[] = []
  for (const edge of edges) {
    const fromRect = rects.get(edge.from)
    const toRect = rects.get(edge.to)
    if (!fromRect || !toRect) continue
    const geom = computeLineageEdgePath(fromRect, toRect)
    paths.push({
      id: edge.id,
      ...geom,
      style: edge.style,
      label: edge.label,
      reverseArrow: edge.reverseArrow,
    })
  }

  return (
    <svg
      aria-hidden="true"
      className="tl-edge-svg"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
    >
      <defs>
        <marker
          id={`${idPrefix}-arrow`}
          markerWidth="7"
          markerHeight="7"
          refX="6"
          refY="3.5"
          orient="auto"
        >
          <path className="tl-edge-arrow" d="M 0 0 L 7 3.5 L 0 7 z" />
        </marker>
        <marker
          id={`${idPrefix}-lock-arrow`}
          markerWidth="7"
          markerHeight="7"
          refX="6"
          refY="3.5"
          orient="auto"
        >
          <path className="tl-edge-arrow tl-edge-arrow--lock" d="M 0 0 L 7 3.5 L 0 7 z" />
        </marker>
      </defs>
      {paths.map((edge) => (
        <g className={`tl-edge tl-edge--${edge.style}`} key={edge.id}>
          <path
            d={edge.d}
            fill="none"
            markerEnd={
              edge.style === 'broken'
                ? undefined
                : edge.style === 'lock'
                  ? `url(#${idPrefix}-lock-arrow)`
                  : `url(#${idPrefix}-arrow)`
            }
          />
          {edge.label ? (
            <text className="tl-edge-label" textAnchor="middle" x={edge.labelX} y={edge.labelY}>
              {edge.label}
            </text>
          ) : null}
        </g>
      ))}
    </svg>
  )
}
