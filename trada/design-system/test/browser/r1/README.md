# R1 本地浏览器验收矩阵

本目录管理可重放的 R1 本地隔离浏览器验收夹具与运行脚本（不修改产品代码），覆盖 `app-manifest.json` 全部运行中应用的双身份、桌面/窄屏（`1366 / 390`）、四品牌主题切换、正常与减少动效、只读模拟、401/退出重试与跨标签页撤销场景。

## 运行方式

通过环境变量或参数提供已安装的 Playwright 模块路径（`<PLAYWRIGHT_MODULE>`）：

```sh
# 只读查看执行计划
node --import tsx trada/design-system/test/browser/r1/run.mjs --plan

# 运行完整矩阵（--apps / --samples-only / --guard-only 仅用于聚焦诊断，不代表完整验收）
node --import tsx trada/design-system/test/browser/r1/run.mjs --run --screenshots \
  --playwright-module "$PLAYWRIGHT_MODULE"

# 浏览器外 HTTP 快速自检
node --import tsx trada/design-system/test/browser/r1/self-check.mjs
```

- 每次运行在 Git 忽略目录下创建独立输出与临时 SQLite，所有监听严格限于 `127.0.0.1`，不记录密码、cookie 或内部 token，结束后在 `finally` 自动关闭浏览器与服务。
- 合成路由 403 仅证明前端拒绝态，不替代真实后端 RBAC、PostgreSQL 事务、真实 OAuth 或线上 CSP 验证。
