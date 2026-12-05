# Trada configuration presets

共享跨应用构建、Lint 与 TypeScript 预设，覆盖 `app-manifest.json` 中全部 10 个运行中应用（PassAuth、FormDesk、Stoka、Pacta、Richer、Seal、Expenses、Calculator、Folio、Label），不提供宽泛 `override` 逃生舱。

- **Vite proxy**：统一从 manifest 派生 `/trada/<app>/api` 规范代理、PassAuth 桥接与本地开发目标，构建/别名/兼容重定向留各 App。
- **ESLint**：统一 TypeScript / React Hooks / 产物忽略基线（Stoka 保留其显式局部配置）。
- **TypeScript**：统一 ECMAScript 目标、模块解析、`strict` 与运行时库配置，include/alias 留各 App。

只有当新不变量具备至少两个长期消费者且生命周期一致时，才提升入共享预设。
