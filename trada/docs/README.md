# Trada 文档

这里是当前 Trada 规范的 canonical 文档入口。已迁移的公共规范在根目录 `docs/` 保留兼容入口；App 领域规则、产品文档、部署配置和历史证据仍留在原目录。新增公共规范在这里维护。

- [开发规范](development.md)：工作流、验证范围和交付要求。
- [公共能力台账](architecture/public-capabilities.md)：公共层准入、归属和十九项能力。
- [文件、文档与导入传输契约](development/file-document-contracts.md)：附件、文档处理和导入导出边界。
- [运行时契约](development/runtime-contracts.md)：服务、备份、环境和外部通信边界。
- [UI 设计系统](ui/trada-ui-design-system.md)：唯一 UI 规范。
- [信息与编辑契约](ui/information-and-editing-contracts.md)：数据可信度、刷新、dirty 与会话硬门禁。

领域规则仍由各 App 的 README 和领域文档定义；架构、工具或 UI 规则有冲突时，以 [开发规范](development.md) 的层级处理。

## 运维与执行证据

- [线上运维入口](ops/online-dual-app-runbook.md)：公开路由验证与私有服务器资料入口。
- [按范围发布](ops/scoped-release.md)：业务发布范围、版本追溯及中断恢复。
- [备份维护与保留](ops/backup-maintenance.md)：每日覆盖、发布清单、保留条件与安装验收。
- [Stoka 冗余清理与性能记录](../../docs/development/2026-09-29-stoka-cleanup-performance.md)：2026-09-29 的本地实现、实测结果、已安装运维工具和未实施建议。

执行记录有明确日期和状态，不替代上面的当前规范。服务器地址、脚本安装哈希与回滚位置在仓库外服务器信息目录维护。

## 设计系统研究与提案

- [三套设计系统融合执行计划](ui/plans/2026-10-25-design-system-synthesis.md)：六批范围、比较原则与放行条件，已获本地实施授权。
- [融合实施记录](ui/references/2026-10-26-implementation.md)：实际采用、代码接入、验证与未覆盖边界。
- [组件反馈与原件关联说明](ui/component-feedback-and-evidence.md)：loading、字段错误、筛选 reset、证据按钮及明暗接口。
- [上游参考库](ui/references/README.md)：需要比较或追溯原始方案时查阅，含研究结论、能力地图与原件清单。
