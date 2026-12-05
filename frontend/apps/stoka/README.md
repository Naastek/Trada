# Stoka 前端（`@trada/stoka-web`）

Stoka（计划）前端工作台，首屏进入「全盘透视」驾驶舱，侧栏分四组：工作台（全盘透视、计划分析、库存预测）、数据录入（库存与在途矩阵、客户计划、客户订单只读投影）、Folio（往来集团、产品、仓库）、设置与管理（偏好设置、Stoka 设置、操作日志）。

- 库存、周度船期在途与客户计划全部在网页自适应矩阵维护，客户订单为 Pacta 履约只读投影（早期飞书同步与 AAStar Excel 导入均已退役）；全站取消本地固定角色下拉，按两档系统身份与细分权限/客户范围展示。
- 业务口径与 UI 适配见 [Stoka 业务规则](../../../docs/domain/stoka-rules.md) 与 [使用说明](../../../docs/user/stoka-user-guide.md)。

```bash
npm run dev:stoka
npm --workspace ./frontend/apps/stoka run test:run
npm --workspace ./frontend/apps/stoka run lint
npm --workspace ./frontend/apps/stoka run build
```
