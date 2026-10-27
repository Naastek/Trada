# 2026-10-27 项目状态核对

核对日期：2026-10-27，Asia/Shanghai。代码基线：`48ca5eb657657f7f46fb3cbec0b9ae4a736bf23a`。整理开始时主工作区 `main` 干净，`git ls-remote origin refs/heads/main` 读回相同 SHA。本文件记录这次文档核对的范围，后续开发以当前源码、manifest 和规范为准。

本次只整理文档并提交、推送，不修改业务源码、数据库、权限或生产配置，不将历史验收改写成本轮验证。

## 仓库结构与当前边界

- [App manifest](../../trada/foundation/shared/src/app-manifest.json) 登记 10 个运行 App、20 个前后端工作区，其中 PassAuth 是登录宿主，9 个业务 App 独立授权。Fapiao 已退役。
- Stoka、Richer 使用各自 PostgreSQL；Buttercheck 只使用已认证会话内存；其余 App 各自使用 SQLite。FormDesk、Stoka、Seal、Richer 的业务 profile 留在各 App，其他业务 App 直接消费 PassAuth 身份。
- 公共层由 `trada/foundation/`、`trada/design-system/`、`trada/tooling/` 和 `trada/docs/` 组成。`packages/formdesk-domain/` 是 FormDesk 领域包；`packages/document-text/` 服务 Expenses 与 Buttercheck。
- `packages/feishu-identity/` 保存有来源证明的个人组织身份，使用独立 SQLite，由 PassAuth 托管接口；`backend/integrations/feishu-ingress/` 验证回调并分流到 Seal、Expenses。它们不拥有业务 grant、角色、审批定义、收款配置或业务数据库。
- Folio 源码保留默认 `legacy` 与受持久许可约束的 `read-model` 两套装配。只读模型不构造旧 writer；生产所用模式、journal 与消费者状态须按发布规程核对，不能从源码默认值判断。

详细目录、入口和依赖方向见 [仓库地图](../../trada/docs/architecture/current-repo-map.md)，数据和身份边界见 [认证规范](../../trada/docs/architecture/auth-boundaries.md) 与 [单向主档契约](../product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md)。

## 已进入主线的近期改动

以下为提交历史和当前实现的对应关系；表内不重新认证旧提交正文中的测试结果。

| 范围 | 主线提交 | 当前实现与说明入口 |
| --- | --- | --- |
| App 独立更新记录 | `65a215ea` | 每个 App 展示自己的用户变化，内部维护条目不生成用户更新；规则见 [版本追溯](../../trada/docs/development.md#版本追溯)。 |
| 按影响验证与交付 | `2c498f46` | 本地与 CI 使用正式范围计划、具名消费者、显式报告和受控产物；原七批实施证据见 [2026-10-26 记录](../ops/fast-iteration-delivery-2026-10-26.md)。 |
| 设计资料与反馈 | `fef9e27d`、`451b7fa5` | 上游来源和比较证据已入库；字段错误、loading、筛选清除、原件定位与飞书设置有对应实现。接口见 [组件反馈与证据](../../trada/docs/ui/component-feedback-and-evidence.md)。 |
| 跨 App 滚动与交互 | `df099f3f` | 全部运行 App 的滚动、选择、窄屏和保存反馈进入主线；当前规则以 [UI 规范](../../trada/docs/ui/trada-ui-design-system.md) 为准。 |
| Expenses 飞书默认与提交提示 | `15efc928`、`c96e009b` | 已绑定用户使用配置的默认组织；提交前待完成事项靠近提交操作，未知回执提示保留在回执核对处。见 [后端说明](../../backend/apps/expenses/README.md) 与工作台源码。 |
| 发布计划输入 | `0edcd0fc` | 线上预检与 launcher 使用同一私有 Nginx 配置；两份指定 UI 审计目录按非运行证据处理，未知路径继续阻断。 |
| App README 分类 | `48ca5eb6` | 已登记运行 App 工作区根部的 `README.md` 识别为文档；不放行未知路径、嵌套 Markdown 或符号链接。 |

当前代码还包含飞书组织身份与受控统一应用的实现、历史凭据读取和恢复工具。相关生产动作以 [组织应用统一流程](../ops/feishu-unification-cutover.md) 和 [身份库启用流程](../ops/feishu-identity-enablement.md) 为准，代码存在不表示这些动作已在本次执行。

## 验证、CI 与生产状态

正式本地入口为 `npm run verify:affected -- --dry-run`，确认范围后执行 `npm run verify:affected`。提交后复核须指定本次实际基线；单 App 开发检查点和干净工作区空 diff 均不替代整轮证明。完整规则见 [范围验证](../../trada/docs/development/verification-scope.md)。

[Verify 工作流](../../.github/workflows/verify.yml) 已包含 PR、main push、手动及每日北京时间 02:30 的触发。普通变化使用 scoped/docs 计划，核心选择策略变化、手动、定时或未知 push 基线执行完整矩阵；工作流不部署生产。

本次读回基线的 [Verify 40438191832](https://github.com/Naastek/Trada/actions/runs/40438191832)：结果为 `completed / failure`，preflight 和 verification 没有执行步骤。GitHub 注释指出账号付款失败或支出额度需要调整，未指出两者中具体哪一项。因此该次 CI 未提供代码检查结果，不能记作测试失败或测试通过。后续推送须另读对应 SHA 的 CI 状态；恢复执行需要仓库账号方核对 GitHub 的 Billing & plans，本次不修改付费设置。

本次不连接生产，未核对实际运行 SHA、已安装工具 SHA、Folio journal、飞书原生控制台或真实审批事件，也未重跑历史业务与浏览器验收。需要发布时先运行 `npm run deploy:status`、`npm run deploy:plan`，按计划处理备份、维护、回滚和线上独立验证。

## 文档整理原则与入口

- [根 README](../../README.md) 汇总 App、启动、验证和安全入口，详细约束回到各自规范。
- [当前文档索引](../../trada/docs/README.md) 连接开发、架构、UI、身份集成、发布和备份，不复制多套规范。
- [开发规范](../../trada/docs/development.md) 引用现行主工作区规则，归并验证报告和 CI 说明。
- [发布 Quickstart](../ops/release-quickstart.md) 分别说明仅文档提交推送与包含生产发布的交付链；安装 Git hooks 与只读检查分开。
- [UI 索引](../ui/README.md)、设计融合实施记录和局部交付记录保留历史基线，补充后续主线入口；历史未提交、未部署与测量结论不再冒充当前状态。

本次未创建 worktree、常驻服务、容器或业务示例数据；现有其他工作树和资源不在文档整理的清理范围内。
