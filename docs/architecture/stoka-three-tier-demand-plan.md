# Stoka 三档需求方案已废弃

本文档原用于规划「rough_midterm / detailed_nearterm / actual_pickup」三档需求覆盖模型。

业务已于 2026-05-06 重新确认：Stoka 不再采用三档需求。新模型为：

- 客户计划线：客户按 `客户 + SKU + 起止日期` 给周期性计划，系统按日平均分摊，直接拆到港口大仓。
- 实际提货线：客户实际要提货的量，按客户、港口大仓、SKU 和我方大仓出库日期做库存校验和趋势计算。

新方案见：

- [Stoka 当前业务规则](../domain/stoka-rules.md)
- [Stoka 使用说明书](../user/stoka-user-guide.md)

执行代码或后续计划时，不要再以本旧三档模型为依据。

旧三档需求 API 也已下线。`/api/demands`、`/api/effective-demands` 和 `/api/historical-forecasts` 不再保留退休保护路由；请求这些路径会走统一 `404`。
