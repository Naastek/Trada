# 为了黄油！backend

为了黄油！是即时核对工具。任务、原件、页面图、证据截图、识别结果和临时操作记录只存在于当前已认证会话的服务端内存中，不写 SQLite、文件系统、浏览器存储或归档。退出会话、会话连续闲置一小时、服务重启都会清除全部结果，之后无法恢复。需要留存的结论应由用户在退出前自行处理；本应用不充当业务档案库。

当前页面采用自动比对、人工查看，无需确认或标记按钮。UTF-8 文字按正文标签识别司机信息，姓名、电话、车牌号与送货单真实截图中的对应字段比对；其余文字字段仅展示。文本原文不生成或伪装截图，限制为 80000 字符。未知资料仍显示未匹配，司机文字不再视为未关联批次。

共享 `@trada/document-text` 负责 PDF 文本层、忠实页面渲染和 OCR 证据，为了黄油！自己负责黄油资料解析、关联和核对规则。文件名只用于展示，分类、字段与关联全部来自文件正文。

服务只接受 PassAuth required 模式。所有数据按 PassAuth session cookie 的单向摘要隔离，同一账号的新会话也看不到旧会话结果，平台管理员不能跨会话查看。manifest 已启用运行与模块授权；普通账号必须由账号中心单独开通，平台管理员可进入，但仍只能读取当前会话资料。`authOverride` 只允许在 `NODE_ENV=test` 的本地测试/验收程序中注入，正式启动入口不传入。

上传支持 PDF、JPEG、PNG 和 UTF-8 文本。服务端按文件魔数或有效 UTF-8 判断真实格式，不信任扩展名或浏览器 MIME；单文件上限 20 MiB、单次最多 20 个且总计不超过 48 MiB。`BUTTERCHECK_MAX_MEMORY_MIB` 限制进程内原件和截图总量，默认 256 MiB，可配置 48–1024 MiB。

业务接口均位于 `/api`：

- `GET /bootstrap`：只读查看已有工作区及当前 generation；没有工作区（包括清除后）返回 `0`，不会创建或续期
- `POST /session/start`：提交 `{ expectedGeneration }`；仅当它等于 `bootstrap` 返回的当前值时，才同步清除旧工作区、从进程级单调 epoch 分配新 generation 并返回 `{ actor, tasks: [], sessionGeneration }`。epoch 以进程随机安全整数为起点，不为已清除 session 永久保留墓碑
- `GET|POST /tasks`、`GET /tasks/:id`
- `POST /tasks/:id/files`（multipart 字段 `files`、`revision`，单文件可带 `supersedes`）
- `POST /tasks/:id/retry|confirm|problem|associate|correct|ignore|complete`
- 受保护的 `GET /tasks/:id/files/:fileId/original`
- 受保护的 `GET /tasks/:id/files/:fileId/pages/:page.png`
- 受保护的 `GET /tasks/:id/files/:fileId/evidence/:evidenceId.png`
- `DELETE /session`：退出 PassAuth 前清除当前会话全部临时内容

除 `health`、`bootstrap` 和 `session/start` 外，所有请求都必须发送 `X-Buttercheck-Generation` 正整数头。服务端在路由进入和仓库提交时都核对当前 generation；旧页面迟到的新建、上传或清除请求返回 409，不能重建状态，也不能删除新页面刚打开的工作区。迟到的 `session/start` 也会因 `expectedGeneration` 不匹配而返回 409，不能清除较新的工作区。

识别作业也只在内存中排队。清除会话时任务 generation 立即失效、原件和派生数据被抹除，并通过取消信号终止正在运行的 PDF/OCR 作业；迟到结果不能写回或复活任务，服务重启也不会恢复队列。材料、纠正、关联和识别结果会增加证据修订号、清除完成状态并使既有确认失效。人工确认/标记问题不增加证据修订号，以便同一修订逐项核对。证据变更使用 `revision` CAS，过期请求返回 409。

旧确认、标记、纠正和完成接口暂作内部兼容，当前页面不调用。早期内部完成接口仍由服务端再次检查：无处理中/失败材料、无阻断、每个批次四类核心检查齐全且一致、无人工问题、全部检查确认于当前证据修订，而且每张证据截图仍在当前会话内存中。

## 铅封照片识别

单张照片支持 1–9 个铅封，不依赖固定拼贴坐标或条带颜色。对原图及 90°、180°、270°方向识别，必要时使用亮度对比处理；号码须与邻近铅封标识对应，不从文件名或送货单借用号码。无法确定归属的纯数字图片仍为未匹配资料；同一位置出现冲突读数或超过九条时不产生确定值。不同实体上的重复号码保留，多个方向对同一实体的重复识别合并。该处理不保证模糊、遮挡或任意倾斜照片均可识别。

证据截图始终来自原始证据页，旋转识别坐标映射回原页后裁剪。照片存在未确定读数时，其他照片的完整结果不能将其掩盖为一致。单张照片的方向补充识别限制为 90 秒，并响应会话取消。

`server/sealPhoto.ocr.test.ts` 使用合成黄底倒置单条、蓝底侧向三条、白底九条图片执行真实 OCR 和原图裁剪回归；这些结果不代表已复现 Jessie 的原始照片。

## 本地手工验收

本地验收入口固定绑定 loopback：为了黄油！API 使用 `127.0.0.1:8798`，PassAuth 模拟服务使用 `127.0.0.1:5194`。该入口强制 `NODE_ENV=test`，注入的测试身份和 PassAuth 模拟只证明本机交互可验收，不代表正式模块授权、生产鉴权或上线可用。任一端口启动失败时，入口会清空内存并停止已经启动的资源。

先启动后端验收入口：

```bash
npm --workspace ./backend/apps/buttercheck run dev:acceptance
```

再用另一个终端启动前端，并明确连接上述两个本地服务：

```bash
BUTTERCHECK_DEV_SERVER_URL=http://127.0.0.1:8798 \
PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:5194 \
npm --workspace ./frontend/apps/buttercheck run dev
```

浏览器访问 [http://127.0.0.1:5183](http://127.0.0.1:5183)。验收环境不预置任何业务资料：进入页面后直接上传自备的 PDF、JPEG、PNG 或 UTF-8 文本。离开页面（包括刷新）、退出登录、会话过期、停止服务或重启服务都会清除任务、原件、截图和结果，无法恢复。

按 `Ctrl+C` 停止后端验收入口时，会再次清空内存并终止共享 OCR worker。不要把此入口作为正式服务启动方式。

本地检查：

```bash
npm run lint
npm run test:run
npm run build:workspace
```

`test:run` 的 API 测试会绑定临时 loopback 端口；受限沙箱如禁止监听，需要在允许本地临时端口的环境运行。

## 用户功能权限

PassAuth 账号中心可分别限制查看核对结果、开始核对、上传材料、重试识别、纠错和确认。普通账号未设置覆盖时保留原能力；平台管理员不能在此降权。后端每次请求读取本 App 权限，撤权对下一请求生效。

只有权限覆盖与权限审计写入独立 `buttercheck-permissions.sqlite`；它不保存任务、材料或识别结果。生产 `SQLITE_PATH` 必须指向持久目录内已经初始化的权限库，缺失、空库或结构异常会拒绝启动，不回退为默认放行。首次正式发布由部署入口运行 `dist-server/server/initializePermissions.js`，已有文件不覆盖。权限库使用 SQLite 在线备份，纳入每日备份及发布前备份；恢复应使用经过校验的对应快照，并保留恢复前备份。主机配套变更见 [功能权限运维说明](../../../docs/runbooks/capability-permissions.md)。
