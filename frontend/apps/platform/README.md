# Trada Platform / PassAuth Web

Platform Web 是 Trada 的共享登录、模块切换和账号中心前端。服务端认证、账号中心 API、模块授权和模块业务权限转发位于 `backend/apps/platform`。

Platform/PassAuth 只能持久化共享账号用户名、显示名、密码哈希、账号状态、平台管理员标记、登录 session 状态和模块访问授权。

平台管理员标记同时是全局管理员身份：平台管理员可进入全部 App，并在业务应用内按管理员生效，账号停用、改密和会话门禁仍有效。Calculator 的记录归属仍只限本人。普通账号按 App grant 和各模块自己的业务权限控制。

管理员通过「用户与权限」统一管理账号、App 开通、FormDesk/Stoka/Seal/Richer 业务角色与权限。Seal、Stoka 和 Richer 的本地启停状态也在对应 App 卡片中维护；这些数据通过内部 API 交给各自应用保存与审计。Expenses、Calculator、Folio、为了黄油！和 Label 不提供独立业务角色配置。Label 模板仅本人可读写，平台管理员也不例外。

账号详情列出已保存角色、进入条件和数据范围；角色与功能勾选的变更显示「待保存」。保存一个 App 不清空其它 App 的草稿；回读失败保留草稿并提供重新读取入口。恢复角色默认只修改草稿，仍需确认保存。账户类型或账号状态与业务权限同时修改时，先逐 App 保存业务权限，再调整共享账号。URL 的 `account` 参数保持选中的账号，刷新可继续核对。

自定义侧栏文字在「编辑显示备注」中管理，真实角色始终单独显示。显示备注走独立接口，不携带或修改 App 开通状态。Richer、Expenses、Calculator 当前不使用备注，面板对应字段只读。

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
../../../trada/docs/architecture/auth-boundaries.md
```

## 前端 UI 约束

统一界面规范见 `../../../trada/docs/ui/trada-ui-design-system.md`。业务选择字段使用 `@trada/ui/form` 的 `SelectField`；紧凑选择场景使用 `@trada/ui/choiceSelect` 的 `ChoiceSelectControl`，不得直接渲染原生 `<select>` 或建立本地兼容包装。
