# Regression Checklist（Trada）

> 防止「只改一个应用 / 只改调用处 / 浅读误判」造成的回归。本清单不定义新规则，规则以 [UI 设计系统](../../docs/ui/trada-ui-design-system.md) 为准。

## UI 统一化回归
- [ ] 按 UI 规范「文案准入与交付门槛」检查本次新增说明：默认页面简洁，字段帮助就近可发现，错误和操作后果可见；已运行文案护栏及相关交互验收。
- [ ] 按 UI 规范“信息分层与按需说明”检查全部运行应用：补充说明进入共享帮助入口、重复文字删除，当前错误/权限/未保存/操作后果保持可见；Hover、键盘、触屏、Escape 和窄屏已验证。
- [ ] 跨应用页头一致性测试通过：全部运行应用页头均由共享 `Page` 渲染，默认标题 `sr-only`、无装饰描述。
- [ ] 全部运行应用刷新定位回归通过：当前页面、业务 Tab、侧栏记录/主工作区下钻可从 URL 恢复；无权限或失效位置安全回退且不丢失无关 query/hash。
- [ ] 页头 props 符合 compact policy：没有无 `showTitle` 的 `description`；可见标题只用于已登记的侧栏未命名下钻/详情页。
- [ ] 内容 padding/rhythm 只来自 foundation token + 共享 `.workspace` / `.panel` / `.stack`；应用未 shadow `.workspace`/`.workspace-header`/`.panel`/`.panel-heading`/`.stack`/`.main-content`/`.main-area`。
- [ ] 卡片标题在共享 `Panel` 内部；>=2 个相关 panel 的卡片外分组标题走共享 `Section`。
- [ ] 护栏测试通过：`frontend/apps/*/src` 未新增手写 `workspace-header`/`.sidebar`/`.nav-item`/`primary-button`/`form-grid` 等壳层或控件 class。
- [ ] 上传护栏通过：业务应用没有原生 `<input type="file">`；共享 `FileInput` 的点击选择、拖拽、粘贴、Enter/Space、单/多文件和禁用状态回归测试通过。
- [ ] 上传操作文案简短完整、不用省略号；375px 窄屏下操作文案不截断，长文件名允许完整换行或显示明确数量。
- [ ] 普通文字按钮保持完整短句且不被 flex 压缩；Panel 搜索/筛选/动作区在空间不足时按整个控件换行或堆叠，不出现中文逐字断行。
- [ ] 选择控件护栏通过：manifest 中全部运行应用没有原生 `<select>`、native select 兼容组件或导入别名；字段使用 `SelectField`，紧凑场景使用 `ChoiceSelectControl`。
- [ ] Checkbox/switch 护栏通过：manifest 中全部运行应用和共享 UI 没有 `<input type="checkbox">`、命令式 checkbox 构造或 `input[type="checkbox"]` 样式；所有 checkbox 式选择使用共享 `Checkbox` / `CheckboxField`，switch 式开关使用共享 `Switch` / `SwitchField`，本地 CSS 只负责业务布局。
- [ ] z-index 阶梯护栏通过：`mobile-header(120) < modal(1000) < popover(2147483000) < session-gate(2147483600)`；`.modal-backdrop` 用 `var(--trada-z-modal)`，不可关闭的会话门禁用 `var(--trada-z-session-gate)`（`ui-unification-guards.test.mjs`）。
- [ ] 交互数据表格均使用共享 `.table-viewport`；窄屏/低视口下保持列宽和行结构，并由横向、纵向滚动承接溢出；文档/PDF 预览表格按已登记例外验证。
- [ ] 长表格的标题、表头、数据行、底色和分隔线全部留在所属 `Panel` / 连续表面内；`ScrollArea` 没有只在外壳声明 `max-height`，数据行不会越出到页面背景。
- [ ] 保留表头的空数据表在 `tbody` 内使用共享 `TableEmptyState`，跨列数与实际列数一致，内容在浅底色表体中水平/垂直居中；没有空 `tbody`、手写空态 `td colSpan` 或表格后的 sibling `EmptyState`。
- [ ] 横向、纵向、双向及移动端根滚动均呈现 `@trada/ui` 定制滚动条；应用 CSS 没有 `scrollbar-width`、`scrollbar-color`、`::-webkit-scrollbar` 或隐藏滚动条例外。
- [ ] 通用弹窗和异步确认走共享 `Modal` / `useConfirmDialog`，焦点进入、Tab 约束、Escape 和焦点恢复有测试；只有同步离页/`beforeunload` 保留原生确认。加载/空/错误/成功/无权限走 `@trada/ui/states`（含 `PermissionGate`，前端显隐不替代后端鉴权）。
- [ ] 全部运行应用入口都挂载共享 `ToastProvider`，瞬时反馈使用 App adapter + 显式 tone；无本地 toast 队列/视口/CSS、浏览器 alert 或系统 Notification。
- [ ] loading Toast 以同一 id 更新为 success/error 或 dismiss；最终提交等关键路径覆盖 loading → 终态，且持久/可重试状态没有被误迁成自动消失的 Toast。
- [ ] 全部运行应用根级冷启动、权限核验、非 401/403 失败与重试状态均套共享整页状态壳层；桌面和 375px 窄屏下整组内容水平/垂直居中，不存在裸状态组件、裸文字或左上角闪现。
- [ ] 冷启动 loading 有共享动态指示，`loading -> error/access denied/AppShell` 使用 160–240ms 共享过渡；减少动态模式关闭位移/循环后仍保留正确几何、文案、动作与焦点。
- [ ] 迁移弹窗根类（`unrecognized-info-dialog`/`draft-leave-dialog`/`role-label-dialog`/`create-account-dialog`）只挂共享 `<Modal>`；Seal PDF 工作区、FormDesk 文档预览等业务专用面板未被误迁移。
- [ ] 业务专用预览弹窗在桌面端居中，标题栏/控件/预览主体位于同一连续弹窗表面内；长内容在主体内部滚动，不把弹窗顶出可用区域。
- [ ] 改共享组件（`@trada/ui/*`）后，所有调用方应用展示/交互/权限一致（手动或快照核对全部运行应用）。
- [ ] 全部运行应用 `build` + 各自 `test:run` 通过。

## API → UI 覆盖回归
- [ ] 关键路径前后端贯通测试：required field 校验、workflow action CTA、permission 显隐、error 提示、状态反馈。
- [ ] 标注「无需前端入口」的能力，豁免原因仍成立。
- [ ] 真缺口修复后有锁定测试；已确认 Covered 的 Stoka 补货队列处置和入仓提醒不得重新登记为 Missing。

## 数据安全回归（见 AGENTS.md）
- [ ] seed/迁移再次运行不覆盖用户改动、缺失数据会被补齐。
- [ ] 备份一致性（Stoka 单事务快照 / SQLite 在线备份接口）+ 可恢复校验。
- [ ] 月结/锁账期间历史写入后端拒绝；越权（IDOR）校验。
- [ ] 会话令牌不入 localStorage/sessionStorage；前端缓存按用户隔离。

## 认证/账号中心回归
- [ ] 登录、切换 FormDesk/Stoka/Seal/Expenses、普通用户权限、账号禁用、退出流程。
- [ ] 共享 auth 未持久化 FormDesk/Stoka/Seal 业务字段。
