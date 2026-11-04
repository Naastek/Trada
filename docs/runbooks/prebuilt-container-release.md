# 同源码预构建镜像发布

本入口用于磁盘预算不足以承受现场 Docker build 的完整发布。只替换 Stoka、Richer 的镜像构建步骤；宿主 `npm ci` / 全量 build、11 个静态目录暂存、schema 门禁、在线和静默备份、PG 身份与锁、Folio 持久 fence、迁移、健康检查及原回滚控制器继续执行。

## 制品来源与身份

1. 从 clean HEAD H 的 `codex/prebuilt-release-*` 分支向 `codex/platform-integration` 建同仓库 PR。`Prebuilt release rehearsal` 的 producer 使用 H 的 Git archive 构建两镜像，输出 `prebuilt-images-H`。它的 manifest SHA 是 producer job 的独立输出，不从下载目录自行计算后当作可信输入。
2. 发布者核对仓库、PR head H、成功的 Verify 和 rehearsal run、workflow commit、run attempt、artifact ID/digest，保留这些记录及 producer 输出的 manifest SHA。制品中的 SHA/标签只能证明自洽，不能代替这一来源核对。
3. 消费者必须是独立 cold job。下载前开始测量，使用生产对应 Node 24.19.0 / Docker 29.1.3 containerd image store；不复用 producer 的 build cache。真实加载后的本机 image ID 用于 CMD、ABI、隔离 PG 和回滚验收。
4. 部署本地 checkout、归档源、release metadata、lockfile/Dockerfile、manifest、OCI revision 标签均须对应 H。工具改动也是新 H，不得把旧镜像重新贴上新源码标签。完整发布要求两个镜像齐全；显式 `--app stoka` / `--app richer` 使用只含目标 App 的 bundle。不能混用不同提交。

归档是有界 gzip/USTAR Docker-save 格式，只允许一个 linux/amd64 镜像、一枚任务 import tag、原始配置与逐层 diffID。验证器不向宿主提取层。PAX/GNU 扩展、外层链接、路径穿越、重复成员、额外载荷、稳定标签、错误层顺序和配置均拒绝。producer 能流式规范化普通 tar 和 gzip OCI 层；zstd 明确拒绝。

Docker classic 的 inspect ID 与 containerd 的 manifest/index ID 含义不同。因此先核验归档原始 config digest/层字节，再核验加载后的所有运行配置、平台和有序 RootFS diffIDs，记录独立的 daemon-local ID。绑定候选后和切换稳定 tag 前再次校验，不把 OCI 标签当完整证明。

## 容量准入

工作流只给测量证据，不授予发布权限，也不会自动发布。发布前必须确认：

- producer/consumer/Verify 对同一个 H 全部成功；artifact 可下载且 manifest digest 与可信 producer 输出一致。
- 新鲜生产 `df` 按实际涉及的文件系统计算可用量，始终保留 6 GiB 运行储备及额外 1 GiB 余量；不得以删除既有缓存、备份、镜像或恢复点换取通过。
- 对比从下载开始的采样峰值，以及宿主/静态/导入镜像持续占用加本次完整备份、附件和发布期间增长。消费者实际分配 0.9 GiB 备份预算和 0.75 GiB 增长预算；它们是容量假设，发布者需以新鲜生产数据确认仍覆盖。100 ms 采样不是严格瞬时上界，另评估导入的未观测暂存与环境差异；不能仅比较最终 `docker images Size`。
- 混合工具/业务变更按原门禁先做同 SHA 的 tools-only 批准，再做完整发布。测量额外保留一份源码目录及 1 MiB 工具收据预算，覆盖这两个阶段的源码持续共存；工具批准清单精确包含本 Python 验证器，不能只批准 shell 调用方。
- 既有 schema 门禁仍判断 ordinary/controlled-retirement。如果模式或备份范围变化，重新计算，不复用普通发布预算。
- 首次 Folio 采集/发布和长期数据增长不包含在本次镜像导入测量中，需要独立预算和原有准入。

## 命令

在 H 的 clean checkout 中，使用已核对的 bundle 目录和可信 manifest SHA：

```bash
npm run deploy:production -- --confirm-production-head "$H" --folio-read-model \
  --prebuilt-images "$BUNDLE" --prebuilt-manifest-sha256 "$MANIFEST_SHA"
```

普通完整发布可将 `--folio-read-model` 换为 `--full`，前提是任务授权与原有清理策略允许。当前主档切换须使用 read-model 模式以保留其恢复证据。镜像入口另支持显式 `--app stoka` / `--app richer`；不支持 tools-only 或镜像隐式 auto 模式。显式请求中任何缺失/空值/身份失败均停止，绝不回退生产 Docker build。

两份传输压缩包在导入前同时存在，容量测量必须计入总量。两候选绑定成功后只删除此次上传的两个压缩包；manifest、请求摘要、成功收据和耐久 attempt journal 留在 `.trada-deploy/prebuilt-imports/<release-id>/`，独立于失败 release 目录的清理。新建临时 import tag 在候选绑定后移除，既有相同 tag 保留；从不按 image ID 删除共享层，不运行 prune。

## 失败与恢复

加载前、加载后、候选绑定前后写入 attempt journal。普通异常会清理本次创建且仍指向已验证 ID 的候选/临时 tag；若在镜像未验证或 SIGKILL 时中断，journal 记录剩余状态，必须核对 daemon 实际 ID 后处理，不能盲删 tag。加载错误不进入稳定镜像切换；较晚失败继续使用既有维护门、旧镜像/容器与数据库恢复规则。

导入收据不等于发布成功；以原控制器完整健康/反代检查、current 提交点和 Folio readiness 为准。没有触发生产发布时，不得把 CI 成功表述为已上线。


## 单 App 镜像

在受控 Linux/amd64 builder 上执行原构建器并传 `--apps stoka`（或 `richer`），bundle 必须精确只含选中的镜像；默认参数继续要求两镜像。部署命令为：

```bash
npm run deploy:production -- --confirm-production-head <full-SHA> --app stoka --prebuilt-images <bundle-directory> --prebuilt-manifest-sha256 <trusted-digest>
```

launcher 本地和远端均核对 exact scope、源码、lock/Dockerfile、配置与层摘要。App controller 导入候选后删除此次压缩包，保留 manifest/request/attempt journal/receipt，并在稳定标签切换前再次核对 daemon image 与 receipt。任何加载或再验证失败都会停止，不能回退现场 Docker build。原 App schema、目标备份、维护、健康及回滚门禁继续执行；其他 App 和 PostgreSQL 服务不因单 App 镜像切换而重启。

## 生产前端静态 bundle

`bundle:frontends` 是受控构建入口，会实际编译所选前端；不接受任意已有 dist 的打包声明。source root 必须有同一 clean SHA 的 `.trada-source.json` 和 `.trada-release.json`（沿用正式归档/版本元数据生成器）。运行仓库还须处于该 clean SHA。输出目录必须不存在。

```bash
npm run bundle:frontends -- <source-root> calculator <new-bundle-directory> <full-SHA>
# 多前端 key 以逗号分隔；此命令输出独立 producer manifestSha256。
npm run deploy:production -- --confirm-production-head <full-SHA> --prebuilt-apps <bundle-directory> --prebuilt-manifest-sha256 <trusted-producer-digest>
```

受控编译固定 production mode、manifest 的 App API 路径、关闭设计模式，并使用当前生产的 same-origin 跨 App 跳转。进程中的 VITE 覆盖与忽略的 dotenv 不得改变这些配置。bundle 记录规范化构建配置、Node/npm/OS/架构、完整源码清单摘要、lockfile 摘要、App/surface、release metadata 及文件字节摘要。独立 digest 来自构建器受信输出，不能在下载目录重算后冒充生产者证明。

`--prebuilt-apps` 和 `--prebuilt-images` 互斥；前端 bundle 只用于自动局部或显式 App 发布，surfaces 必须与实际计划完全相同。显式给出的 bundle 缺失、损坏、错版本、错环境、含链接/额外载荷或开发 metadata 时停止，不能静默回退构建。远端仍执行原安装、共享准备、架构检查、旧静态副本、journal、原子切换和公网核验；混合 App 发布的 systemd 后端仍在目标系统安装和构建，macOS node_modules 不会上传。

本轮只完成本地 CLI/隔离 fixture/真实 Vite 配置验收，未创建生产可部署的当前候选 bundle、未执行 Linux Docker cold-runtime 验收或生产发布；这些证据必须在获得相应阶段授权后补齐。
