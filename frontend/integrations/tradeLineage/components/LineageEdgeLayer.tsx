import type { DataStreamId, FlowNodeId, LineageEdgeData } from '../types'
import {
  computeLineageEdgePath,
  measureTrackCorridors,
  type LineageNodeRect,
} from '../edgeGeometry'

interface ComputedEdge {
  edge: LineageEdgeData
  d: string
  labelX: number
  labelY: number
  isHighlighted: boolean
  isMuted: boolean
  showLabel: boolean
}

export interface LineageEdgeLayerProps {
  width: number
  height: number
  edges: readonly LineageEdgeData[]
  rects: ReadonlyMap<string, LineageNodeRect>
  activeNodeId?: FlowNodeId | null
  highlightedEdgeIds?: ReadonlySet<string>
  lockActive?: boolean
  idPrefix?: string
}

const STREAM_MARKER_KEY: Record<DataStreamId, string> = {
  goods_quota: 'goods',
  docs_invoice: 'docs',
  cost_alloc: 'cost',
  settlement_lock: 'lock',
  margin: 'margin',
}

export function LineageEdgeLayer({
  width,
  height,
  edges,
  rects,
  activeNodeId = null,
  highlightedEdgeIds,
  lockActive = false,
  idPrefix = 'wf-edge',
}: LineageEdgeLayerProps) {
  if (width <= 0 || height <= 0) return null

  const corridors = measureTrackCorridors(rects)
  const svgHeight = Math.max(
    height,
    corridors.corridorBottomRailY ? corridors.corridorBottomRailY + 18 : 0,
  )

  const hasSpotlight = Boolean(activeNodeId)
  const computed: ComputedEdge[] = []

  for (const edge of edges) {
    const fromRect = rects.get(edge.from)
    const toRect = rects.get(edge.to)
    if (!fromRect || !toRect) continue

    const geom = computeLineageEdgePath(fromRect, toRect, {
      route: edge.route,
      isReverseLock: edge.style === 'lock' || Boolean(edge.reverseArrow),
      laneOffset: edge.laneOffset,
      sourcePortRatio: edge.sourcePortRatio,
      targetPortRatio: edge.targetPortRatio,
      corridorTopRailY: corridors.corridorTopRailY,
      corridorUpperMainY: corridors.corridorUpperMainY,
      corridorMainLowerY: corridors.corridorMainLowerY,
      corridorBottomRailY: corridors.corridorBottomRailY,
    })

    const matchesFocus = Boolean(activeNodeId && highlightedEdgeIds?.has(edge.id))
    const isDirectToFocus = Boolean(
      activeNodeId && (edge.from === activeNodeId || edge.to === activeNodeId),
    )

    const isHighlighted = matchesFocus
    const isMuted = hasSpotlight && !isHighlighted
    // 默认全貌态零连线文字；仅点亮态在空白走廊显示直接相邻边的 ≤8 字微标签
    const showLabel = Boolean(edge.injectLabel && activeNodeId && isDirectToFocus && isHighlighted)

    computed.push({
      edge,
      d: geom.d,
      labelX: geom.labelX,
      labelY: geom.labelY,
      isHighlighted,
      isMuted,
      showLabel,
    })
  }

  // 把高亮边与带微标签的边放到最后绘制，确保视觉层级居上
  const ordered = [
    ...computed.filter((item) => !item.isHighlighted),
    ...computed.filter((item) => item.isHighlighted),
  ]

  return (
    <svg
      aria-hidden="true"
      className="wf-edge-svg"
      data-testid="workflow-edge-layer"
      width={width}
      height={svgHeight}
      viewBox={`0 0 ${width} ${svgHeight}`}
    >
      <defs>
        {(['default', 'goods', 'docs', 'cost', 'lock', 'lock-active', 'margin'] as const).map(
          (variant) => (
            <marker
              key={variant}
              id={`${idPrefix}-arrow-${variant}`}
              markerWidth="7"
              markerHeight="7"
              refX="6"
              refY="3.5"
              orient="auto"
            >
              <path
                className={`wf-edge-arrow wf-edge-arrow--${variant}`}
                d="M 0 0.5 L 6.5 3.5 L 0 6.5 z"
              />
            </marker>
          ),
        )}
      </defs>

      {ordered.map(({ edge, d, isHighlighted, isMuted }) => {
        const isLock = edge.style === 'lock'
        const streamKey = STREAM_MARKER_KEY[edge.primaryStream]
        const markerVariant = isLock
          ? lockActive
            ? 'lock-active'
            : 'lock'
          : isHighlighted
            ? streamKey
            : 'default'

        const groupClasses = [
          'wf-edge',
          `wf-edge--stream-${streamKey}`,
          `wf-edge--style-${edge.style}`,
          isHighlighted ? 'is-highlighted' : '',
          isMuted ? 'is-muted' : '',
          isLock && lockActive ? 'is-lock-active' : '',
        ]
          .filter(Boolean)
          .join(' ')

        return (
          <g className={groupClasses} key={edge.id} data-edge-id={edge.id}>
            <path
              className="wf-edge__base"
              d={d}
              fill="none"
              markerEnd={`url(#${idPrefix}-arrow-${markerVariant})`}
            />
            {isHighlighted || (isLock && lockActive) || !hasSpotlight ? (
              <path className="wf-edge__pulse" d={d} fill="none" />
            ) : null}
          </g>
        )
      })}

      {/* 注入微标签统一绘制在所有线条之上，避免被其他连线横切 */}
      {ordered
        .filter((item) => item.showLabel && item.edge.injectLabel)
        .map(({ edge, labelX, labelY }) => {
          const text = edge.injectLabel!
          const estWidth = Math.max(
            54,
            Math.round(
              Array.from(text).reduce(
                (sum, ch) => sum + (ch.charCodeAt(0) > 127 ? 10.8 : 6.4),
                0,
              ) + 14,
            ),
          )
          const clampedX = Math.max(estWidth / 2 + 4, Math.min(width - estWidth / 2 - 4, labelX))
          const clampedY = Math.max(12, Math.min(svgHeight - 12, labelY))
          const isLock = edge.style === 'lock'

          return (
            <g
              key={`lbl-${edge.id}`}
              className={`wf-edge-pill${isLock ? ' is-lock' : ''}`}
              data-testid="workflow-edge-inject-label"
              transform={`translate(${clampedX}, ${clampedY})`}
            >
              <rect
                x={-estWidth / 2}
                y={-10}
                width={estWidth}
                height={20}
                rx={10}
                className="wf-edge-pill__bg"
              />
              <text
                className="wf-edge-pill__text"
                textAnchor="middle"
                dominantBaseline="central"
                y={0.5}
              >
                {text}
              </text>
            </g>
          )
        })}
    </svg>
  )
}
