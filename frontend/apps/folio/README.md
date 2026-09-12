# Folio 资料中心前端

当前为未启用的 P1 页面骨架，复用既有 `@trada/ui` AppShell、Page 和 EmptyState。页面只显示未启用状态；没有资料编辑、登录、业务权限、飞书同步或跨应用嵌入能力。manifest 的 `runtimeEnabled`、`grantable` 仍为 `false`，不进入现有应用切换器。

资料中心尚未纳入正式运行应用的发布元数据，因此传入空版本，由共享 Shell 隐藏版本入口，避免把平台回退版本误显示为本应用发布版本。启用时须接入既有 release 插件。

根目录运行 `npm run dev:folio`，默认前端地址为 `http://127.0.0.1:5173/trada/folio/`（启动前检查端口，冲突时以 Vite 输出为准）。页面位置保存在 `?view=overview`；失效的 view 回退到概览，保留其他 query 和 hash。

文案分类：直接显示“资料中心 尚未启用”和“当前资料请继续在原应用中维护。”，因为它们说明当前阻塞及可采取的动作。实现细节留在本 README，无需业务帮助页。未修改共享组件本体。

启用之前须完成资料中心自己的会话保护、后端权限、数据与用户流程验收。当前无需账号或业务示例数据。回归命令：`npm --workspace ./frontend/apps/folio run test:run`。
