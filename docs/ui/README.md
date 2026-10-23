# Trada UI 文档索引

UI 规则只有一个当前 source of truth：[trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md)。代码公开入口、组件职责和维护命令见 [`@trada/ui` README](../../trada/design-system/README.md)。

## 当前规范

- [trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md)：视觉 token、组件选择、共享/业务边界、交互、权限展示、新 App 接入和例外登记。
- [PR_REVIEW_CHECKLIST.md](../../trada/docs/checklists/PR_REVIEW_CHECKLIST.md)：提交前 review 清单。
- [REGRESSION_CHECKLIST.md](../../trada/docs/checklists/REGRESSION_CHECKLIST.md)：跨应用回归清单。
- [BACKEND_FRONTEND_COVERAGE_STRATEGY.md](../product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md)：后端能力到前端入口的治理规则。

Checklist 只引用并检查规范，不新增设计规则。新增或修改 UI 规则时，先更新主规范和共享实现/护栏，再同步 checklist。

## 实施契约与账本

- [Trada Design System 目标架构与迁移契约](TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md)：已授权分阶段实施；第一批已完成本地整合验收并同步主工作区；当前A最小机器目录、B的FormDesk预览回流已适配完成后的main `49981a70`，合并版本的规定全量验证和报告已完成，main快进待单独确认，其余迁移范围见账本。契约保持分层、职责、Token、门禁、例外与阶段验收，不替代当前规范。
- [Design System 实施账本](DESIGN_SYSTEM_IMPLEMENTATION_LEDGER.md)：包含第一批历史证据及本轮已通过静态门禁的M1机器基线的10 App/70页面入口、未验证边界、FormDesk单一合成任务验收与阶段检查点；不代表 M1–M5 全部完成。

- [A+B最终执行报告](design-system-a-b-execution-report.md)：合入main后的当前终态、10项验证、只读修复、历史与本次证据、未覆盖风险及快进边界。

## 历史决策与证据

以下文档用于追溯设计演进、审计或发布证据，不是当前开发入口：

- `UI_UNIFICATION_STRATEGY.md`、`UI_AUDIT_REPORT.md`、`STOKA_HEADER_DESCRIPTION_RCA.md`
- `APPSHELL_EXTRACTION_REPORT.md`、`ui-package-boundary-audit.md`
- `FINAL_UI_UNIFICATION_*`、`POST_CX_UI_VISUAL_VERIFICATION.md`、`POST_RELEASE_ACCEPTANCE_REVIEW.md`
- `design-readiness-*`、`priority-first-interface-contract.md`、`stoka-ux-redesign-plan.md`

历史文档中的应用数量、待办状态、commit、部署结果和组件现状只对其记录时点有效；当前事实以代码、App manifest、主规范和自动化护栏为准。
