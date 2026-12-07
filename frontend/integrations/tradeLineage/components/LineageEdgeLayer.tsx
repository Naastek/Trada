import type { LineageEdgeData, LineageEdgeStyle } from '../types'
import { computeLineageEdgePath, type LineageNodeRect } from '../edgeGeometry'

interface ComputedEdgePath {
  id: string
  from: string
  to: string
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
  activeNodeId?: string | null
  lockActive?: boolean
  idPrefix?: string
}

export function LineageEdgeLayer({
  width,
  height,
  edges,
  rects,
  activeNodeId = null,
  lockActive = false,
  idPrefix = 'tl-edge',
}: LineageEdgeLayerProps) {
  if (width <= 0 || height <= 0) return null

  const paths: ComputedEdgePath[] = []
  for (const edge of edges) {
    const fromRect = rects.get(edge.from)
    const toRect = rects.get(edge.to)
    if (!fromRect || !toRect) continue
    const geom = computeLineageEdgePath(fromRect, toRect, {
      isReverseLock: edge.style === 'lock' || Boolean(edge.reverseArrow),
    })
    paths.push({
      id: edge.id,
      from: edge.from,
      to: edge.to,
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
      data-testid="lineage-edge-layer"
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
          id={`${idPrefix}-arrow-active`}
          markerWidth="8"
          markerHeight="8"
          refX="6.5"
          refY="4"
          orient="auto"
        >
          <path className="tl-edge-arrow tl-edge-arrow--active" d="M 0 0 L 8 4 L 0 8 z" />
        </marker>
        <marker
          id={`${idPrefix}-lock-arrow`}
          markerWidth="8"
          markerHeight="8"
          refX="6.5"
          refY="4"
          orient="auto"
        >
          <path className="tl-edge-arrow tl-edge-arrow--lock" d="M 0 0 L 8 4 L 0 8 z" />
        </marker>
      </defs>
      {paths.map((edge) => {
        const isConnected = activeNodeId ? edge.from === activeNodeId || edge.to === activeNodeId : false
        const isMuted = Boolean(activeNodeId && !isConnected)
        const isLock = edge.style === 'lock'
        const markerEnd =
          edge.style === 'broken'
            ? undefined
            : isLock
              ? `url(#${idPrefix}-lock-arrow)`
              : isConnected
                ? `url(#${idPrefix}-arrow-active)`
                : `url(#${idPrefix}-arrow)`

        return (
          <g
            className={[
              'tl-edge',
              `tl-edge--${edge.style}`,
              isConnected ? 'is-highlighted' : '',
              isMuted ? 'is-muted' : '',
              isLock && lockActive ? 'is-lock-active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            key={edge.id}
          >
            <path d={edge.d} fill="none" markerEnd={markerEnd} />
            {edge.label && (isConnected || !activeNodeId || (isLock && lockActive)) ? (
              <text className="tl-edge-label" textAnchor="middle" x={edge.labelX} y={edge.labelY}>
                {edge.label}
              </text>
            ) : null}
          </g>
        )
      })}
    </svg>
  )
}
