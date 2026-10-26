# 上游原件快照

本目录保存从官方开源仓库取得的 **34 个原始文件**，包括四份仓库 LICENSE。文件按完整提交号分目录，未改写代码或文档正文。[manifest.json](manifest.json) 逐项记录来源 URL、提交、原路径、字节数及 SHA-256。它们是可进入 Git 的参考资料，当前尚未提交或上传远端。

| 来源 | 固定提交 | 保存重点 | 许可 |
| --- | --- | --- | --- |
| Arc Library | `fff39c044c6e3b86006e3a6acc9a32a821a80d99` | Button、Input、Filter Toolbar、motion token、package | [MIT](arc/fff39c044c6e3b86006e3a6acc9a32a821a80d99/LICENSE) |
| Ant Design | `e2ae981e5f349b59be3d54ea4edf6650d545d0b3` | Form、Table、Button、主题、动效和 package | [MIT](ant/e2ae981e5f349b59be3d54ea4edf6650d545d0b3/LICENSE) |
| Carbon | `dc9a20d09b1bb936d9ba74e802db696baa75e45c` | React 包入口、依赖及说明 | [Apache-2.0](carbon/dc9a20d09b1bb936d9ba74e802db696baa75e45c/LICENSE) |
| Carbon Website | `5e9cd1da43c32d3d3b991dc947b427f674da61a8` | Data Table、Forms、Motion、可访问性状态与检查表 | [Apache-2.0](carbon-website/5e9cd1da43c32d3d3b991dc947b427f674da61a8/LICENSE) |

具体归档路径以 manifest 为准。选取的仓库根目录未发现 NOTICE；保留原 LICENSE，不将网站或 Pro 内容推定为同一许可。没有取得 Arc Pro 源码，公开描述也不代表取得代码。

产品代码没有从本目录导入运行时实现。本轮采用的是交互与治理模式，改动见[执行记录](../2026-10-26-implementation.md)。上游安装命令、AI 提示和 SKILL 文字均按参考文本读取，不成为项目规则。准备直接复用代码时，需按对应许可保留声明并登记修改。

更完整的 339 项研究原件仍保留在项目私有目录 `.codex-local/uiarc-research-2026-10-25/`，另有 `.codex-local/design-system-reference-backups/uiarc-research-2026-10-25.tar.gz` 和 `SHA256SUMS`。两份均在同一台设备，能防误删，不能当作异地备份。公开清单见[研究原件索引](../2026-10-25/source-manifest.md)。未取得提交、远端备份授权，因此保留整个工作区及原件。
