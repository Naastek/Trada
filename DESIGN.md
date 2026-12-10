# Trada UI 硬约束速查（DESIGN.md）

提炼 Trada 全部 10 款运行中应用的不可约简 UI 判断边界；原生控件、色值令牌、零框套框静态检查、单区主按钮、破坏性批量按钮危险变体与 `confirmMode="hold"`、`indicator="dot"`、Toast `tone`、`<Page showTitle>`、`window.alert/confirm/prompt`、剪贴板与裸格式化已由 ESLint 与 `@trada/ui` 守卫套件自动强制。例外登记与编辑契约见 [docs/ui/trada-ui-design-system.md](docs/ui/trada-ui-design-system.md)，组件速查见 [trada/design-system/llms.txt](trada/design-system/llms.txt)。

## 不可约简设计判断边界

1. **工具优先、高密度运营工作台**：首屏直入高密度 `DataTable`（窄屏保持可读列宽 + 冻结首列 `stickyFirstColumn` + `ScrollArea` 横滑，绝不打碎为低密度卡片流）；异常、逾期与阻断前置，不做营销大 Hero 或装饰插画。主题消费 `@trada/ui/styles/tokens.css`（四预设 `turquoise/indigo/terracotta/graphite`），字体走 `/trada/fonts/`，图标用 `lucide-react`；窄屏 `Drawer` 转底部抽屉、复杂 `Modal` 配 `mobilePresentation="sheet"`、列筛选配 `mobileSheet`。
2. **视觉呼吸层级（零框套框）**：`Panel` 与 `Drawer` 内零嵌套带边框子卡片；区块层级优先用间距、排版权重、`DynamicSummary`、浅底色（`--color-surface-subtle` / `--color-surface-alt`）与极轻发丝界（`--color-border-hairline`）区分；仅保留输入控件细边、表格横向行底线与弹窗底部操作栏细线。
3. **禁自解释副标题与冗余问号气泡**：`<Page>` 标题保持 `sr-only`，不加“在这里管理/查看…”等自解释副标题；普通列头与基础表单项零 `HelpTip`，仅无法从标签自明的业务公式允许每语义分组至多 1 个 `Panel.titleHint` / `HelpTip`；错误、阻断与不可逆后果原位直出。
4. **三级导航边界与筛选下沉**：L1 侧栏管独立业务模块；单页多单据用 `DocumentTabsBar`（禁跨 L1 混跳），页内子视图用 `WorkspaceTabsPage`（右侧操作收归顶栏 `actions`/`actionsRef`）；**列表状态/分类筛选必须下沉至单行 `TableToolbar`（`SearchField` + 无标签 `ChoiceSelectControl`/`SegmentedControl`），严禁升格占用顶层 `WorkspaceTabsPage`**。全站「操作指南」统一消费 `@trada/ui/visualManual`（`核心流程` / `界面图解` / `规则与红线` 三页签 + 矢量骨骼与可跳页 SVG 流程图，零静态截图、零大段文字卡片）。
5. **五级按钮分区、零圆点微状态与长按防误触**：每操作区最多 1 个 `variant="primary"`；表格行次要动作走 `TextAction`（细指针桌面悬停显现并占位，无「查看」文字按钮）；状态列用 `StatusBadge` 线性微图标（零圆点、零私造胶囊）；危险操作分区且中高危批量/不可逆动作必须走 `HoldConfirmButton` / `ConfirmDialog confirmMode="hold"`。
6. **统一格式化、缺失值 `—` 与编辑契约**：数字、金额、百分比与日期时间全走 `@trada/ui/format`（`formatOptionalText` / `MISSING_VALUE = '—'`，**缺失/未填一律显示 `—`，绝不显示 `0` 或私造「未填写」**；跨币种用 `sumSameCurrency` 禁混币；仅风险负值标危险色配语义文字）；同屏区分已确认事实与 AI/OCR 待确认；编辑抽屉含 dirty 未保存离开保护且 401 会话硬门禁优先。
