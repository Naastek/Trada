# PassAuth 前端（`@trada/platform-web`）

PassAuth（账号）前端工作台与 `/trada/`「所有应用」独立门户，承担统一登录、首次强制改密、受信任设备管理、个人「我的飞书账号」、管理员五视图权限工作区（成员目录、角色模板/岗位模板、软件开通、可拖拽组织汇报树、审计与只读模拟）及广荟食品单飞书集成配置入口（仅保留 **Seal 用印** 与 **Expenses 报销**，已退役的 Stoka 供应链页签不再展示）。

界面遵循 [DESIGN.md](../../../DESIGN.md)、[PassAuth 业务规则](../../../docs/domain/passauth-rules.md) 与 [统一认证与权限边界](../../../docs/architecture/auth-boundaries.md)；全站仅展示两档系统身份（`系统管理员 / 普通用户`），取消子软件固定角色单选。

```bash
npm run dev:platform
npm --workspace ./frontend/apps/platform run test:run
npm --workspace ./frontend/apps/platform run lint
npm --workspace ./frontend/apps/platform run build
```
