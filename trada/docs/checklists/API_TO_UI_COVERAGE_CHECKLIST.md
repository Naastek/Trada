# API → UI 覆盖 Checklist（Trada）

> 每新增/改动一个后端能力时执行。配套 [BACKEND_FRONTEND_COVERAGE_STRATEGY.md](../../../docs/product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md)。

## 判定流程
1. 这个能力是否面向最终用户？
   - 否 → 标注豁免原因并停止：`internal only` / `system job only` / `admin only` / `service-to-service only` / `deprecated` / `future feature` / `feature flag` / `permission gated`。
   - 是 → 继续。
2. 对应前端入口类型：页面 / CTA / 表单字段 / 表格列 / 筛选排序 / 详情 / 权限显隐 / 错误提示 / 状态反馈 / 异步进度。
3. grep 前端**实际实现**确认入口是否已存在（禁止以「摘要里没看到」当作不存在）。
4. 登记到 [BACKEND_FRONTEND_COVERAGE_AUDIT.md](../../../docs/product/BACKEND_FRONTEND_COVERAGE_AUDIT.md)：Covered / Partial / Missing / Unknown / 豁免。

## 分类必检
- [ ] required field → 前端表单字段 + 校验 + 错误提示。
- [ ] workflow action（状态流转）→ 前端 CTA + 成功/失败反馈。
- [ ] permission → 前端显隐/禁用/说明（后端独立鉴权）。
- [ ] error code → 用户友好提示（非 generic error）。
- [ ] async job → 状态/进度/失败重试。
- [ ] import/export/bulk → 对应入口。
- [ ] audit log/history → 查看入口。
- [ ] settings/feature flag → 设置入口（或标注 code-level/豁免）。
- [ ] file/attachment → 上传/预览/下载。
- [ ] search/filter/sort 参数 → 前端入口。

## 优先级
- P0 核心流程无法完成 / P1 重要能力缺入口需走人工·DB·脚本·接口 / P2 入口不完整 / P3 低频辅助。
