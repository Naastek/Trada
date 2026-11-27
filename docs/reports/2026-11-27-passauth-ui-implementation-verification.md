# PassAuth 全新极简权限管理前端落地与双端比对验收报告

- **日期**：2026-11-27
- **对照基准**：`#310` 定稿原型（分支 `tds/conv-01a21bf7-9d4a-79b3-b05e-6745ae3c0030` 下 `docs/previews/passauth-ui-redesign/` 截图 `01`~`07`）
- **实测环境**：本地隔离 SQLite 真实 PassAuth 后端（`127.0.0.1:3910`）+ Vite 真实前端（`127.0.0.1:5190`），无头 Chrome Playwright（桌面 `1440×900@2x`、手机 `390×844@2x`）

## 一、实测截图清单

| 序号 | 视图 | 实测截图 |
| --- | --- | --- |
| 01 | 桌面端 · 成员目录 + 最后活跃漏斗计数 | [01-live-users-directory-desktop.png](../previews/passauth-ui-redesign-live/01-live-users-directory-desktop.png) |
| 02 | 桌面端 · 右侧成员权限抽屉（10 款软件细分割线平铺） | [02-live-member-drawer-desktop.png](../previews/passauth-ui-redesign-live/02-live-member-drawer-desktop.png) |
| 03 | 桌面端 · 岗位角色权限矩阵 | [03-live-role-matrix-desktop.png](../previews/passauth-ui-redesign-live/03-live-role-matrix-desktop.png) |
| 04 | 桌面端 · 软件授权（10 软件单行页签轨 / Pacta） | [04-live-software-access-pacta.png](../previews/passauth-ui-redesign-live/04-live-software-access-pacta.png) |
| 05 | 桌面端 · 组织汇报画板 + 右侧检查器 + 独立账号池 | [05-live-org-canvas-desktop.png](../previews/passauth-ui-redesign-live/05-live-org-canvas-desktop.png) |
| 06 | 手机端 · 成员目录首列冻结横滑 | [06-live-mobile-users-table.png](../previews/passauth-ui-redesign-live/06-live-mobile-users-table.png) |
| 07 | 手机端 · 右上角导航菜单 | [07-live-mobile-menu.png](../previews/passauth-ui-redesign-live/07-live-mobile-menu.png) |

## 二、与 `#310` 原型的视觉结构与留存差异说明

1. **共享 `AppShell` 壳层以 `origin/main` 最新生产态为准**：
   - 左下角切换器保留 `3d5f3b43` 升级的「应用总览」（悬停展开全站软件切换，点击进入 `/trada/passauth/?view=overview` 全员总览页），而非原型中的旧「切换软件」按钮。
   - 在线同事与最近离线记录遵循 `1cebfe49` 最新全站方案（悬停左下角版本号 `v1.39.0` 展开），不再叠加旧版顶边短杠。
2. **「成员目录」操作列**：桌面端主操作 `权限` 保留轻量描边图标按钮并常驻可见，次操作 `模拟` 保持行悬停/焦点渐显（触屏与窄屏常驻），避免用户找不到入口。
3. **「组织汇报」画板**：直接复用生产级 `OrgChartCanvas`（保留缩放、适应画布、100% 复原与拖拽防循环能力），因此画板顶部比静态原型多出一行紧凑缩放工具栏。
4. **本地隔离环境未启动下游模块后端**：在截图 `04`（软件授权 · Pacta）中，本地未启动 Pacta 后端时界面如实展示「模块权限管理未配置」（不做假成功），上线连接真实内部接口后即显示实时角色下拉与客户集团多选浮层。
5. **`?view=overview` 与旧 URL 兼容**：已验证 `/trada/passauth/?view=overview` 正常打开，`?view=permissions` 自动映射至 `users`（保留 `?account=` 与 `?section=`），`?view=permission-debug` 自动映射至 `audit`。
