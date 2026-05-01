# Trada Platform

Platform 是 Trada 未来的共享登录、会话加载、模块切换和账号中心壳层。

Platform/auth 只能拥有共享账号用户名、密码哈希、账号状态和登录 session 状态。

FormDesk 和 Stoka 的业务 profile、业务权限、操作日志、备份和业务数据必须继续留在各自应用中。

详细规则见：

```text
../../docs/architecture/auth-boundaries.md
```
