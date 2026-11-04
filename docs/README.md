# Trada 文档索引

只放**当前有效**的规范、契约和操作手册。计划、审计、执行报告不进仓库，历史从 git 追溯。硬约束见 [AGENTS.md](../AGENTS.md)。

| 目录 | 内容 |
|---|---|
| [development.md](development.md) | 日常开发、验证范围、完成标准、版本追溯 |
| [architecture/](architecture/) | [仓库地图](architecture/current-repo-map.md)、[认证边界](architecture/auth-boundaries.md)、[依赖边界](architecture/dependency-boundaries.md)、[运行时边界](architecture/runtime-boundaries.md)、[manifest 治理](architecture/app-manifest-governance.md)、[公共能力](architecture/public-capabilities.md) |
| [ui/](ui/README.md) | [UI 唯一规范](ui/trada-ui-design-system.md) 及配套契约 |
| [domain/](domain/) | [Stoka 业务规则](domain/stoka-rules.md)、[Richer 财务与合同规则](domain/richer-rules.md) |
| [product/](product/) | Folio 正式资料契约（[索引](product/master-data-center/README.md)）、Buttercheck PRD、Richer 角色工作区、Seal 印章 |
| [runbooks/](runbooks/) | 生产操作：[发布 Quickstart](runbooks/release-quickstart.md)、[范围发布与恢复](runbooks/scoped-release.md)、[备份维护](runbooks/backup-maintenance.md)、Folio 切换、各 App 运维 |
| [checklists/](checklists/) | PR Review、回归、API→UI 覆盖清单 |
| [integrations/](integrations/) | 飞书接入说明 |
| [user/](user/) | Stoka 用户说明 |
| [adr/](adr/) | 架构决策记录 |

## 写文档的规则

- 写当前真实状态；规则只在一个地方定义，其他地方链接过去。
- 新文档放进上面某个目录；放不进去的多半是计划或报告，不要提交。
- 测试不读取文档内容；改文档不应该让任何测试失败。
