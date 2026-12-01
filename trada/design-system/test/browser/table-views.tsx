import { StrictMode, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { Button } from '../../src/controls'
import { StatusBadge } from '../../src/states'
import {
  DataTable,
  TableViewProvider,
  createLocalStorageTableViewAdapter,
  type DataTableColumn,
  type TableViewPresetInput,
} from '../../src/table'

interface ContractRow {
  id: string
  code: string
  customer: string
  product: string
  status: '正常履约' | '余量预警' | '待排车' | '已完结'
  warehouse: string
  owner: string
  contractQty: number
  deliveredQty: number
  remainingQty: number
  unitPrice: number
  deliveryDate: string
  updatedAt: string
}

const ROWS: ContractRow[] = [
  { id: '1', code: 'CT-2026-0101', customer: '塔斯汀', product: '黄维艺 25kg', status: '正常履约', warehouse: '上海奉贤仓', owner: '林知行', contractQty: 120, deliveredQty: 84, remainingQty: 36, unitPrice: 18500, deliveryDate: '2026-12-18', updatedAt: '2026-12-01 14:20' },
  { id: '2', code: 'CT-2026-0102', customer: '茶颜悦色', product: '紫维艺 20kg', status: '余量预警', warehouse: '长沙雨花仓', owner: '周明远', contractQty: 80, deliveredQty: 72, remainingQty: 8, unitPrice: 21400, deliveryDate: '2026-12-10', updatedAt: '2026-12-01 16:05' },
  { id: '3', code: 'CT-2026-0103', customer: '霸王茶姬', product: '无水黄油 25kg', status: '待排车', warehouse: '上海奉贤仓', owner: '林知行', contractQty: 200, deliveredQty: 120, remainingQty: 80, unitPrice: 24200, deliveryDate: '2026-12-15', updatedAt: '2026-12-01 11:45' },
  { id: '4', code: 'CT-2026-0104', customer: '塔斯汀', product: '含盐黄油 25kg', status: '正常履约', warehouse: '成都双流仓', owner: '陈思琪', contractQty: 150, deliveredQty: 90, remainingQty: 60, unitPrice: 19200, deliveryDate: '2026-12-22', updatedAt: '2026-11-30 18:10' },
  { id: '5', code: 'CT-2026-0105', customer: '古茗', product: '黄维艺 25kg', status: '余量预警', warehouse: '杭州萧山仓', owner: '周明远', contractQty: 100, deliveredQty: 91, remainingQty: 9, unitPrice: 18300, deliveryDate: '2026-12-08', updatedAt: '2026-12-01 09:30' },
  { id: '6', code: 'CT-2026-0106', customer: '茶颜悦色', product: '无水黄油 25kg', status: '已完结', warehouse: '长沙雨花仓', owner: '林知行', contractQty: 60, deliveredQty: 60, remainingQty: 0, unitPrice: 24000, deliveryDate: '2026-11-28', updatedAt: '2026-11-29 10:00' },
  { id: '7', code: 'CT-2026-0107', customer: '霸王茶姬', product: '紫维艺 20kg', status: '正常履约', warehouse: '上海奉贤仓', owner: '陈思琪', contractQty: 180, deliveredQty: 105, remainingQty: 75, unitPrice: 21500, deliveryDate: '2026-12-25', updatedAt: '2026-12-01 15:40' },
  { id: '8', code: 'CT-2026-0108', customer: '古茗', product: '含盐黄油 25kg', status: '待排车', warehouse: '杭州萧山仓', owner: '林知行', contractQty: 90, deliveredQty: 40, remainingQty: 50, unitPrice: 19400, deliveryDate: '2026-12-12', updatedAt: '2026-12-01 13:15' },
]

const COLUMNS: DataTableColumn<ContractRow>[] = [
  { key: 'code', title: '合同编号', width: 'identity', required: true, pixelWidth: 148, render: (r) => <strong>{r.code}</strong> },
  { key: 'customer', title: '客户名称', width: 'content', filterType: 'enum', pixelWidth: 128, render: (r) => r.customer },
  { key: 'product', title: '产品规格', width: 'wide-content', filterType: 'enum', pixelWidth: 168, render: (r) => r.product },
  {
    key: 'status',
    title: '履约状态',
    width: 'status',
    filterType: 'enum',
    pixelWidth: 118,
    render: (r) => (
      <StatusBadge
        tone={r.status === '正常履约' ? 'ok' : r.status === '余量预警' ? 'danger' : r.status === '待排车' ? 'warn' : 'muted'}
      >
        {r.status}
      </StatusBadge>
    ),
  },
  { key: 'warehouse', title: '发货仓库', width: 'content', filterType: 'enum', pixelWidth: 132, render: (r) => r.warehouse },
  { key: 'owner', title: '负责人', width: 'content', filterType: 'enum', pixelWidth: 104, render: (r) => r.owner },
  { key: 'contractQty', title: '合同数量(吨)', width: 'quantity', numeric: true, pixelWidth: 124, render: (r) => r.contractQty.toLocaleString('zh-CN') },
  { key: 'deliveredQty', title: '已发数量(吨)', width: 'quantity', numeric: true, pixelWidth: 124, render: (r) => r.deliveredQty.toLocaleString('zh-CN') },
  { key: 'remainingQty', title: '剩余数量(吨)', width: 'quantity', numeric: true, pixelWidth: 124, render: (r) => r.remainingQty.toLocaleString('zh-CN') },
  { key: 'unitPrice', title: '含税单价', width: 'amount', numeric: true, pixelWidth: 124, render: (r) => `¥${r.unitPrice.toLocaleString('zh-CN')}` },
  { key: 'deliveryDate', title: '交货截止', width: 'date', filterType: 'date', pixelWidth: 128, render: (r) => r.deliveryDate },
  { key: 'updatedAt', title: '最近更新', width: 'date', pixelWidth: 148, render: (r) => r.updatedAt },
]

const PRESET_VIEWS: TableViewPresetInput[] = [
  {
    id: 'default',
    name: '全部合同',
    config: {
      frozenCols: ['code'],
    },
  },
  {
    id: 'warning',
    name: '余量预警监控',
    config: {
      filters: [{ id: 'p1', field: 'status', op: 'eq', value: '余量预警' }],
      sorts: [{ field: 'remainingQty', direction: 'asc' }],
      frozenCols: ['code', 'customer'],
    },
  },
  {
    id: 'by-customer',
    name: '按客户分组履约',
    config: {
      groupBy: 'customer',
      sorts: [{ field: 'remainingQty', direction: 'desc' }],
      frozenCols: ['code'],
    },
  },
]

function TableViewsHarness() {
  const [scheme, setScheme] = useState<'light' | 'dark'>('light')
  const [inlineEditing, setInlineEditing] = useState(false)
  const adapter = useMemo(
    () => createLocalStorageTableViewAdapter({ userId: 'demo-lin', userLabel: '林知行' }),
    [],
  )

  document.documentElement.dataset.theme = 'turquoise'
  document.documentElement.dataset.scheme = scheme

  return (
    <TableViewProvider adapter={adapter}>
      <div style={{ padding: 20, display: 'grid', gap: 20, maxWidth: 1360, margin: '0 auto', background: 'var(--color-app-bg)', minHeight: '100vh' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h1 style={{ margin: 0, fontSize: 16 }}>Trada @trada/ui DataTable · 方案 03 飞书风格紧凑控台实机核验</h1>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="secondary" onClick={() => setInlineEditing((v) => !v)}>
              {inlineEditing ? '退出行内编辑锁定' : '模拟行内编辑锁定'}
            </Button>
            <Button variant="secondary" onClick={() => setScheme((s) => (s === 'light' ? 'dark' : 'light'))}>
              切换{scheme === 'light' ? '深色' : '浅色'}模式
            </Button>
          </div>
        </div>

        <section>
          <h2 style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--color-text-secondary)' }}>
            主台账完整态（viewMode="full"）
          </h2>
          <DataTable
            ariaLabel="合同履约主台账"
            columns={COLUMNS}
            presetViews={PRESET_VIEWS}
            resizable
            rows={ROWS}
            tableId="preview.pacta.contracts"
            viewMode="full"
            viewProtection={{ inlineEditing }}
          />
        </section>

        <section>
          <h2 style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--color-text-secondary)' }}>
            子表紧凑态（viewMode="compact"）
          </h2>
          <DataTable
            ariaLabel="合同关联明细子表"
            columns={COLUMNS.slice(0, 8)}
            presetViews={[{ id: 'default', name: '全部明细' }]}
            rows={ROWS.slice(0, 4)}
            tableId="preview.pacta.subtable"
            viewMode="compact"
          />
        </section>
      </div>
    </TableViewProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TableViewsHarness />
  </StrictMode>,
)
