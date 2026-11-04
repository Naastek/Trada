# 信息与编辑契约

本契约补充 [Trada UI 设计系统](../ui/trada-ui-design-system.md)，规定信息可信度、刷新和编辑状态的最低语义。共享呈现组件迁至 `trada/design-system`；业务指标、日期口径、权限、保存 API、冲突解决和草稿字段仍在 App。这里不自动持久化任何草稿，也不新增全局数据缓存。

## 信息可信度和展示

- 缺失、未知、不可解析或无权限读取的数据不能显示为 `0`、空字符串或看似已确认的日期。无值用共享占位符 `—` 或明确业务状态；当用户可采取行动时，就近说明原因和下一步。
- 数量、金额、比例和日期由 App 提供单位、时区、精度和口径。展示层不能把日期截断为日而丢失时间语义，也不能为整齐而补造零值；仅当业务字段明确是日期时才显示日期精度。
- 同一视图必须区分「已生效/已确认」与「建议/预测/待确认」。前者可作为当前事实参与操作判断；后者必须带来源、适用范围或待确认状态，不能被渲染为已保存结果。
- 错误、空态、无权限和成功呈现使用设计系统状态组件；原始 HTTP、数据库、供应商异常、内部 ID 和权限 key 不进入业务工作区。

## 刷新和缓存呈现

刷新是 App 的数据策略：App 决定缓存键、数据范围、失效、轮询和是否可安全重试。共享层只支持请求携带取消信号、统一 401 通知及不含业务语义的加载状态。

同一查询的后台刷新默认保留当前内容、筛选、滚动位置和下钻上下文。网络或 5xx 造成的新数据不可得时，App 可以保留最近一次已确认结果，但必须显示数据待确认和更新时间；4xx 权限或参数拒绝则清除无权/无效结果并说明原因。刷新不得悄悄把建议值标为已生效，也不得用旧数据掩盖权限改变。

现有公共请求基础位于 `trada/foundation/shared/src/browserTransport.ts`，会话门禁位于 `trada/design-system/src/sessionGuard.ts`。Stoka 的内容刷新实现和回归位于 `frontend/apps/stoka/src/components/ContentRefreshTransition.tsx`、`frontend/apps/stoka/src/components/ContentRefreshTransition.test.tsx`；每个新增刷新点由所属 App 覆盖成功、取消、5xx 保留和 4xx 清除的行为。

## 编辑与 dirty 生命周期

编辑状态至少区分：已保存基线、内存草稿、正在提交、提交成功、提交失败、冲突/未知结果。App 选择字段级或表单级 dirty 判断，并保存可比较的基线；共享层不推测业务字段是否相等。

1. 初始读取建立已保存基线；用户输入只更新内存草稿。除非 App 明确提供并说明「保存草稿」能力，不写入 localStorage、sessionStorage 或服务器。
2. 保存成功且服务端确认后，才以响应或随后的权威读取更新基线并清除 dirty。服务端已提交但回读、网络或审计证据不确定时，保留草稿与已知基线，显示「结果待确认」，禁止把它当作普通可重试失败。
3. 刷新、筛选、Tab/路由切换和关闭编辑区的 dirty 提示由 App 按操作风险选择；可丢弃时也必须给出明确的保留、保存或放弃路径。App 不得在后台刷新时静默覆盖本地草稿。
4. 乐观并发、版本号、锁、合并和冲突解决属于 App；共享层不得把本地草稿自动合并到服务端数据。
5. 会话撤销、401 和闲置到期是硬门禁。它们立即阻止工作区交互，不能被 dirty 确认弹窗阻断或延迟；会话恢复后由 App 按其安全策略重新读取，不能依赖旧草稿继续提交。

现有 adapter 证据为 FormDesk `frontend/apps/formdesk/src/App.tsx`、Expenses `frontend/apps/expenses/src/App.tsx`、Seal `frontend/apps/seal/src/App.tsx`。基础会话回归为 `trada/design-system/test/sessionGuard.test.mjs`；各 App 为其具体保存、放弃、冲突和撤销行为补回归。

## 无障碍与输入

信息状态、可编辑字段和操作结果必须可被键盘和辅助技术理解：可见标签或等价 `aria-label`、程序化错误关联、焦点可达、加载/失败可感知。共享 `FileInput`、日期和选择控件负责通用键盘、焦点、拖拽/粘贴和禁用行为；App 负责可读业务标签、限制和错误原因。现有共享回归为 `trada/design-system/test/form-primitives.test.mjs` 与 `trada/design-system/test/floating.test.mjs`。
