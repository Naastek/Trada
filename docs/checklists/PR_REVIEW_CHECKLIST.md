# PR Review Checklist（Trada）

> 适用于所有改动。本清单只检查 [开发规范](../development.md) 与 [UI 设计系统](../../docs/ui/trada-ui-design-system.md)，不在此定义新规则。

## 通用
- [ ] 改动小而聚焦，未顺手重构无关代码。
- [ ] 改动前后 `git status --short` 确认未覆盖用户改动。
- [ ] 新增行为有对应测试；修 bug 有失败用例或明确复现。
- [ ] 未提交密码/token/密钥/生产 env/数据/备份。

## UI（涉及壳层/页头/侧栏/移动菜单/Modal/状态/权限/表单时必填）
- [ ] 新增功能和纯文案修改均已按 UI 规范「文案准入与交付门槛」记录新增说明的用途、呈现位置及必要性；文案护栏已执行，未用变量/原生正文绕过；模型改写已核对业务事实。
- [ ] 按 UI 规范“信息分层与按需说明”检查全部运行应用：补充说明进入共享帮助入口、重复文字删除，当前错误/权限/未保存/操作后果保持可见；Hover、键盘、触屏、Escape 和窄屏已验证。
- [ ] 同类 UI 优先走共享 `@trada/ui` / Layout / Config，未在应用内重复造同名组件或同名 CSS。
- [ ] 页头标题/描述只走共享 `@trada/ui/surfaces` `Page`；未手写 `className="workspace-header"` + `<h1>`，未用本地组件覆盖共享 `Page`。
- [ ] AppHeader/PageHeader 的标题和描述有统一 source of truth；默认紧凑（标题 `sr-only`、无可见 H1、无描述）；未传入没有 `showTitle` 的 `description`。
- [ ] 内容 padding/rhythm 只来自 foundation token + 共享 `.workspace` / `.panel` / `.stack`；应用未重写 `.workspace`/`.workspace-header`/`.panel`/`.panel-heading`/`.stack`/`.main-content`/`.main-area`，密度差异只改应用 `:root` token。
- [ ] 卡片标题在共享 `Panel` 内部；卡片外分组标题只走共享 `Section`，且仅用于 >=2 个相关 panel。
- [ ] 业务例外用显式 prop 声明，并在 [UI 设计系统](../../docs/ui/trada-ui-design-system.md) 的例外登记表记录 owner、理由和退出条件。
- [ ] 涉及统一 UI 的修改**检查了manifest 中全部运行应用**（以 App manifest 为准）。改共享组件时同步迁移所有调用方。
- [ ] 顶层页面、业务 Tab、侧栏记录和主工作区下钻使用可校验 URL 状态；刷新、保存后 reload、权限回退均保持或规范化到正确位置，并保留无关 query/hash。
- [ ] 浏览器标签身份完整：运行中 App 有 `public/assets/favicon.svg` 和 `<软件名称> · <短动作>` 标题，入口引用落在 Nginx 显式提供的 `/assets/` 路由，图标遵循共享画布/配色且彼此可区分；覆盖清单从 App manifest 派生，没有手写应用数组。
- [ ] 瞬时 `info/loading/success/error` 反馈走共享 `@trada/ui/toast`；manifest 中全部运行应用入口各只有一个 `ToastProvider`，没有本地队列/视口/CSS、浏览器 alert 或系统 Notification。
- [ ] loading Toast 用同一 id 更新为 success/error 或 dismiss；页面加载、字段校验、可重试错误和持久业务状态仍在共享 states / 表单 / 业务页面内。
- [ ] 根级冷启动、权限核验、加载失败/重试状态使用共享整页状态壳层；整组内容在动态视口水平/垂直居中，没有裸 `LoadingState` / `ErrorState` / 状态文字，也没有左上角闪现。
- [ ] 首次 loading 有共享动态指示，`loading -> error/access denied/AppShell` 使用 160–240ms 共享过渡；`prefers-reduced-motion` 下可停用动态但仍保持居中、层级与可达性。
- [ ] 上传统一走共享 `FileInput`：整框点击选择、聚焦后粘贴、拖拽和键盘操作均可用；业务应用没有原生 `<input type="file">`。
- [ ] 上传操作文案是一条完整短句，不换行、不重复说明，不使用 `...` / `…` 或 CSS ellipsis；长文件名完整显示或显示明确数量。
- [ ] 通用弹窗走共享 `Modal`；加载/空/错误/成功/无权限走共享状态组件。
- [ ] 交互表格使用共享 `.table-viewport`；`ScrollArea` 表格在 `viewportClassName` 上消费该类，最大高度通过 `--trada-table-viewport-max-height` 传给 viewport，没有只限高外壳导致表格行越出 `Panel` 背景。
- [ ] 未在 `frontend/apps/*/src` 新增手写壳层/页头/上传控件 class（护栏测试通过）。

- [ ] 按钮符合 [系统操作按钮规范](../../docs/ui/trada-ui-design-system.md#操作按钮的语义位置与分组硬规则)：危险入口及确认有危险语义，低频删除与常用操作分区，同组尺寸和间距统一，并验收桌面/窄屏。

## API → UI 覆盖（涉及后端能力时必填）
- [ ] 新增后端能力已判断是否需要前端入口；不需要的标注豁免原因（internal / system job / admin only / service-to-service / deprecated / future / feature flag / permission gated）。
- [ ] 新增 **required field** → 前端表单有该字段 + 校验 + 错误提示。
- [ ] 新增 **workflow action** → 前端有 CTA + 成功/失败反馈。
- [ ] 新增 **permission** → 前端有显隐/禁用/说明（且后端独立鉴权，前端隐藏不替代校验）。
- [ ] 新增 **error code** → 前端有用户友好提示（非 generic error）。
- [ ] 新增 **async job** → 前端有状态/进度/失败重试。
- [ ] 判定某能力前端「缺失」前，已 grep 到前端**实际实现**确认（避免大文件浅读假阳性）。

## 数据与安全（见 AGENTS.md「工程与数据安全硬约束」）
- [ ] 迁移默认非破坏；seed 幂等且不回写用户值。
- [ ] 财务/库存/计划/月结写入后端强制校验 + 事务；RBAC 服务端强制。
- [ ] 敏感字段不出现在响应/导出/审计明文；令牌只走 httpOnly cookie。
- [ ] 生产拒绝默认/弱密钥；安全响应头按 Nginx 边缘规则下发。

## 验证
- [ ] 按范围跑了 typecheck/test/build/lint（单应用在应用目录，跨应用在根目录）。
- [ ] Critical/High/Medium 修复带可重复回归测试。

## 发布与新应用覆盖

- [ ] 按[备份维护规则](../../docs/runbooks/backup-maintenance.md)核对所有运行应用及新增持久化资源，维护/checkpoint/每日备份/保留校验/恢复步骤无遗漏；无持久数据应用有明确声明。
- [ ] 候选版本覆盖门禁通过；生产发布核验已安装维护工具，存储变化有新备份和隔离恢复证据，未用静态声明冒充线上完成。
