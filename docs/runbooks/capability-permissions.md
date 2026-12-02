# 五个 App 的用户功能权限运维

本页描述源码中的发布要求；本地实现与验证不代表生产已经启用。

## 持久化与凭据

Expenses、Calculator、Folio、Label 在各自数据库新增 `<app>_capability_overrides` 和 `<app>_capability_audit`。Buttercheck 使用 `/var/lib/buttercheck/buttercheck-permissions.sqlite`，只持久化权限，不持久化任务材料。普通用户无覆盖时保留原能力；平台管理员不可单独取消功能权限。

正式部署为五个服务配置独占的 `capabilities/internal.env`，从 PassAuth 环境提取通过强度校验的 `TRADA_INTERNAL_TOKEN`。`prepare-capability-env.mjs` 不修改共享父目录权限，现有文件不一致时拒绝覆盖。该文件内容进入运行时 hash 校验；轮换需走正式发布流程，不能只改一个服务。

Buttercheck 首次初始化由正式发布入口明确执行；应用正常启动不会创建缺失的生产权限库。后续发布前在线备份权限库，运行时检查固定数据库路径及文件身份。回滚仍保留权限库与备份，不能删除它恢复默认放行。

## 主机每日备份前置条件

独立去重仓库接管后，`shared-project-daily-backup` 负责调度，权限库和身份库的备份由 `shared-project-backup-producer` 生成。安装路径和恢复步骤见[主机工具说明](../../trada/tooling/host-maintenance/project-backup-dedup.md)。下文的补丁适用于仍使用旧入口的主机。

仓库中的 [主机补丁](../../trada/tooling/scripts/ops/host-patches/capability-backup.patch) 对应 `shared-project-daily-backup` 和 `verify-backup-manifest.mjs`。必须先审核主机原文件并在获得发布授权后应用补丁，核对结果与 `release-coverage.json` 的精确 hash 一致；覆盖门禁未通过时禁止绕过。补丁兼容旧 v4 备份校验，新备份增加 Buttercheck 权限库。同日旧备份缺少该库时生成新 revision，不复用旧集合。实际主机安装与生产恢复需另行验收。

发布前执行 `npm run deploy:status`、`npm run deploy:plan`，按计划使用确认完整 HEAD 的正式入口，不直接启停服务或删除 journal。恢复前先创建当前状态备份，再校验来源快照、数据库身份和完整性；与其他 App 一样按授权的恢复范围执行。

## 账号删除兼容

`trada/tooling/account-erasure/delete-auth-user.mjs` 的 Folio 与 Buttercheck 路径必须通过 `--folio-sqlite`、`--buttercheck-sqlite` 或对应 `TRADA_FOLIO_SQLITE_PATH`、`TRADA_BUTTERCHECK_SQLITE_PATH` 显式提供绝对路径。工具先冻结目标账号并验证在线备份，再删除该账号权限覆盖；权限审计的操作者与目标按既有 pseudonym 规则匿名化，保留审计事件。只有审计、没有覆盖记录的账号同样处理。不得为验证功能而删除正式账号。

## 管理员自验

进入 PassAuth → 用户与权限 → 选择普通测试账号 → 业务权限 → 选择五个 App 中的一个。取消一个功能、输入目标用户名并保存，读回成功后刷新应仍取消；使用该账号执行相应操作应被拒绝。重新勾选并保存后恢复。App 开通开关、原数据可见范围和会话门禁仍单独生效。
