# 本轮验收记录

2026-09-09；对象仅为 `docs/prototypes/user-guide/` 的隔离评审原型。

## 自动化

以下检查通过：

```bash
node node_modules/typescript/bin/tsc --noEmit --jsx react-jsx --target ES2022 --module ESNext --moduleResolution bundler --resolveJsonModule --esModuleInterop --skipLibCheck docs/prototypes/user-guide/main.tsx docs/prototypes/user-guide/model.ts
node node_modules/vite/bin/vite.js build --config docs/prototypes/user-guide/vite.config.mjs
node --test frontend/packages/ui/test/progressive-help.test.mjs
git diff --check
```

文案护栏 3 项通过。构建产物位于 `.codex-local/user-guide-preview/dist/`，构建日志为 `.codex-local/user-guide-preview/build.log`。启动仅监听 `127.0.0.1:5198`。没有启动或修改七个正式业务 App、数据库和第三方服务。

## 浏览器验收

使用任务专用无头 Chromium 会话。当前环境没有可调用的内置 Browser 执行工具，依据本机 browser instructions 使用已安装的 Playwright CLI 完成本地 UI 验收。

通过的真实浏览器操作：

- 首次进入 Stoka 弹出公告，开始引导后公告成为已读。
- 步骤 1 → 2 → 1 → 2 → 3，完成后无弹窗。
- 再次模拟登录、真实刷新均不重弹同一公告。
- 从左下角版本号打开更新内容并关闭；使用帮助入口仅展示指引，不能通过它切回更新内容；Escape 关闭后不重弹。
- 仅 Stoka 更新时，逐一切换其余六 App 无弹窗。
- 仅共享组件更新时，逐一切换七 App 均无弹窗。
- 草稿内容不弹出。
- 切换演示用户 B 重新弹出，B 关闭后不重弹。
- Stoka 与 Expenses 同次更新，各自独立已读。
- 会话失效展示不可关闭门禁；模拟重新登录后按已读状态恢复。
- 同 App 下一份公告（演示版 02）会弹出一次；返回已读演示版 01 不重弹。
- 手机 390px 弹窗、引导；320px 第 3 步按钮可达；跳过及 Escape 退出后均不因登录重启。

验收脚本保存在私有产物目录：`accept-browser.js`、`capture-mobile.js`。截图检查等待共享过渡动画完成后进行，避免将退出动画的中间帧当作最终画面。

UI 示意图：

- `.codex-local/user-guide-preview/01-update-desktop.png`
- `.codex-local/user-guide-preview/02-tour-desktop.png`
- `.codex-local/user-guide-preview/03-update-mobile.png`
- `.codex-local/user-guide-preview/04-tour-mobile.png`
- `.codex-local/user-guide-preview/05-tour-320.png`

## 尚未覆盖

正式 App 真实登录、业务权限、跨路由锚点、服务端已读、跨设备 / 标签页去重、发布内容校验、真实发布和回滚均未实施，不能将原型通过视为这些能力已交付。七个 App 在此仅验证同一原型中的触发范围，不是七 App 生产浏览器验收。

全工作区 dry-run 因其他任务的 Stoka 与 package-lock.json 改动选择全仓验证。本轮未运行全工作区测试，不覆盖其他任务改动。未提交、未 push、未部署。
