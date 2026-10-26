# Trada 按影响验证与局部交付：实施记录

日期：2026-10-26。研究/实施基线：`f51ed3f6f3bd0fe57a37d26d3d036872f953158d`。

状态：七批代码已实现并经过独立评审，本地完整检查清单已按阶段执行，发现的旧命令断言修正后已完成受影响重测。本轮未提交、push、安装生产工具、部署或修改生产业务数据。初始其他任务的 Expenses / 版本引擎改动保留；18 个未参与本轮编辑的初始改动文件（含关键 14 个源码/生成文件）哈希均与实施前一致。

## 已实现的交付路径

| 修改 | 正式验证 | 生产范围判定 |
| --- | --- | --- |
| 单 App 普通前端 | 该前端完整套件、lint/build、必要静态扫描 | 目标前端 |
| 业务 App 普通后端 | 本 App 双端；命中具名 HTTP 边界时加入实际对端 | 实际改变的后端/前端 surface |
| FormDesk domain | 领域包 + FormDesk 双端 | FormDesk 双端 |
| document-text | 包 + Expenses / Buttercheck 双端 | 两个消费者后端 |
| themePreference / feishuIdentity 前端集成 | 全部前端；身份协议额外包括 PassAuth / Seal / Expenses 后端 | 全部前端；服务端只按真实源码改变 |
| 共享 UI | UI、全部运行前端、selector 与已有原型 | 全部前端；字体/selector 特殊门禁保留 |
| 测试/文档/已登记工具 | 按归属执行完整相关套件或工具组 | 无运行代码变化不发布；生产工具单独更新 |
| PassAuth 后端、全局基础/工具链、选择器或未知归属 | full，并输出原因 | 先处理发布计划的明确审查/阻塞项 |

依赖依据 manifest、package/lock 及具名 HTTP 边界，不把稳定认证消费递归传播为全库变化。全量仍是明确入口；本轮自身修改了选择器、CI 和部署基础设施，因而本轮需要完整检查。

## 七批落地

1. **本地正式范围**：`verify:affected` 执行 apps/frontend/checks/full 计划；目标工作区使用必需脚本，依赖按拓扑准备，未知输入保留解释。
2. **CI 同范围**：PR 精确 base、main 精确 before；普通任务最多 4 个独立 runner。核心策略变化、未知 push before、手动和每日北京时间 02:30 执行 full。稳定 `verification` 校验计划与所有结果，失败、漏项、取消或意外 skip 不通过。
3. **发布范围**：预检与控制器共用经过身份/字节核对的 runtime + App overlay + tooling overlay。领域包、外部前端集成和可归属的独占依赖支持局部；变化的安装脚本、配置/拓扑和未知输入停止。前端发布保存经 Git blob 核对的依赖源码，候选目录清理后可连续升级。
4. **新增后端准入**：声明型 helper/type 模块、纯静态依赖和已识别 Express 延迟注册允许局部。DDL、动态加载、顶层 I/O、初始化及未知 receiver/factory 等保留目标 App 审查；schema/备份/健康/恢复门禁继续执行。
5. **准备去重与报告**：`build` 分离测试，保留 `check:architecture`；正式验证仍执行包/工具测试。FormDesk、document-text 和 ops 增加 prepared 入口，contracts/shared 联合生成一次，本地 full 复用已构建的 Seal/PassAuth。显式成功报告可复用匹配输入的纯静态/lint和领域纯测试；构建、后端/DB、ops、迁移、备份及生产探测实际执行。
6. **套件性能**：Expenses 最多两个隔离 fork；CI scaffold core 与两个 recovery runner 分担 15 个提交和 4 个回滚边界（10 / 9）。普通本地 full 仍执行完整未分片矩阵。Stoka Node 环境尝试未获得显著收益，已恢复；真实 seed 密码检查和 Richer 50 页渲染保留。
7. **正式产物复用**：受控前端构建固定 production/API/设计模式/origin，并绑定 SHA、配置、lock、环境和字节摘要；远端导入保留原架构门禁。Stoka/Richer 支持显式单 App 镜像，加载与切换前两次核对身份/receipt；不合法的显式产物停止，不能静默重建。安装/备份/journal/回滚/公网核验继续执行。

操作入口见 [开发规范](../../trada/docs/development.md)、[范围发布](../../trada/docs/ops/scoped-release.md) 和 [预构建产物](prebuilt-container-release.md)。

## 已测得的收益

这些是本机同一阶段的测量，不是生产上线时长承诺。本机 Node 26.12.1、npm 11.20.0、Vitest 4.1.12；CI 配置仍为 Node 22.16。

| 对象 | 实际结果 | 说明 |
| --- | --- | --- |
| Calculator 双端正式范围样例 | 14 个命令通过，约 64.8 秒 | 实际执行所选 test/lint/build，包含共享准备及静态门禁 |
| Expenses 5 个代表文件 | 100 / 100；61.6 → 30.7 秒 | 同一集合改用两个隔离 worker，约缩短 50% |
| 显式报告纯检查样例 | 3 个任务；5.4 → 1.9 秒 | 第二轮 3 个都命中；摘要计算仍计入墙钟，默认不启用复用 |
| Stoka 3 个模型文件 | 18 / 18；1.713 → 1.651 秒 | 收益不显著，恢复原环境并聚焦复测 |

构建与测试准备去重主要消除重复工作；一次 `build:packages` 本身只有秒级，不能把它说成单独省下几十分钟。主要收益来自普通 App 变更不再进入无关 App 和完整运维故障矩阵。

## 验证证据与边界

本轮按静态检查、自动化测试、隔离 CLI/本地验收分别记录。执行记录保存在本机 `.codex-local/delivery-efficiency/`，不进入版本控制。

- 选择器/风险/工作区/HTTP/CI 汇总、文件体量和报告回归已聚焦执行；独立评审发现的具名边界遗漏、CI 分片漏项、历史额度、自引用报告和生成产物摘要问题均已补回归。
- 第一轮原控制器集合 178 项中，沙盒禁止 `ps` 使 44 项误判锁进程；允许进程查询后这 44 项全部通过。最终完整运维配方在具备回环端口与进程查询能力的本地环境重新覆盖了控制器。
- 新产物覆盖真实 npm/Vite 受控构建、忽略 dotenv/ambient API 覆盖、错 SHA/环境/字节/额外载荷/链接、架构失败、单镜像 scope、launcher 精确上传及 App load/receipt 失败不回退。
- 完整配方的 lint、包与工具、全部前后端套件、全部构建及完整 ops 按阶段执行。prepared 改造涉及的旧脚本/计时断言已修正并聚焦重测；输入不变的已通过阶段保留记录，不重复运行。本地 Node 26 的 DOM 测试使用 `--no-experimental-webstorage` 让 jsdom 提供存储；断言和用例不变。
- 全部 10 个 App 前端套件、共享 UI 和静态选择器通过；全部 10 个 App 后端套件已覆盖。PassAuth / FormDesk 两处旧脚本断言修正后分别聚焦 2 / 2 通过；Stoka / Richer 原有真实 PostgreSQL opt-in 共 31 项保持 skip。
- 全部前端构建约 197 秒、全部后端构建约 11 秒，均通过。工具主集合 217 / 217、preset 20 / 20、主题 35 / 35 通过；后加入的 CI / 分片 10 / 10、恢复范围 26 / 26 也通过。新产物 CLI 7 / 7 及 User Guide 补充原型构建通过。
- 完整 ops 中的发布/脚手架集合 246 通过、1 项真实 Docker opt-in skip；Folio 集合 62 通过、1 项 Linux 特权读取 skip；前端发布 51 / 51、App 发布 134 / 134、飞书整合工具 39 / 39、Nginx 安装 23 / 23 通过。末尾边界集合发现 1 处旧 build 命令断言，修正后整个集合 18 / 18 通过；其他已通过运维阶段的输入未变。
- 最终静态边界、架构、文件体量、文档路径和 `git diff --check` 通过。当前工作树的 `verify:affected --dry-run --explain` 明确选择 full + User Guide 补充原型，因为本轮修改了核心验证/发布基础设施，未将其伪装成单 App 改动。
- 以上是完整检查清单的分阶段覆盖及失败项重测，**不是一次未中断的 `npm run verify:full` 成功退出记录**。真实 PostgreSQL/Docker opt-in skip 不算运行时证明；GitHub 实际矩阵、当前候选 Linux 镜像冷启动及生产部署仍未验证。

资源：没有创建额外 worktree、常驻 App 服务或容器；隔离测试进程已结束，测试 fixture 按各自清理逻辑回收。已清理本轮 Python 字节码临时文件；构建产物与忽略目录中的原始验证日志保留，供后续整合复核。

## 改造后仍有的空间

**优先处理版本元数据解析。** 对当前工作树直接测量一次 resolver：约 21.2 秒，1475 个 Git 子进程（636 次 show、470 次 rev-list、360 次 diff 等）。Vite test/build 的 config 阶段会解析该数据，普通小 App 也会付这笔固定成本。下一步应批量读取 Git 数据、复用同一候选的已核对版本上下文，并保留逐 App release-note、完整 SHA、dirty 和历史语义；不能仅用不完整 Git 基线换速度。这次保留了其他任务的版本引擎工作，没有顺手重写。

**进一步细分 ops 的工具消费者。** 普通 App 已避开 ops；目前一些单一预检/构建工具修改仍进入整个 ops 组。可以按实际依赖区分只读计划、静态产物、systemd App、容器和 full/read-model 控制器，保留相应故障矩阵。先用命令/源码消费者证据登记，避免按文件后缀盲目跳过。

**统一可重复的本地 Node 环境。** 本机 Node 26 与 CI Node 22.16 已出现可复现 DOM 全局差异。使用项目级受控运行时可减少环境故障和重跑；生产 Node/原生依赖升级仍需独立安装、启动与回滚验收。

**继续测量端到端交付。** 待提交和部署获授权后，用普通前端、普通后端、Stoka/Richer 镜像三条实际生产路径分别测量定稿→验证→构建→备份→切换→线上核验。10–15 分钟仍是工程目标；本轮没有生产发布，不能报告已经达成该端到端时长。
