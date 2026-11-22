# Trada Platform / PassAuth Web

Platform Web 是 Trada 的共享登录、模块切换和账号中心前端。服务端认证、账号中心 API、模块授权和模块业务权限转发位于 `backend/apps/platform`。

Platform/PassAuth 只能持久化共享账号用户名、显示名、密码哈希、账号状态、平台管理员标记、登录 session 状态和模块访问授权。

平台管理员标记同时是全局管理员身份：平台管理员可进入全部 App，并在业务应用内按管理员生效，账号停用、改密和会话门禁仍有效。Calculator 的记录归属仍只限本人。普通账号按 App grant 和各模块自己的业务权限控制。

管理员通过「用户与权限」统一管理账号、App 开通、FormDesk/Stoka/Seal/Richer 业务角色与权限。Seal、Stoka 和 Richer 的本地启停状态也在对应 App 卡片中维护；这些数据通过内部 API 交给各自应用保存与审计。Expenses、Calculator、Folio、为了黄油！和 Label 不提供独立业务角色配置。Label 模板仅本人可读写，平台管理员也不例外。

账号详情的业务权限采用左侧 App 导航、右侧权限设置；选择 App 后可直接设置开通并查看其角色与权限，Folio 开通后即可新增、编辑共同资料及联系人。App 开通页保留批量设置，URL 的 `permissionApp` 保持选中的 App；切换 App 保留各自草稿。账号详情列出已保存角色、进入条件和数据范围；角色与功能勾选的变更显示「待保存」。保存一个 App 不清空其它 App 的草稿；回读失败保留草稿并提供重新读取入口。恢复角色默认只修改草稿，仍需确认保存。账户类型或账号状态与业务权限同时修改时，先逐 App 保存业务权限，再调整共享账号。URL 的 `account` 参数保持选中的账号，刷新可继续核对。

无独立业务角色的五个 App 按已保存账号展示具体能力、权限状态和数据范围；未开通、停用、待改密或状态未返回时不显示为已具备可用权限。Folio 开通后仍可新增、编辑共同资料及联系人；只读运行模式、飞书连接等服务条件另行注明。FormDesk、Stoka、Seal、Richer 保留后端提供的权限目录，并列出组合能力与固定角色限制；这些说明不新增权限开关，也不改变各 App 后端鉴权。Buttercheck 的范围仅为当前登录会话。

自定义侧栏文字在「编辑显示备注」中管理，真实角色始终单独显示。显示备注走独立接口，不携带或修改 App 开通状态。Richer、Expenses、Calculator 当前不使用备注，面板对应字段只读。

飞书集成统一位于账号权限中心左侧「飞书集成」，再选择「我的飞书账号」「用印归档」「费用报销」或「供应链」。个人身份只按本人已开通的 App 显示；管理权限由对应业务后端校验。Seal、Expenses 和 Stoka 的配置页由各 App 自有的同源嵌入入口提供，凭据、映射、草稿与审计仍存于各 App，PassAuth 不保存业务配置副本。旧的业务 App 配置链接会转到中心并保留对应连接或子页。Folio 的飞书凭据和字段配置仍由服务环境与私有配置文件管理，前端没有凭据编辑器。

个人栏目直接显示组织身份、绑定状态及可使用业务，已绑定组织的重新连接和解除操作收在「更多」中；原有独立连接默认折叠。个人页不重复提供业务配置导航。用户菜单的「飞书设置」直接打开个人栏目：PassAuth 内保留当前离开保护，其他业务 App 在新标签打开中心以保留原工作区；业务流程内的授权继续使用共享弹窗和独立 OAuth 窗口，并在成功后回读身份状态。

「权限检查」保留账号开通、角色及数据范围的只读诊断；进入用户模拟统一从左下角用户菜单的「只读模拟用户」操作。

## 安装到主屏幕

首次联网时打开 Trada 应用切换器（`/trada/`），通过浏览器菜单安装 Trada。iPhone 或 iPad 可在 Safari 的分享菜单中选择「添加到主屏幕」。安装后的图标打开统一入口，登录后可进入已开通的业务应用。

浏览器完成离线入口准备后，断网点击 Trada 图标会打开「请重新联网」页面。恢复网络后点击「重新连接」，进入正常登录或应用选择流程。离线入口只有静态提示，登录、业务资料和业务操作均需联网。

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
