# 同组织统一飞书应用的受控启用

代码发布与飞书启用是两个事务。先按[发布 Quickstart](release-quickstart.md)完成计划指定的发布；三个共享身份开关仍关闭。首次完整运行版须先上线。只修复运维控制器时，可以通过正式 `--tools-only` 发布工具，再从经 `tooling-release-state.mjs proof` 验证的 retained `toolRoot` 运行本文入口，无须为工具补丁重部署业务运行版。分别记录当前完整业务运行 SHA（`runtimeSHA`）和已验证的工具 SHA（`controllerToolSHA`）；两者可以不同。启用始终用 `runtimeSHA` 锁定当前完整运行版，不部署代码、不修改 Folio 的只读模型 journal，也不替代 `deploy:status`、`deploy:plan` 或正式发布入口。

## 计划与默认只读

入口为 `trada/tooling/scripts/ops/feishu-unification-linux.mjs`。仅限生产 Linux root；计划文件必须是 root 所有、单硬链接、无符号链接路径的 `0600` JSON。计划不含 App Secret 或回调密钥，实际值只在服务器内从现有 Folio 进程读取，并重新执行飞书认证及原生租户查询。不得把真实计划、生产 env、数据库、备份或凭据放入 Git。若控制器来自 retained `toolRoot`，先确认 `/opt/trada/.trada-deploy/current` 指向已核实的完整运行版；用该版实际根目录和 `controllerToolSHA` 调用 `tooling-release-state.mjs proof <deployRoot> <runtimeRoot> <controllerToolSHA>`，核对输出的 `runtimeCommit`、`toolCommit`、`toolRoot` 与本次记录一致，再从该 `toolRoot` 启动 CLI。proof 只证明工具状态锚定，不代替入口的锁内完整运行版预检。

计划 schema 由入口的 `validateReview` 校验：包含完整 SHA、操作编号、既有 Nginx 配置路径、HTTPS 来源、组织别名、经核实的租户/App、两业务原连接编号，以及 Expenses 的历史实例与申请人只读核验字段。首次只读计划可使用 `descriptor: null`；将只读输出的 `proposedDescriptor` 核对后写回该私有文件。未知字段、错误组织、源代码版本变化或在途业务都应阻断，不能修改预期值来绕过。

```bash
sudo node <已核实controllerToolRoot>/trada/tooling/scripts/ops/feishu-unification-linux.mjs \
  --confirm-production-head <runtimeSHA> --plan <root私有计划文件>
```

没有 `--confirm-feishu-unification` 时不会创建操作 journal、维护门、备份、身份库或配置。只读阶段仍会查询当前服务、Folio 只读模型和安全属性；`--confirm-production-head` 必须是当前完整业务运行版的 SHA，不能填写工具 SHA 或绕过同版预检。主机备份工具未安装到指定版本时，应先完成正式发布链。

## 显式启用

完整验证、独立评审和私有计划核对通过后，使用同一计划与 SHA：

```bash
sudo node <已核实controllerToolRoot>/trada/tooling/scripts/ops/feishu-unification-linux.mjs \
  --confirm-production-head <runtimeSHA> --plan <root私有计划文件> \
  --confirm-feishu-unification
```

入口按共享备份锁、部署锁的固定次序取得独占权，并在锁内重新核对完整业务运行版 SHA、三服务关闭态和 Folio 健康。临时维护门只覆盖 Trada；它保留并恢复原 Nginx 配置，不改其他系统的路由。Nginx 安装返回后，本机 `/trada/` 的 503 验证会在 12 秒单调时钟期限内有限重读；只接受期限内返回并实际观测到的 503。期限内始终为 200、其他状态或读取错误时，停止在维护阶段，重新确认维护门，并在私有失败回执记录稳定失败码、最后一次 HTTP 状态及合法的维护配置摘要，不记录响应正文。12 秒是响应成功判定期限；单次 curl 按剩余时间设置超时，超时后的子进程组终止和退出核查仍可能增加有界清理耗时，因此不是整个命令的墙钟硬上限。503 未证实前不会停止业务服务或备份数据库。Seal、Expenses、PassAuth 之后才按顺序停止并证明写入已排空。

三个数据库通过 SQLite 在线备份 API 产生快照；身份库初始化后独立保存数据库与 marker。恢复演练在隔离目录比较源库、备份和恢复库的完整结构、全部表内容、约束及关键归属查询，并核对摘要。**此启用 checkpoint 只覆盖 PassAuth、Seal、Expenses、独立身份库和相关配置，不能称为十个 App 的完整恢复点。** 正式完整发布备份和后续全平台日备另外保留。

在维护门内先以关闭态兼容 reader 启动服务，再调用两业务受内部令牌保护的切换接口。原连接编号、业务配置、旧密文、历史快照和归属保留；仅新工作改用 canonical 凭据。原先缺少审批码快照的 Expenses 历史记录不回填，以旧 App 只读查询建立独立、有来源的读取上下文。未分型的旧飞书 ID 不自动成为共享身份。

再次停止三服务并保存切换后恢复点，才原子安装三个开关和独立 ingress 配置。先启动并验证 PassAuth，再启动消费者。实际进程、监听进程、代码版本、schema、唯一事件目标、匿名及内部令牌门禁均需读回，并完成本机加密签名 URL challenge。恢复原 Nginx 后，以严格 TLS、`Connection: close` 在同一 12 秒成功判定期限内等待公网 `/trada/` 实际返回 200，再核对原配置字节及当前加载配置。此 200 仅是就绪前置；随后仍须完成原有的公网加密 challenge、匿名和内部令牌门禁、实际进程与运行 SHA 强校验。持续返回 503 或读取错误时重新关门、保留切换后的数据及失败回执，不把就绪失败当作可回滚业务数据库的依据；全部通过后才保存完成回执。

## 原生飞书与用户验收

统一事件入口为 `/trada/passauth/api/passauth/integrations/feishu/events/:org`。原生控制台设置服务器回调、审批事件和各业务准确 OAuth 回调后，须核对是否存在其他待发布变更，再完成相应发布。原生控制台安全设置的确认与代码发布授权分别记录；不得把磁盘配置或本机 challenge 当作飞书平台 challenge 成功。

原生事件配置生效后，还需以 canonical 应用分别确认用印和报销现有审批定义的 `POST /approval/v4/approvals/:approval_code/subscribe` 成功，并保存不含凭据的回执。应用级事件配置与审批定义订阅是两个步骤；旧应用订阅保留，以继续处理其原实例。

本人完成一次真实 OAuth 后，应在另一业务直接识别同组织身份；业务 grant、角色、管理员维护绑定、收款配置仍独立生效。管理员维护的 Expenses 连接可验证本人身份，只有新 OAuth 的明确 `user_id` 与原绑定完全一致时才记录共享证明，不重写业务绑定。撤销、组织冲突、缺少 `user_id` 和未开通业务都应拒绝派生消费。

同一共享组织在设置中只显示一条个人身份。尚未核实租户的旧连接仍列于「原有飞书连接」，继续使用原应用路径；不能把它们冒充共享绑定。上海实创后续退役不包含在本次启用动作内。

未切换、尚无凭据归档的旧连接，若历史提交的应用、租户、审批码和申请人四个快照字段均为空，只能以原记录所属账号在本连接下的唯一绑定作为临时读取候选。每次原应用读取必须明确返回完全匹配的实例、审批码和 `user_id`，并在事务内复核记录、连接和绑定没有变化，才更新独立的事件状态；原提交行与绑定不回填，回调不能直接提供该状态。该候选不用于共享身份、新建审批、修订或未知回执恢复。已有 canonical 元数据或凭据归档时，禁止使用此临时路径；旧应用退役、换应用或删除连接前，须另外完成有原生证明的历史凭据归档。

真实审批事件只能使用合法业务活动或已授权的安全验证；不得为测试创建真实审批、重放失败提交或改写终态。没有真实业务事件时，分别记录代码/本地 HTTP 持久化验证、线上 schema/挑战和未覆盖的原生业务事件，不宣布端到端业务写入通过。全平台 v4 日备在启用事务释放锁后另行产生追加集合，并核对实际退出、覆盖清单和恢复证明。

## 失败与保留

启用失败保留自身 pending journal、恢复点、配置回滚原件和维护证据。维护门生效后的失败会验证重新关门；若重新关门失败，回执必须明确，不能声称仍在维护。已经发生的凭据归档、实例归属、身份库、marker、共享证明和撤销记录不以旧数据库覆盖。

仅释放本次拥有的锁；不删除 Folio journal、已有锁或其他任务资源。不凭失败时间自动重跑、不以空库替代已有身份库。先按 journal 核对实际阶段、进程和配置，完成有依据的恢复方案；兼容 reader 继续保留旧凭据读取能力。
