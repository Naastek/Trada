# Fapiao 退役记录

状态：**已退役**（2026-07-25）。

Fapiao 已完成历史使命。当前仓库不再包含 Fapiao 前后端工作区、技术键、App grant、应用切换入口、构建与测试任务、Nginx 路由、生产备份任务或运行服务定义。后续发票规则、报销工作台和飞书费用流程只在 Expenses 演进。

## 最终边界

- Expenses 始终保留自己的 `expenses` 技术键、`/trada/expenses/` 路由、SQLite、上传目录、权限、规则、批次、审计和飞书集成。本次退役不迁移、合并或改写任何 Expenses 数据和功能。
- `/trada/fapiao/*` 与 `/trada/fapiaorule/*` 均为已退役 URL，必须返回 404；不得重定向到 Expenses，避免把两个历史数据边界误认为同一应用。
- 生产部署在切换新版本时停止并禁用遗留 `fapiaorule.service`，移走 unit，再验证两个旧 URL 均为 404。任一退役门禁失败会触发发布回滚。
- Fapiao 历史 SQLite、SQLite sidecar、上传文件和专属隔离残留已于 2026-08-12 按明确授权永久擦除；未保留 Fapiao 业务数据归档，Expenses 数据未被触碰。
- 账号删除工具只在 Fapiao SQLite、`-wal`/`-shm`/`-journal` sidecar 与上传目录全部不存在时视为已永久退役并跳过该历史阶段；若主库已删除但任一 sidecar 或上传目录仍存在则 fail closed，避免遗漏可恢复的数据页。该兼容判断不是可运行 App、共享业务接口或恢复 Fapiao 的入口。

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
3. 发布脚本可回滚旧服务退役动作，并在成功发布后确认旧 URL 为 404；
4. Fapiao 引用只允许出现在本退役记录、负向架构门禁与回归测试、部署退役及回滚兼容代码，以及账号擦除工具的永久退役兼容判断；这些引用必须能说明“已退役、不得恢复运行时”的边界，不得重新注册 manifest、workspace、授权、路由、构建或服务入口；
5. 生产路径、SQLite sidecar、上传目录和专属隔离残留均已取得删除后证据；5 条遗留 Fapiao module grant 已删除，7 条平台审计记录按审计边界保留；Expenses 业务数据未删除、迁移或改写。
