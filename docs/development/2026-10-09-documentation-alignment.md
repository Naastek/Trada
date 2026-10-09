# 2026-10-09 文档与候选功能核对

本记录是一次文档盘点，不定义新业务规则，也不证明生产发布。核对对象为 `codex/platform-integration` 在 `61274c72` 上的未提交整合候选，以及主目录 `bcab03b7`；候选仍在验收中。文档修改在独立 `codex/docs-alignment-20261009` 工作树完成，以既有候选文档快照为基础保留其他任务修改。接收时应审查增量补丁，不能用整文件覆盖继续变化的整合树。

## 证据口径

- **已实现**：读取到相关实现和入口；只针对核对到的行为。
- **已验证**：必须附执行命令、版本/工作区指纹、环境与通过结果。下表的测试文件是回归入口，本次未重跑业务测试，不能据此标“业务验收通过”。
- **已上线**：必须独立核对目标前后端运行身份、实际版本及必要业务流程。本次文档任务未连接生产；下节引用独立验收任务的带时点证据，不能扩大到其他候选或时段。

## 独立真实流程报告（已读取核对）

2026-10-09 的 `REAL-WORKFLOW-ACCEPTANCE.md` 取证于 02:50–03:01 UTC，来自正在验收的平台任务；原始报告路径及摘要随本次交付保存。其 Seal/Expenses 固定候选为 `c89a8b2af08fdaafea6c6281c117b0065f73e82e`，Folio 使用仍有未提交改动的 integration。两者不可合称一个已验证发布 SHA。

| 报告已执行项 | 可复用结论 | 限制 |
| --- | --- | --- |
| 真实本地 PassAuth + Seal/Expenses/Folio、cookie 与隔离 SQLite | 认证与模块授权 59/59 显式断言通过 | 含内部请求的 98 次 HTTP 已包含这些断言；不是生产 TLS 或浏览器跨应用验收 |
| Seal/Expenses 业务 HTTP | 50 次请求、10 组检查通过，覆盖用章限制及 unknown 回执保护 | 使用 authOverride、模拟飞书和归档渲染，没有真实盖章 |
| Seal/Expenses 桌面和 390 宽 UI | 所测阻断、恢复、重复点击行为通过 | 模拟 API；Expenses 是真实工作台组件，未包含全 App 登录旅程 |
| Folio 官方隔离预览、verifyReadModel 与 HTTP | 只读阻断/失败保留/服务语义通过，HTTP 10/10 | 合成来源、预览 authOverride；未证明正式 readiness 或真实飞书权限 |
| 生产只读版本核对 | 后端仍为 `9ff63a44d828` 对应旧发布；Seal 静态源为 `bcab03b7`，Expenses/Folio 静态源为 `9ff63a44` | Folio 旧 writer 仍运行，新读模型未切换；不是 c89 候选上线证据 |

报告还确认以下交付缺口，文档不把它们改写为完成：

- Seal 标准 dev 启动受候选缺中文 `Release-Note-Zh` 阻断；外置 UI harness 绕开了元数据插件，只证明所测源码交互，正式构建仍待验证。
- 当时 Folio 搜索词在 reload 后丢失；详情使用 replaceState，使 Browser Back 离开应用。随后整合候选已修复：筛选写入校验 URL，详情建立历史项，桌面和窄屏真实隔离预览通过刷新、Back/Forward、跨类别返回与无关参数保留。该修复尚不构成生产上线证据。
- Seal/Expenses 的公司仍来自各自飞书审批选项/连接映射，未统一消费 Folio 稳定主体 ID/版本；现有 consumer 白名单为 FormDesk/Stoka/Richer，Label 使用独立只读目录。不能按同名公司自动合并，也不能将共享登录称为主档贯通。
- 生产登录后完整旅程缺可操作会话；真实源对照缺匹配业务连接的飞书只读权限/入口。已有 CLI bot 与四个业务连接均不匹配，不能作为这些连接已核验的证据。

这些是报告时点的结果；接收文档和整合候选后，应重新核对是否仍适用，不重复计算测试次数或据此宣告生产迁移完成。

## 全部运行应用

以 [manifest](../../trada/foundation/shared/src/app-manifest.json) 为准，当前有 10 个运行应用。Trada 是平台，以下均为平台内应用。

| 应用 | 实现与规则核对 | 回归证据入口、仍需核验 |
| --- | --- | --- |
| PassAuth | 共享账号、会话与显式模块授权；业务角色由应用持有。核对 [认证规则](../../trada/docs/architecture/auth-boundaries.md) 与 [后端说明](../../backend/apps/platform/README.md)。 | `backend/apps/platform/server/createApp.test.ts`；真实登录、禁用、切换和跨标签退出未在本次重验。 |
| FormDesk | 制单/PDF、客户授权、产品常用与个人显示偏好已有实现；[资料弹窗](../../frontend/apps/formdesk/src/components/FolioRecordModal.tsx)仍是兼容编辑入口，不能称为已完成飞书原生录入切换。 | `frontend/apps/formdesk/src/components/FolioRecordModal.test.tsx`、`backend/apps/formdesk/server/folioDocumentSnapshots.test.ts`；原生入口与消费者联验属于后续切换门槛。 |
| Stoka | [领域规则](../domain/stoka-rules.md)要求同仓同 SKU，备选产品仅为参考；候选清理旧替代实现，保留历史业务数据。计划/订单和库存来源的同步仍属于 Stoka 自有业务。 | `backend/apps/stoka/server/modules/calculation/exactSkuAllocation.test.ts`、`tests/integration/seed.test.ts`（该后端目录）；真实 PostgreSQL 与业务验收需沿用整合任务有效证据。 |
| Seal | [任务规则](../../backend/apps/seal/server/stampRequirements.ts)及仓库完成/归档调用点要求有多选审批证据的任务逐附件盖齐全部指定电子章；允许集合还须符合对应公司资产边界。历史多章无证据则阻断并核验，线下章不算电子章。 | `backend/apps/seal/server/stampRequirements.test.ts`、`frontend/apps/seal/src/App.multistamp.test.tsx`；已见候选实现，不代表真实审批、多附件 PDF 或线上验证已完成。 |
| Expenses | [工作台](../../frontend/apps/expenses/src/components/Workbench.tsx)和飞书 adapter 包含退回修改、重提原审批及不确定回执处理；业务附件/审批写飞书是应用内例外，不能扩展成共同主档写回。 | `backend/apps/expenses/server/feishuIntegration.test.ts`、`frontend/apps/expenses/src/components/Workbench.test.tsx`；真实飞书流程与回执恢复由当前验收任务核定。 |
| Richer | [领域规则](../domain/richer-rules.md)区分经营毛利、现金占用及币种；独立 PostgreSQL/profile、合同/执行/结算与历史快照边界保持。列表优化已有独立提交。 | `backend/apps/richer/server/dealListPerformance.test.ts`、`reporting.test.ts`（同目录）；本次不重新宣告财务口径或生产表现通过。 |
| Calculator | [后端说明](../../backend/apps/calculator/README.md)与前后端入口对应按账号保存测算，不能冒充 Richer 经营事实。 | `frontend/apps/calculator/src/App.test.tsx`；本人数据隔离和真实保存流程未在本次重验。 |
| Folio | [正式候选装配](../../backend/apps/folio/server/readModelRuntime.ts)支持有许可的只读采集、校验、发布和 App 投影；默认 `legacy`，保留联系人和本地选用。 | `backend/apps/folio/server/readModelRuntime.test.ts`、`readModelSystem.test.ts`；[单向契约](../product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md)列出的存量对账、原生链接、权限及切换仍须逐项核验。 |
| Buttercheck | [后端实现](../../backend/apps/buttercheck/server/createApp.ts)按认证会话处理核对任务；使用 `packages/document-text`，不把原件和结果持久归档。 | `backend/apps/buttercheck/server/createApp.test.ts`；退出/过期清理与实际识别流程未在本次重验。 |
| Label | [后端说明](../../backend/apps/label/README.md)对应账号隔离模板与 Folio 主体/联系人只读目录；标签画布候选仍需自身验收。 | `backend/apps/label/server/createApp.test.ts`、`frontend/apps/label/src/model.test.ts`；维护适配有候选实现，仍需工具发布和运行基线证明。 |

## 已修正文档差异

1. AGENTS 集中定义默认 Mac 独立工作树、固定环境、审查补丁交接、指定终点及阶段条件；保留候选已有的 manifest 覆盖、备份和数据边界规则。主目录旧版仍有“全部 8 个应用”表述，整合候选已修正，本次没有覆盖该修正。
2. 保留整合候选已经补齐的 Folio、Buttercheck 启动入口，并补公共访问路径；主目录旧版缺这两项。Folio Vite 未固定端口，使用实际输出，不能猜测 5182。更正 OCR 共享包还有 Buttercheck 消费者。
3. README、开发规范及仓库地图改为引用 AGENTS 的阶段规则、发布规程的操作细节，消除“每阶段必须重新索取授权”的冲突；仍保留 commit 不自动触发发布、明确版本门禁和较小授权范围。
4. 认证文档补 Folio/Buttercheck，修正 FormDesk 产品常用/显示偏好与授权混淆。Folio 两端 README 区分兼容编辑与候选只读模式。
5. 发布规程补空间和 inode 只读检查、任务归属及安全清理边界。当前脚本没有统一磁盘余量阈值门禁；构建内存预算和有界成功制品清理不能替代容量判断。

## 未由文档解决的事项

- Seal、Expenses、Folio 的真实业务验收按上述独立报告继续收口；本次不修改其业务文件、数据库或凭据，不重复启动服务。
- Folio 单向化是受控切换，不能把默认 legacy、FormDesk 兼容弹窗或旧 `sync.run` 称为只读。联系人暂无已核对飞书来源；不擅自删除。历史快照和 App 本地配置仍保留。
- 候选发布器已出现 `--folio-read-model` 专用路径，实际使用须按 [切换规程](../ops/folio-read-model-cutover.md)审查同一候选及其工具；本次未调用生产发布。通用发布仍由 [按范围发布](../../trada/docs/ops/scoped-release.md)定义。
- 本地 `origin/*` 只是未 fetch 的缓存；GitHub 当前分支、保护规则、CI 运行和线上版本均未远程核验。历史审计文件保留历史时态，不批量改成当前规则。

## 本次文档验证

范围入口为 `npm run verify:affected -- --dry-run`，计划是文档 diff 与文案护栏；另运行 `node --test trada/design-system/test/design-system-docs.test.mjs`。链接/脚本校验以整合候选加本次文档增量为对象，避免把尚未整合的候选文件误报成已提交源码。详细结果随交付补丁保存。

纯文档未更改可运行入口，不启动业务服务、迁移、seed、生产发布或推送。接收补丁后如整合文档继续变化，先三方核对，再复用仍有效的检查或补受影响验证。
