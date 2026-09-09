# Richer 业务地图、录入与经营看板改造

> 状态：实现已进入当前本地工作区；自动化、隔离 Postgres 和浏览器验收已完成。没有提交、推送或生产变动。
>
> 日期：2026-09-05。本文件说明已实现的产品边界和仍未实现的范围，不替代 [Richer 领域规则](../domain/richer-rules.md)、[开发规范](../../trada/docs/development.md) 或 [UI 规范](../../trada/docs/ui/trada-ui-design-system.md)。

## 1. 已确认目标

1. 桌面左侧保留完整「客户集团 → 业务组 → 具体业务」地图；选中业务后不把树缩成同组列表。
2. 右侧围绕当前业务完成录入、核对、查看经营结果和追溯证据，降低跨台账跳转和重复选择业务。
3. 经营看板独立展示一对全宽条：上方销售额贡献，下方实际业务利润贡献；按客户集团、业务组或具体业务下钻。
4. 实际业务利润只包含业务直接收入、采购成本、本公司承担的运费、其他直接费用和有依据的调整；不分摊人力、办公或租金等间接费用。
5. 未核实证据不得以预估值填补并标成实际利润。
6. 录入和上传允许先保存未完成内容；刷新、重新登录后恢复已经服务端保存的字段和附件，不重复创建正式业务记录。

视觉参考仍是本次确认的业务地图和双条看板图。图中客户、金额、日期只是示例，不是种子数据或生产事实。

## 2. 当前交付结构

| 范围 | 当前实现 | 主要代码 |
| --- | --- | --- |
| 业务地图 | 桌面完整三层树、窄屏逐级下钻；选中业务后右侧显示工作区而左树保持可导航 | [App.tsx](../../frontend/apps/richer/src/App.tsx) |
| 业务工作区 | 业务身份、当前核实利润、单一优先事项及「经营结果 / 合同与价格 / 订单与费用 / 对账 / 附件」页签 | [App.tsx](../../frontend/apps/richer/src/App.tsx)、[VerifiedProfitReview.tsx](../../frontend/apps/richer/src/VerifiedProfitReview.tsx) |
| 贡献看板 | 销售额和业务利润两条全宽比较条、同一对象色序、前五项与其他、负数零轴、精确明细、三级下钻和覆盖缺口 | [ContributionDashboard.tsx](../../frontend/apps/richer/src/ContributionDashboard.tsx)、[ContributionComparison.tsx](../../frontend/apps/richer/src/ContributionComparison.tsx)、[contributionModel.ts](../../frontend/apps/richer/src/contributionModel.ts) |
| 核实利润 | 按业务月份和币种读取核实资料；财务/管理员可保存带版本、理由、来源和附件证据的声明 | [verifiedProfit.ts](../../backend/apps/richer/server/verifiedProfit.ts)、[businessRoutes.ts](../../backend/apps/richer/server/businessRoutes.ts)、[VerifiedProfitReview.tsx](../../frontend/apps/richer/src/VerifiedProfitReview.tsx) |
| 录入草稿 | 8 类私有、服务端持久草稿；手动保存、约两秒自动保存、URL 恢复、附件预览/下载/替换/原处重试、正式提交 | [inputDrafts.ts](../../backend/apps/richer/server/inputDrafts.ts)、[inputDraftRoutes.ts](../../backend/apps/richer/server/inputDraftRoutes.ts)、[useInputDraft.ts](../../frontend/apps/richer/src/useInputDraft.ts) |
| 草稿到正式记录 | 同一上传文件字节用于识别、草稿附件和正式附件；Postgres 中正式记录、附件关联、草稿完成状态和幂等结果在同一事务内处理 | [inputDraftRepository.ts](../../backend/apps/richer/server/inputDraftRepository.ts)、[inputDraftRoutes.ts](../../backend/apps/richer/server/inputDraftRoutes.ts) |

本次没有修改共享 UI 组件本体；Richer 调用现有 `@trada/ui` 的 Modal、FileInput、SelectField、状态和通知组件。

## 3. 业务地图与右侧工作区

- 客户集团、业务组、具体业务仍是三层导航；选中业务、工作区页签和经营筛选使用 URL 状态，所选业务的父级路径自动展开，保存/刷新后保留当前位置及无关 query/hash。
- 选中具体业务后，右侧先展示该业务的核实利润和下一步，再进入五个工作页签；合同、订单、费用、对账和附件的操作带入当前业务上下文。
- 「我的草稿」从左侧导航进入，已保存草稿按当前用户和当前权限过滤；通过 `inputDraftId` URL 参数可恢复具体草稿。
- 当前集团和业务组右侧概览展示可见子业务与操作入口，**尚未实现把所有金额按集团或业务组完整汇总到该概览**。金额比较由独立经营看板完成。
- 全局台账、基础资料和既有报告仍保留。当前支持一次选择多份附件；没有实现全文搜索或批量合同识别。

## 4. 销售额与实际业务利润看板

### 4.1 当前行为

- `GET /reporting/contributions` 以 `mode`、月份、币种、比较层级、客户集团、业务组和业务筛选返回同一范围的销售额与利润结果；前端只显示服务端返回的同币种 bucket。
- 上下两条使用相同对象、同一颜色与销售额排序；对象超过五个时聚合为「其他」，精确表格可展开全部对象。
- 有负销售额或负利润时改用零轴正负金额条，不把负数塞进普通百分比条；总额为零时明确显示占比不适用。
- 经营看板显示已纳入业务/执行数量，以及尚缺证据的业务；从条、表格或缺口可回到对应业务工作区。
- `estimated` 与 `verified` 明确分开。默认 `verified`，其利润只扣直接业务成本与费用。

### 4.2 已核实利润口径与范围

```text
单笔已核实业务利润
  = 确认销售额
  - 确认采购额
  - 已核实的本公司承担运费
  - 已核实其他直接费用
  ± 有明确处理方式且未重复计入的业务调整
```

- 服务端以结算、运费、直接成本、其他费用、合同金额调整和特殊损失的声明/证据构造结果；缺任一完整性条件时，整笔业务不进入已核实双条，并返回 blocker。
- `GET /trade-deals/:id/verified-profit-review` 返回当前可核实来源、附件证据、调整项、阻断项和当前声明版本；`POST /trade-deals/:id/verified-profit-declarations` 使用 `baseRevision`、幂等键和服务端权限校验保存声明。
- 当前实现的时间模型是：**一个业务月份内，以当前可见证据形成整笔业务的一致口径**。它不是任意跨月拆分，也不是按历史某一时点重放当时证据的报表；这两种需求尚未实现，不能从当前看板推断。
- 各声明必须显式选择「已核实 / 核实为零 / 不适用」、来源、理由、附件及调整处理方式；缺少费用行不自动视为零。

## 5. 录入、附件与草稿

### 5.1 覆盖的录入草稿类型

当前 `InputDraftFormKind` 的八类为：

1. `trade_deal`：新建或编辑具体业务。
2. `legal_contract`：新增合同、编辑合同、合同修订和合同主件替换。
3. `execution_basis`：执行依据。
4. `execution`：订单登记。
5. `freight`：运费登记。
6. `other_cost`：其他直接费用及实际费用核对。
7. `settlement`：结算周期和确认金额。
8. `attachment_note`：业务、合同、订单或结算附件说明。

字段由 [inputDrafts.ts](../../backend/apps/richer/server/inputDrafts.ts) 按类型白名单、长度和总量校验。未填完整时允许保存原始字符串；只有正式提交时才解析金额、日期、枚举、业务关联和期间状态。

### 5.2 用户流程

- 打开表单不会创建空草稿；输入或显式点击「保存草稿」才创建。之后在同一草稿更新，不随每次自动保存新建记录。
- 底部显示真实的「正在恢复 / 正在保存 / 已保存 / 未同步 / 失败 / 冲突」状态。停止输入约两秒自动保存，也可手动保存。
- 草稿保存请求捕获字段和业务上下文的同一不可变快照；在排队保存期间从业务 A 切换到 B，旧字段不会被写到 B，随后当前输入会保存到 B 的新上下文。
- 关闭时会优先保存已填写字段；已服务端保存的附件和字段可在刷新、重新启动本地服务、重新登录后继续填写。未同步的内存输入和上传失败但未保存的浏览器文件不承诺恢复。
- 草稿归当前 `authUserId` 私有所有，不支持离线恢复、跨用户共享或浏览器本地副本恢复。读取、预览、下载、删除、识别与提交均再次检查当前业务权限。
- 编辑既有业务、合同、费用或结算时保存基础版本；正式提交前服务端检查基础记录是否变化，避免静默覆盖。

### 5.3 附件与识别

- 附件使用共享 FileInput，支持选择、拖拽、粘贴及键盘操作；格式为 PDF、PNG、JPEG，单文件上限 10 MB。
- 每份附件有角色、当前版本、文件名、大小、预览、下载、替换和删除操作。上传失败在原处重试；服务端 canonical 列表到达后，本地成功回执会消失，避免同一文件重复显示。
- 草稿附件上传后，`createDraftRecognitionFileLoader` 以草稿 ID、附件 ID、所有者和业务上下文读取同一份服务端保存文件；合同/订单识别不要求重新选择文件。
- 正式提交通过附件 binding 将同一存储字节关联为正式附件；合同主件替换走合同修订路径，要求新版主件作为显式主凭证。
- 识别结果仅供用户核对和回填。真实 AI 配置尚未完成本地端到端联调，因此不宣称识别模型已可用或准确。

### 5.4 提交、幂等和清理

- 草稿状态为 `editing → submitting → completed`，已完成草稿记录正式资源类型和 ID。重复提交使用相同幂等键返回既有结果，避免重复创建业务、费用、结算或附件。
- Postgres 提交使用可序列化事务；草稿版本、正式业务写入、正式附件关联、已消费附件和完成状态一起提交，失败回滚到可重试状态。
- 用户显式 archive 草稿或删除草稿附件时，只有该草稿当前无引用的存储键进入安全清理队列；正式附件和历史版本不被此操作删除。
- 已实现显式 archive/delete 的安全无引用清理。**尚未实现进程崩溃后扫描文件目录并回收孤儿文件的独立任务**；运行中断后的存储孤儿不得假定已自动清理。

## 6. 本地验收与验证状态

自动化与浏览器验收已完成，证据和访问方式见 [本地验收说明](RICHER_WORKSPACE_REDESIGN_ACCEPTANCE.md)。已覆盖：

- 草稿字段、附件、版本冲突、权限、提交幂等和 Postgres 事务行为。
- 刷新/URL 恢复、失败附件重试、正式提交不重复创建、合同主件替换、同一文件用于识别和正式关联。
- 业务地图保持完整树、看板下钻、正负金额、缺证据不显示为实际利润、财务与销售权限差异。
- 经营利润声明的来源、证据、调整处理和版本冲突。

使用 [本地验收 fixture 指南](../../backend/apps/richer/scripts/preview-workspace-redesign.md) 和 [fixture 脚本](../../backend/apps/richer/scripts/preview-workspace-redesign.ts) 准备 `RICHER-UX-DEMO` 合成数据。它有 development/test 与本机专用数据库保护，示例文件和账号信息只在私有本地目录生成；不修改生产 seed、生产数据库或共享服务。

在已经按 fixture 指南准备好私有连接配置的本地验收环境中，使用已验证的源码入口：

```bash
NODE_ENV=development RICHER_UX_DEMO_WRITE=yes \
  node --import tsx backend/apps/richer/scripts/preview-workspace-redesign.ts
```

脚本自行读取受保护的私有连接配置；不要将连接串或账号写入仓库。这里不使用 `tsx` CLI，因为本地 sandbox 的 CLI IPC 会被拒绝。

建议的应用级验证入口为：

```bash
npm run verify:app -- richer
```

Postgres 回归必须指向明确隔离的本地测试数据库；跳过的数据库测试不算通过。运行服务、端口、示例账号获取方式和清理步骤以 fixture 指南及本次实际验收记录为准。

## 7. 当前交付与剩余边界

| 项目 | 当前状态 | 边界 |
| --- | --- | --- |
| 完整三层业务地图与业务工作区 | 已实现，已验收 | 集团/业务组概览未做完整金额汇总 |
| 全宽销售额/实际利润双条 | 已实现，已验收 | 仅同币种；不做跨币种合并 |
| 已核实业务利润声明与贡献 API | 已实现，已验收 | 当前月份整笔业务、当前证据口径；无历史时点重放和任意跨月拆分 |
| 八类私有云端草稿与附件恢复 | 已实现，已验收 | 无离线恢复、无跨用户共享；未上传成功的本地文件不能在刷新后恢复 |
| 同文件识别/正式附件与原子提交 | 已实现，已验收 | AI 未配置真实联调；不提供批量合同识别 |
| 显式草稿/附件无引用清理 | 已实现 | 无进程崩溃后的目录孤儿扫描任务 |
| 本地演示数据 | 已实现为私有隔离 fixture | 仅本地验收，不产生生产变动 |

未包含提交、推送或部署。任何生产发布仍需单独授权，并按仓库的备份、迁移和独立核验流程执行。
