# 业务工作区与启动边界拆分

本文记录 2026-09-13 相对 `57ee6c5cacc9caa5d448f526f596a595ba59d14d` 的本地重构结果，不代表已提交或已部署。

## 当前边界

| 入口 | 基线行数 | 拆分后行数 | 职责归属 |
| --- | ---: | ---: | --- |
| FormDesk `App.tsx` | 5,115 | 703 | 会话、URL 导航、bootstrap、跨工作区草稿与离开确认 |
| Richer `App.tsx` | 5,804 | 580 | 会话、URL 导航、输入草稿恢复与工作流装配 |
| Seal `App.tsx` | 4,063 | 3,028 | 会话、导航及尚未继续拆分的用印工作台 |
| Platform `IdManager.tsx` | 3,159 | 1,472 | 共享账号列表、账号编辑与业务权限面板装配 |
| FormDesk 后端 `repository.ts` | 3,573 | 1,100 | 数据库初始化、seed、公开契约及 adapter 构造 |
| Seal 后端 `repository.ts` | 2,748 | 545 | 数据库初始化、公开契约及 adapter 构造 |

行数用于定位维护热点，不作为组件质量或性能指标。此次没有改变业务规则、数据库 schema、权限语义或设计系统组件本体。

### FormDesk

- `frontend/apps/formdesk/src/workspaceModel.ts` 显式提供本 App 的工作区类型、权限判断与公共格式化契约，子模块不反向导入 `App.tsx`。
- `features/draft/DraftWorkbench.tsx` 管理原文解析、制单交互、签章及预览；根组件保留跨工作区的草稿与离开确认。
- `features/settings/SettingsWorkspace.tsx` 管理资料和签章的编辑状态、保存及失败反馈；`AppSettingsWorkspace.tsx` 管理数据导出入口。
- `features/accounts/AccountsWorkspace.tsx` 管理个人账号与签名编辑。

### Richer

- `views/` 按业务地图、台账、分析、基础资料、权限和设置分别组织视图；`ViewContent.tsx` 负责分派。
- `MasterDataWorkflowModal.tsx` 独立持有资料初始化、校验、Folio 受管字段状态、内联品类创建及保存错误。
- `SettlementWorkflowModal.tsx` 独立持有结算输入、附件、确认、重开和调整；期间行筛选保留合同方向及旧版条款排除规则。
- `workflows/WorkflowModal.tsx` 保留合同、执行及识别流程。`workflowTypes.ts` 提供工作流契约，避免业务模块反向依赖根组件。
- `workspaceModel.ts` 放本 App 的类型、导航与业务辅助函数；`components/WorkspacePrimitives.tsx` 只导出 React 组件，保持 Fast Refresh 边界清楚。

### Seal

- `workspaces/FeishuAdminWorkspace.tsx` 持有连接、字段、公司印章与用户匹配表单，以及加载、校验、保存和失败状态。工作区保持挂载，通过 `active` 控制显示，延续切换时的草稿语义。
- 根仅通过 `startNewConnection`、`prepareLeave`、`closeForNavigation` 三个命令协调导航；新建连接的自动保存由 `useFeishuConnectionDraftAutosave.ts` 管理。
- `AssetImageSettingsDialog.tsx` 和 `useAssetImageCrop.ts` 按素材版本建立裁剪生命周期；保存或恢复成功后向根报告新版本，同时更新当前素材选择。失败时保留输入。

### Platform 与 Stoka

- `BusinessPermissionPanel.tsx` 管理模块业务权限；`useModulePermissionDraft.ts` 为四个模块分别维护草稿和已保存基线。
- `modulePermissionSavePlan.ts` 明确 FormDesk → Stoka → Seal → Richer 的保存顺序，首个失败停止后续动作，单模块刷新保留其它未保存草稿。
- Platform 后端 `moduleAccessStatus.ts` 提取模块可进入状态的解析策略，补偿、事务协调和路由仍由原入口持有。
- Stoka `useBitableMappingDraft.ts` 分别建立计划、订单的映射状态。更换表清理对应映射；更换某个字段仅使对应维度失效；继承计划映射时保留订单已有的显式选择。

## 对提交、验证与发布的影响

大文件不会使 Git 自动提交整个仓库；提交范围由暂存内容决定。文件拆分降低同一文件承载多个任务的冲突风险，但不会代替工作树隔离或按任务整理 diff。

验证和发布范围仍由现有依赖、路径及启动行为决定，参见 [开发验证范围](../development.md) 与 [按范围发布](../runbooks/scoped-release.md)。普通单 App 修改继续使用 `node trada/tooling/scripts/verify.mjs --base HEAD~1 --json` 判断范围。本次同时涉及多个 App、Platform 和门禁工具，因此仍执行完整验证；不能因根文件变短而跳过必要检查。

FormDesk、Seal 的运行期读写现在位于各自 `repositoryRuntime.ts` 的类方法中，原 `repository.ts` 保留初始化和 seed 调用。路由继续使用原 `Repository` 接口，公开方法显式绑定实例；不要在构造函数、字段初始化器或模块加载时加入业务写入。

前向兼容检查器区分类定义、实例构造与被调用的方法。普通运行期方法变化不再被当成启动 DML；构造函数、字段初始化、静态块、计算属性、继承方法、实例访问器、立即实例调用与内联回调仍受检查，无法解析的敏感启动调用仍拒绝放行。原 schema/seed 函数体保持不变，已补正向及破坏性 SQL 的负向回归。

## 验证记录

- 架构与边界检查通过；UI 静态护栏迁移到实际源模块树，原规则未删除。设计系统 143 项通过。
- 前端业务测试 1,840 项、静态登录壳层 13 项通过；后端 2,048 项通过。Stoka/Richer 的 30 项 PostgreSQL 专项因未配置测试数据库而跳过，不能视为数据库集成验证通过。
- 完整 lint 通过；构建覆盖八个应用的前后端。FormDesk 新增权限用例在构建时发现类型推断过宽，已改为显式契约并复验。
- 发布主测试文件 100 项通过；应用级及前端发布、回滚、架构生成器等其它运维回归按完整验证流水线执行。测试仅使用本地隔离 fixture，未连接或发布到服务器。
- 多名独立 reviewer 复核前端状态、权限及后端拆分；结算筛选、内联品类选中和启动调用遗漏等发现均修复并锁定回归。

本地浏览器完成以下检查：

| 范围 | 实际检查 | 环境 |
| --- | --- | --- |
| Platform | 管理员登录、分别保存模块权限、保存 A 保留 B 草稿、刷新持久化、普通账号入口、退出及另一标签页硬门禁 | 真实 SQLite 与 PassAuth 会话 |
| FormDesk | 制单输入与取消离开保留草稿、资料新增和刷新、设置入口、无权限 URL 回退 | 独立 SQLite |
| Seal | 连接草稿关闭后恢复、验证失败保留输入与离开确认、键盘裁剪、新版本保存及恢复上次裁剪、普通账号权限 | 独立 SQLite、合成印章、无网络飞书 client |
| Richer | 内联新建品类后保持选中、产品保存和刷新、合同与对账视图导航 | 内存仓储，不代表 PostgreSQL 结算验收 |
| Stoka | 计划字段变化仅清理该维度、订单映射保持、订单映射保存 | 实际 React 组件与标记为 Mock 的 HTTP fixture |

Folio 服务及真实飞书未在此次本地 harness 中运行；相关调用呈现不可用反馈。未进行真实外部同步、财务结算写入或运行性能测量。

## 尚存债务与后续修改位置

Seal 用印工作台、Richer 合同/执行弹窗、FormDesk 制单及资料设置内部仍然较大；两个后端运行期 repository 也尚未按业务领域继续细分。本次先建立可独立修改的业务与启动边界，后续应沿这些边界逐个拆分完整流程，不能将全部状态重新集中到一个巨型 controller。

新增功能优先落在所属工作区，只有会话、可校验 URL 导航、共享 bootstrap 及跨工作区离开确认回到根层。业务状态不提升为跨 App 共享模块；新的拆分须保留权限、错误反馈、草稿恢复与成功后的刷新契约。
