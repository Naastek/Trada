# Trada UI 设计规范（契约与例外登记）

本文仅保留无法靠静态门禁完全表达的**信息可信/编辑契约、新软件接入清单与共享组件例外登记表**；核心设计判断见 [DESIGN.md](../../DESIGN.md)，组件与令牌速查见 [llms.txt](../../trada/design-system/llms.txt)，各应用业务适配见 `docs/domain/<app>-rules.md`。

## 壳层与导航

- 桌面侧栏展开 `184px` / 折叠 `72px`；`<= 1023px` 转顶部 sticky 移动导航，`<= 767px` 启用手机底部抽屉/弹层。
- 切页（`180ms`）与横向标签切换（`160ms`）统一使用自上而下紧凑错峰滑入（`cubic-bezier(0.25, 1, 0.5, 1)`，`4px` 轻位移，`overflow-x: clip`，服从 `prefers-reduced-motion: reduce`）；冷缓存或慢接口 0ms 切入骨架与数据加载并行，真实内容到达后以 `160ms` 轻柔淡入接力。共享层统一收口为 4 档字重阶梯（`400 / 500 / 600 / 700`），禁用非标中间字重与斜体；交互悬停态统一包裹 `@media (hover: hover) and (pointer: fine)` 防触屏粘滞。

## 信息可信、刷新与编辑契约

1. **信息可信度**：同屏明确区分「已确认事实」与「AI/OCR 预测待确认」；缺失/未知/无权数据统一用 `—`（`@trada/ui/format`）或显式状态，不补零、不伪造日期精度；原始 HTTP 码、数据库异常、内部 UUID、`authUserId` 与权限 key 不暴露给普通用户。
2. **后台刷新与缓存**：同一查询后台刷新保留当前筛选与滚动位置；网络/5xx 失败保留上次已确认结果但标明「数据待确认」；4xx 权限/参数拒绝立即清除无权结果；迟到响应不得覆盖新查询。
3. **编辑与 dirty 生命周期**：
   - 仅服务端确认成功后更新基线并清 dirty；提交结果未知时保留草稿并标「结果待确认」，禁作普通可重试失败；
   - 后台刷新禁静默覆盖草稿；离开脏表单须经 `onBeforeClose` / `ConfirmDialog` 确认；
   - **401 / 闲置 / 跨标签页撤销是硬门禁**：立即弹出不可关闭 `SessionExpiredDialog` 阻断交互，绝不被 dirty 弹窗拦截或延迟。
4. **浮层与提交**：弹窗底部按钮位于表单外时通过 `form={formId}` 绑定唯一 `onSubmit`；提交失败调用 `focusFirstInvalidField`；表格多行菜单共享单一 `useOverlayHandle`。

## 例外治理

例外须同时具备显式 API/prop、明确 owner、可验证理由与退出条件；只豁免表中声明的组件 seam，不豁免可访问性、鉴权、z-index、滚动条或响应式要求。

| 范围 | 当前例外 | Owner | 理由 | 退出条件 |
| --- | --- | --- | --- | --- |
| PassAuth 认证全屏页（登录、强制改密） | 使用 `authentication.css` `.login-shell` / `.login-panel` 渲染可见 `h1`，不经 `Page` | Platform | 位于 `AppShell` 之外，无侧栏命名当前页面 | `@trada/ui/authScreens` 统一接管标题后删除 |
| Seal PDF 用印画布 | 工作台页内并排画布 surface，不改造成通用 `Panel` / `Modal` | Seal | 需要缩放、拖放、旋转、40mm 参考框与骑缝章联动 | 出现 ≥2 个长期 PDF 图层画布消费者后重评 |
| 物流单据固定纸张预览 | `frontend/integrations/logisticsDocumentPreview/` 固定 `1080px` 横版 A4 纸张几何 | FormDesk / Pacta | 《提货委托书》/《送货单》保持 `297:210` 正式打印比例 | 共享原语覆盖固定比例纸面并完成 PDF 回归后评估上移 |
| FormDesk 顶层页面 hash 路由 | 顶层视图写入 `#<view>`，页内 Tab 用 `?tab=` | FormDesk | 既有入口与历史视图键仍需兼容重定向 | 迁移至共享 `URLSearchParams` 导航后删除 |

## 新软件接入

1. 在 `trada/foundation/shared/src/app-manifest.json` 注册新 App，运行 `npm run generate:app-manifest` 与 `npm run check:architecture`。
2. `main.tsx` 先调 `installMobileRefresh()`，按 `motion.css -> styles.css -> toast.css -> app.css` 引入并挂载唯一 `ToastProvider` + `ReadOnlyPreviewBoundary`。
3. `App.tsx` 接入 `AppShell`、`AccountThemeProvider`、`FeishuSettingsProvider` 及 `@trada/ui/sessionGuard`，新建 `docs/domain/<key>-rules.md` 并跑绿 `@trada/ui` 守卫与 `verify:affected`。
