# 后端能力 → 前端入口 覆盖治理策略

> 归属：产品覆盖治理 / Phase 5
> 最后更新：2026-09-06
> 依据：[BACKEND_FRONTEND_COVERAGE_AUDIT.md](BACKEND_FRONTEND_COVERAGE_AUDIT.md)

## 1. 目标

让「后端已具备/已补齐/业务必须存在的能力」与「前端入口」保持可治理的对应关系：要么有入口，要么显式声明无需入口及原因。避免能力沉默地缺前端入口，也避免把已有入口误判成缺失而重复造。

## 2. Source of Truth

- **后端能力清单**：以 manifest 应用清单及各应用 `backend/apps/<app>/server/` 的实际路由挂载、`createApp.ts`、权限中间件和输入校验为准；不能只查 `*Routes.ts`。
- **前端入口事实**：以 `frontend/apps/<app>/src` 中**实际渲染的表单/按钮/列/筛选/状态**为准，必须读到实现，不以「摘要里没看到」为缺失依据（本轮假阳性教训）。
- **覆盖判定登记**：以 [BACKEND_FRONTEND_COVERAGE_AUDIT.md](BACKEND_FRONTEND_COVERAGE_AUDIT.md) 为登记台账。

## 3. 新增后端能力时的判定流程（必须执行）

每新增/改动一个后端能力，PR 必须回答：

1. 这个能力是否面向最终用户？
   - 否 → 标注豁免原因之一并停止：`internal only` / `system job only` / `admin only` / `service-to-service only` / `deprecated` / `future feature` / `feature flag` / `permission gated`。
   - 是 → 继续。
2. 对应前端入口是什么类型？页面 / CTA / 表单字段 / 表格列 / 筛选排序 / 详情 / 权限显隐 / 错误提示 / 状态反馈 / 异步进度。
3. 该入口是否已存在？（grep 实际实现确认）存在则登记 Covered；不存在则建条目并定级 P0–P3。
4. 涉及以下类别必须同时检查对应前端：
   - 新增 **required field** → 前端表单必须有该字段（含校验与错误提示）。
   - 新增 **workflow action**（状态流转）→ 前端必须有 CTA + 成功/失败反馈。
   - 新增 **permission** → 前端必须有显隐/禁用/说明。
   - 新增 **error code** → 前端必须有用户友好提示（非 generic error）。
   - 新增 **async job** → 前端必须有状态/进度/失败重试。
   - 新增 **import/export/bulk** / **audit log/history** / **settings/flag** / **file/attachment** → 前端必须有对应入口。

## 4. 优先级定义

- **P0**：核心业务流程无法完成。
- **P1**：重要能力缺入口，用户必须依赖人工/数据库/脚本/接口工具。
- **P2**：入口不完整，影响效率、状态理解、权限理解或错误处理。
- **P3**：低频或辅助能力不完整。

## 5. 当前结论与范围

当前七应用审计、已确认修复、兼容与退役入口见 [覆盖审计](BACKEND_FRONTEND_COVERAGE_AUDIT.md)。不得沿用历史四应用“全部端到端可用”作为当前全覆盖证明。前端入口存在、聚焦测试通过、本地真实流程验收和生产验证分别记录。

Stoka 计划/订单对象历史保持 Covered，已有行内入口与权限回归，不因写入口退役而删除。

已退役接口返回 404/410 属保护行为，不是需要补建前端的能力。沿用旧名称但仍被有效业务使用的读取、受控修改、计算或审计接口应按当前实现判断。

## 6. Review / Regression Checklist（API-to-UI Coverage）

**PR Review Checklist（覆盖）**：
- [ ] 新增/改动后端路由是否在覆盖台账登记 Covered 或豁免原因？
- [ ] 新增 required field / workflow action / permission / error code / async job 是否检查并补了对应前端入口？
- [ ] 判定 Missing 前是否 grep 到前端**实际实现**（避免假阳性）？

**Regression Checklist（覆盖）**：
- [ ] 关键路径有前后端贯通测试（required field 校验、workflow action CTA、permission 显隐、error 提示、状态反馈）。
- [ ] 标注为「无需前端入口」的能力，豁免原因仍成立。

## 7. 与 UI 治理的关系

覆盖治理回答「能力是否有入口」，UI 治理（[trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md)）回答「入口是否一致、是否复用共享组件」。两者共用同一套 PR/Regression checklist 入口（见 PR_REVIEW_CHECKLIST / REGRESSION_CHECKLIST）。
