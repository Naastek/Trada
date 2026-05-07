# 2026-05-07 全库清理计划

## 目标

让活跃文档、当前代码入口和兼容层状态与现有 Trada 仓库一致，避免后续开发误用旧路由、旧 Stoka 三档需求模型或已不挂载的服务模块。

## 当前事实

- 当前线上/本地部署契约是 `/passauth/api/*`、`/formdesk/api/*`、`/stoka/api/*`。
- 根 `/api/*` 只作为 FormDesk 兼容路由保留，不能用于新模块。
- Stoka 当前业务入口是客户计划线和实际提货线；旧 `/api/demands`、`/api/effective-demands` 和 `/api/historical-forecasts` 已从路由表移除，统一走 `404`。
- Stoka 的 `demand_plans`、`historical_sales`、`outbound_logs` 等旧表仍保留为迁移/历史数据兼容或旧消费速率来源，不作为新 UI/API 写入入口。

## 已执行清理

- 修正 `README.md` 中“无首个提交”和“Platform 静态原型”的过时描述。
- 修正 `AGENTS.md` 中旧 `/api/auth/*`、`/api/formdesk/*`、`/api/stoka/*` 目标路由口径。
- 修正 `apps/platform/README.md` 中 PassAuth 仍处于 Phase 5 基础阶段的过时描述。
- 删除未挂载的 Stoka `outbound` 路由/服务代码，避免继续写入旧 `demand_plans` 聚合模型。
- 删除未被调用的 Stoka 三档需求服务实现。
- 删除 Stoka 旧三档需求的 `410` 退休路由，旧 `/api/demands`、`/api/effective-demands` 和 `/api/historical-forecasts` 现在统一返回 `404`。
- 删除 Stoka 前端不再使用的旧需求类型、空数据字段和旧需求格式化函数。

## 暂不删除的兼容面

- 根 `/api/*` FormDesk 兼容代理。
- FormDesk/Stoka `/api/users*` 的 `410` 迁移保护路由。
- FormDesk `/api/auth/impersonation` 的 `410` 拒绝路径。
- Stoka `module-permissions` role-only 兼容接口。
- `shared_password_aliases` 兼容登录别名。

这些兼容面由 `scripts/ops/check-compat-retirement-gates.mjs` 管控；生产访问日志、required-mode 验证、旧 session/浏览器存储窗口和备份归档证据齐全前不删除。

## 后续退休门槛

1. 收集一个完整发布窗口的生产访问日志，证明根 `/api/*` 和 `/api/users*` 无调用方。
2. 验证 FormDesk/Stoka 均已在 `PLATFORM_AUTH_MODE=required` 下通过登录、模块切换和权限流程。
3. 审计 FormDesk session store，确认 legacy impersonation session 已过期或清理。
4. 审计 Stoka 内部 API 访问日志，确认 `module-permissions` 兼容接口无调用方。
5. 完成旧 Stoka 备份文件迁移或归档为不再支持，并记录结果。
