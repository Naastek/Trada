# Trada 文档

这里是当前 Trada 规范的 canonical 文档入口。已迁移的公共规范在根目录 `docs/` 保留兼容入口；App 领域规则、产品文档、部署配置和历史证据仍留在原目录。新增公共规范在这里维护。

- [开发规范](development.md)：工作流、验证范围和交付要求。
- [公共能力台账](architecture/public-capabilities.md)：公共层准入、归属和十九项能力。
- [文件、文档与导入传输契约](development/file-document-contracts.md)：附件、文档处理和导入导出边界。
- [运行时契约](development/runtime-contracts.md)：服务、备份、环境和外部通信边界。
- [UI 设计系统](ui/trada-ui-design-system.md)：唯一 UI 规范。
- [信息与编辑契约](ui/information-and-editing-contracts.md)：数据可信度、刷新、dirty 与会话硬门禁。

领域规则仍由各 App 的 README 和领域文档定义；架构、工具或 UI 规则有冲突时，以 [开发规范](development.md) 的层级处理。
