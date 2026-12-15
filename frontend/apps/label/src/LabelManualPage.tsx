import { useMemo } from 'react'
import {
  FileText,
  Grid2x2,
  Layers,
  LayoutPanelLeft,
  Printer,
  ShieldAlert,
  Workflow,
} from 'lucide-react'
import {
  ManualFlowDiagram,
  ManualFormulaBar,
  ManualRuleContrast,
  ManualStepStrip,
  ManualUiAnatomy,
  VisualManualPage,
  type ManualAnatomyAnnotation,
  type ManualDefaultTabKey,
  type ManualFlowColumn,
  type ManualFormulaToken,
  type ManualRuleContrastItem,
  type ManualStepItem,
  type VisualManualTab,
} from '@trada/ui/visualManual'

export interface LabelManualPageProps {
  activeTab: ManualDefaultTabKey
  onTabChange: (tab: ManualDefaultTabKey) => void
  onNavigateEditor: () => void
}

const ANATOMY_ANNOTATIONS: readonly ManualAnatomyAnnotation[] = [
  {
    id: 'layout-toolbar',
    zone: 1,
    title: '顶部版式规格栏与主操作',
    badge: 'A4 毫米参数',
    summary: '配置 A4 纵向/横向、行列网格、文字比例、四边留白、标签间距、边框与裁切参考线；右上角提供保存模板与打印/导出 PDF 主按钮。',
  },
  {
    id: 'preview-canvas',
    zone: 2,
    title: '左侧 1:1 毫米级 A4 实时预览画布',
    badge: '白底黑字',
    summary: '严格按物理毫米尺寸渲染白底黑字纸面，内置裁切参考线示意与文字超框实时告警；窄屏顶部支持「上下同览 / 仅编辑 / 仅预览」切换。',
  },
  {
    id: 'sample-editor',
    zone: 3,
    title: '右侧 390px 样品与字段编辑区',
    badge: 'Folio 联动',
    summary: '切换「每张不同」或「相同内容密铺」模式，增删或批量复制样品，选用 Folio 主体与联系人资料，并支持字段上下排序与增删。',
  },
  {
    id: 'print-footer',
    zone: 4,
    title: '页数统计与打印前校验',
    badge: '安全阻断',
    summary: '实时显示总张数与总页数；点击打印时自动重读 Folio 版本并校验 3 mm 裁切空间与超框状态，确认无误后按 100% 实际大小输出。',
  },
]

const FORMULA_TOKENS: readonly ManualFormulaToken[] = [
  { id: 'crop-on', kind: 'operand', label: '开启裁切参考线', tone: 'brand' },
  { id: 'arrow', kind: 'operator', label: '→' },
  { id: 'margin', kind: 'operand', label: '四边页边距 ≥ 3 mm' },
  { id: 'plus', kind: 'operator', label: '+' },
  { id: 'gap', kind: 'operand', label: '行列标签间距 ≥ 3 mm' },
  { id: 'eq', kind: 'operator', label: '=' },
  { id: 'allow', kind: 'result', label: '允许打印', sublabel: '正式纸面自动隐藏参考线', tone: 'ok' },
]

const RULE_ITEMS: readonly ManualRuleContrastItem[] = [
  {
    id: 'crop-safe-zone',
    doTitle: '开启裁切参考线后一键补齐 3 mm 安全区',
    doDetail: '若四边留白或标签间距不足 3 mm，点击工具栏「留出裁切空间」即可自动补足至合规尺寸。',
    dontTitle: '留白或间距小于 3 mm 或文字超框时强行打印',
    dontDetail: '出现裁切空间不足或标签文字超出边框时，系统原位告警并阻断打印，防止切坏文字。',
  },
  {
    id: 'folio-and-expiry',
    doTitle: '打印前同步 Folio 最新主体与联系人资料',
    doDetail: '提示所选 Folio 资料有新版时，点击「更新所选资料」同步；手动改字则自动转为自定义文本。',
    dontTitle: '生产日期留空时期望自动推算或补零到期日',
    dontDetail: '生产日期未填时系统严格保持到期日为空，绝不凭空猜测补零，避免印出错误质检日期。',
  },
  {
    id: 'print-scale',
    doTitle: '保存常用版式模板并保持 100% 实际大小打印',
    doDetail: '常用版式点击「保存」按个人账号留存；系统打印对话框须选 A4、实际大小（100%）并关闭页眉页脚。',
    dontTitle: '在浏览器打印设置中开启「适应纸张」缩放',
    dontDetail: '开启自动缩放会破坏 1:1 毫米级尺寸，导致整页标签缩水且无法对齐模切底纸。',
  },
]

const QUICK_TIPS: readonly ManualStepItem[] = [
  {
    id: 'tip-layout',
    step: '01',
    title: '先定网格再复制样品',
    detail: '调好 A4 方向、行列数与留白后观察左侧实时预览，确认不超框再批量复制多份样品。',
  },
  {
    id: 'tip-folio',
    step: '02',
    title: '主体与联系人优先选 Folio',
    detail: '直接引用 Folio 我方主体、生产商或联系人可自动校验更新，手工修改文字后自动转为自定义内容。',
  },
  {
    id: 'tip-print',
    step: '03',
    title: '100% 无缩放输出 PDF 或直打',
    detail: '打印弹窗内可选择「另存为 PDF」归档，正式纸面会自动隐藏裁切参考线，草稿不会丢失。',
  },
]

export function LabelManualPage({
  activeTab,
  onTabChange,
  onNavigateEditor,
}: LabelManualPageProps) {
  const flowColumns = useMemo<readonly ManualFlowColumn[]>(
    () => [
      {
        id: 'step-layout',
        title: '第一步：版式',
        nodes: [
          {
            id: 'label-layout',
            step: '01',
            title: '设定 A4 版式',
            icon: <Grid2x2 aria-hidden="true" size={14} />,
            role: '物理规格',
            summary: '选定 A4 纵向或横向、行列网格、四边留白、标签间距，以及边框样式与裁切参考线。',
            artifact: 'A4 毫米网格',
            kind: 'interactive',
            actionLabel: '前往编辑',
            onSelect: onNavigateEditor,
          },
        ],
      },
      {
        id: 'step-mode',
        title: '第二步：模式',
        nodes: [
          {
            id: 'label-mode',
            step: '02',
            title: '选择填充模式',
            icon: <Layers aria-hidden="true" size={14} />,
            role: '内容策略',
            summary: '按需切换「相同内容密铺（1–500 张）」或「每张不同（最多 50 份样品）」。',
            artifact: '密铺 / 多样品',
            kind: 'interactive',
            actionLabel: '前往编辑',
            onSelect: onNavigateEditor,
          },
        ],
      },
      {
        id: 'step-fields',
        title: '第三步：字段',
        nodes: [
          {
            id: 'label-fields',
            step: '03',
            title: '编排标签字段',
            icon: <FileText aria-hidden="true" size={14} />,
            role: '资料与保质期',
            summary: '选用 Folio 我方主体、生产商或联系人，或添加自定义字段；填生产日期自动推算保质期。',
            artifact: 'Folio 联动',
            kind: 'interactive',
            actionLabel: '前往编辑',
            onSelect: onNavigateEditor,
          },
        ],
      },
      {
        id: 'step-print',
        title: '第四步：输出',
        nodes: [
          {
            id: 'label-print',
            step: '04',
            title: '排版校验 & 打印 PDF',
            icon: <Printer aria-hidden="true" size={14} />,
            role: '合规输出',
            summary: '实时检测文字超框、3 mm 裁切空间与 Folio 资料更新，1:1 毫米级输出标准 A4 打印件。',
            artifact: '1:1 标准 A4',
            kind: 'interactive',
            actionLabel: '返回画布',
            onSelect: onNavigateEditor,
          },
        ],
      },
    ],
    [onNavigateEditor],
  )

  const tabs = useMemo<readonly VisualManualTab<ManualDefaultTabKey>[]>(
    () => [
      {
        value: 'flow',
        label: '核心流程',
        icon: <Workflow aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualFlowDiagram
              title="标签排版与打印四步主干"
              ariaLabel="Label 核心业务流程图"
              columns={flowColumns}
            />
            <ManualStepStrip
              title="高频实操口诀"
              ariaLabel="Label 实操口诀"
              steps={QUICK_TIPS}
            />
          </>
        ),
      },
      {
        value: 'anatomy',
        label: '界面图解',
        icon: <LayoutPanelLeft aria-hidden="true" size={14} />,
        content: (
          <ManualUiAnatomy
            preset="split-canvas"
            canvasDecoration="crop"
            stageIds={['step-layout', 'step-mode', 'step-fields', 'step-print']}
            title="双栏毫米级 A4 标签工作台"
            ariaLabel="Label 双栏毫米级 A4 标签工作台解剖图"
            annotations={ANATOMY_ANNOTATIONS}
          />
        ),
      },
      {
        value: 'rules',
        label: '规则与红线',
        icon: <ShieldAlert aria-hidden="true" size={14} />,
        content: (
          <>
            <ManualFormulaBar
              title="3 mm 裁切安全区准则"
              ariaLabel="3 mm 裁切安全区准则"
              tokens={FORMULA_TOKENS}
              note="提示：开启「显示裁切参考线」且留白或间距不足 3 mm 时，点击工具栏「留出裁切空间」可一键合规补齐。"
            />
            <ManualRuleContrast
              title="排版、资料联动与打印红线"
              ariaLabel="Label 规则与红线对比"
              items={RULE_ITEMS}
            />
          </>
        ),
      },
    ],
    [flowColumns],
  )

  return (
    <VisualManualPage<ManualDefaultTabKey>
      title="操作指南"
      label="Label 操作指南视图"
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={onTabChange}
    />
  )
}
