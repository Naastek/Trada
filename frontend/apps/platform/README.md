# Trada Platform / PassAuth Web

Platform Web 是 Trada 的共享登录、模块切换和账号中心前端。服务端认证、账号中心 API、模块授权和模块业务权限转发位于 `backend/apps/platform`。

Platform/PassAuth 只能持久化共享账号用户名、显示名、密码哈希、账号状态、平台管理员标记、登录 session 状态和模块访问授权。

平台管理员标记同时是全局管理员身份：平台管理员可进入全部 App，并在 FormDesk、Stoka、Seal 和 Expenses 内按管理员生效。普通账号仍按 App grant 和各模块自己的业务权限控制。

PassAuth 管理员界面可以通过 FormDesk/Stoka 的内部管理 API 查询和设置模块业务权限，例如 FormDesk 客户权限和 Stoka 角色权限。FormDesk 和 Stoka 的业务 profile、业务权限、操作日志、备份和业务数据必须继续留在各自应用中。

## 本地运行

```bash
npm --workspace ./frontend/apps/platform run dev
```

默认前端端口为 `5173`。本地开发 API 代理默认转发到 PassAuth API 端口 `5176`，可通过 `PASSAUTH_DEV_SERVER_URL` 覆盖。

前端只读取 `VITE_*` 公开变量。不要把服务端 secret 写入前端环境文件。

```bash
VITE_API_BASE_PATH=/trada/passauth/api npm --workspace ./frontend/apps/platform run build
```

详细规则见：

```text
../../../docs/architecture/auth-boundaries.md
```

## 前端 UI 约束

统一界面规范见 `../../../docs/ui/trada-ui-design-system.md`。业务选择字段使用 `@trada/ui/form` 的 `SelectField`；紧凑选择场景使用 `@trada/ui/choiceSelect` 的 `ChoiceSelectControl`，不得直接渲染原生 `<select>` 或建立本地兼容包装。
