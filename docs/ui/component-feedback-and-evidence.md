# 组件反馈、筛选和原件关联使用说明

本说明记录已实现的 `@trada/ui` 接口，服从[唯一 UI 规范](../ui/trada-ui-design-system.md)。采用来源与实测边界见融合执行记录。共享组件只管理呈现和交互，业务校验、请求、权限、URL、金额和来源可信度由 App 持有。

## 保存按钮

```tsx
import { Button } from '@trada/ui/controls'

<Button type="submit" form={formId} variant="primary"
  loading={saving} loadingLabel="正在保存…">保存资料</Button>
```

`loading` 保留原按钮和焦点，即使调用方同时传入 `disabled={saving}` 也会在 `loading` 期间自动忽略原生 `disabled` 并设置 `aria-busy`、`aria-disabled`，阻止重复点击及键盘 `Enter`/`Space` 触发原生提交。常态与进度文案同时预留宽度，减少状态切换的跳动。仅在 `loading` 为假且明确传入 `disabled` 时才使用原生禁用语义。未传 `loading` 的旧调用保持原内容结构。

## 原位反馈、复制与分段切换

- **原位保存状态**：高频自动保存或局部字段保存使用 `@trada/ui/states` 的 `InlineStatus`（显式传入 `status: 'idle' | 'saving' | 'saved' | 'error'` 与文案，固定高度零版面跳动，禁止用正则猜文案语义）。
- **状态徽章**：统一使用 `@trada/ui/states` 的 `StatusBadge`，默认带语义圆点（或传 `indicator="icon"` 使用语义微图标），保证非色彩可辨识。
- **一键复制**：使用 `@trada/ui/controls` 的 `CopyButton`（支持 `iconOnly` 与带文案按钮态），常态与「已复制」态同格等宽叠放，原位 1.5s 对勾反馈并静默 `aria-live="polite"` 播报，不弹全局 Toast。
- **分段切换**：使用 `@trada/ui/controls` 的 `SegmentedControl`（32px 单轨高度，支持 `tablist` / `group` 两种语义与 `ArrowLeft`/`ArrowRight`/`Home`/`End` 键盘漫游）。
- **数值与紧凑上传**：数值、金额、比例或物理尺寸输入使用 `@trada/ui/form` 的 `NumericField` / `NumericControl`（受控草稿态避免 `"NaN"` 与退格归零、阻止聚焦滚轮误改、粘贴清洗货币符号与逗号、支持 `prefix`/`suffix` 单位槽）；行内紧凑文件触发使用 `FileInput variant="compact"`；表单提交失败后可调用 `focusFirstInvalidField(container)` 聚焦首个可见 `[aria-invalid="true"]` 控件。

请求仍由调用方持有，并在提交函数入口检查 `saving`。按钮不能代替业务层的并发控制，也不能保证跨标签幂等。成功、失败或写入结果未知须按实际响应显示；错误时保留草稿和重试入口。

弹窗底部按钮位于表单外时，必须通过 `form={formId}` 关联 `FormGrid id={formId}`，使用唯一 `onSubmit` 路径。不要同时给保存按钮 `onClick={save}` 和表单 `onSubmit={save}`。实际浏览器中，多输入表单缺少关联提交按钮会导致 Enter 无响应。

## 字段错误与说明

```tsx
import { Field, SelectField, FileInput } from '@trada/ui/form'

<Field label="集团名称" value={name} onChange={setName}
  description="用于识别往来集团。" error={errors.name} required />
<SelectField label="客户集团" value={groupId} options={options}
  onChange={setGroupId} error={errors.groupId} />
<FileInput label="上传附件" placeholder="尚未选择附件" accept=".pdf" onFilesSelect={handleFiles}
  error={uploadError} />
```

`Field`、`TextAreaField`、`SelectField` / `ChoiceSelectField` 支持 `error` 和 `description`；`FileInput` 支持调用方 `error`，本地文件拒绝信息优先展示。标签、说明和错误有稳定 ID，实际输入、选择触发器或上传焦点目标接收 `aria-describedby` 与 `aria-invalid`。可访问名称只包含标签，避免把错误文本拼进字段名称。上传仍保留格式、状态和拒绝原因的关联。

`error` 不自动改变值、不解释 `0` 或空值、不调用接口。必填、跨字段关系、服务端错误映射和校验时机归 App。首个错误的聚焦应在错误已渲染后进行，每次提交触发一次；不要让每次输入都抢焦点。只在已实现完整字段校验的表单上使用 `noValidate`。只读和禁用仍各自表达其真实状态。

## 受控清单工具条

```tsx
import { TableToolbar } from '@trada/ui/table'

<TableToolbar label="筛选往来集团" summary={`当前 ${rows.length} 条`}
  onReset={hasFilters ? () => changeLocation({ query: '', statusScope: 'all', sort }) : undefined}>
  {filterControls}
</TableToolbar>
```

组件只排列筛选控件、单轨已选筛选胶囊（`activeFilters`，超宽自动折叠为 `+N` 浮层且绝不换行撑高）、同轨覆盖式批量操作栏（`batchSelection`，勾选行时原地切换并支持 `Esc` 清空，零高度位移）、结果读数、清除动作和补充动作。结果使用礼貌播报，数据范围和“当前条数”的含义由 App 提供。筛选、排序、分页、分组、URL 和服务端读取均由 App 持有。

列头三态排序使用 `TableSortHeader`（`asc -> desc -> none` 与 `tableAriaSort`），数值区间漏斗使用 `TableFilterNumber`（基于 `NumericControl`），单行溢出按需提示使用 `TruncatedCell`（仅在 `scrollWidth > clientWidth` 时展示浮层），矩阵键盘协议使用 `resolveGridKeyAction` 与 `.trada-cell-wash` 900ms 微光动画；`DataTableColumnWidth` 新增 `amount` 语义列宽，数值列配合 `data-align="right"` 或 `.trada-data-table__cell--numeric` 右对齐并启用 `tabular-nums`。

多个查询参数必须在一个 reset 回调中原子更新。不能连续调用两个都读取旧 URL 闭包的 setter，否则后一次可能恢复前一次刚清除的筛选。Folio 保留排序与印章签名表布局；FormDesk 保留 A4 纸面与多车快编并接入 `NumericControl` 与折叠卡展开聚焦；Richer 保留三排多栏合同登记、带说明虚线附件上传框与原合同分组口径；Stoka 保留左侧产品栏矩阵与跨年表头并接入四向键盘、`trada-cell-wash` 微光与离开守卫。`TableToolbar` 不构成新的表格数据引擎，也没有添加虚拟化。

## 原件关联

```tsx
import { DocumentViewportToolbar, EvidenceMarker, FieldProvenance, useEvidenceSync } from '@trada/ui/evidence'

<EvidenceMarker label="原文税额，返回税额字段" active={active} tone="warning"
  onActivate={focusTaxField} style={callerOwnedGeometry}>
  {highlightContent}
</EvidenceMarker>
```

`EvidenceMarker` 是有名称的原生 `button type="button"`，支持键盘激活、选中、禁用与 `tone: 'neutral' | 'match' | 'warning' | 'conflict'` 语义分级（待复核/冲突默认附带非色彩角标图标）。`FieldProvenance` 提供紧凑来源标签（`extracted / ai / derived / edited / needs-review`），点击浮层展示真实原文片段、位置、`定位原件` 与 `恢复原值`，严禁编造百分比置信度。`DocumentViewportToolbar` 提供 `32px` 单轨页码、缩放（含 `Ctrl/Cmd + =/-/0` 快捷键）、适应宽度与异常项快跳（`Alt + ↑/↓`）。`useEvidenceSync` 仅通过预览容器的 `scrollTo` / `scrollTop` / `scrollLeft` 定位目标锚点，绝不调用整页 `scrollIntoView`。App 提供来源 ID、页码、坐标、可见内容与激活回调；共享层不读取原件、不生成置信度、不推断财务结论。

Expenses 只把唯一匹配的发票类别、总额、税额标记接到当前编辑字段；模糊匹配仍保留被动高亮。字段到 PDF 的定位只滚动预览内部容器；原件标记到字段只改变焦点，不保存值、不替代提交确认。切换票据时清除旧选中。Buttercheck 使用同一交互原语，仍由自己的证据图层持有坐标和生命周期。

## 主题与动效

`ThemeProvider` 新增可选受控 `scheme: 'light' | 'dark'`，默认 `light`。它与已有四个品牌 ID 分开，通过语义 token 切换；不写入现有本人主题偏好。当前产品账号 API 和菜单仍保存品牌预设，**没有新增用户暗色偏好的持久化或正式切换入口**。暗色基础角色与比较样例已实现，全部业务页面暗色认证须在开放产品入口前另行完成。

App CSS 应使用语义角色，避免重新声明一份相同的状态颜色。焦点环、禁用、错误、只读与按压反馈统一由共享样式提供。各 App 先加载 `@trada/ui/motion.css`，再加载 `@trada/ui/styles.css`。沿用微交互 120ms、快速反馈 160ms、面板 220ms、页面 240ms；按钮位移只在适合的指针环境出现。减少动态偏好取消位移、循环及可感知过渡，状态文案和焦点仍可用。

本轮没有新增 Motion 运行时依赖。CSS 已满足所采用的局部反馈；未来连续形变仍需以实际任务比较决定实现，不能仅为引入上游技术而增加依赖。
