# 运行时契约

本契约统一服务、备份和环境的可声明边界，不引入统一运行时框架。`trada/tooling/scripts` 提供公共工具的正式实现和检查；根目录 `scripts/` 仅为兼容入口。实际启动顺序、连接探测、迁移、资源限制、恢复动作和业务数据边界由每个 `backend/apps/*` 自行实现。

## 服务生命周期

每个 App 的运行时声明应能让工具和运维判断：服务身份、监听/公开路径、依赖类别、健康判定、优雅停止条件、维护态能力和启动前置条件。声明不是命令编排：工具不得猜测数据库、对象存储、外部连接或迁移的实际启动顺序。

- App 的 `server/index.ts` / `createApp.ts` 负责建立、关闭和错误处理；App 自己决定何时可接收请求。
- 健康检查必须区分进程存活、可服务、维护中和依赖不可用；不能以 HTTP 进程存在宣称业务已可写。
- 线上发布脚本只按已声明范围停止、备份和恢复目标 App，不能扩展到其他 App。canonical 实现位于 `trada/tooling/scripts`，根入口只作兼容转发。
- 后台调度器只属于启动它的 App；停止时必须停止或取消该 App 的工作，不能残留跨 App 任务。

现有证据：各 App 的 `backend/apps/*/server/index.ts`、`createApp.ts`；发布运行时检查在 `trada/tooling/scripts/ops/app-release-runtime.mjs` 和 `trada/tooling/scripts/ops/app-release-runtime.test.mjs`。每个涉及生命周期改动的 App 增加或更新其 `createApp.test.ts`。

### 当前运行入口的资源归属

以下是现有实现的登记，不表示各 App 已统一实现优雅停止；本轮只迁移公共归属，不改变这些业务运行行为。

| App | 现有退出顺序与资源所有者 | 当前限制 |
| --- | --- | --- |
| PassAuth | `backend/apps/platform/server/index.ts` 建立账号仓储与 HTTP 监听 | 入口未注册 SIGTERM/SIGINT 优雅关闭；不能将进程退出等同于主动排空 |
| FormDesk | `backend/apps/formdesk/server/index.ts`：停止 HTTP 接收 → 关闭 PDF renderer → finally 关闭 SQLite 仓储 → 退出 | PDF renderer 与仓储均由 FormDesk 独占 |
| Stoka | `backend/apps/stoka/server/index.ts` 建立数据库池，恢复过期备份状态，再启动 HTTP；后台任务由 `createApp.ts` 的模块创建 | 入口未注册 SIGTERM/SIGINT 排空和 pool.end；不能声明后台任务已被统一取消 |
| Seal | `backend/apps/seal/server/index.ts`：取消飞书重试 timer → 停止 HTTP 接收 → 关闭飞书 store → 关闭业务仓储 → 退出 | importer 的在途任务不因清除 timer 自动取消 |
| Expenses | `backend/apps/expenses/server/index.ts`：取消飞书刷新 timer → 停止 HTTP 接收 → 尝试终止 OCR worker → finally 关闭集成与仓储 → 退出 | OCR 终止错误目前被入口忽略；不能将零退出码当成该步骤成功证据 |
| Richer | `backend/apps/richer/server/index.ts`：停止 HTTP 接收 → pool.end → finally 退出 | 当前 finally 退出不能证明 pool.end 成功 |
| Calculator | `backend/apps/calculator/server/index.ts`：停止 HTTP 接收 → 关闭 SQLite 仓储 → 退出 | 无跨 App 后台任务 |
| Folio | `backend/apps/folio/server/index.ts` 清除订阅/事件/投影 timer，停止 HTTP，关闭 inbox，再停止同步并运行投影，finally 关闭仓储 | finally 零退出码不证明前序步骤全部成功；不能据此声明全部在途任务已排空 |
| Buttercheck | `backend/apps/buttercheck/server/index.ts` 停止 HTTP 后关闭内存仓储、清空证据并退出 | 入口未显式等待识别队列排空；会话资料不进入持久化备份 |
| Label | `backend/apps/label/server/index.ts` 停止 HTTP 后关闭本地 SQLite 仓储并退出 | 模板属于 Label，Folio 资料仍由 Folio 管理 |

这些差异保留在 App；以后修改任一退出行为时，应由该 App 补充连接排空、任务终态和失败传播测试，而不是在公共层猜测资源生命周期。

## 备份与恢复

备份由数据所有 App 负责，公共工具只核验元数据、范围和完整性证据。

1. 备份前声明 App、数据版本、时间、范围、完整性校验、加密/访问边界和恢复前置条件；不把密钥、连接串、业务记录或备份文件加入公共层或版本库。
2. Postgres 备份在一致快照中读取关联表；恢复在事务或 App 定义的等价原子协议中进行，并先创建可用的恢复前备份。SQLite 在线备份使用在线备份 API，不能裸复制活跃主文件。
3. 恢复是明确授权的 App 操作，必须维护态隔离写入、记录审计并给出失败/未知提交结果。工具不得用全局恢复命令跨 App 重放数据。
4. 保留、销毁、异地复制、上传目录和业务可读性验证因 App 与数据类型而异，保持 App 配置；公共层只接受已脱敏的结果和校验状态。

Stoka 的实现和回归在 `backend/apps/stoka/server/modules/backup/backupService.ts`、`backend/apps/stoka/server/modules/backup/transactionProtocol.ts`、`backend/apps/stoka/server/modules/backup/backupService.test.ts`、`backend/apps/stoka/server/modules/backup/transactionProtocol.test.ts`；Richer 的备份清单在 `backend/apps/richer/scripts/backup-manifest.mjs`。其它 App 的存储与恢复测试不得因本契约而合并。

共享主机日备份与发布 checkpoint 的覆盖、配对、额外证据保留和失败退出规则见[备份维护与保留](../runbooks/backup-maintenance.md)。共享工具安装与业务代码发布分别记录；数据恢复仍由 App 自己的授权与事务契约约束。

## 环境与能力声明

环境声明分为公开构建值、服务器私有配置和可审计能力状态：

- 浏览器只接受显式公开的 `VITE_*` 值；token、密码、内部地址、数据库与外部服务凭据只在服务器环境读取。
- App 在启动时验证必需值、格式、弱/占位密钥和生产条件；缺少或不可信配置应 fail closed，而非以开发默认值启动生产能力。
- `trada/foundation/shared` 中的 App manifest 仅声明技术键、生命周期、工作区、端口/路径等可共享元数据，不能替代 App 的机密配置，也不保存业务权限。
- 对外部集成只声明“未配置、待验证、已连接、降级/失败”等可解释能力状态；不要把凭据存在误报为连接成功。

当前证据包括各 App `server/runtimeConfig.ts`、Stoka `server/env.ts` 及相应 `runtimeConfig.test.ts`，以及 `trada/foundation/shared/src/app-manifest.json` 和 `trada/foundation/shared/test/appManifest.test.ts`。App 环境实现路径不变。

## 非目标：任务、缓存、并发与外部通信

本契约不把任务缓存、并发控制或外部通信做成全局服务。公共代码只能提供可取消请求、明确结果分类和不含业务数据的观测字段：

- 不设置跨 App 默认重试、指数退避、缓存 TTL、共享队列或同一幂等键空间；调用 App 基于操作是否可安全重试决定。
- 并发版本、数据库锁、事务、未知提交结果和冲突提示留在 App。Stoka 的 `backend/apps/stoka/server/modules/shared/advisoryLocks.ts` 与 `backend/apps/stoka/server/modules/backup/transactionProtocol.ts` 是 App 特定证据，不能被包装成万能锁。
- Feishu 等外部通信继续隔离 App 凭据、webhook、映射、审批和审计。Stoka、Seal、Expenses 的集成实现互不复用。

请求的 401 仍必须触发统一会话硬门禁；任何缓存、任务或未保存编辑都不能绕过或延迟撤销。界面刷新和草稿规则见 [信息与编辑契约](../ui/information-and-editing-contracts.md)。
