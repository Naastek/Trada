# 后端能力 → 前端入口覆盖审计

> 最后更新：2026-09-06
> 范围：manifest 中七个运行中应用的当前源码、聚焦回归和本地验收。
> 配套：[覆盖治理策略](BACKEND_FRONTEND_COVERAGE_STRATEGY.md)

## 方法与结论边界

按应用核对路由、repository、权限、事务及前端实际调用，再用可重复用例验证可疑行为。涉及大文件时读取表单、弹窗和错误处理实现，不能把搜索未命中视为缺少入口。静态路由数量不代表端到端覆盖率。

本轮确认并修复下表问题；未确认的问题不改模型。结论限于当前工作区及本地测试，不代表生产数据已排查或外部飞书审批已验收。2026-07 的四应用审计结论及旧路由豁免清单由本文替代。

## 分应用核对与修复

| App | 后端核对范围 | 前端对照及本轮结果 | 可重复证据 |
|---|---|---|---|
| PassAuth | 账号、模块授权、内部 profile 桥接、管理员写入锁及失败回滚 | 修复权限读取期间并发 provisioning 提前释放管理员锁；前端保留 committed / retryable 等错误元数据。写入已提交但后续读取失败时明确提示刷新核对，保留草稿，不自动重复写入 | 后端 atomicWrites.test.ts；前端 api.test.tsx、App.test.tsx |
| FormDesk | 客户/车辆/签章资料、文档解析与 PDF、客户权限 | 未知运行异常返回安全 500；已知车辆组冲突仍为可操作的 400；前端过滤技术详情但保留中文业务提示，包括带 PNG/JPEG 的文件类型说明 | 后端 createApp.test.ts；前端 api/client.test.ts、App.test.tsx |
| Stoka | 飞书记录身份、计划/订单同步、每周在途、库存、计算参数、已退役写入口 | 新增真实 PostgreSQL 同记录并发同步回归。当前事务先更新同步设置记录，会串行化并发同步请求的后续写入；本轮未复现重复记录，因此未增加锁或唯一索引迁移。该回归需显式配置专用测试数据库，未配置时跳过。保留不同飞书记录身份，不恢复手动订单和订单 Excel 导入 | 后端 feishuBitableConcurrency.postgres.test.ts、feishuBitableOrderIdentity.test.ts、shipmentWeeklySchedule.test.ts |
| Seal | 文件上传/转换、资产、用印/归档、飞书导入、归属权限 | 未知运行异常返回安全 500；保留受信业务错误，安全映射 JSON/上传错误；前端技术错误过滤与 FormDesk 同样覆盖合法业务提示 | 后端 createApp.test.ts；前端 api/client.test.ts |
| Expenses | 发票批次、分类/金额、所有权、导出和提交 | 关闭已退役的逐发票 reimbursement_person 写入，公共 DTO 不再携带该字段。报销人继续取登录身份，历史数据库列和数据保留。纠正 README 中跨 App OCR 及旧规则导入的过时描述 | 后端 createApp.test.ts、repository.test.ts；前端 Workbench / SubmissionReviewModal 测试 |
| Richer | 合同分类、执行依据、所有权、结算/金额、报表、受保护业务删除 | 已核对路径未确认需要修改的后端模型缺陷；前端负责人和关联记录改用业务标签，同日期/数量且无编号的记录仍可区分，完整 ID 留在可展开的审计详情中 | 后端 businessRoutes.test.ts、postgresIntegration.test.ts；前端 App.test.tsx、BusinessDealRecords.test.tsx |
| Calculator | 场景持久化、输入校验、计算/敏感金额、权限 | 本轮未确认需改动的缺陷，保留现有场景及费用行功能 | 前后端现有计算、场景及权限测试 |

测试路径分别位于 `backend/apps/<app>/server/`、`backend/apps/<app>/tests/integration/` 及 `frontend/apps/<app>/src/`；具体运行结果见下方验证记录。

## 持续有效的覆盖结论

| 能力 | 状态 | 当前实现 |
|---|---|---|
| Stoka 计划/订单对象历史 | Covered | 前端 PlanEntrySection.tsx 与 OrderEntrySection.tsx 打开 OperationHistoryDialog.tsx；按成对 objectType / objectId 调用 operation-logs，并受操作日志权限与客户范围保护 |

该对象历史入口已在此前迭代完成，本轮保留并通过现有前后端回归；它不属于本轮新增修复，也不会随手工订单录入退役而删除。

## 退役、兼容与系统入口

| 入口/模型 | 当前解释与前端要求 |
|---|---|
| `/trada/fapiao/*`、`/trada/fapiaorule/*` | 已退役应用的 404 门禁；不得恢复应用或跳转 Expenses。manifest 与退役测试是边界证据 |
| Stoka 手工 `POST /customer-orders`、订单模板/Excel 预览与确认 | 当前返回 410，前端使用飞书同步；不为这些保护入口补建按钮 |
| Stoka 计划/订单本地删除 | 当前返回 410，删除应在飞书源记录处理后同步；不能据此把仍有效的订单读取、受控修改与审计一并删除 |
| Stoka 逐票 `/shipments`、`/shipments/:id` | 当前为 410 保护入口；用户工作流是每周在途快照模板、预览、确认和查询。旧逐票船期操作不得登记为活跃能力 |
| Stoka `/customer-orders/feasibility` | 仍是受客户范围保护的读取/计算辅助接口；仅因路由名沿用旧名称不足以判定应删除 |
| 各应用 `/internal/*`、health、会话验证、后台任务 | internal / service-to-service / system job；内部接口不直接增加用户页面，管理能力通过已有账号中心或应用入口呈现 |
| Expenses 历史 reimbursement_person 列 | 兼容存量存储，已退出当前公共读写契约；不可为清理模型而删除历史数据 |

## 误判纠正与后续要求

- Expenses 的 candidate.key / matched_item_type_keys 在当前分类模型中是可读业务分类名。不能仅因属性名含 key 就改成“分类 1”而丢失业务信息。
- PassAuth 页面/功能权限已显示 item.label；旧审计称其逐行展示权限技术 key 的结论不适用于当前代码。
- FormDesk、Seal 的管理员集成字段可能需要真实外部 ID；技术配置名称与普通业务页泄露数据库错误是不同问题，不能盲目移除。
- 新增字段、动作、权限、错误码、异步任务须检查实际前端入口及失败反馈；内部或退役入口须登记原因。未确认的覆盖缺口不得通过恢复旧业务流程解决。
- 验证执行与本地验收记录见 [本轮验证记录](BUG_AUDIT_2026-09-06.md)。
