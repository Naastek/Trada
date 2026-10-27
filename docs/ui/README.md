# Trada UI 文档索引

UI 规则只有一个当前 source of truth：[trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md)。代码公开入口、组件职责和维护命令见 [`@trada/ui` README](../../trada/design-system/README.md)。

## 当前规范

- [trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md)：视觉 token、组件选择、共享/业务边界、交互、权限展示、新 App 接入和例外登记。
- [PR_REVIEW_CHECKLIST.md](../../trada/docs/checklists/PR_REVIEW_CHECKLIST.md)：提交前 review 清单。
- [REGRESSION_CHECKLIST.md](../../trada/docs/checklists/REGRESSION_CHECKLIST.md)：跨应用回归清单。
- [BACKEND_FRONTEND_COVERAGE_STRATEGY.md](../product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md)：后端能力到前端入口的治理规则。

Checklist 只引用并检查规范，不新增设计规则。新增或修改 UI 规则时，先更新主规范和共享实现/护栏，再同步 checklist。

## 当前实现入口

- [2026-10-27 项目状态核对](../development/2026-10-27-project-status.md)：主线已包含字段反馈、飞书设置及全部运行 App 的滚动和交互整合；本次文档核对不重新认证旧浏览器证据或生产状态。
- [组件反馈与原件关联](../../trada/docs/ui/component-feedback-and-evidence.md)：控件 loading、错误关联、筛选清除和证据入口的当前接口。
- [融合研究与实施记录](../../trada/docs/ui/references/2026-10-26-implementation.md)：隔离实施采用结果及其验证边界。
- [上游参考库](../../trada/docs/ui/references/README.md)：Arc、Ant、Carbon 的来源、比较和能力边界。

## 实施契约与历史账本

- [R1 七项开发交接](design-system-r1-handoff.md)：2026-10-23 的 P0 至 P6 实施输入，覆盖品牌名、身份、勾选、PassAuth 访问管理、页面原型、受控主题和菜单去重；其中的提交与部署状态只适用于当时检查点。R1 完成不等于 M1 至 M5 全部完成。
- [R1 执行报告](design-system-r1-execution-report.md)：本轮完整门禁、浏览器矩阵、候选输入与逐文件证明、条件跳过、独立评审和资源清理；[最终收据](design-system-evidence/design-system-r1-final-gates-receipt.json)可按原始日志及哈希复核。
- [Trada Design System 目标架构与迁移契约](TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md)：分层、职责、Token、门禁、例外与 M1 至 M5 阶段验收；增列 R1 目标和现行规则的过渡关系，不替代当前规范。A+B 已快进 main，历史“待快进”仅适用于其旧检查点。
- [Design System 实施账本](DESIGN_SYSTEM_IMPLEMENTATION_LEDGER.md)：2026-10-23 R1 与 A+B 章节保留当时的批次、收据和基线；页面数量与验收覆盖以对应机器目录和收据为准，运行证据未因文档更新而升级。

- [A+B 最终执行报告](design-system-a-b-execution-report.md)：A+B 当时的十项验证、只读修复、历史与本次证据、未覆盖风险及快进边界；其中待快进状态不代表 R1 当前状态。

## 历史决策与证据

以下文档用于追溯设计演进、审计或发布证据，不是当前开发入口：

- `UI_UNIFICATION_STRATEGY.md`、`UI_AUDIT_REPORT.md`、`STOKA_HEADER_DESCRIPTION_RCA.md`
- `APPSHELL_EXTRACTION_REPORT.md`、`ui-package-boundary-audit.md`
- `FINAL_UI_UNIFICATION_*`、`POST_CX_UI_VISUAL_VERIFICATION.md`、`POST_RELEASE_ACCEPTANCE_REVIEW.md`
- `design-readiness-*`、`priority-first-interface-contract.md`、`stoka-ux-redesign-plan.md`

历史文档中的应用数量、待办状态、commit、部署结果和组件现状只对其记录时点有效；当前事实以代码、App manifest、主规范和自动化护栏为准。
