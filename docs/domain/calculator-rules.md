# Calculator 业务规则

定义 Calculator（盈利测算）的测算口径与 UI 适配；通用 UI 规范见 [DESIGN.md](../../DESIGN.md)。

- **核心口径**：单份采销测算工具，计算总合同盈利、单位盈利与销售利润率；按 `authUserId` 独立 SQLite 本人隔离保存；金额必须显式携带 ISO 币种，严禁静默回退默认币种。
- **UI 适配**：主侧栏直接承载个人测算记录导航（`?record=<id>`，未保存切换须 `ConfirmDialog` 确认）；不接入 `DynamicSummary`，结果面板顶部 3 张主数字卡配 `RollingNumber`，重算失败标 `result-layout--stale` 并原位出 `ErrorState`。
