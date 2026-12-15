import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  Pin,
  Plus,
  Search,
  X,
  XCircle,
} from 'lucide-react'
import { ScrollArea } from './scrollArea'
import { Page } from './surfaces'
import { WorkspaceTabsPage, type WorkspaceTab } from './workspaceTabs'

/* -------------------------------------------------------------------------- */
/*  Shared helpers for Focus Accordion & Circled Numerals                     */
/* -------------------------------------------------------------------------- */

const CIRCLE_NUMERALS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'] as const

function circleNumeral(index: number): string {
  return CIRCLE_NUMERALS[index] ?? String(index + 1)
}

function buildBigrams(text: string): Set<string> {
  const normalized = text.replace(/[\s·・:：\-—/（）()「」《》、，。,.!?！？0-9a-zA-Z]+/g, '')
  const grams = new Set<string>()
  for (let i = 0; i < normalized.length - 1; i += 1) {
    grams.add(normalized.slice(i, i + 2))
  }
  // Also include ascii words (e.g., A4, PDF, Folio, Pacta, Stoka, OCR)
  const words = text.toLowerCase().match(/[a-z0-9]{2,}/g)
  if (words) {
    for (const w of words) grams.add(w)
  }
  return grams
}

function scoreTextAffinity(source: string, target: string): number {
  const src = buildBigrams(source)
  const tgt = buildBigrams(target)
  let score = 0
  for (const g of src) {
    if (tgt.has(g)) score += 1
  }
  return score
}

function parseStageLabel(rawTitle: string | undefined, index: number): {
  no: string
  shortTitle: string
  fullTitle: string
} {
  const no = String(index + 1).padStart(2, '0')
  const trimmed = (rawTitle ?? '').trim()
  const cleaned = trimmed
    .replace(/^\d{1,2}\s*[·・.、:-]\s*/, '')
    .replace(/^第[一二三四五六七八九十\d]+步[：:]\s*/, '')
    .trim()
  const shortTitle = cleaned || `阶段 ${no}`
  return {
    no,
    shortTitle,
    fullTitle: `${no} · ${shortTitle}`,
  }
}

interface ExtractedManualModel {
  flowTitle?: string
  stages: readonly ManualFocusStage[]
  anatomies: readonly ManualUiAnatomyProps[]
  flowStepStrips: readonly ManualStepStripProps[]
  ruleStepStrips: readonly ManualStepStripProps[]
  formulas: readonly ManualFormulaBarProps[]
  ruleContrasts: readonly ManualRuleContrastProps[]
  allRules: readonly ManualRuleContrastItem[]
}

interface ManualFocusStage {
  id: string
  index: number
  no: string
  shortTitle: string
  fullTitle: string
  nodes: readonly ManualFlowNode[]
  matchedFlowStep?: ManualStepItem
  matchedAnatomyIndices: readonly number[]
  matchedSpotIndex: number
  matchedRuleIndex: number
}

function collectManualPrimitives(
  node: ReactNode,
  sourceTabKey: string,
  bucket: {
    flowDiagrams: ManualFlowDiagramProps[]
    anatomies: ManualUiAnatomyProps[]
    flowStepStrips: ManualStepStripProps[]
    ruleStepStrips: ManualStepStripProps[]
    formulas: ManualFormulaBarProps[]
    ruleContrasts: ManualRuleContrastProps[]
  },
): void {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue
    const el = child as ReactElement<Record<string, unknown>>
    if (el.type === Fragment) {
      collectManualPrimitives(el.props.children as ReactNode, sourceTabKey, bucket)
      continue
    }
    if (el.type === ManualFlowDiagram) {
      bucket.flowDiagrams.push(el.props as unknown as ManualFlowDiagramProps)
      continue
    }
    if (el.type === ManualUiAnatomy) {
      bucket.anatomies.push(el.props as unknown as ManualUiAnatomyProps)
      continue
    }
    if (el.type === ManualStepStrip) {
      const props = el.props as unknown as ManualStepStripProps
      if (sourceTabKey === 'flow') bucket.flowStepStrips.push(props)
      else bucket.ruleStepStrips.push(props)
      continue
    }
    if (el.type === ManualFormulaBar) {
      bucket.formulas.push(el.props as unknown as ManualFormulaBarProps)
      continue
    }
    if (el.type === ManualRuleContrast) {
      bucket.ruleContrasts.push(el.props as unknown as ManualRuleContrastProps)
      continue
    }
    if (el.props.children) {
      collectManualPrimitives(el.props.children as ReactNode, sourceTabKey, bucket)
    }
  }
}

function extractManualFocusModel<TabKey extends string>(
  tabs: readonly VisualManualTab<TabKey>[],
): ExtractedManualModel {
  const bucket = {
    flowDiagrams: [] as ManualFlowDiagramProps[],
    anatomies: [] as ManualUiAnatomyProps[],
    flowStepStrips: [] as ManualStepStripProps[],
    ruleStepStrips: [] as ManualStepStripProps[],
    formulas: [] as ManualFormulaBarProps[],
    ruleContrasts: [] as ManualRuleContrastProps[],
  }

  for (const tab of tabs) {
    if (tab.content !== undefined) {
      collectManualPrimitives(tab.content, String(tab.value), bucket)
    }
  }

  const allColumns = bucket.flowDiagrams.flatMap((diagram) => diagram.columns)
  const allRules = bucket.ruleContrasts.flatMap((rc) => rc.items)
  const allFlowSteps = bucket.flowStepStrips.flatMap((strip) => strip.steps)
  const flowTitle = bucket.flowDiagrams[0]?.title

  // Strictly assign each UI anatomy to the stage(s) that genuinely own it.
  // Explicit `stageIds` takes priority; otherwise match against stage node module names
  // so unrelated stages (e.g. stage 01 archive) never leak another stage's workbench schematic.
  const stageAnatomyMap: number[][] = allColumns.map(() => [])
  bucket.anatomies.forEach((anatomy, aIdx) => {
    let owners: number[] = []
    if (anatomy.stageIds && anatomy.stageIds.length > 0) {
      const allowed = new Set(anatomy.stageIds)
      owners = allColumns
        .map((col, idx) => (allowed.has(col.id) ? idx : -1))
        .filter((idx) => idx >= 0)
    } else {
      const title = (anatomy.title ?? '').trim()
      if (title) {
        const directScores = allColumns.map((col, idx) => {
          const { shortTitle } = parseStageLabel(col.title, idx)
          let score = 0
          for (const node of col.nodes) {
            const segments = node.title
              .split(/[\s/／&、·・（）()]+/)
              .map((s) => s.trim())
              .filter((s) => s.length >= 2 && s !== '工作台' && s !== '基础资料')
            for (const seg of segments) {
              if (title.includes(seg)) {
                score += seg.length * 10
              }
            }
          }
          if (shortTitle.length >= 2 && title.includes(shortTitle)) {
            score += shortTitle.length * 6
          }
          return score
        })

        const maxDirect = Math.max(0, ...directScores)
        if (maxDirect > 0) {
          owners = directScores
            .map((score, idx) => (score === maxDirect ? idx : -1))
            .filter((idx) => idx >= 0)
        } else {
          const strippedTitle = title.replace(/工作台|多标签|纸面|双栏|结构|解剖图|界面/g, '').trim()
          const titleAffinity = allColumns.map((col, idx) => {
            const stageKeywords = [
              parseStageLabel(col.title, idx).shortTitle,
              ...col.nodes.map((n) => `${n.title} ${n.artifact ?? ''} ${n.summary}`),
            ].join(' ')
            return scoreTextAffinity(strippedTitle || title, stageKeywords)
          })
          const maxAff = Math.max(0, ...titleAffinity)
          if (maxAff >= 2) {
            const winners = titleAffinity
              .map((score, idx) => (score === maxAff ? idx : -1))
              .filter((idx) => idx >= 0)
            if (winners.length === 1) {
              owners = winners
            }
          }
          if (owners.length === 0 && bucket.anatomies.length === 1) {
            owners = allColumns.map((_, idx) => idx)
          }
        }
      }
    }

    for (const stageIdx of owners) {
      stageAnatomyMap[stageIdx]?.push(aIdx)
    }
  })

  const stages: ManualFocusStage[] = allColumns.map((column, index) => {
    const { no, shortTitle, fullTitle } = parseStageLabel(column.title, index)
    const stageText = [
      column.title ?? '',
      ...column.nodes.map((n) => `${n.title} ${n.role ?? ''} ${n.summary} ${n.artifact ?? ''}`),
    ].join(' ')

    let matchedFlowStep: ManualStepItem | undefined
    if (allFlowSteps.length > 0) {
      const defaultIdx = Math.min(
        allFlowSteps.length - 1,
        Math.floor((index * allFlowSteps.length) / Math.max(1, allColumns.length)),
      )
      let bestStepScore = -1
      let bestStepIdx = defaultIdx
      allFlowSteps.forEach((step, sIdx) => {
        const stepText = `${step.title} ${step.detail}`
        const slotBonus = sIdx === defaultIdx ? 0.5 : 0
        const score = scoreTextAffinity(stageText, stepText) + slotBonus
        if (score > bestStepScore) {
          bestStepScore = score
          bestStepIdx = sIdx
        }
      })
      matchedFlowStep = allFlowSteps[bestStepIdx]
    }

    const matchedAnatomyIndices = stageAnatomyMap[index] ?? []
    const primaryAnatomyIndex = matchedAnatomyIndices[0]
    const matchedAnatomy = primaryAnatomyIndex !== undefined
      ? bucket.anatomies[primaryAnatomyIndex]
      : undefined
    let matchedSpotIndex = 0
    if (matchedAnatomy && matchedAnatomy.annotations.length > 0) {
      let bestSpotScore = 0
      matchedAnatomy.annotations.forEach((ann, sIdx) => {
        const score = scoreTextAffinity(stageText, `${ann.title} ${ann.badge ?? ''} ${ann.summary}`)
        if (score > bestSpotScore) {
          bestSpotScore = score
          matchedSpotIndex = sIdx
        }
      })
      if (bestSpotScore === 0) {
        matchedSpotIndex = Math.min(index, matchedAnatomy.annotations.length - 1)
      }
    }

    let matchedRuleIndex = allRules.length > 0
      ? Math.floor((index * allRules.length) / Math.max(1, allColumns.length))
      : 0
    if (allRules.length > 1) {
      let bestRuleScore = -1
      allRules.forEach((rule, rIdx) => {
        const rText = `${rule.doTitle} ${rule.doDetail ?? ''} ${rule.dontTitle} ${rule.dontDetail ?? ''}`
        const slotBonus = rIdx === Math.floor((index * allRules.length) / Math.max(1, allColumns.length)) ? 0.5 : 0
        const score = scoreTextAffinity(stageText, rText) + slotBonus
        if (score > bestRuleScore) {
          bestRuleScore = score
          matchedRuleIndex = rIdx
        }
      })
    }

    return {
      id: column.id,
      index,
      no,
      shortTitle,
      fullTitle,
      nodes: column.nodes,
      matchedFlowStep,
      matchedAnatomyIndices,
      matchedSpotIndex,
      matchedRuleIndex,
    }
  })

  return {
    flowTitle,
    stages,
    anatomies: bucket.anatomies,
    flowStepStrips: bucket.flowStepStrips,
    ruleStepStrips: bucket.ruleStepStrips,
    formulas: bucket.formulas,
    ruleContrasts: bucket.ruleContrasts,
    allRules,
  }
}

/* -------------------------------------------------------------------------- */
/*  Primitive 1: VisualManualPage                                             */
/* -------------------------------------------------------------------------- */

export type ManualDefaultTabKey = 'flow' | 'anatomy' | 'rules'

export interface VisualManualTab<TabKey extends string = string> {
  value: TabKey
  label: string
  icon?: ReactNode
  /** Optional inline panel content; callers may also render panel content via `children`. */
  content?: ReactNode
}

export interface VisualManualPageProps<TabKey extends string = ManualDefaultTabKey> {
  title?: string
  label?: string
  tabs: readonly VisualManualTab<TabKey>[]
  activeTab?: TabKey
  defaultTab?: TabKey
  onTabChange?: (tab: TabKey) => void
  headerActions?: ReactNode
  actionsRef?: Ref<HTMLDivElement>
  className?: string
  children?: ReactNode
}

export function VisualManualPage<TabKey extends string = ManualDefaultTabKey>({
  title = '操作指南',
  label = '操作指南视图',
  tabs,
  activeTab,
  defaultTab,
  onTabChange,
  headerActions,
  actionsRef,
  className,
  children,
}: VisualManualPageProps<TabKey>) {
  const model = useMemo(() => extractManualFocusModel(tabs), [tabs])
  const useFocusAccordion = children === undefined && model.stages.length > 0

  // Fallback legacy tab state only when caller passes arbitrary custom panels without ManualFlowDiagram
  const fallbackTab = defaultTab ?? tabs[0]?.value
  const [internalTab, setInternalTab] = useState<TabKey | undefined>(fallbackTab)
  const resolvedTab = activeTab ?? internalTab ?? tabs[0]?.value

  const handleLegacyTabChange = useCallback((next: TabKey) => {
    if (activeTab === undefined) setInternalTab(next)
    onTabChange?.(next)
  }, [activeTab, onTabChange])

  const options = useMemo<readonly WorkspaceTab<TabKey>[]>(
    () => tabs.map((tab) => ({ value: tab.value, label: tab.label, icon: tab.icon })),
    [tabs],
  )

  const activeEntry = useMemo(
    () => tabs.find((tab) => tab.value === resolvedTab),
    [tabs, resolvedTab],
  )

  // Focus accordion state
  const initialTabKey = String(activeTab ?? defaultTab ?? '')
  const firstAnatomyStageIdx = useMemo(
    () => model.stages.findIndex((s) => s.matchedAnatomyIndices.length > 0),
    [model.stages],
  )
  const [activeStageIndex, setActiveStageIndex] = useState(() => (
    initialTabKey === 'anatomy' && firstAnatomyStageIdx >= 0 ? firstAnatomyStageIdx : 0
  ))
  const safeStageIndex = model.stages.length > 0
    ? Math.min(activeStageIndex, model.stages.length - 1)
    : 0
  const activeStage = model.stages[safeStageIndex]

  const [showAllAnatomies, setShowAllAnatomies] = useState<boolean>(
    initialTabKey === 'anatomy' && firstAnatomyStageIdx < 0,
  )
  const [selectedAnatomyIndex, setSelectedAnatomyIndex] = useState<number>(
    activeStage?.matchedAnatomyIndices[0] ?? 0,
  )
  const [activeSpotIndex, setActiveSpotIndex] = useState<number | null>(
    activeStage?.matchedSpotIndex ?? 0,
  )
  const [showAllRules, setShowAllRules] = useState<boolean>(
    initialTabKey === 'rules',
  )
  const [activeMechanismIdx, setActiveMechanismIdx] = useState<number>(0)
  const [activeMetaTabIdx, setActiveMetaTabIdx] = useState<number>(0)

  const selectStage = useCallback((nextIndex: number) => {
    const stage = model.stages[nextIndex]
    if (!stage) return
    setActiveStageIndex(nextIndex)
    setShowAllAnatomies(false)
    setSelectedAnatomyIndex(stage.matchedAnatomyIndices[0] ?? 0)
    setActiveSpotIndex(stage.matchedSpotIndex)
  }, [model.stages])

  useEffect(() => {
    const key = String(activeTab ?? '')
    if (key === 'rules') {
      setShowAllRules(true)
    } else if (key === 'anatomy') {
      if (firstAnatomyStageIdx >= 0) {
        selectStage(firstAnatomyStageIdx)
      } else {
        setShowAllAnatomies(true)
      }
    }
  }, [activeTab, firstAnatomyStageIdx, selectStage])

  useEffect(() => {
    if (!useFocusAccordion) return undefined
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target
        && (target.tagName === 'INPUT'
          || target.tagName === 'TEXTAREA'
          || target.tagName === 'SELECT'
          || target.isContentEditable)
      ) {
        return
      }
      if (event.key >= '1' && event.key <= '9') {
        const idx = Number(event.key) - 1
        if (idx >= 0 && idx < model.stages.length) {
          event.preventDefault()
          selectStage(idx)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [model.stages.length, selectStage, useFocusAccordion])

  if (!useFocusAccordion) {
    if (!resolvedTab) return null
    return (
      <WorkspaceTabsPage
        title={title}
        label={label}
        options={options}
        value={resolvedTab}
        onChange={handleLegacyTabChange}
        actions={headerActions}
        actionsRef={actionsRef}
      >
        <div className={['trada-manual', className].filter(Boolean).join(' ')}>
          {children !== undefined ? children : activeEntry?.content ?? null}
        </div>
      </WorkspaceTabsPage>
    )
  }

  const stageCount = model.stages.length
  const stageAnatomyIndices = activeStage?.matchedAnatomyIndices ?? []
  const selectableAnatomyIndices = useMemo(
    () => (showAllAnatomies ? model.anatomies.map((_, idx) => idx) : [...stageAnatomyIndices]),
    [model.anatomies, showAllAnatomies, stageAnatomyIndices],
  )
  const hasVisibleAnatomy = model.anatomies.length > 0 && selectableAnatomyIndices.length > 0
  const safeAnatomyIndex = hasVisibleAnatomy
    ? (selectableAnatomyIndices.includes(selectedAnatomyIndex)
      ? selectedAnatomyIndex
      : selectableAnatomyIndices[0])
    : -1
  const currentAnatomy = safeAnatomyIndex >= 0 ? model.anatomies[safeAnatomyIndex] : undefined
  const canToggleAllAnatomies = model.anatomies.length > 0
    && (showAllAnatomies || stageAnatomyIndices.length < model.anatomies.length)

  const ruleContrastMeta = model.ruleContrasts[0]
  const doHeader = ruleContrastMeta?.doHeader ?? '标准做法'
  const dontHeader = ruleContrastMeta?.dontHeader ?? '系统拦截 / 严禁做法'
  const ruleSectionTitle = ruleContrastMeta?.title ?? '标准做法与红线对照'
  const primaryRule = activeStage ? model.allRules[activeStage.matchedRuleIndex] : model.allRules[0]
  const visibleRules = showAllRules
    ? model.allRules
    : primaryRule ? [primaryRule] : []

  const primaryMechanismStrip = model.ruleStepStrips[0]
  const safeMechanismIdx = primaryMechanismStrip && primaryMechanismStrip.steps.length > 0
    ? Math.min(activeMechanismIdx, primaryMechanismStrip.steps.length - 1)
    : 0
  const activeMechanismStep = primaryMechanismStrip?.steps[safeMechanismIdx]

  const metaEntries = useMemo(() => {
    const entries: Array<
      | { kind: 'formula'; label: string; formula: ManualFormulaBarProps }
      | { kind: 'mechanism'; label: string; strip: ManualStepStripProps }
    > = []
    model.formulas.forEach((fm, idx) => {
      entries.push({ kind: 'formula', label: fm.title ?? `算式 ${idx + 1}`, formula: fm })
    })
    if (primaryMechanismStrip) {
      entries.push({
        kind: 'mechanism',
        label: primaryMechanismStrip.title ?? '核心机制',
        strip: primaryMechanismStrip,
      })
    }
    return entries
  }, [model.formulas, primaryMechanismStrip])

  const safeMetaTabIdx = metaEntries.length > 0
    ? Math.min(activeMetaTabIdx, metaEntries.length - 1)
    : 0
  const activeMetaEntry = metaEntries[safeMetaTabIdx]

  const railWidthPx = stageCount <= 3 ? 116 : stageCount === 4 ? 108 : stageCount === 5 ? 102 : 96
  const stripStyle = {
    ['--manual-rail-w' as string]: `${railWidthPx}px`,
  } as CSSProperties

  return (
    <Page title={title} className="trada-manual-page">
      <div
        aria-label={label}
        data-manual-layout="focus-accordion"
        className={['trada-manual-focus', className].filter(Boolean).join(' ')}
      >
        <header className="trada-manual-focus__header">
          <div className="trada-manual-focus__header-left">
            <div className="trada-manual-focus__title-row">
              <h2 className="trada-manual-focus__heading">{title}</h2>
              {model.flowTitle ? (
                <span className="trada-manual-focus__badge">{model.flowTitle}</span>
              ) : null}
            </div>
            <p className="trada-manual-focus__sub">
              点选阶段展开完整操作清单、专属界面图解与防错红线
            </p>
          </div>

          <div className="trada-manual-focus__header-right">
            <span className="trada-manual-focus__kbd-hint" aria-label={`按数字键 1 到 ${stageCount} 切换阶段`}>
              <span>键</span>
              <kbd className="trada-manual-kbd">1</kbd>
              <span>–</span>
              <kbd className="trada-manual-kbd">{stageCount}</kbd>
              <span>切阶段</span>
            </span>
            {headerActions || actionsRef ? (
              <div ref={actionsRef} className="trada-manual-focus__actions">
                {headerActions}
              </div>
            ) : null}
          </div>
        </header>

        <section
          className="trada-manual-strip"
          style={stripStyle}
          aria-label={`${stageCount} 阶段操作指南手风琴`}
        >
          {model.stages.map((stage) => {
            const isActive = stage.index === safeStageIndex

            return (
              <article
                key={stage.id}
                className="trada-manual-col"
                data-active={isActive ? 'true' : 'false'}
                data-manual-stage={stage.index}
                data-manual-stage-id={stage.id}
              >
                {!isActive ? (
                  <div
                    className="trada-manual-rail"
                    role="button"
                    tabIndex={0}
                    aria-expanded="false"
                    aria-label={`展开阶段 ${stage.fullTitle}`}
                    onClick={() => selectStage(stage.index)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        selectStage(stage.index)
                      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                        event.preventDefault()
                        selectStage((stage.index + 1) % stageCount)
                      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                        event.preventDefault()
                        selectStage((stage.index - 1 + stageCount) % stageCount)
                      }
                    }}
                  >
                    <div className="trada-manual-rail__head">
                      <div className="trada-manual-rail__head-top">
                        <span className="trada-manual-step-badge">{stage.no}</span>
                        <span className="trada-manual-rail__expand" aria-hidden="true">展开</span>
                      </div>
                      <span className="trada-manual-rail__title" title={stage.shortTitle}>
                        {stage.shortTitle}
                      </span>
                    </div>

                    <div className="trada-manual-rail__pills">
                      {stage.nodes.map((node) => (
                        <div key={node.id} className="trada-manual-rail__pill" title={`${node.step} ${node.title}`}>
                          <span className="trada-manual-rail__pill-step">{node.step}</span>
                          <span className="trada-manual-rail__pill-name">{node.title}</span>
                        </div>
                      ))}
                    </div>

                    <div className="trada-manual-rail__foot">
                      <span className="trada-manual-rail__count">
                        {stage.nodes.length} 项节点
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="trada-manual-canvas">
                    <header className="trada-manual-stage__head">
                      <div className="trada-manual-stage__info">
                        <div className="trada-manual-stage__title-row">
                          <span className="trada-manual-step-badge">{stage.fullTitle}</span>
                          <h3 className="trada-manual-stage__subtitle">
                            本阶段操作核对清单（{stage.nodes.length} 步）
                          </h3>
                        </div>
                        {stage.matchedFlowStep ? (
                          <p className="trada-manual-stage__tip">
                            <span className="trada-manual-stage__tip-badge">
                              要领 · {stage.matchedFlowStep.title}
                            </span>
                            <span>{stage.matchedFlowStep.detail}</span>
                          </p>
                        ) : null}
                      </div>

                      {canToggleAllAnatomies ? (
                        <button
                          type="button"
                          aria-expanded={showAllAnatomies}
                          className="trada-manual-anatomy-toggle"
                          data-manual-anatomy-toggle="true"
                          onClick={() => {
                            setShowAllAnatomies((prev) => {
                              const next = !prev
                              if (next) {
                                setSelectedAnatomyIndex(stage.matchedAnatomyIndices[0] ?? 0)
                                setActiveSpotIndex(0)
                              } else {
                                setSelectedAnatomyIndex(stage.matchedAnatomyIndices[0] ?? 0)
                                setActiveSpotIndex(stage.matchedSpotIndex)
                              }
                              return next
                            })
                          }}
                        >
                          <span>
                            {showAllAnatomies
                              ? '收起全部界面图解'
                              : `查看全部界面图解 (${model.anatomies.length})`}
                          </span>
                          {showAllAnatomies
                            ? <ChevronUp aria-hidden="true" size={14} />
                            : <ChevronDown aria-hidden="true" size={14} />}
                        </button>
                      ) : null}
                    </header>

                    <section
                      aria-label={`${stage.fullTitle} 节点操作档案`}
                      className="trada-manual-ops"
                    >
                      {stage.nodes.map((node) => {
                        const isReadonly = node.kind === 'readonly' || !node.onSelect
                        return (
                          <div
                            key={node.id}
                            className={[
                              'trada-manual-op-card',
                              isReadonly ? 'trada-manual-op-card--readonly' : '',
                            ].filter(Boolean).join(' ')}
                            data-manual-op-card={node.id}
                          >
                            <div className="trada-manual-op-card__head">
                              <div className="trada-manual-op-card__ident">
                                <span className="trada-manual-op-card__step">{node.step}</span>
                                {node.icon ? (
                                  <span aria-hidden="true" className="trada-manual-op-card__icon">
                                    {node.icon}
                                  </span>
                                ) : null}
                                <strong className="trada-manual-op-card__title">{node.title}</strong>
                                {node.role ? (
                                  <span className="trada-manual-op-card__role">{node.role}</span>
                                ) : null}
                              </div>

                              {isReadonly ? (
                                <div
                                  data-flow-node-id={node.id}
                                  data-flow-node-kind="readonly"
                                  aria-disabled="true"
                                  title={node.summary}
                                  className="trada-manual-jump trada-manual-jump--readonly"
                                >
                                  <Lock aria-hidden="true" size={11} />
                                  <span>{node.actionLabel ?? '只读说明'}</span>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  data-flow-node-id={node.id}
                                  data-flow-node-kind="interactive"
                                  title={node.summary}
                                  className="trada-manual-jump trada-manual-jump--interactive"
                                  onClick={() => node.onSelect?.()}
                                >
                                  <span>{node.actionLabel ?? '前往模块'}</span>
                                  <ArrowUpRight aria-hidden="true" className="trada-manual-jump__arrow" size={13} />
                                </button>
                              )}
                            </div>

                            <p className="trada-manual-op-card__summary">{node.summary}</p>

                            {node.artifact ? (
                              <div className="trada-manual-op-card__foot">
                                <span className="trada-manual-op-card__artifact-lbl">交付凭证 / 产出</span>
                                <span className="trada-manual-op-card__artifact-val">{node.artifact}</span>
                              </div>
                            ) : null}
                          </div>
                        )
                      })}
                    </section>

                    {currentAnatomy ? (
                      <div className="trada-manual-stage__anatomy">
                        {selectableAnatomyIndices.length > 1 ? (
                          <div className="trada-manual-anatomy-switch" role="group" aria-label="切换工作台图解">
                            {selectableAnatomyIndices.map((aIdx) => {
                              const item = model.anatomies[aIdx]
                              if (!item) return null
                              const active = aIdx === safeAnatomyIndex
                              return (
                                <button
                                  key={item.title ?? `anatomy-${aIdx}`}
                                  type="button"
                                  aria-pressed={active}
                                  className={[
                                    'trada-manual-anatomy-switch__btn',
                                    active ? 'trada-manual-anatomy-switch__btn--active' : '',
                                  ].filter(Boolean).join(' ')}
                                  onClick={() => {
                                    setSelectedAnatomyIndex(aIdx)
                                    setActiveSpotIndex(0)
                                  }}
                                >
                                  {item.title ?? `界面图解 ${aIdx + 1}`}
                                </button>
                              )
                            })}
                          </div>
                        ) : null}

                        <ManualUiAnatomy
                          preset={currentAnatomy.preset}
                          annotations={currentAnatomy.annotations}
                          canvasDecoration={currentAnatomy.canvasDecoration}
                          title={selectableAnatomyIndices.length > 1 ? undefined : currentAnatomy.title}
                          ariaLabel={currentAnatomy.ariaLabel}
                          activeIndex={activeSpotIndex}
                          onActiveChange={setActiveSpotIndex}
                          className="trada-anatomy--embedded"
                        />
                      </div>
                    ) : null}

                    {activeMetaEntry ? (
                      <div className="trada-manual-stage__meta">
                        {metaEntries.length > 1 ? (
                          <div className="trada-manual-meta-tabs" role="group" aria-label="切换算式与规则机制">
                            {metaEntries.map((entry, mIdx) => (
                              <button
                                key={`${entry.kind}-${entry.label}-${mIdx}`}
                                type="button"
                                aria-pressed={mIdx === safeMetaTabIdx}
                                className={[
                                  'trada-manual-meta-tabs__btn',
                                  mIdx === safeMetaTabIdx ? 'trada-manual-meta-tabs__btn--active' : '',
                                ].filter(Boolean).join(' ')}
                                onClick={() => setActiveMetaTabIdx(mIdx)}
                              >
                                {entry.label}
                              </button>
                            ))}
                          </div>
                        ) : null}

                        {activeMetaEntry.kind === 'formula' ? (
                          <ManualFormulaBar
                            title={metaEntries.length > 1 ? undefined : activeMetaEntry.formula.title}
                            tokens={activeMetaEntry.formula.tokens}
                            note={activeMetaEntry.formula.note}
                            ariaLabel={activeMetaEntry.formula.ariaLabel}
                            className="trada-manual-formula--compact"
                          />
                        ) : (
                          <section
                            aria-label={activeMetaEntry.strip.ariaLabel ?? activeMetaEntry.strip.title ?? '核心机制说明'}
                            className="trada-manual-mechanisms"
                          >
                            <div className="trada-manual-mechanisms__row">
                              {metaEntries.length === 1 && activeMetaEntry.strip.title ? (
                                <span className="trada-manual-mechanisms__title">
                                  {activeMetaEntry.strip.title}
                                </span>
                              ) : null}
                              <div className="trada-manual-mechanisms__pills" role="group" aria-label={activeMetaEntry.strip.title ?? '核心机制'}>
                                {activeMetaEntry.strip.steps.map((step, sIdx) => {
                                  const isPicked = sIdx === safeMechanismIdx
                                  return (
                                    <button
                                      key={step.id ?? `${step.title}-${sIdx}`}
                                      type="button"
                                      aria-pressed={isPicked}
                                      className={[
                                        'trada-manual-mechanisms__pill',
                                        isPicked ? 'trada-manual-mechanisms__pill--active' : '',
                                      ].filter(Boolean).join(' ')}
                                      onClick={() => setActiveMechanismIdx(sIdx)}
                                    >
                                      <span className="trada-manual-mechanisms__step">
                                        {step.step ?? String(sIdx + 1).padStart(2, '0')}
                                      </span>
                                      <span>{step.title}</span>
                                    </button>
                                  )
                                })}
                              </div>
                            </div>
                            {activeMechanismStep?.detail ? (
                              <p className="trada-manual-mechanisms__detail">
                                {activeMechanismStep.detail}
                              </p>
                            ) : null}
                          </section>
                        )}
                      </div>
                    ) : null}

                    {visibleRules.length > 0 ? (
                      <section
                        aria-label={ruleContrastMeta?.ariaLabel ?? ruleSectionTitle}
                        className="trada-manual-stage__rules"
                      >
                        <div className="trada-manual-rules-bar">
                          <span className="trada-manual-rules-bar__title">{ruleSectionTitle}</span>
                          {model.allRules.length > 1 ? (
                            <button
                              type="button"
                              aria-expanded={showAllRules}
                              className="trada-manual-rules-bar__toggle"
                              onClick={() => setShowAllRules((prev) => !prev)}
                            >
                              <span>
                                {showAllRules
                                  ? '收起其余红线'
                                  : `展开全部 ${model.allRules.length} 条红线`}
                              </span>
                              {showAllRules
                                ? <ChevronUp aria-hidden="true" size={14} />
                                : <ChevronDown aria-hidden="true" size={14} />}
                            </button>
                          ) : null}
                        </div>

                        <div className="trada-manual-rules-stack">
                          {visibleRules.map((rule, rIdx) => (
                            <div
                              key={rule.id ?? `focus-rule-${rIdx}`}
                              className="trada-manual-dual-rule"
                            >
                              <div className="trada-manual-rule-card trada-manual-rule-card--ok">
                                <div className="trada-manual-rule-card__hdr">
                                  <span className="trada-manual-rule-card__label">
                                    <CheckCircle2 aria-hidden="true" size={14} />
                                    <span>{doHeader}</span>
                                  </span>
                                  <span className="trada-manual-rule-card__tag">合规通过</span>
                                </div>
                                <p className="trada-manual-rule-card__main">{rule.doTitle}</p>
                                {rule.doDetail ? (
                                  <p className="trada-manual-rule-card__sub">{rule.doDetail}</p>
                                ) : null}
                              </div>

                              <div className="trada-manual-rule-card trada-manual-rule-card--err">
                                <div className="trada-manual-rule-card__hdr">
                                  <span className="trada-manual-rule-card__label">
                                    <XCircle aria-hidden="true" size={14} />
                                    <span>{dontHeader}</span>
                                  </span>
                                  <span className="trada-manual-rule-card__tag">风控红线</span>
                                </div>
                                <p className="trada-manual-rule-card__main">{rule.dontTitle}</p>
                                {rule.dontDetail ? (
                                  <p className="trada-manual-rule-card__sub">{rule.dontDetail}</p>
                                ) : null}
                              </div>
                            </div>
                          ))}
                        </div>
                      </section>
                    ) : null}
                  </div>
                )}
              </article>
            )
          })}
        </section>
      </div>
    </Page>
  )
}

/* -------------------------------------------------------------------------- */
/*  Primitive 2: ManualFlowDiagram                                            */
/* -------------------------------------------------------------------------- */

export type ManualFlowNodeKind = 'interactive' | 'readonly'
export type ManualFlowEdgeTone = 'primary' | 'branch' | 'return'

export interface ManualFlowNode {
  id: string
  step: string
  title: string
  icon?: ReactNode
  role?: string
  summary: string
  artifact?: string
  kind?: ManualFlowNodeKind
  actionLabel?: string
  onSelect?: () => void
}

export interface ManualFlowColumn {
  id: string
  title?: string
  nodes: readonly ManualFlowNode[]
}

export interface ManualFlowEdge {
  id?: string
  from: string
  to: string
  tone?: ManualFlowEdgeTone
  label?: string
}

export interface ManualFlowDiagramProps {
  columns: readonly ManualFlowColumn[]
  edges?: readonly ManualFlowEdge[]
  title?: string
  ariaLabel?: string
  showLegend?: boolean
  className?: string
}

interface NodeBox {
  id: string
  columnIndex: number
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  cx: number
  cy: number
}

interface RoutedEdge {
  key: string
  d: string
  tone: ManualFlowEdgeTone
  label?: string
  labelX: number
  labelY: number
}

function buildDefaultEdges(columns: readonly ManualFlowColumn[]): ManualFlowEdge[] {
  const autoEdges: ManualFlowEdge[] = []
  for (let colIndex = 0; colIndex < columns.length - 1; colIndex += 1) {
    const currentNodes = columns[colIndex].nodes
    const nextNodes = columns[colIndex + 1].nodes
    if (currentNodes.length === 0 || nextNodes.length === 0) continue
    for (const source of currentNodes) {
      for (const target of nextNodes) {
        autoEdges.push({
          id: `${source.id}->${target.id}`,
          from: source.id,
          to: target.id,
          tone: 'primary',
        })
      }
    }
  }
  return autoEdges
}

function roundedOrthogonalPath(points: readonly [number, number][], radius = 10): string {
  if (points.length < 2) return ''
  if (points.length === 2) {
    return `M ${points[0][0]} ${points[0][1]} L ${points[1][0]} ${points[1][1]}`
  }
  const commands: string[] = [`M ${points[0][0]} ${points[0][1]}`]
  for (let i = 1; i < points.length - 1; i += 1) {
    const [px, py] = points[i - 1]
    const [cx, cy] = points[i]
    const [nx, ny] = points[i + 1]
    const v1x = cx - px
    const v1y = cy - py
    const v2x = nx - cx
    const v2y = ny - cy
    const len1 = Math.hypot(v1x, v1y)
    const len2 = Math.hypot(v2x, v2y)
    if (len1 === 0 || len2 === 0) {
      commands.push(`L ${cx} ${cy}`)
      continue
    }
    const r = Math.min(radius, len1 / 2, len2 / 2)
    const bx = cx - (v1x / len1) * r
    const by = cy - (v1y / len1) * r
    const ax = cx + (v2x / len2) * r
    const ay = cy + (v2y / len2) * r
    commands.push(`L ${bx} ${by} Q ${cx} ${cy} ${ax} ${ay}`)
  }
  const last = points[points.length - 1]
  commands.push(`L ${last[0]} ${last[1]}`)
  return commands.join(' ')
}

function computeRoutedEdges(
  boxes: Map<string, NodeBox>,
  edges: readonly ManualFlowEdge[],
  bounds: { top: number; bottom: number },
): RoutedEdge[] {
  const routed: RoutedEdge[] = []
  let topCorridorCount = 0
  let bottomCorridorCount = 0

  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index]
    const from = boxes.get(edge.from)
    const to = boxes.get(edge.to)
    if (!from || !to) continue

    const tone: ManualFlowEdgeTone = edge.tone ?? (to.columnIndex < from.columnIndex ? 'return' : 'primary')
    const key = edge.id ?? `${edge.from}-${edge.to}-${index}`
    const colDelta = to.columnIndex - from.columnIndex

    if (colDelta === 1 && tone !== 'return') {
      const sx = from.right + 1
      const sy = from.cy
      const tx = to.left - 3
      const ty = to.cy
      const mx = (sx + tx) / 2
      const d = Math.abs(sy - ty) < 3
        ? `M ${sx} ${sy} L ${tx} ${ty}`
        : `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`
      routed.push({
        key,
        d,
        tone,
        label: edge.label,
        labelX: mx,
        labelY: (sy + ty) / 2 - (Math.abs(sy - ty) < 3 ? 11 : 0),
      })
      continue
    }

    if (colDelta === 0) {
      const goingDown = to.cy >= from.cy
      const sx = from.cx
      const sy = goingDown ? from.bottom + 1 : from.top - 1
      const tx = to.cx
      const ty = goingDown ? to.top - 3 : to.bottom + 3
      routed.push({
        key,
        d: `M ${sx} ${sy} L ${tx} ${ty}`,
        tone,
        label: edge.label,
        labelX: sx + 12,
        labelY: (sy + ty) / 2,
      })
      continue
    }

    if (colDelta > 1 && tone !== 'return') {
      const corridorY = bounds.top - 18 - topCorridorCount * 16
      topCorridorCount += 1
      const sx = from.cx
      const sy = from.top - 1
      const tx = to.cx
      const ty = to.top - 3
      const d = roundedOrthogonalPath([
        [sx, sy],
        [sx, corridorY],
        [tx, corridorY],
        [tx, ty],
      ], 10)
      routed.push({
        key,
        d,
        tone,
        label: edge.label,
        labelX: (sx + tx) / 2,
        labelY: corridorY - 8,
      })
      continue
    }

    // Return or backward edge routes cleanly below all cards.
    const corridorY = bounds.bottom + 28 + bottomCorridorCount * 22
    bottomCorridorCount += 1
    const sx = from.cx
    const sy = from.bottom + 1
    const tx = to.cx
    const ty = to.bottom + 3
    const d = roundedOrthogonalPath([
      [sx, sy],
      [sx, corridorY],
      [tx, corridorY],
      [tx, ty],
    ], 10)
    routed.push({
      key,
      d,
      tone,
      label: edge.label,
      labelX: (sx + tx) / 2,
      labelY: corridorY,
    })
  }

  return routed
}

export function ManualFlowDiagram({
  columns,
  edges,
  title,
  ariaLabel = '核心业务流程图',
  showLegend = true,
  className,
}: ManualFlowDiagramProps) {
  const uid = useId().replaceAll(':', '')
  const canvasRef = useRef<HTMLDivElement>(null)
  const nodeElementsRef = useRef<Map<string, HTMLElement>>(new Map())
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 })
  const [routedEdges, setRoutedEdges] = useState<RoutedEdge[]>([])
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)

  const resolvedEdges = useMemo(
    () => (edges !== undefined ? edges : buildDefaultEdges(columns)),
    [columns, edges],
  )

  const hasSkipForward = useMemo(() => {
    const colById = new Map<string, number>()
    columns.forEach((col, ci) => col.nodes.forEach((n) => colById.set(n.id, ci)))
    return resolvedEdges.some((edge) => {
      const f = colById.get(edge.from)
      const t = colById.get(edge.to)
      return f !== undefined && t !== undefined && t - f > 1 && edge.tone !== 'return'
    })
  }, [columns, resolvedEdges])

  const hasReturnEdge = useMemo(() => {
    const colById = new Map<string, number>()
    columns.forEach((col, ci) => col.nodes.forEach((n) => colById.set(n.id, ci)))
    return resolvedEdges.some((edge) => {
      const f = colById.get(edge.from)
      const t = colById.get(edge.to)
      return edge.tone === 'return' || (f !== undefined && t !== undefined && t < f)
    })
  }, [columns, resolvedEdges])

  const hasAdjacentLabels = useMemo(() => {
    const colById = new Map<string, number>()
    columns.forEach((col, ci) => col.nodes.forEach((n) => colById.set(n.id, ci)))
    return resolvedEdges.some((edge) => {
      if (!edge.label) return false
      const f = colById.get(edge.from)
      const t = colById.get(edge.to)
      return f !== undefined && t !== undefined && t - f === 1 && edge.tone !== 'return'
    })
  }, [columns, resolvedEdges])

  const measureEdges = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const canvasRect = canvas.getBoundingClientRect()
    const width = Math.round(canvas.scrollWidth || canvasRect.width)
    const height = Math.round(canvas.scrollHeight || canvasRect.height)
    const boxes = new Map<string, NodeBox>()
    let minTop = Number.POSITIVE_INFINITY
    let maxBottom = 0

    columns.forEach((col, columnIndex) => {
      for (const node of col.nodes) {
        const element = nodeElementsRef.current.get(node.id)
        if (!element) continue
        const rect = element.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        const left = rect.left - canvasRect.left
        const top = rect.top - canvasRect.top
        const right = left + rect.width
        const bottom = top + rect.height
        minTop = Math.min(minTop, top)
        maxBottom = Math.max(maxBottom, bottom)
        boxes.set(node.id, {
          id: node.id,
          columnIndex,
          left,
          top,
          right,
          bottom,
          width: rect.width,
          height: rect.height,
          cx: left + rect.width / 2,
          cy: top + rect.height / 2,
        })
      }
    })

    setCanvasSize({ width, height })
    if (boxes.size === 0 || !Number.isFinite(minTop)) {
      setRoutedEdges([])
      return
    }
    setRoutedEdges(computeRoutedEdges(boxes, resolvedEdges, { top: minTop, bottom: maxBottom }))
  }, [columns, resolvedEdges])

  useLayoutEffect(() => {
    measureEdges()
  }, [measureEdges])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === 'undefined') return undefined
    let frameId: number | null = null
    const schedule = () => {
      if (frameId !== null) return
      frameId = window.requestAnimationFrame(() => {
        frameId = null
        measureEdges()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(canvas)
    for (const element of nodeElementsRef.current.values()) observer.observe(element)
    window.addEventListener('resize', schedule)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      if (frameId !== null) window.cancelAnimationFrame(frameId)
    }
  }, [measureEdges, columns])

  const setNodeRef = useCallback((id: string) => (element: HTMLElement | null) => {
    if (element) nodeElementsRef.current.set(id, element)
    else nodeElementsRef.current.delete(id)
  }, [])

  const canvasStyle = useMemo<CSSProperties>(() => ({
    ['--manual-flow-cols' as string]: String(Math.max(1, columns.length)),
    ['--manual-flow-gap' as string]: hasAdjacentLabels ? '54px' : '38px',
  }), [columns.length, hasAdjacentLabels])

  const markerPrimaryId = `trada-flow-arrow-primary-${uid}`
  const markerBranchId = `trada-flow-arrow-branch-${uid}`

  return (
    <section
      aria-label={ariaLabel}
      className={['trada-manual-flow', className].filter(Boolean).join(' ')}
    >
      {title || showLegend ? (
        <div className="trada-manual-flow__bar">
          {title ? <h2 className="trada-manual-section-title">{title}</h2> : <span />}
          {showLegend ? (
            <div className="trada-manual-flow__legend" aria-hidden="true">
              <span className="trada-manual-flow__legend-item">
                <span className="trada-manual-flow__legend-line trada-manual-flow__legend-line--primary" />
                主干流转
              </span>
              <span className="trada-manual-flow__legend-item">
                <span className="trada-manual-flow__legend-line trada-manual-flow__legend-line--branch" />
                并行 / 回退支路
              </span>
              <span className="trada-manual-flow__legend-item">
                <span className="trada-manual-flow__legend-chip" />
                点击节点直达模块
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <ScrollArea
        className="trada-manual-flow__scroll"
        viewportClassName="trada-manual-flow__viewport"
      >
        <div
          ref={canvasRef}
          className={[
            'trada-manual-flow__canvas',
            hasSkipForward ? 'trada-manual-flow__canvas--pad-top' : '',
            hasReturnEdge ? 'trada-manual-flow__canvas--pad-bottom' : '',
          ].filter(Boolean).join(' ')}
          style={canvasStyle}
        >
          <svg
            aria-hidden="true"
            className="trada-manual-flow__svg"
            width={canvasSize.width || '100%'}
            height={canvasSize.height || '100%'}
          >
            <defs>
              <marker
                id={markerPrimaryId}
                markerWidth="8"
                markerHeight="8"
                refX="6.5"
                refY="4"
                orient="auto"
                markerUnits="userSpaceOnUse"
              >
                <path d="M 1 1.2 L 7 4 L 1 6.8 z" className="trada-manual-flow__marker-primary" />
              </marker>
              <marker
                id={markerBranchId}
                markerWidth="8"
                markerHeight="8"
                refX="6.5"
                refY="4"
                orient="auto"
                markerUnits="userSpaceOnUse"
              >
                <path d="M 1 1.2 L 7 4 L 1 6.8 z" className="trada-manual-flow__marker-branch" />
              </marker>
            </defs>

            {routedEdges.map((edge) => {
              const isPrimary = edge.tone === 'primary'
              const isRelated = hoveredNodeId !== null
                && resolvedEdges.some(
                  (raw, i) => (raw.id ?? `${raw.from}-${raw.to}-${i}`) === edge.key
                    && (raw.from === hoveredNodeId || raw.to === hoveredNodeId),
                )
              return (
                <g
                  key={edge.key}
                  className={[
                    'trada-manual-flow__edge-group',
                    isRelated ? 'trada-manual-flow__edge-group--active' : '',
                  ].filter(Boolean).join(' ')}
                >
                  <path
                    d={edge.d}
                    className={[
                      'trada-manual-flow__edge',
                      isPrimary ? 'trada-manual-flow__edge--primary' : 'trada-manual-flow__edge--dashed',
                    ].filter(Boolean).join(' ')}
                    markerEnd={`url(#${isPrimary ? markerPrimaryId : markerBranchId})`}
                  />
                </g>
              )
            })}
          </svg>

          {routedEdges.some((edge) => edge.label) ? (
            <svg
              aria-hidden="true"
              className="trada-manual-flow__svg trada-manual-flow__svg--labels"
              width={canvasSize.width || '100%'}
              height={canvasSize.height || '100%'}
            >
              {routedEdges.filter((edge) => edge.label).map((edge) => {
                const label = edge.label as string
                const pillWidth = Math.max(44, label.length * 13 + 14)
                return (
                  <g key={`${edge.key}-label`} transform={`translate(${edge.labelX}, ${edge.labelY})`}>
                    <rect
                      x={-pillWidth / 2}
                      y={-10}
                      width={pillWidth}
                      height={20}
                      rx={4}
                      className="trada-manual-flow__edge-label-bg"
                    />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="trada-manual-flow__edge-label-text"
                    >
                      {label}
                    </text>
                  </g>
                )
              })}
            </svg>
          ) : null}

          <div className="trada-manual-flow__columns">
            {columns.map((column) => (
              <div key={column.id} className="trada-manual-flow__column">
                {column.title ? (
                  <div className="trada-manual-flow__col-title">{column.title}</div>
                ) : null}
                <div className="trada-manual-flow__stack">
                  {column.nodes.map((node) => {
                    const isReadonly = node.kind === 'readonly' || !node.onSelect
                    const footerAction = isReadonly
                      ? (node.actionLabel ?? '只读说明')
                      : (node.actionLabel ?? '前往')

                    const inner = (
                      <>
                        <div className="trada-manual-node__meta">
                          <span className="trada-manual-node__step">{node.step}</span>
                          {node.role ? (
                            <span className="trada-manual-node__role">{node.role}</span>
                          ) : null}
                        </div>
                        <div className="trada-manual-node__title-wrap">
                          {node.icon ? (
                            <span aria-hidden="true" className="trada-manual-node__icon">
                              {node.icon}
                            </span>
                          ) : null}
                          <span className="trada-manual-node__title">{node.title}</span>
                        </div>
                        <p className="trada-manual-node__summary">{node.summary}</p>
                        <div className="trada-manual-node__foot">
                          <span className="trada-manual-node__artifact">
                            {node.artifact ?? ''}
                          </span>
                          <span className="trada-manual-node__cta">
                            {isReadonly ? (
                              <>
                                <Lock aria-hidden="true" size={11} />
                                <span>{footerAction}</span>
                              </>
                            ) : (
                              <>
                                <span>{footerAction}</span>
                                <ArrowRight aria-hidden="true" className="trada-manual-node__arrow" size={12} />
                              </>
                            )}
                          </span>
                        </div>
                      </>
                    )

                    if (isReadonly) {
                      return (
                        <div
                          key={node.id}
                          ref={setNodeRef(node.id)}
                          data-flow-node-id={node.id}
                          data-flow-node-kind="readonly"
                          aria-disabled="true"
                          className="trada-manual-node trada-manual-node--readonly"
                          onMouseEnter={() => setHoveredNodeId(node.id)}
                          onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                        >
                          {inner}
                        </div>
                      )
                    }

                    return (
                      <button
                        key={node.id}
                        ref={setNodeRef(node.id)}
                        type="button"
                        data-flow-node-id={node.id}
                        data-flow-node-kind="interactive"
                        className="trada-manual-node trada-manual-node--interactive"
                        onClick={() => node.onSelect?.()}
                        onMouseEnter={() => setHoveredNodeId(node.id)}
                        onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                        onFocus={() => setHoveredNodeId(node.id)}
                        onBlur={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                      >
                        {inner}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </ScrollArea>
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Primitive 3: ManualUiAnatomy                                              */
/* -------------------------------------------------------------------------- */

export type ManualAnatomyPreset =
  | 'table-drawer'
  | 'split-canvas'
  | 'tabs-queue-workbench'
  | 'matrix-dock'

export type ManualSplitCanvasDecoration = 'seal' | 'crop' | 'document'

export interface ManualAnatomyAnnotation {
  id?: string
  /** 1-based zone slot within the schematic preset (1..4). Defaults to array index + 1. */
  zone?: number
  title: string
  summary: string
  badge?: string
}

export interface ManualUiAnatomyProps {
  preset: ManualAnatomyPreset
  annotations: readonly ManualAnatomyAnnotation[]
  canvasDecoration?: ManualSplitCanvasDecoration
  /** Explicit flow column IDs (`ManualFlowColumn.id`) that own this anatomy in focus-accordion mode. */
  stageIds?: readonly string[]
  activeIndex?: number | null
  defaultActiveIndex?: number | null
  onActiveChange?: (index: number | null) => void
  title?: string
  ariaLabel?: string
  className?: string
}

interface ZoneBindProps {
  zoneSlot: number
  zoneToIndex: Map<number, number>
  activeIndex: number | null
  annotations: readonly ManualAnatomyAnnotation[]
  onActivate: (index: number) => void
  className: string
  children: ReactNode
}

function AnatomyZone({
  zoneSlot,
  zoneToIndex,
  activeIndex,
  annotations,
  onActivate,
  className,
  children,
}: ZoneBindProps) {
  const index = zoneToIndex.get(zoneSlot)
  const isMapped = index !== undefined
  const isActive = isMapped && activeIndex === index
  const annotation = isMapped ? annotations[index] : undefined

  return (
    <div
      data-anatomy-zone={zoneSlot}
      data-anatomy-active={isActive ? 'true' : 'false'}
      className={[
        'trada-anatomy__zone',
        className,
        isMapped ? 'trada-anatomy__zone--mapped' : '',
        isActive ? 'trada-anatomy__zone--active' : '',
      ].filter(Boolean).join(' ')}
      onMouseEnter={isMapped ? () => onActivate(index) : undefined}
      onClick={isMapped ? () => onActivate(index) : undefined}
    >
      {children}
      {isMapped && annotation ? (
        <button
          type="button"
          className={[
            'trada-anatomy__pin',
            isActive ? 'trada-anatomy__pin--active' : '',
          ].filter(Boolean).join(' ')}
          data-anatomy-pin={index}
          aria-pressed={isActive}
          aria-label={`第 ${index + 1} 区：${annotation.title}`}
          onMouseEnter={() => onActivate(index)}
          onFocus={() => onActivate(index)}
          onClick={(event) => {
            event.stopPropagation()
            onActivate(index)
          }}
        >
          {circleNumeral(index)}
        </button>
      ) : null}
    </div>
  )
}

function TableDrawerSchematic({
  zoneToIndex,
  activeIndex,
  annotations,
  onActivate,
}: Omit<ZoneBindProps, 'zoneSlot' | 'className' | 'children'>) {
  return (
    <div className="trada-anatomy__frame trada-anatomy__frame--table-drawer">
      <AnatomyZone
        zoneSlot={4}
        zoneToIndex={zoneToIndex}
        activeIndex={activeIndex}
        annotations={annotations}
        onActivate={onActivate}
        className="trada-anatomy__td-rail"
      >
        <div className="trada-sk-brand-mark" />
        <div className="trada-sk-rail-item trada-sk-rail-item--active" />
        <div className="trada-sk-rail-item" />
        <div className="trada-sk-rail-item" />
        <div className="trada-sk-rail-spacer" />
        <div className="trada-sk-rail-item trada-sk-rail-item--subtle" />
      </AnatomyZone>

      <div className="trada-anatomy__td-main">
        <AnatomyZone
          zoneSlot={1}
          zoneToIndex={zoneToIndex}
          activeIndex={activeIndex}
          annotations={annotations}
          onActivate={onActivate}
          className="trada-anatomy__td-toolbar"
        >
          <div className="trada-sk-search">
            <Search aria-hidden="true" size={11} />
            <span className="trada-sk-bar trada-sk-bar--w48" />
          </div>
          <span className="trada-sk-pill trada-sk-pill--w36" />
          <span className="trada-sk-pill trada-sk-pill--w44" />
          <span className="trada-sk-spacer" />
          <span className="trada-sk-btn-primary" />
        </AnatomyZone>

        <div className="trada-anatomy__td-body">
          <AnatomyZone
            zoneSlot={2}
            zoneToIndex={zoneToIndex}
            activeIndex={activeIndex}
            annotations={annotations}
            onActivate={onActivate}
            className="trada-anatomy__td-table"
          >
            <div className="trada-sk-table">
              <div className="trada-sk-table__head">
                <span className="trada-sk-table__sticky-cell"><span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w44" /></span>
                <span><span className="trada-sk-bar trada-sk-bar--w36" /></span>
                <span><span className="trada-sk-bar trada-sk-bar--w32" /></span>
                <span className="trada-sk-table__num"><span className="trada-sk-bar trada-sk-bar--w32" /></span>
              </div>
              {[0, 1, 2, 3, 4].map((row) => (
                <div
                  key={row}
                  className={[
                    'trada-sk-table__row',
                    row === 1 ? 'trada-sk-table__row--selected' : '',
                  ].filter(Boolean).join(' ')}
                >
                  <span className="trada-sk-table__sticky-cell">
                    <span className={`trada-sk-bar trada-sk-bar--strong ${row % 2 === 0 ? 'trada-sk-bar--w56' : 'trada-sk-bar--w44'}`} />
                  </span>
                  <span>
                    <span className={`trada-sk-bar ${row === 2 ? 'trada-sk-bar--w36' : 'trada-sk-bar--w48'}`} />
                  </span>
                  <span>
                    <span className={`trada-sk-tag ${row === 1 ? 'trada-sk-tag--ok' : row === 3 ? 'trada-sk-tag--warn' : ''}`} />
                  </span>
                  <span className="trada-sk-table__num">
                    <span className="trada-sk-bar trada-sk-bar--w36" />
                  </span>
                </div>
              ))}
            </div>
          </AnatomyZone>

          <AnatomyZone
            zoneSlot={3}
            zoneToIndex={zoneToIndex}
            activeIndex={activeIndex}
            annotations={annotations}
            onActivate={onActivate}
            className="trada-anatomy__td-drawer"
          >
            <div className="trada-sk-drawer__head">
              <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w56" />
              <X aria-hidden="true" className="trada-sk-micro-icon" size={11} />
            </div>
            <div className="trada-sk-kv-grid">
              <div className="trada-sk-kv"><span className="trada-sk-bar trada-sk-bar--w32" /><span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w64" /></div>
              <div className="trada-sk-kv"><span className="trada-sk-bar trada-sk-bar--w36" /><span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w48" /></div>
            </div>
            <div className="trada-sk-lineage">
              <span className="trada-sk-lineage__node trada-sk-lineage__node--done" />
              <span className="trada-sk-lineage__wire" />
              <span className="trada-sk-lineage__node trada-sk-lineage__node--current" />
              <span className="trada-sk-lineage__wire" />
              <span className="trada-sk-lineage__node" />
            </div>
            <div className="trada-sk-drawer__lines">
              <span className="trada-sk-bar trada-sk-bar--w80" />
              <span className="trada-sk-bar trada-sk-bar--w64" />
            </div>
            <div className="trada-sk-drawer__foot">
              <span className="trada-sk-btn-secondary" />
              <span className="trada-sk-btn-primary trada-sk-btn-primary--sm" />
            </div>
          </AnatomyZone>
        </div>
      </div>
    </div>
  )
}

function SplitCanvasSchematic({
  zoneToIndex,
  activeIndex,
  annotations,
  onActivate,
  decoration,
}: Omit<ZoneBindProps, 'zoneSlot' | 'className' | 'children'> & {
  decoration: ManualSplitCanvasDecoration
}) {
  return (
    <div className="trada-anatomy__frame trada-anatomy__frame--split-canvas">
      <AnatomyZone
        zoneSlot={1}
        zoneToIndex={zoneToIndex}
        activeIndex={activeIndex}
        annotations={annotations}
        onActivate={onActivate}
        className="trada-anatomy__sc-toolbar"
      >
        <span className="trada-sk-pill trada-sk-pill--w44" />
        <span className="trada-sk-zoom-pill">
          <span className="trada-sk-bar trada-sk-bar--w20" />
          <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w24" />
          <span className="trada-sk-bar trada-sk-bar--w20" />
        </span>
        <span className="trada-sk-spacer" />
        <span className="trada-sk-pill trada-sk-pill--w36" />
        <span className="trada-sk-btn-primary" />
      </AnatomyZone>

      <div className="trada-anatomy__sc-split">
        <AnatomyZone
          zoneSlot={2}
          zoneToIndex={zoneToIndex}
          activeIndex={activeIndex}
          annotations={annotations}
          onActivate={onActivate}
          className="trada-anatomy__sc-stage"
        >
          <div className="trada-sk-paper">
            {decoration === 'crop' ? (
              <svg aria-hidden="true" className="trada-sk-paper__crop-svg" viewBox="0 0 180 220" preserveAspectRatio="none">
                <path d="M 10 20 L 10 10 L 20 10 M 170 20 L 170 10 L 160 10 M 10 200 L 10 210 L 20 210 M 170 200 L 170 210 L 160 210" />
                <line x1="16" y1="74" x2="164" y2="74" strokeDasharray="3 3" />
              </svg>
            ) : null}
            <div className="trada-sk-paper__header">
              <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w48" />
              <span className="trada-sk-bar trada-sk-bar--w24" />
            </div>
            <div className="trada-sk-paper__grid">
              <span className="trada-sk-bar trada-sk-bar--w80" />
              <span className="trada-sk-bar trada-sk-bar--w64" />
              <span className="trada-sk-bar trada-sk-bar--w72" />
            </div>
            <div className="trada-sk-paper__table">
              <span className="trada-sk-paper__trow" />
              <span className="trada-sk-paper__trow" />
              <span className="trada-sk-paper__trow" />
            </div>
            {decoration !== 'crop' ? (
              <svg
                aria-hidden="true"
                className={[
                  'trada-sk-paper__seal-svg',
                  decoration === 'document' ? 'trada-sk-paper__seal-svg--subtle' : '',
                ].filter(Boolean).join(' ')}
                viewBox="0 0 64 64"
              >
                <circle cx="32" cy="32" r="25" strokeWidth="2.2" fill="none" />
                <circle cx="32" cy="32" r="20" strokeWidth="1" strokeDasharray="2.5 2.5" fill="none" />
                <polygon points="32,19 35,28 44,28 37,33 39,42 32,37 25,42 27,33 20,28 29,28" />
              </svg>
            ) : (
              <div className="trada-sk-barcode" aria-hidden="true">
                <span /><span /><span /><span /><span /><span /><span /><span />
              </div>
            )}
          </div>
        </AnatomyZone>

        <AnatomyZone
          zoneSlot={3}
          zoneToIndex={zoneToIndex}
          activeIndex={activeIndex}
          annotations={annotations}
          onActivate={onActivate}
          className="trada-anatomy__sc-inspector"
        >
          <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w44" />
          <div className="trada-sk-field">
            <span className="trada-sk-bar trada-sk-bar--w32" />
            <span className="trada-sk-input" />
          </div>
          <div className="trada-sk-field">
            <span className="trada-sk-bar trada-sk-bar--w40" />
            <span className="trada-sk-input trada-sk-input--focus" />
          </div>
          <div className="trada-sk-segment">
            <span className="trada-sk-segment__item trada-sk-segment__item--active" />
            <span className="trada-sk-segment__item" />
            <span className="trada-sk-segment__item" />
          </div>
          <div className="trada-sk-field">
            <span className="trada-sk-bar trada-sk-bar--w36" />
            <span className="trada-sk-slider"><span className="trada-sk-slider__fill" /></span>
          </div>
        </AnatomyZone>
      </div>

      <AnatomyZone
        zoneSlot={4}
        zoneToIndex={zoneToIndex}
        activeIndex={activeIndex}
        annotations={annotations}
        onActivate={onActivate}
        className="trada-anatomy__sc-dock"
      >
        <span className="trada-sk-tag trada-sk-tag--ok" />
        <span className="trada-sk-bar trada-sk-bar--w48" />
        <span className="trada-sk-spacer" />
        <span className="trada-sk-btn-secondary" />
        <span className="trada-sk-btn-primary" />
      </AnatomyZone>
    </div>
  )
}

function TabsQueueWorkbenchSchematic({
  zoneToIndex,
  activeIndex,
  annotations,
  onActivate,
}: Omit<ZoneBindProps, 'zoneSlot' | 'className' | 'children'>) {
  return (
    <div className="trada-anatomy__frame trada-anatomy__frame--tabs-queue">
      <AnatomyZone
        zoneSlot={1}
        zoneToIndex={zoneToIndex}
        activeIndex={activeIndex}
        annotations={annotations}
        onActivate={onActivate}
        className="trada-anatomy__tq-tabs"
      >
        <span className="trada-sk-doctab">
          <Pin aria-hidden="true" size={10} />
          <span className="trada-sk-bar trada-sk-bar--w32" />
        </span>
        <span className="trada-sk-doctab trada-sk-doctab--active">
          <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w44" />
          <span className="trada-sk-dirty-dot" />
          <X aria-hidden="true" size={10} />
        </span>
        <span className="trada-sk-doctab">
          <span className="trada-sk-bar trada-sk-bar--w36" />
          <X aria-hidden="true" size={10} />
        </span>
        <span className="trada-sk-doctab-add"><Plus aria-hidden="true" size={11} /></span>
      </AnatomyZone>

      <div className="trada-anatomy__tq-body">
        <AnatomyZone
          zoneSlot={2}
          zoneToIndex={zoneToIndex}
          activeIndex={activeIndex}
          annotations={annotations}
          onActivate={onActivate}
          className="trada-anatomy__tq-queue"
        >
          <div className="trada-sk-tree-group">
            <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w48" />
          </div>
          <div className="trada-sk-queue-item">
            <span className="trada-sk-bar trada-sk-bar--w56" />
            <span className="trada-sk-tag trada-sk-tag--ok" />
          </div>
          <div className="trada-sk-queue-item trada-sk-queue-item--active">
            <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w64" />
            <span className="trada-sk-tag trada-sk-tag--warn" />
          </div>
          <div className="trada-sk-queue-item">
            <span className="trada-sk-bar trada-sk-bar--w48" />
            <span className="trada-sk-tag" />
          </div>
          <div className="trada-sk-tree-group">
            <span className="trada-sk-bar trada-sk-bar--w40" />
          </div>
          <div className="trada-sk-queue-item">
            <span className="trada-sk-bar trada-sk-bar--w56" />
            <span className="trada-sk-tag" />
          </div>
        </AnatomyZone>

        <div className="trada-anatomy__tq-right">
          <AnatomyZone
            zoneSlot={3}
            zoneToIndex={zoneToIndex}
            activeIndex={activeIndex}
            annotations={annotations}
            onActivate={onActivate}
            className="trada-anatomy__tq-verify"
          >
            <div className="trada-sk-evidence-box">
              <div className="trada-sk-evidence-box__sheet">
                <span className="trada-sk-bar trada-sk-bar--w48" />
                <span className="trada-sk-evidence-box__hl" />
                <span className="trada-sk-bar trada-sk-bar--w64" />
                <span className="trada-sk-bar trada-sk-bar--w44" />
              </div>
            </div>
            <div className="trada-sk-check-list">
              <div className="trada-sk-check-row">
                <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w56" />
                <span className="trada-sk-tag trada-sk-tag--ok" />
              </div>
              <div className="trada-sk-check-row trada-sk-check-row--warn">
                <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w64" />
                <span className="trada-sk-tag trada-sk-tag--warn" />
              </div>
              <div className="trada-sk-check-row">
                <span className="trada-sk-bar trada-sk-bar--w48" />
                <span className="trada-sk-tag trada-sk-tag--ok" />
              </div>
            </div>
          </AnatomyZone>

          <AnatomyZone
            zoneSlot={4}
            zoneToIndex={zoneToIndex}
            activeIndex={activeIndex}
            annotations={annotations}
            onActivate={onActivate}
            className="trada-anatomy__tq-actions"
          >
            <span className="trada-sk-bar trada-sk-bar--w44" />
            <span className="trada-sk-spacer" />
            <span className="trada-sk-btn-secondary" />
            <span className="trada-sk-btn-primary" />
          </AnatomyZone>
        </div>
      </div>
    </div>
  )
}

function MatrixDockSchematic({
  zoneToIndex,
  activeIndex,
  annotations,
  onActivate,
}: Omit<ZoneBindProps, 'zoneSlot' | 'className' | 'children'>) {
  const rows = [
    { key: 'r0', cells: ['ok', 'normal', 'shortage', 'normal', 'normal'] },
    { key: 'r1', cells: ['normal', 'ok', 'normal', 'normal', 'shortage'] },
    { key: 'r2', cells: ['normal', 'normal', 'normal', 'ok', 'normal'] },
    { key: 'r3', cells: ['ok', 'normal', 'normal', 'normal', 'normal'] },
  ] as const

  return (
    <div className="trada-anatomy__frame trada-anatomy__frame--matrix-dock">
      <AnatomyZone
        zoneSlot={1}
        zoneToIndex={zoneToIndex}
        activeIndex={activeIndex}
        annotations={annotations}
        onActivate={onActivate}
        className="trada-anatomy__md-header"
      >
        <div className="trada-sk-segment trada-sk-segment--compact">
          <span className="trada-sk-segment__item trada-sk-segment__item--active" />
          <span className="trada-sk-segment__item" />
          <span className="trada-sk-segment__item" />
        </div>
        <span className="trada-sk-pill trada-sk-pill--w40" />
        <span className="trada-sk-pill trada-sk-pill--w36" />
        <span className="trada-sk-spacer" />
        <span className="trada-sk-tag trada-sk-tag--ok" />
      </AnatomyZone>

      <AnatomyZone
        zoneSlot={2}
        zoneToIndex={zoneToIndex}
        activeIndex={activeIndex}
        annotations={annotations}
        onActivate={onActivate}
        className="trada-anatomy__md-matrix"
      >
        <div className="trada-sk-matrix">
          <div className="trada-sk-matrix__group-head">
            <span className="trada-sk-matrix__sticky"><span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w40" /></span>
            <span className="trada-sk-matrix__span2"><span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w36" /></span>
            <span className="trada-sk-matrix__span3"><span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w44" /></span>
          </div>
          <div className="trada-sk-matrix__sub-head">
            <span className="trada-sk-matrix__sticky"><span className="trada-sk-bar trada-sk-bar--w32" /></span>
            <span><span className="trada-sk-bar trada-sk-bar--w20" /></span>
            <span><span className="trada-sk-bar trada-sk-bar--w20" /></span>
            <span><span className="trada-sk-bar trada-sk-bar--w20" /></span>
            <span><span className="trada-sk-bar trada-sk-bar--w20" /></span>
            <span><span className="trada-sk-bar trada-sk-bar--w20" /></span>
          </div>
          {rows.map((row, rIdx) => (
            <div key={row.key} className="trada-sk-matrix__row">
              <span className="trada-sk-matrix__sticky">
                <span className={`trada-sk-bar trada-sk-bar--strong ${rIdx % 2 === 0 ? 'trada-sk-bar--w56' : 'trada-sk-bar--w44'}`} />
              </span>
              {row.cells.map((cellState, cIdx) => {
                if (rIdx === 0 && cIdx === 2) {
                  return (
                    <AnatomyZone
                      key={`${row.key}-${cIdx}`}
                      zoneSlot={4}
                      zoneToIndex={zoneToIndex}
                      activeIndex={activeIndex}
                      annotations={annotations}
                      onActivate={onActivate}
                      className="trada-sk-matrix__cell trada-sk-matrix__cell--shortage trada-sk-matrix__cell--anchored"
                    >
                      <span className="trada-sk-bar trada-sk-bar--danger trada-sk-bar--w24" />
                    </AnatomyZone>
                  )
                }
                return (
                  <span
                    key={`${row.key}-${cIdx}`}
                    className={[
                      'trada-sk-matrix__cell',
                      cellState === 'shortage' ? 'trada-sk-matrix__cell--shortage' : '',
                      cellState === 'ok' ? 'trada-sk-matrix__cell--ok' : '',
                    ].filter(Boolean).join(' ')}
                  >
                    <span
                      className={[
                        'trada-sk-bar trada-sk-bar--w24',
                        cellState === 'shortage' ? 'trada-sk-bar--danger' : '',
                        cellState === 'ok' ? 'trada-sk-bar--ok' : '',
                      ].filter(Boolean).join(' ')}
                    />
                  </span>
                )
              })}
            </div>
          ))}
        </div>
      </AnatomyZone>

      <AnatomyZone
        zoneSlot={3}
        zoneToIndex={zoneToIndex}
        activeIndex={activeIndex}
        annotations={annotations}
        onActivate={onActivate}
        className="trada-anatomy__md-dock"
      >
        <div className="trada-sk-dock__info">
          <span className="trada-sk-tag trada-sk-tag--danger" />
          <span className="trada-sk-bar trada-sk-bar--strong trada-sk-bar--w48" />
        </div>
        <span className="trada-sk-input trada-sk-input--compact" />
        <span className="trada-sk-delta-bar" />
        <span className="trada-sk-btn-primary" />
      </AnatomyZone>
    </div>
  )
}

export function ManualUiAnatomy({
  preset,
  annotations,
  canvasDecoration = 'seal',
  activeIndex: controlledActiveIndex,
  defaultActiveIndex = 0,
  onActiveChange,
  title,
  ariaLabel = '界面结构解剖图',
  className,
}: ManualUiAnatomyProps) {
  const initialIndex = annotations.length > 0 && defaultActiveIndex !== null
    ? Math.min(defaultActiveIndex, annotations.length - 1)
    : null
  const [internalActive, setInternalActive] = useState<number | null>(initialIndex)
  const activeIndex = controlledActiveIndex !== undefined ? controlledActiveIndex : internalActive

  const handleActivate = useCallback((next: number | null) => {
    if (controlledActiveIndex === undefined) setInternalActive(next)
    onActiveChange?.(next)
  }, [controlledActiveIndex, onActiveChange])

  const zoneToIndex = useMemo(() => {
    const map = new Map<number, number>()
    annotations.forEach((annotation, index) => {
      const slot = annotation.zone ?? index + 1
      if (!map.has(slot)) map.set(slot, index)
    })
    return map
  }, [annotations])

  const handleLegendKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (annotations.length === 0) return
    const next = event.key === 'ArrowDown' || event.key === 'ArrowRight'
      ? (index + 1) % annotations.length
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
        ? (index - 1 + annotations.length) % annotations.length
        : null
    if (next === null) return
    event.preventDefault()
    handleActivate(next)
    const list = event.currentTarget.closest('.trada-anatomy__legend')
    list?.querySelectorAll<HTMLElement>('.trada-anatomy__legend-item')[next]?.focus()
  }

  const activeAnnotation = activeIndex !== null ? annotations[activeIndex] : undefined
  const isEmbedded = Boolean(className && className.includes('trada-anatomy--embedded'))

  return (
    <section
      aria-label={ariaLabel}
      data-anatomy-preset={preset}
      className={['trada-anatomy', className].filter(Boolean).join(' ')}
    >
      {title && !isEmbedded ? <h2 className="trada-manual-section-title">{title}</h2> : null}
      <div className="trada-anatomy__layout">
        <div className="trada-anatomy__schematic" role="img" aria-label={ariaLabel}>
          <div className="trada-anatomy__wb-bar">
            {title ? (
              <span className="trada-anatomy__wb-title">{title}</span>
            ) : activeAnnotation && activeIndex !== null ? (
              <span className="trada-anatomy__wb-title">
                {circleNumeral(activeIndex)} {activeAnnotation.title}
              </span>
            ) : (
              <span className="trada-anatomy__wb-title">{ariaLabel}</span>
            )}
            {activeAnnotation && activeIndex !== null ? (
              <span className="trada-anatomy__wb-meta">
                {title ? (
                  <>
                    <span>{circleNumeral(activeIndex)}</span>
                    <span>{activeAnnotation.title}</span>
                  </>
                ) : (
                  <span>{activeAnnotation.badge ?? '点击图上编号联动定位'}</span>
                )}
              </span>
            ) : null}
          </div>
          {preset === 'table-drawer' ? (
            <TableDrawerSchematic
              zoneToIndex={zoneToIndex}
              activeIndex={activeIndex}
              annotations={annotations}
              onActivate={handleActivate}
            />
          ) : preset === 'split-canvas' ? (
            <SplitCanvasSchematic
              zoneToIndex={zoneToIndex}
              activeIndex={activeIndex}
              annotations={annotations}
              onActivate={handleActivate}
              decoration={canvasDecoration}
            />
          ) : preset === 'tabs-queue-workbench' ? (
            <TabsQueueWorkbenchSchematic
              zoneToIndex={zoneToIndex}
              activeIndex={activeIndex}
              annotations={annotations}
              onActivate={handleActivate}
            />
          ) : (
            <MatrixDockSchematic
              zoneToIndex={zoneToIndex}
              activeIndex={activeIndex}
              annotations={annotations}
              onActivate={handleActivate}
            />
          )}
        </div>

        <ol className="trada-anatomy__legend" aria-label="界面分区图例">
          {annotations.map((item, index) => {
            const isActive = activeIndex === index
            return (
              <li key={item.id ?? `${item.title}-${index}`} className="trada-anatomy__legend-row">
                <button
                  type="button"
                  data-anatomy-legend={index}
                  data-anatomy-active={isActive ? 'true' : 'false'}
                  aria-pressed={isActive}
                  className={[
                    'trada-anatomy__legend-item',
                    isActive ? 'trada-anatomy__legend-item--active' : '',
                  ].filter(Boolean).join(' ')}
                  onMouseEnter={() => handleActivate(index)}
                  onFocus={() => handleActivate(index)}
                  onClick={() => handleActivate(index)}
                  onKeyDown={(event) => handleLegendKeyDown(event, index)}
                >
                  <span aria-hidden="true" className="trada-anatomy__legend-num">
                    {circleNumeral(index)}
                  </span>
                  <span className="trada-anatomy__legend-body">
                    <span className="trada-anatomy__legend-head">
                      <span className="trada-anatomy__legend-title">{item.title}</span>
                      {item.badge ? (
                        <span className="trada-anatomy__legend-badge">{item.badge}</span>
                      ) : null}
                    </span>
                    <span className="trada-anatomy__legend-summary">{item.summary}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Primitive 4A: ManualStepStrip                                             */
/* -------------------------------------------------------------------------- */

export interface ManualStepItem {
  id?: string
  step?: string
  icon?: ReactNode
  title: string
  detail?: string
}

export interface ManualStepStripProps {
  steps: readonly ManualStepItem[]
  title?: string
  ariaLabel?: string
  className?: string
}

export function ManualStepStrip({
  steps,
  title,
  ariaLabel = '快捷操作步骤',
  className,
}: ManualStepStripProps) {
  return (
    <section
      aria-label={ariaLabel}
      className={['trada-manual-steps', className].filter(Boolean).join(' ')}
    >
      {title ? <h2 className="trada-manual-section-title">{title}</h2> : null}
      <ol className="trada-manual-steps__list">
        {steps.map((item, index) => (
          <li key={item.id ?? `${item.title}-${index}`} className="trada-manual-steps__item">
            <div className="trada-manual-steps__card">
              <span aria-hidden="true" className="trada-manual-steps__badge">
                {item.icon ?? (item.step ?? String(index + 1))}
              </span>
              <div className="trada-manual-steps__copy">
                <div className="trada-manual-steps__title-row">
                  {item.icon ? (
                    <span className="trada-manual-steps__index">{item.step ?? String(index + 1)}</span>
                  ) : null}
                  <span className="trada-manual-steps__title">{item.title}</span>
                </div>
                {item.detail ? <p className="trada-manual-steps__detail">{item.detail}</p> : null}
              </div>
            </div>
            {index < steps.length - 1 ? (
              <span aria-hidden="true" className="trada-manual-steps__connector">
                <ArrowRight size={14} />
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Primitive 4B: ManualFormulaBar                                            */
/* -------------------------------------------------------------------------- */

export type ManualFormulaTokenKind = 'operand' | 'operator' | 'result' | 'muted'
export type ManualFormulaTokenTone = 'default' | 'brand' | 'ok' | 'warning' | 'danger'

export interface ManualFormulaToken {
  id?: string
  kind: ManualFormulaTokenKind
  label: string
  sublabel?: string
  tone?: ManualFormulaTokenTone
}

export interface ManualFormulaBarProps {
  title?: string
  tokens: readonly ManualFormulaToken[]
  note?: string
  ariaLabel?: string
  className?: string
}

export function ManualFormulaBar({
  title,
  tokens,
  note,
  ariaLabel = '核心计算公式',
  className,
}: ManualFormulaBarProps) {
  return (
    <section
      aria-label={ariaLabel}
      className={['trada-manual-formula', className].filter(Boolean).join(' ')}
    >
      {title ? <h2 className="trada-manual-section-title">{title}</h2> : null}
      <div className="trada-manual-formula__track" role="group" aria-label={title ?? ariaLabel}>
        {tokens.map((token, index) => {
          const tone = token.tone ?? (token.kind === 'result' ? 'brand' : 'default')
          if (token.kind === 'operator') {
            return (
              <span
                key={token.id ?? `op-${index}`}
                className="trada-manual-formula__op"
                aria-label={token.label}
              >
                {token.label}
              </span>
            )
          }
          return (
            <span
              key={token.id ?? `tok-${index}`}
              data-formula-kind={token.kind}
              className={[
                'trada-manual-formula__chip',
                `trada-manual-formula__chip--${token.kind}`,
                `trada-manual-formula__chip--tone-${tone}`,
              ].join(' ')}
            >
              <span className="trada-manual-formula__label">{token.label}</span>
              {token.sublabel ? (
                <span className="trada-manual-formula__sublabel">{token.sublabel}</span>
              ) : null}
            </span>
          )
        })}
      </div>
      {note ? <p className="trada-manual-formula__note">{note}</p> : null}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Primitive 4C: ManualRuleContrast                                          */
/* -------------------------------------------------------------------------- */

export interface ManualRuleContrastItem {
  id?: string
  doTitle: string
  doDetail?: string
  dontTitle: string
  dontDetail?: string
}

export interface ManualRuleContrastProps {
  title?: string
  doHeader?: string
  dontHeader?: string
  items: readonly ManualRuleContrastItem[]
  ariaLabel?: string
  className?: string
}

export function ManualRuleContrast({
  title,
  doHeader = '标准做法',
  dontHeader = '系统拦截 / 严禁做法',
  items,
  ariaLabel = '标准做法与红线对比',
  className,
}: ManualRuleContrastProps) {
  return (
    <section
      aria-label={ariaLabel}
      className={['trada-manual-contrast', className].filter(Boolean).join(' ')}
    >
      {title ? <h2 className="trada-manual-section-title">{title}</h2> : null}
      <div className="trada-manual-contrast__grid" role="table" aria-label={title ?? ariaLabel}>
        <div className="trada-manual-contrast__head" role="row">
          <div className="trada-manual-contrast__col-head trada-manual-contrast__col-head--do" role="columnheader">
            <CheckCircle2 aria-hidden="true" size={15} />
            <span>{doHeader}</span>
          </div>
          <div className="trada-manual-contrast__col-head trada-manual-contrast__col-head--dont" role="columnheader">
            <XCircle aria-hidden="true" size={15} />
            <span>{dontHeader}</span>
          </div>
        </div>

        <div className="trada-manual-contrast__rows" role="rowgroup">
          {items.map((item, index) => (
            <div
              key={item.id ?? `rule-${index}`}
              className="trada-manual-contrast__row"
              role="row"
            >
              <div className="trada-manual-contrast__cell trada-manual-contrast__cell--do" role="cell">
                <CheckCircle2 aria-hidden="true" className="trada-manual-contrast__icon trada-manual-contrast__icon--do" size={14} />
                <div className="trada-manual-contrast__copy">
                  <div className="trada-manual-contrast__item-title">{item.doTitle}</div>
                  {item.doDetail ? (
                    <p className="trada-manual-contrast__item-detail">{item.doDetail}</p>
                  ) : null}
                </div>
              </div>
              <div className="trada-manual-contrast__cell trada-manual-contrast__cell--dont" role="cell">
                <XCircle aria-hidden="true" className="trada-manual-contrast__icon trada-manual-contrast__icon--dont" size={14} />
                <div className="trada-manual-contrast__copy">
                  <div className="trada-manual-contrast__item-title">{item.dontTitle}</div>
                  {item.dontDetail ? (
                    <p className="trada-manual-contrast__item-detail">{item.dontDetail}</p>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
