# Trada 历史资料索引

从这里查找已入库的调查、设计、实施和验收记录。原文保留当时看到的环境、授权和结果。需要执行当前操作时，请从[现行文档索引](README.md)进入对应规范或手册。

## 备份、检查点与旧功能退役

| 记录 | 查阅用途 |
|---|---|
| [检查点去重阶段交付](reports/2026-11-08-checkpoint-dedup-delivery.md) · [证据](reports/2026-11-08-checkpoint-dedup-evidence.json) | 查前五组检查点的成组归档和实际还原结果。 |
| [检查点与历史备份退出整改](reports/2026-11-08-checkpoint-retirement-delivery.md) · [证据](reports/2026-11-08-checkpoint-retirement-evidence.json) | 查扩展后的恢复验收、待批准原件与保留清单。 |
| [已批准原件清理结果](reports/2026-11-08-approved-checkpoint-cleanup.md) · [证据](reports/2026-11-08-approved-checkpoint-cleanup-evidence.json) | 查上一步批准后的实际退出结果、冷快照和保留对象。 |
| [Expenses 文字备份整改](reports/2026-11-08-expenses-text-backup-retirement.md) · [证据](reports/2026-11-08-expenses-text-backup-evidence.json) | 查文字备份与附件边界的专项验收。 |
| [旧功能与架构退役核查](reports/2026-11-08-trada-legacy-architecture-audit.md) → [退役实施记录](reports/2026-11-08-trada-legacy-retirement-implementation.md) | 从初始候选追到获准实施的范围与保留依赖。 |
| [备份与退役源码整合](reports/2026-11-08-trada-maintenance-integration.md) · [来源映射](reports/2026-11-08-integration-source-map.json) | 查整合所用提交、重叠处理和当时的交付状态。 |

现行入口见[备份维护](runbooks/backup-maintenance.md)及[范围发布与中断恢复](runbooks/scoped-release.md)。

## 飞书接入与业务设计

- [广荟报销身份初查](investigations/expenses-guanghui-identity-2026-11-10.md) → [旧证明补查与验证入口修复](investigations/expenses-guanghui-identity-followup-2026-11-10.md)。现行配置见 [Expenses 飞书配置](integrations/expenses-feishu-setup.md)。
- [关联审批控件研究](integrations/feishu-associated-approval-openapi-research.md)与 [Seal 飞书开放平台调研](integrations/seal-feishu-setup-research.md)保留当时的接口、字段和权限证据。Seal 当前应用入口见 [Seal 后端说明](../backend/apps/seal/README.md)。
- [多客户合同与订单重构方案](designs/multi-customer-contract-orders.md) → [替代方案与接入边界复核](designs/contract-orders-bitable-alternatives.md)。前者保留附件推导和字段设计，后者补充接入、运费、余额与身份连续性的核查。
- Folio 的初始建表、旧目录及兼容模式资料见[资料中心索引](product/master-data-center/README.md#演进与兼容资料)。
- [依赖安全手册](runbooks/dependency-security.md#历史核查记录)保留历史核查结果。当前依赖以锁文件和当次检查为准。

## 界面设计与验收

- [设计系统目标架构与迁移契约](ui/TRADA_DESIGN_SYSTEM_TARGET_ARCHITECTURE_AND_MIGRATION_CONTRACT.md)含迁移阶段、范围和本地验收基线。现行界面规则见 [Trada UI 规范](ui/trada-ui-design-system.md)。
- [全局菜单宽度排查与修正](investigations/global-navigation-width.md)按时间保留复现、修正和验证证据。
- 设计验收记录包括[角色与权限编辑器](../design-qa.md)、[Label](../frontend/apps/label/design-qa.md)和 [Richer](../frontend/apps/richer/design-qa.md)。
- 维护页原型保留[页面](prototypes/trada-maintenance/index.html)、[桌面截图](prototypes/trada-maintenance/screenshot.png)和[手机截图](prototypes/trada-maintenance/screenshot-mobile.png)。

## 按文件追溯变更

在仓库根目录使用 `git log --follow -- <文件路径>` 查找文件变更，再用 `git show <提交>:<当时的文件路径>` 读取对应版本。
