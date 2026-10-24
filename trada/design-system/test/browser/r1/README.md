# R1 本地验收入口

本目录仅管理 R1 的可重放验收夹具和执行脚本，不修改产品代码。先运行只读计划：

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH /opt/homebrew/opt/node@22/bin/node --import tsx trada/design-system/test/browser/r1/run.mjs --plan
```

产品批次 P4/P5 整合完成、顶层任务给出 GO 后，使用已有 Playwright 安装执行完整矩阵：

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH /opt/homebrew/opt/node@22/bin/node --import tsx trada/design-system/test/browser/r1/run.mjs --run --screenshots \
  --playwright-module /Users/junyu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs
```

`--apps passauth,folio`、`--samples-only`、`--guard-only` 只用于聚焦诊断；完整交付须不带这些选项。`--screenshots` 会在本轮私有结果中增加截图，默认不录制媒体。另有短暂的浏览器外 HTTP 检查：

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH /opt/homebrew/opt/node@22/bin/node --import tsx trada/design-system/test/browser/r1/self-check.mjs
```

每次运行创建 `.codex-local/design-system-r1-20261023/` 下的新目录，保留 PassAuth/Folio SQLite 与 `results.json`，不覆盖旧收据。凭据仅存在运行进程；证据中记录随机账号 ID、HTTP 状态和数据摘要，不记录密码、session cookie 或内部 token。所有服务仅监听 `127.0.0.1`，浏览器只允许当前 Vite 源站；PassAuth API 经浏览器 route 转发到本轮真实隔离 HTTP 服务，其他 App 工作台数据标为 synthetic，外部 OAuth 请求会失败。授权链路还单独使用真实本地 Folio HTTP + 隔离 SQLite，只把 read-model 传输替换成合成数据：同一普通账号开通前 bootstrap 为 403、开通后为 200，浏览器也会读取真实授权结果。Stoka 管理 API 使用真实 route + `pg-mem` schema，证明本地接口与角色落库，不代表 PostgreSQL 生产事务。

完整矩阵由 manifest 生成 10 App × 管理员/普通账号 × 1366/390 × normal/reduced-motion = 80 个单元。每个单元实际点击四个共享主题选项，核对真实 PassAuth SQLite 偏好、首个工作区帧、computed brand/sidebar token、对比度、身份、软件切换菜单及 reload；桌面角色文字还测量实际文本边界。另有每 App 只读模拟、主题 401、退出失败重试及跨标签撤销、入口 403 各 10 个单元。首次退出 503 与九个业务 App 入口 403 是明确的浏览器网络注入；重试退出及 PassAuth 普通账号管理 API 403 是真实隔离 HTTP/SQLite。普通账号无 PassAuth 管理导航、Folio grant 回读与可进入、Stoka 新开通 profile 与角色保存及失败回读、PassAuth 浏览器表单登录、四个清单样板也分别留有用例。完整无 `--apps` 运行额外验证账号详情的草稿守卫、账号类型升级与降级、历史导航及 390px 键盘开通。九个业务 App 的合成 403 只能证明前端拒绝态，不能证明真实业务后端 RBAC；生产路由、真实 PostgreSQL、OAuth、物理触控设备和线上 CSP 仍需独立验证。

当前 App 的切换链接必须唯一且点击后 URL 不变。可见的勾选/混合态 Checkbox 还测量实际 SVG 标记与控件底色的对比度；授权详情中的已勾选控件单独留证。

runner 在 `finally` 关闭本轮浏览器和 HTTP/Vite listener，核对每个端口释放；保留 SQLite 作为本轮可审计资料。沙箱可能拒绝 loopback `listen`，此时本地验收需取得只针对该命令的沙箱提升。未执行完整矩阵时，`--plan` 和短暂 HTTP 检查都不能称为浏览器验收通过。
