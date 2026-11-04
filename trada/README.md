# Trada 公共层

`trada/` 是 Trada 的公共层入口。它只放跨 App 已通过准入的设计系统、基础能力、工具链和当前规范；业务页面、领域规则、权限、数据、存储和运行时仍由各自 App 持有。

| 目录 | 职责 |
| --- | --- |
| `design-system/` | `@trada/ui` 的业务无关组件、样式、状态与会话呈现。 |
| `foundation/` | 稳定的 shared、contracts 与 backend transport 不变量。 |
| `tooling/` | 可复用配置预设及发布、校验、脚手架等 canonical 脚本。 |
| `docs/` | 当前架构、开发、UI、运维和检查清单规范。 |

`packages/formdesk-domain` 是 FormDesk 专属领域包；`packages/document-text` 为 Expenses 与 Buttercheck 提供通用文字提取；`packages/feishu-identity` 使用独立 SQLite 保存经来源验证的个人组织身份，由 PassAuth 托管接口。它们保持各自边界，不因多个消费者而整体迁入 foundation。`backend/integrations/feishu-ingress` 是由 PassAuth 托管的事件验签与分流工作区，不是业务 App，也不持有业务存储。`frontend/apps/*` 与 `backend/apps/*` 保持业务所有权，具体消费者见 [仓库地图](../docs/architecture/current-repo-map.md)。

根目录 `scripts/` 只保留兼容转发；已迁移公共规范在根 `docs/` 保留链接入口，领域规则、部署配置与历史证据仍留在原目录。新增公共能力在 `trada/` 内维护。开始变更前阅读 [开发规范](../docs/development.md)、[公共能力台账](../docs/architecture/public-capabilities.md) 和适用的 [UI 设计系统](../docs/ui/trada-ui-design-system.md)。
