# Fapiao 退役记录

状态：**已退役**（2026-07-25）。

Fapiao 已完成历史使命。当前仓库不再包含 Fapiao 前后端工作区、技术键、App grant、应用切换入口、构建与测试任务、Nginx 路由、生产备份任务或运行服务定义。后续发票规则、报销工作台和飞书费用流程只在 Expenses 演进。

## 最终边界

- Expenses 始终保留自己的 `expenses` 技术键、`/trada/expenses/` 路由、SQLite、上传目录、权限、规则、批次、审计和飞书集成。本次退役不迁移、合并或改写任何 Expenses 数据和功能。
- `/trada/fapiao/*` 与 `/trada/fapiaorule/*` 均为已退役 URL，必须返回 404；不得重定向到 Expenses，避免把两个历史数据边界误认为同一应用。
- 生产部署只检查已退役状态：发现遗留 service、源码目录、配置指向的静态目录、SQLite、sidecar 或上传目录即拒绝发布，交由单独的离线核对处理。发布仍检查两个旧 URL 为 404；当前应用的备份和失败回滚保持有效，部署不再执行 Fapiao 停服、搬移、备份、清理或恢复。
- Fapiao 历史 SQLite、SQLite sidecar、上传文件和专属隔离残留已于 2026-08-12 按明确授权永久擦除；未保留 Fapiao 业务数据归档，Expenses 数据未被触碰。
- 账号删除工具只在 Fapiao SQLite、`-wal`/`-shm`/`-journal` sidecar 与上传目录全部不存在时跳过该历史阶段；任何遗留物（包括主库和悬空符号链接）均 fail closed。专属业务擦除和备份 adapter 已移除。
- 为兼容已在退役状态生成的账号擦除检查点，保留 schema v1/v2 的具名 `fapiaorule` 阶段和空 fingerprint；不得把该阶段映射到 Expenses 或其它应用。携带 Fapiao 备份 artifact 或非空 fingerprint 的旧检查点拒绝恢复，保留原证据等待离线核对。
- 检查点兼容责任归 `trada/tooling/scripts/ops/delete-auth-user.mjs` 维护者；只有确认现存 schema v1/v2 恢复任务全部完成或经单独验证迁移后，才可移除该历史阶段。它不允许注册业务 adapter。
- 旧 Fapiao CLI/env 路径参数仅作只读残留检测提示；部署始终额外检查原安装的标准静态、SQLite、sidecar 和上传路径，账号工具也始终检查标准 SQLite、sidecar 和上传路径，旧参数为空也不能绕过检测。不再提供 `inventory` / `retirement-manifest` 部署备份命令。现有历史文件、备份和平台审计不由本次代码清理改写或删除。

## 已移除的表面

- `frontend/apps/fapiaorule/` 与 `backend/apps/fapiaorule/`
- manifest 中的 `fapiaorule` 条目及生成的模块键
- PassAuth 账号中心授权列、登录 next allowlist 和应用切换入口
- 根工作区的 Fapiao dev/build/lint/test 命令
- `/trada/fapiao/`、`/trada/fapiao/api/*` 及旧 `/trada/fapiaorule/*` Nginx locations
- Fapiao systemd 安装、启动、健康检查、备份和发布参数
- 临时退役审计脚本与准备阶段文档结论

## 验收原则

退役完成必须同时证明：

1. manifest、workspace、授权和 UI 不再暴露 Fapiao；
2. Expenses 的技术键、路由、端口、workspace、构建和测试保持有效；
3. 发布脚本拒绝遗留运行时/数据，保留当前应用回滚，并在成功发布后确认旧 URL 为 404；
4. Fapiao 引用只允许出现在本退役记录、负向架构门禁与回归测试、部署的只读退役状态检测，以及账号擦除工具的永久退役/检查点兼容判断；这些引用必须能说明“已退役、不得恢复运行时”的边界，不得重新注册 manifest、workspace、授权、路由、构建或服务入口；
5. 生产路径、SQLite sidecar、上传目录和专属隔离残留均已取得删除后证据；5 条遗留 Fapiao module grant 已删除，7 条平台审计记录按审计边界保留；Expenses 业务数据未删除、迁移或改写。
