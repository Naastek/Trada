import {
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Briefcase,
  Crosshair,
  GripVertical,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react'
import { MODULE_KEYS } from '@trada/shared/moduleAccess'
import { Button, IconButton } from '@trada/ui/controls'
import { EmptyState } from '@trada/ui/states'
import type { OrgTreeAccount, RoleTemplate } from '../api'
import {
  canAssignManager,
  layoutOrgForest,
  type OrgTreeNode,
} from './orgRoleModel'

const MIN_SCALE = 0.45
const MAX_SCALE = 1.6
const ZOOM_STEP = 0.12

interface ViewportState {
  x: number
  y: number
  scale: number
}

export interface CanvasNotice {
  tone: 'success' | 'error'
  message: string
}

interface OrgChartCanvasProps {
  forest: OrgTreeNode[]
  allAccounts: OrgTreeAccount[]
  templateById: Map<string, RoleTemplate>
  selectedAccountId: string | null
  draggingAccountId: string | null
  dropTargetId: string | 'root' | 'pool' | null
  normalizedSearch: string
  notice: CanvasNotice | null
  onDismissNotice: () => void
  onSelectAccount: (accountId: string) => void
  onDragStartAccount: (event: DragEvent<HTMLElement>, accountId: string) => void
  onDragEndAccount: () => void
  onNodeDragOver: (event: DragEvent<HTMLElement>, candidateManagerId: string) => void
  onNodeDragLeave: (candidateManagerId: string) => void
  onNodeDrop: (event: DragEvent<HTMLElement>, candidateManagerId: string) => void
  onRootDragOver: (event: DragEvent<HTMLElement>) => void
  onRootDragLeave: () => void
  onRootDrop: (event: DragEvent<HTMLElement>) => void
}

function accountDisplayName(account: { displayName?: string; username: string }) {
  return account.displayName?.trim() || account.username
}

function clampScale(value: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value.toFixed(2))))
}

export function OrgChartCanvas({
  forest,
  allAccounts,
  templateById,
  selectedAccountId,
  draggingAccountId,
  dropTargetId,
  normalizedSearch,
  notice,
  onDismissNotice,
  onSelectAccount,
  onDragStartAccount,
  onDragEndAccount,
  onNodeDragOver,
  onNodeDragLeave,
  onNodeDrop,
  onRootDragOver,
  onRootDragLeave,
  onRootDrop,
}: OrgChartCanvasProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const hasAutoFittedRef = useRef(false)
  const panStateRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const pinchStateRef = useRef<{
    startDistance: number
    startScale: number
    worldX: number
    worldY: number
  } | null>(null)

  const [viewport, setViewport] = useState<ViewportState>({ x: 24, y: 24, scale: 1 })
  const [isPanning, setIsPanning] = useState(false)

  const layout = useMemo(() => layoutOrgForest(forest), [forest])

  const fitToView = useCallback(() => {
    const container = viewportRef.current
    if (!container || layout.nodes.length === 0) {
      setViewport({ x: 24, y: 24, scale: 1 })
      return
    }
    const rect = container.getBoundingClientRect()
    const viewW = rect.width || 760
    const viewH = rect.height || 540
    const usableW = Math.max(320, viewW - 40)
    const usableH = Math.max(280, viewH - 64)
    const rawScale = Math.min(1, usableW / Math.max(1, layout.width), usableH / Math.max(1, layout.height))
    const scale = clampScale(rawScale)
    const x = Math.round((viewW - layout.width * scale) / 2)
    const y = Math.max(20, Math.round((viewH - layout.height * scale) / 2))
    setViewport({ x, y, scale })
  }, [layout.height, layout.nodes.length, layout.width])

  useEffect(() => {
    if (layout.nodes.length > 0 && !hasAutoFittedRef.current) {
      hasAutoFittedRef.current = true
      fitToView()
    }
  }, [fitToView, layout.nodes.length])

  const centerOnAccount = useCallback(
    (accountId: string) => {
      const targetNode = layout.nodes.find((item) => item.account.id === accountId)
      const container = viewportRef.current
      if (!targetNode || !container) return
      const rect = container.getBoundingClientRect()
      const viewW = rect.width || 760
      const viewH = rect.height || 540
      setViewport((current) => {
        const nodeCenterX = targetNode.x + targetNode.width / 2
        const nodeCenterY = targetNode.y + targetNode.height / 2
        return {
          ...current,
          x: Math.round(viewW / 2 - nodeCenterX * current.scale),
          y: Math.round(viewH / 2 - nodeCenterY * current.scale),
        }
      })
    },
    [layout.nodes],
  )

  const matchedNodeIds = useMemo(() => {
    if (!normalizedSearch) return new Set<string>()
    const set = new Set<string>()
    for (const node of layout.nodes) {
      const template = node.account.roleTemplateId ? templateById.get(node.account.roleTemplateId) : null
      const haystack = `${accountDisplayName(node.account)} ${node.account.username} ${template?.name ?? ''}`.toLowerCase()
      if (haystack.includes(normalizedSearch)) {
        set.add(node.account.id)
      }
    }
    return set
  }, [layout.nodes, normalizedSearch, templateById])

  useEffect(() => {
    const container = viewportRef.current
    if (!container) return
    function handleWheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const rect = container!.getBoundingClientRect()
      const cursorX = event.clientX - rect.left
      const cursorY = event.clientY - rect.top
      const factor = event.deltaY < 0 ? 1 + ZOOM_STEP : 1 / (1 + ZOOM_STEP)
      setViewport((current) => {
        const nextScale = clampScale(current.scale * factor)
        if (nextScale === current.scale) return current
        const worldX = (cursorX - current.x) / current.scale
        const worldY = (cursorY - current.y) / current.scale
        return {
          scale: nextScale,
          x: Math.round(cursorX - worldX * nextScale),
          y: Math.round(cursorY - worldY * nextScale),
        }
      })
    }
    container.addEventListener('wheel', handleWheel, { passive: false })
    return () => container.removeEventListener('wheel', handleWheel)
  }, [])

  function zoomBy(delta: number) {
    const container = viewportRef.current
    const rect = container?.getBoundingClientRect()
    const centerX = (rect?.width ?? 760) / 2
    const centerY = (rect?.height ?? 540) / 2
    setViewport((current) => {
      const nextScale = clampScale(current.scale + delta)
      if (nextScale === current.scale) return current
      const worldX = (centerX - current.x) / current.scale
      const worldY = (centerY - current.y) / current.scale
      return {
        scale: nextScale,
        x: Math.round(centerX - worldX * nextScale),
        y: Math.round(centerY - worldY * nextScale),
      }
    })
  }

  function resetZoom() {
    setViewport((current) => ({ ...current, scale: 1 }))
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch') {
      touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (touchPointersRef.current.size === 2) {
        panStateRef.current = null
        setIsPanning(false)
        const [p1, p2] = Array.from(touchPointersRef.current.values())
        const rect = event.currentTarget.getBoundingClientRect()
        const midX = (p1.x + p2.x) / 2 - rect.left
        const midY = (p1.y + p2.y) / 2 - rect.top
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
        if (dist > 0) {
          pinchStateRef.current = {
            startDistance: dist,
            startScale: viewport.scale,
            worldX: (midX - viewport.x) / viewport.scale,
            worldY: (midY - viewport.y) / viewport.scale,
          }
        }
        return
      }
    }
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('[data-canvas-interactive="true"]')) return
    panStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: viewport.x,
      originY: viewport.y,
    }
    setIsPanning(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch' && touchPointersRef.current.has(event.pointerId)) {
      touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const pinch = pinchStateRef.current
      if (pinch && touchPointersRef.current.size === 2) {
        const [p1, p2] = Array.from(touchPointersRef.current.values())
        const rect = event.currentTarget.getBoundingClientRect()
        const midX = (p1.x + p2.x) / 2 - rect.left
        const midY = (p1.y + p2.y) / 2 - rect.top
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
        if (dist > 0) {
          const nextScale = clampScale(pinch.startScale * (dist / pinch.startDistance))
          setViewport({
            scale: nextScale,
            x: Math.round(midX - pinch.worldX * nextScale),
            y: Math.round(midY - pinch.worldY * nextScale),
          })
        }
        return
      }
    }
    const pan = panStateRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    setViewport((current) => ({
      ...current,
      x: Math.round(pan.originX + (event.clientX - pan.startX)),
      y: Math.round(pan.originY + (event.clientY - pan.startY)),
    }))
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch') {
      touchPointersRef.current.delete(event.pointerId)
      if (touchPointersRef.current.size < 2) {
        pinchStateRef.current = null
      }
    }
    const pan = panStateRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    panStateRef.current = null
    setIsPanning(false)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  const firstMatchedId = matchedNodeIds.size > 0 ? Array.from(matchedNodeIds)[0] : null

  return (
    <div className="org-board-shell">
      <div className="org-board-controls" role="toolbar" aria-label="画板视图控制">
        <div className="org-board-controls-group">
          <Button
            aria-label="缩小画板"
            icon={<Minus aria-hidden="true" size={14} />}
            onClick={() => zoomBy(-ZOOM_STEP)}
          >
            缩小
          </Button>
          <span className="org-board-zoom-readout" aria-live="polite">
            {Math.round(viewport.scale * 100)}%
          </span>
          <Button
            aria-label="放大画板"
            icon={<Plus aria-hidden="true" size={14} />}
            onClick={() => zoomBy(ZOOM_STEP)}
          >
            放大
          </Button>
          <Button
            icon={<Maximize2 aria-hidden="true" size={14} />}
            onClick={fitToView}
          >
            适应画布
          </Button>
          <Button
            icon={<RotateCcw aria-hidden="true" size={14} />}
            onClick={resetZoom}
          >
            100%
          </Button>
          {firstMatchedId ? (
            <Button
              icon={<Crosshair aria-hidden="true" size={14} />}
              onClick={() => centerOnAccount(firstMatchedId)}
            >
              定位搜索结果（{matchedNodeIds.size}）
            </Button>
          ) : null}
        </div>
        <span className="org-board-hint">拖拽空白处平移 · Ctrl/⌘+滚轮或双指缩放</span>
      </div>

      <div
        ref={viewportRef}
        className={`org-board-viewport ${isPanning ? 'is-panning' : ''}`}
        role="region"
        aria-label="组织架构画板"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div
          className={`org-root-dropzone org-root-dropzone--overlay ${
            draggingAccountId ? 'is-dragging-active' : ''
          } ${dropTargetId === 'root' ? 'is-active' : ''}`}
          data-canvas-interactive="true"
          data-testid="org-root-dropzone"
          onDragOver={onRootDragOver}
          onDragLeave={onRootDragLeave}
          onDrop={onRootDrop}
        >
          拖放成员卡片到此处，设为画板顶层负责人（无直属上级）
        </div>

        {layout.nodes.length === 0 ? (
          <div className="org-board-empty" data-canvas-interactive="true">
            <EmptyState
              title="画板暂无入树成员"
              message="从右侧「独立 / 未入树账号池」将老板或部门负责人拖到上方虚线区设为顶层，再把下属卡片拖到对应上级卡片上即可连线。"
            />
          </div>
        ) : (
          <div
            className="org-board-stage"
            style={{
              width: `${Math.max(layout.width, 1)}px`,
              height: `${Math.max(layout.height, 1)}px`,
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
            }}
          >
            <svg
              className="org-board-edges"
              width={layout.width}
              height={layout.height}
              aria-hidden="true"
            >
              {layout.edges.map((edge) => {
                const isHighlighted =
                  selectedAccountId === edge.parentId || selectedAccountId === edge.childId
                return (
                  <path
                    key={edge.id}
                    d={edge.path}
                    className={`org-board-edge ${isHighlighted ? 'is-highlighted' : ''}`}
                  />
                )
              })}
            </svg>

            {layout.nodes.map((node) => {
              const { account } = node
              const template = account.roleTemplateId ? templateById.get(account.roleTemplateId) : null
              const isSelected = selectedAccountId === account.id
              const isDragging = draggingAccountId === account.id
              const isDropTarget =
                dropTargetId === account.id && draggingAccountId !== null && draggingAccountId !== account.id
              const dropAllowed = !draggingAccountId || canAssignManager(allAccounts, draggingAccountId, account.id)
              const isSearchMatch = matchedNodeIds.has(account.id)
              const enabledCount = account.isPlatformAdmin
                ? MODULE_KEYS.length
                : account.grants.filter((grant) => grant.enabled).length

              const cardClasses = [
                'org-board-node',
                isSelected ? 'is-selected' : '',
                isDragging ? 'is-dragging' : '',
                isDropTarget ? (dropAllowed ? 'is-drop-target' : 'is-drop-invalid') : '',
                isSearchMatch ? 'is-search-match' : '',
                node.depth === 0 ? 'is-root' : '',
              ]
                .filter(Boolean)
                .join(' ')

              return (
                <div
                  key={account.id}
                  className={cardClasses}
                  data-account-id={account.id}
                  data-canvas-interactive="true"
                  draggable
                  role="button"
                  tabIndex={0}
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                  }}
                  onClick={() => onSelectAccount(account.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelectAccount(account.id)
                    }
                  }}
                  onDragStart={(event) => onDragStartAccount(event, account.id)}
                  onDragEnd={onDragEndAccount}
                  onDragOver={(event) => onNodeDragOver(event, account.id)}
                  onDragLeave={() => onNodeDragLeave(account.id)}
                  onDrop={(event) => onNodeDrop(event, account.id)}
                >
                  <div className="org-board-node-header">
                    <span className="org-node-grip" aria-hidden="true" title="拖拽调整直属上级">
                      <GripVertical size={14} />
                    </span>
                    <div className="org-board-node-identity">
                      <div className="org-board-node-name-row">
                        {account.status === 'active' && account.isOnline ? (
                          <span aria-label="当前在线" className="org-node-online-dot" title="当前在线" />
                        ) : null}
                        <span className="org-board-node-name" title={accountDisplayName(account)}>
                          {accountDisplayName(account)}
                        </span>
                        {account.status === 'disabled' ? (
                          <span className="status-pill status-disabled">停用</span>
                        ) : account.mustChangePassword ? (
                          <span className="status-pill status-warning">待改密</span>
                        ) : null}
                      </div>
                      <span className="org-node-username">@{account.username}</span>
                    </div>
                    {account.totalSubordinateCount > 0 ? (
                      <span className="org-board-sub-badge" title={`直属 ${account.directSubordinateCount} 人 / 团队共 ${account.totalSubordinateCount} 人`}>
                        <Users aria-hidden="true" size={11} />
                        {account.totalSubordinateCount}
                      </span>
                    ) : null}
                  </div>

                  <div className="org-board-node-footer">
                    {account.isPlatformAdmin ? (
                      <span className="org-pill org-pill--admin">
                        <ShieldCheck aria-hidden="true" size={11} />
                        管理员
                      </span>
                    ) : null}
                    {template ? (
                      <span className="org-pill org-pill--role" title={template.name}>
                        <Briefcase aria-hidden="true" size={11} />
                        <span className="org-pill-text">{template.name}</span>
                      </span>
                    ) : (
                      <span className="org-pill org-pill--muted">未配岗位</span>
                    )}
                    <span className="org-pill org-pill--muted">{enabledCount} 软件</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {notice ? (
          <div
            className={`org-board-notice org-board-notice--${notice.tone}`}
            data-canvas-interactive="true"
            role={notice.tone === 'error' ? 'alert' : 'status'}
          >
            <span>{notice.message}</span>
            <IconButton
              className="org-board-notice-close"
              icon={<X aria-hidden="true" size={14} />}
              label="关闭提示"
              onClick={onDismissNotice}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
