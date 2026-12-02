import { useCallback, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import {
  Archive,
  Folder,
  Inbox,
  Layers,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Receipt,
  Settings,
  Trash2,
  Truck,
} from 'lucide-react'
import { ContextMenu, type ContextMenuItem } from '@trada/ui/contextMenu'
import type { PactaDealSummary } from '../types'

export type DealTreeFilter = 'all' | 'ungrouped' | string

interface DealDirectoryTreeProps {
  deals: PactaDealSummary[]
  totalContractCount: number
  ungroupedCount: number
  selectedFilter: DealTreeFilter
  collapsed: boolean
  readOnly: boolean
  loading: boolean
  onToggleCollapsed: () => void
  onSelectFilter: (next: DealTreeFilter) => void
  onOpenDealSettings: (dealId: string, options?: { editMode?: boolean }) => void
  onOpenNewDeal: () => void
  onLaunchOrderFromDeal: (deal: PactaDealSummary) => void
  onOpenOtherCostsForDeal?: (dealId: string) => void
  onArchiveDeal: (deal: PactaDealSummary) => Promise<void>
  onDeleteDeal: (deal: PactaDealSummary) => Promise<void>
  onDropContractOnDeal: (contractId: string, targetDealId: string | null) => void
}

export function DealDirectoryTree({
  deals,
  totalContractCount,
  ungroupedCount,
  selectedFilter,
  collapsed,
  readOnly,
  loading,
  onToggleCollapsed,
  onSelectFilter,
  onOpenDealSettings,
  onOpenNewDeal,
  onLaunchOrderFromDeal,
  onOpenOtherCostsForDeal,
  onArchiveDeal,
  onDeleteDeal,
  onDropContractOnDeal,
}: DealDirectoryTreeProps) {
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{
    deal: PactaDealSummary
    point: { x: number; y: number }
    initialFocus: boolean
  } | null>(null)
  const contextMenuAnchorRef = useRef<HTMLElement | null>(null)

  const activeDeals = deals.filter((d) => d.status === 'active')
  const closedDeals = deals.filter((d) => d.status === 'closed')

  const closeContextMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) contextMenuAnchorRef.current = null
    setContextMenu(null)
  }, [])

  const handleDealContextMenu = (event: MouseEvent<HTMLElement>, deal: PactaDealSummary) => {
    event.preventDefault()
    event.stopPropagation()
    contextMenuAnchorRef.current = event.currentTarget
    setContextMenu({
      deal,
      point: { x: event.clientX, y: event.clientY },
      initialFocus: false,
    })
  }

  const handleDragOver = (event: DragEvent<HTMLElement>, targetKey: string, disabled = false) => {
    if (readOnly || disabled) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dragOverTarget !== targetKey) setDragOverTarget(targetKey)
  }

  const handleDragLeave = (targetKey: string) => {
    if (dragOverTarget === targetKey) setDragOverTarget(null)
  }

  const handleDrop = (event: DragEvent<HTMLElement>, targetDealId: string | null, disabled = false) => {
    event.preventDefault()
    setDragOverTarget(null)
    if (readOnly || disabled) return
    const contractId = event.dataTransfer.getData('text/plain')
    if (contractId) {
      onDropContractOnDeal(contractId, targetDealId)
    }
  }

  const canLaunchDispatchForDeal = (deal: PactaDealSummary) =>
    deal.status === 'active' &&
    deal.contracts.some(
      (c) =>
        (c.direction === 'purchase' || c.direction === 'sale') &&
        Boolean(c.folioContractId) &&
        c.status !== 'archived' &&
        c.status !== 'terminated',
    )

  return (
    <aside
      className={`pacta-deal-tree-pane${collapsed ? ' is-collapsed' : ''}`}
      aria-label="合同归组目录树"
    >
      <div className="pacta-deal-tree-pane__head">
        {!collapsed ? <span className="pacta-deal-tree-pane__title">合同归组目录</span> : null}
        <div className="pacta-deal-tree-pane__head-actions">
          {!collapsed && !readOnly ? (
            <button
              type="button"
              className="pacta-deal-tree-icon-btn"
              title="新建合同归组"
              aria-label="新建合同归组"
              onClick={onOpenNewDeal}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="pacta-deal-tree-icon-btn"
            title={collapsed ? '展开归组目录' : '折叠归组目录'}
            aria-label={collapsed ? '展开归组目录' : '折叠归组目录'}
            aria-expanded={!collapsed}
            onClick={onToggleCollapsed}
          >
            {collapsed ? <PanelLeftOpen size={14} aria-hidden="true" /> : <PanelLeftClose size={14} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {!collapsed ? (
        <div className="pacta-deal-tree-pane__body" role="tree" aria-label="合同归组筛选树">
          <div className={`pacta-tree-node-row${selectedFilter === 'all' ? ' is-active' : ''}`}>
            <button
              type="button"
              role="treeitem"
              aria-selected={selectedFilter === 'all'}
              className="pacta-tree-node"
              onClick={() => onSelectFilter('all')}
            >
              <Layers size={14} aria-hidden="true" className="pacta-tree-node__icon" />
              <span className="pacta-tree-node__title">全部合同</span>
              <span className="pacta-tree-node__count">{totalContractCount}</span>
            </button>
          </div>

          <div
            className={`pacta-tree-node-row${selectedFilter === 'ungrouped' ? ' is-active' : ''}${
              dragOverTarget === '__ungrouped__' ? ' is-drop-target' : ''
            }`}
            onDragOver={(e) => handleDragOver(e, '__ungrouped__')}
            onDragLeave={() => handleDragLeave('__ungrouped__')}
            onDrop={(e) => handleDrop(e, null)}
          >
            <button
              type="button"
              role="treeitem"
              aria-selected={selectedFilter === 'ungrouped'}
              className="pacta-tree-node"
              onClick={() => onSelectFilter('ungrouped')}
            >
              <Inbox size={14} aria-hidden="true" className="pacta-tree-node__icon pacta-tree-node__icon--warn" />
              <span className="pacta-tree-node__title pacta-tree-node__title--ungrouped">待归组合同</span>
              <span className="pacta-tree-node__count">{ungroupedCount}</span>
            </button>
          </div>

          <div className="pacta-tree-section-label">
            进行中（{activeDeals.length}）{!readOnly ? ' · 可拖拽落组' : ''}
          </div>
          {loading && deals.length === 0 ? null : activeDeals.length === 0 ? (
            <div className="pacta-tree-empty">暂无进行中归组</div>
          ) : (
            activeDeals.map((deal) => {
              const isSelected = selectedFilter === deal.id
              const contractCount = deal.contracts.length
              return (
                <div
                  key={deal.id}
                  className={`pacta-tree-node-row${isSelected ? ' is-active' : ''}${
                    dragOverTarget === deal.id ? ' is-drop-target' : ''
                  }`}
                  onContextMenu={(e) => handleDealContextMenu(e, deal)}
                  onDragOver={(e) => handleDragOver(e, deal.id)}
                  onDragLeave={() => handleDragLeave(deal.id)}
                  onDrop={(e) => handleDrop(e, deal.id)}
                >
                  <button
                    type="button"
                    role="treeitem"
                    aria-selected={isSelected}
                    className="pacta-tree-node"
                    title={`${deal.name}（${deal.code}）`}
                    onClick={() => onSelectFilter(deal.id)}
                  >
                    <Folder size={14} aria-hidden="true" className="pacta-tree-node__icon" />
                    <span className="pacta-tree-node__title">{deal.name || deal.code}</span>
                    <span className="pacta-tree-node__count">{contractCount}</span>
                  </button>
                  <button
                    type="button"
                    className="pacta-tree-node__settings"
                    title={`归组设置：${deal.name || deal.code}`}
                    aria-label={`归组设置：${deal.name || deal.code}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onSelectFilter(deal.id)
                      onOpenDealSettings(deal.id)
                    }}
                  >
                    <Settings size={13} aria-hidden="true" />
                  </button>
                </div>
              )
            })
          )}

          {closedDeals.length > 0 ? (
            <>
              <div className="pacta-tree-section-label">已归档只读（{closedDeals.length}）</div>
              {closedDeals.map((deal) => {
                const isSelected = selectedFilter === deal.id
                const contractCount = deal.contracts.length
                return (
                  <div
                    key={deal.id}
                    className={`pacta-tree-node-row pacta-tree-node-row--closed${isSelected ? ' is-active' : ''}`}
                    onContextMenu={(e) => handleDealContextMenu(e, deal)}
                  >
                    <button
                      type="button"
                      role="treeitem"
                      aria-selected={isSelected}
                      className="pacta-tree-node"
                      title={`${deal.name}（${deal.code}，已归档只读）`}
                      onClick={() => onSelectFilter(deal.id)}
                    >
                      <Lock size={13} aria-hidden="true" className="pacta-tree-node__icon" />
                      <span className="pacta-tree-node__title">{deal.name || deal.code}</span>
                      <span className="pacta-tree-node__count">{contractCount}</span>
                    </button>
                    <button
                      type="button"
                      className="pacta-tree-node__settings"
                      title={`查看归组设置（只读）：${deal.name || deal.code}`}
                      aria-label={`归组设置：${deal.name || deal.code}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onSelectFilter(deal.id)
                        onOpenDealSettings(deal.id)
                      }}
                    >
                      <Settings size={13} aria-hidden="true" />
                    </button>
                  </div>
                )
              })}
            </>
          ) : null}
        </div>
      ) : null}

      <ContextMenu
        id="pacta-deal-tree-menu"
        exclusiveGroup="pacta-row-actions"
        anchorPoint={contextMenu?.point ?? { x: 0, y: 0 }}
        open={Boolean(contextMenu)}
        initialFocus={Boolean(contextMenu?.initialFocus)}
        returnFocusRef={contextMenuAnchorRef}
        width={236}
        label={contextMenu ? `合同归组 ${contextMenu.deal.name || contextMenu.deal.code} 操作` : '合同归组操作'}
        title={contextMenu ? contextMenu.deal.name || contextMenu.deal.code : undefined}
        subtitle={
          contextMenu
            ? `${contextMenu.deal.code} · ${contextMenu.deal.status === 'active' ? '进行中' : '已归档只读'}`
            : undefined
        }
        items={
          contextMenu
            ? (() => {
                const targetDeal = contextMenu.deal
                const items: ContextMenuItem[] = [
                  {
                    key: 'settings',
                    label: '打开归组设置',
                    icon: <Settings size={14} aria-hidden="true" />,
                    onSelect: () => {
                      onSelectFilter(targetDeal.id)
                      onOpenDealSettings(targetDeal.id)
                    },
                  },
                ]
                if (targetDeal.status === 'active' && !readOnly) {
                  items.push({
                    key: 'edit',
                    label: '编辑归组信息',
                    icon: <Pencil size={14} aria-hidden="true" />,
                    onSelect: () => {
                      onSelectFilter(targetDeal.id)
                      onOpenDealSettings(targetDeal.id, { editMode: true })
                    },
                  })
                }
                if (canLaunchDispatchForDeal(targetDeal)) {
                  items.push({
                    key: 'dispatch',
                    label: '排车制单',
                    icon: <Truck size={14} aria-hidden="true" />,
                    onSelect: () => onLaunchOrderFromDeal(targetDeal),
                  })
                }
                if (onOpenOtherCostsForDeal) {
                  items.push({
                    key: 'other-costs',
                    label: `业务杂费${targetDeal.otherCostCount > 0 ? `（${targetDeal.otherCostCount}）` : ''}`,
                    icon: <Receipt size={14} aria-hidden="true" />,
                    onSelect: () => onOpenOtherCostsForDeal(targetDeal.id),
                  })
                }
                if (targetDeal.status === 'active' && !readOnly) {
                  items.push({
                    key: 'archive',
                    label: '归档关闭',
                    icon: <Archive size={14} aria-hidden="true" />,
                    onSelect: () => {
                      void onArchiveDeal(targetDeal)
                    },
                  })
                }
                if (targetDeal.status === 'active' && !readOnly && targetDeal.canDelete) {
                  items.push({
                    key: 'delete',
                    label: '删除空组',
                    icon: <Trash2 size={14} aria-hidden="true" />,
                    variant: 'danger',
                    onSelect: () => {
                      void onDeleteDeal(targetDeal)
                    },
                  })
                }
                return items
              })()
            : []
        }
        onClose={closeContextMenu}
      />
    </aside>
  )
}
