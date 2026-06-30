# 后端能力 → 前端入口 覆盖审计

> 归属：产品覆盖治理 / Goal C
> 状态：审计完成（已复核纠偏），动作交付 Codex 实施
> 最后更新：2026-06-30
> 配套：[BACKEND_FRONTEND_COVERAGE_STRATEGY.md](BACKEND_FRONTEND_COVERAGE_STRATEGY.md)

## 0. 审计方法与可信度声明（重要）

本审计先用并行只读 agent 对四个应用做后端路由清单 + 前端入口对照，**再由总控复核**。复核发现：对 FormDesk / Seal / PassAuth 的初版「Missing/Partial」结论**大量为假阳性**——原因是这三个应用的 `App.tsx` 体量大（FormDesk 4184 行、Seal 2014 行），表单多在对话框/弹层内，浅层扫描没读到，于是把「没找到」误判成「不存在」。

复核证据（grep 命中数，排除测试文件）：

| 初版判定 | 复核事实 | 结论 |
|---|---|---|
| FormDesk「签章预设 CRUD 缺失/部分」 | `App.tsx` 签章预设相关引用 158 处 | 假阳性，已覆盖 |
| FormDesk「客户分配 admin UI 缺失」 | customer-assignment 引用 30 处 | 假阳性，已覆盖 |
| FormDesk「主数据 CRUD 表单不明」 | master-data CRUD 引用 105 处 | 假阳性，已覆盖 |
| Seal「文件上传/归档校验/资产文件夹表单缺失」 | file 上传输入、finalize、asset/folder 处理、归档校验提示均存在 | 假阳性，已覆盖 |
| PassAuth「建号/改状态/重置密码/角色/授权/登录记录 表单位置不明」 | IdManager.tsx 相关引用 46 处 | 假阳性，已覆盖 |
| Stoka「默认客户自助设置缺失」 | `SystemSettingsPage.tsx:172,228-233` 已实现 | 假阳性，已覆盖 |
| Stoka「恢复已删除计划 缺失(P1)」 | 后端也**没有** restore 路由 | 非覆盖缺口（功能未做，恢复走备份，属产品 backlog） |
| Stoka「补货队列项处置/编辑 缺失(P2)」 | 后端 `PATCH /shortage-worklist/:id` 存在，前端只读不调用 | **真缺口（已复核）** |

→ 治理结论：**「后端有能力但前端没入口」的真实缺口远少于初版报告。** 真正高价值的工程是 UI 统一化（Goal A+B），不是补后端覆盖入口。本文只保留**已复核确认**的缺口。

## 1. 覆盖判断汇总

| Status | 计数（已复核口径） | 说明 |
|---|---:|---|
| Covered | 绝大多数核心能力 | 四应用核心业务流均有可用前端入口 |
| Partial | 少数（主要在 Stoka 辅助流） | 入口存在但状态/处置/历史不完整 |
| Missing | 极少（无 P0；个别 P2/P3） | 见下表 |
| Unknown | 少量低置信项（仅初版 agent 声称，未独立确认） | 需 Codex Agent 6 定点复核，不得当作已确认缺口 |

**没有 P0 覆盖缺口。** 四个应用的核心流程（FormDesk 制单→导出、Stoka 计划→订单→船期→库存→覆盖率、Seal 建案→上传→盖章→归档、PassAuth 登录→账号/权限管理）均端到端可用。

## 2. 已复核确认的覆盖缺口（Top）

| Rank | App | Backend Capability | Backend Evidence | Expected FE Entry | Actual FE | Coverage | Severity | User Impact | Needs Codex |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Stoka | 补货队列项处置/状态更新 | `coverage/coverageRoutes.ts:95` `PATCH /shortage-worklist/:id` → `updateShortageWorklistItem`（admin/planner，含 customer scope 校验） | 队列行内「处置/标记」动作 + 成功/错误反馈 | CoverageBoardPage.tsx:193 GET 渲染，行内仅 `onOpenShortage` 跳转下钻（:469），**不调用 PATCH** | Partial/Missing | P2 | planner 无法在 UI 内处置/标记缺口项，需走 API | 是（需先定义可编辑字段语义） |
| 2 | Stoka | 单条计划/订单的变更历史下钻 | `operationLogService` 全量记录；`operationLogRoutes.ts` `GET /operation-logs` | 行内「查看历史」下钻到该对象审计 | 仅全局 LogsPage（操作日志总表），无按行下钻 | Partial | P3 | 审计需在总表里翻找，效率低 | 可选 |
| 3 | Stoka | 船期入仓提醒通知 | `shipmentRoutes.ts` `POST /shipments/:id/inventory-reminder/notify` | 通知/提醒入口（若面向用户） | 未发现 UI | Missing | P3 | 低频；可能本就属系统/内部触发 | 否（先判定是否 by-design） |

> 说明：`POST /inventories/align`、`/customer-orders/feasibility`、`/shipments/bulk`、`/shipments/calculate-dates`、`/calculation/run?today=`、`/internal/*`、`/health` 等属**内部/辅助/服务间**能力，按设计无需独立前端入口（详见 §4），不计为缺口。

## 3. 分应用覆盖结论

- **Stoka**（深度审计）：核心覆盖 ~88%+。导入(模板→预检→确认)、批量删除、角色/客户范围过滤、计算引擎(手动+自动)、备份/恢复(含确认门槛)、操作日志、计算历史 diff 均已覆盖。真缺口见 §2（均 P2/P3）。
- **FormDesk**：复核后核心与配置面板（签章预设、客户分配、主数据 CRUD、双面 PDF 导出）均有入口。初版报告的 P1 缺口为假阳性。剩余 Unknown 项需定点复核而非默认补建。
- **Seal**：建案、文件上传(审批截图/合同)、PDF 预览盖章、图层保存、归档校验、资产/文件夹 CRUD 均有入口。初版 P0/P1 缺口为假阳性。
- **PassAuth/platform**：登录、账号 CRUD、状态启停、密码重置/临时密码、模块授权、业务权限转发(FormDesk 客户权限 / Stoka 角色与默认客户)、登录记录、系统连接、权限调试均在 IdManager/相关组件实现。

## 4. 按设计无需前端入口（不计缺口）

按治理规则，以下能力标注豁免原因：

| Capability | 豁免原因 |
|---|---|
| `/internal/*`（各应用平台内部 profile/health/module-access） | service-to-service / 平台内部，前端不可达 |
| `POST /inventories/align`、`/customer-orders/feasibility`、`/shipments/bulk`、`/shipments/calculate-dates` | 内部辅助/被导入与表单计算调用，非独立用户动作 |
| `GET /allocations`、`/shortages`、`/alerts`（原始计算结果） | 经覆盖率/全盘透视视角呈现，不直接暴露原始表 |
| `DELETE /auth/permission-debug`、`POST /calculation/run?today=` | 调试/模拟，非生产用户入口 |
| 密码哈希、会话令牌、限流、PDF 渲染/盖章异步服务 | 安全/系统级，不应有前端入口 |

## 5. 交付 Codex 的覆盖类任务（次优先，UI 统一化优先于此）

| 任务 | 范围 | 优先级 | 前置 |
|---|---|---|---|
| 补货队列行内处置动作 + 反馈 | Stoka CoverageBoardPage | P2 | 先与产品确认 `updateShortageWorklistItem` 可编辑字段语义 |
| 定点复核 Unknown 项（Codex Agent 6） | formdesk/seal/platform | 治理 | 用 file:line 确认是真缺口再决定是否补建，禁止默认补建 |
| 单对象审计历史下钻（可选） | Stoka 计划/订单行 | P3 | 复用 operation-logs 查询 |

## 6. 防回归（写入治理文档）

- 新增后端能力必须判断是否需要前端入口；不需要的必须标注豁免原因（internal / system job / admin only / service-to-service / deprecated / future / feature flag / permission gated）。
- 覆盖审计必须**读到表单/弹层实现**再判 Missing；大文件应用禁止以「未在摘要中看到」当作「不存在」（本次假阳性教训）。
- 详见 [BACKEND_FRONTEND_COVERAGE_STRATEGY.md](BACKEND_FRONTEND_COVERAGE_STRATEGY.md)。
