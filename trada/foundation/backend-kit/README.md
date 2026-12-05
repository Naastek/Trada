# @trada/backend-kit

`@trada/backend-kit` 仅收容经至少两个长期真实消费者验证的后端传输与基础不变量（非通用 Express 框架），当前被全部 10 个后端应用消费。

| Seam | 共享不变量 | 保留在各 App 的职责 |
| --- | --- | --- |
| PassAuth 会话与模块核验 | required 模式、session/只读模拟 cookie 转发、鉴权错误归一化 | 本地 profile、业务权限、数据范围与审计 |
| 内部平台令牌 | 非空 `x-trada-internal-token` 与常量时间比对 | 路由命名空间、中间件顺序与对象级鉴权 |
| SQLite / HTTP 错误 / 能力权限辅助 | 在线备份辅助、统一 `HttpError` 与无本地 profile 应用的能力覆盖读写原语 | 业务表结构、业务权限策略与业务事务 |

新增导出须满足共享准入条件（>= 2 个长期活跃消费者、删去任一消费者不变量仍成立、不承载业务数据/凭据/飞书工作流）。
