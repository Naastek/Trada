# 2026-05-07 全库清理计划

## 目标

让活跃文档、当前代码入口和兼容层状态与现有 Trada 仓库一致，避免后续开发误用旧路由、旧 Stoka 三档需求模型或已不挂载的服务模块。

## 当前事实

- 当前线上/本地部署契约是 `/passauth/api/*`、`/formdesk/api/*`、`/stoka/api/*`。
- 根 `/api/*` FormDesk 兼容路由已退役，不能用于兼容入口或新模块。
- Stoka 当前业务入口是客户计划线和实际提货线；旧 `/api/demands`、`/api/effective-demands` 和 `/api/historical-forecasts` 已从路由表移除，统一走 `404`。
- Stoka 的旧三档需求表、旧客户 DC 表和旧兼容参数已从当前运行时模型移除；`npm --workspace ./apps/stoka run db:audit-retired-model` 反向守护这些表、字段和参数不得重新出现。

## 已执行清理

- 修正 `README.md` 中“无首个提交”和“Platform 静态原型”的过时描述。
- 修正 `AGENTS.md` 中旧 `/api/auth/*`、`/api/formdesk/*`、`/api/stoka/*` 目标路由口径。
- 修正 `apps/platform/README.md` 中 PassAuth 仍处于 Phase 5 基础阶段的过时描述。
- 删除未挂载的 Stoka `outbound` 路由/服务代码，避免继续写入旧三档需求聚合模型。
- 删除未被调用的 Stoka 三档需求服务实现。
- 删除 Stoka 旧三档需求的 `410` 退休路由，旧 `/api/demands`、`/api/effective-demands` 和 `/api/historical-forecasts` 现在统一返回 `404`。
- 删除 Stoka 前端不再使用的旧需求类型、空数据字段和旧需求格式化函数。

## 已退役的兼容面

- 根 `/api/*` FormDesk 兼容代理已从 Nginx 模板移除。
- FormDesk/Stoka `/api/users*` 的 `410` 迁移保护路由已退役，旧入口统一返回 `404`。
- FormDesk `/api/auth/impersonation` 的 `410` 拒绝路径已退役，旧入口统一返回 `404`。
- Stoka `module-permissions` role-only 兼容接口已退役，PassAuth 只通过 Stoka `/role` 内部接口设置角色和状态。
- `shared_password_aliases` 兼容登录别名已退役；PassAuth 只校验共享账号主密码。

这些兼容面现在由 `trada/tooling/scripts/ops/check-compat-retirement-gates.mjs` 反向守护；如果旧入口或旧表引用重新出现，测试会失败。

## 后续观察项

1. 发布后观察 Nginx 和应用日志，确认旧根 `/api/*`、`/api/users*`、FormDesk impersonation 和 Stoka `module-permissions` 调用都只产生预期 `404` 或不再出现。
2. 验证 FormDesk/Stoka 均已在 `PLATFORM_AUTH_MODE=required` 下通过登录、模块切换和权限流程。
3. 完成旧 Stoka 备份文件迁移或归档为不再支持，并记录结果。
