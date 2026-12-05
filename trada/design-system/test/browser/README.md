# `@trada/ui` 浏览器回归夹具

## 启动本地独立夹具服务

```sh
npm exec vite -- trada/design-system/test/browser --host 127.0.0.1 --port 5199 --strictPort
```

夹具均使用内存合成数据、不访问生产库或真实鉴权，支持 `app-manifest.json` 中全部运行中应用键（含 `passauth`、`formdesk`、`stoka`、`pacta`、`richer`、`seal`、`expenses`、`calculator`、`folio`、`label`）：

- `search-field-scroll.html`（加 `?baseline=1` 可复现旧缺陷）：验证桌面/窄屏 `SearchField` 焦点与滚动不溢出。
- `sidebar-bottom.html?app=<app>&long=1&collapsed=1`：验证 `AppShell` 侧栏底栏对齐与可滚动可达性。
- `dynamic-summary.html?app=<app>&container=540&count=5`：验证 `DynamicSummary` 换行、展开与设置开关对齐。
- `help-tip.html?app=<app>`：验证图标与文字触发 `HelpTip` 的悬停/键盘/触屏/Escape 与窄屏不裁切。
- `design-system.html?app=<app>&clearable=1`：验证全应用样式与核心控件在正常及 `prefers-reduced-motion` 下的兼容性。

## Playwright 自动化回归入口

通过 `PLAYWRIGHT_MODULE` 或 `TRADA_PLAYWRIGHT_MODULE` 指定已安装的 Playwright 模块路径（运行器不自动下载依赖）：

```sh
# 1. 可重放兼容/试点回归（--suite compatibility | pilots | identity）
node --import tsx trada/design-system/test/browser/acceptance/run.mjs \
  --suite pilots --output "$PWD/output/design-system-replay-$(date +%Y%m%d-%H%M%S)" \
  --playwright-module "$PLAYWRIGHT_MODULE"

# 2. 布局宽度回归（桌面/折叠侧栏/窄屏操作）
node trada/design-system/test/browser/navigation-width.mjs

# 3. 本地全 App 真实登录态滚动回归（需设置 TRADA_UI_ACCEPTANCE_BASE_URL / STORAGE_STATE / OUTPUT / FIXTURES）
node trada/design-system/test/browser/scrolling-acceptance.mjs
```

R1 隔离矩阵验收入口见 [r1/README.md](r1/README.md)。截图与运行输出均保存在 Git 忽略目录，绝不提交入库。
