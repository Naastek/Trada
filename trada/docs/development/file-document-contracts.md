# 文件、文档与导入传输契约

本契约为文件与附件、文档处理及导入导出定义最小公共边界。目标是可靠传输，不是建立通用业务文件平台。共享 UI 输入位于 `trada/design-system`；稳定的纯 DTO 可迁至 `trada/foundation/contracts`。应用的权限、对象身份、解析规则、事务、审计、存储目录和错误文案仍在 `frontend/apps/*`、`backend/apps/*`。

## 文件与附件

1. 客户端只能声明可选格式、数量和交互状态；使用共享 `FileInput`，不能把前端 accept 结果当作授权或安全校验。
2. 服务端在读取或持久化前重新校验请求大小、单文件大小、文件数、允许 MIME、文件头/实际格式和目标对象权限。文件名只用于显示；路径由服务端生成，禁止由客户端路径或扩展名决定落盘位置。
3. 上传、转换和替换必须先写入 App 私有临时位置，成功后才原子提交到 App 私有存储。失败不得产生可被下载的半成品；返回 App 内不透明资源标识，不泄露真实路径、凭据或其它对象存在性。
4. 下载、预览、删除和替换都须重新做对象级授权。业务文件、签章、合同、发票、备份和审计证据不能进入 `trada/foundation/*`、`trada/design-system` 或公共 CDN 目录。
5. UI 必须诚实显示上传、处理、失败和已完成状态；不可解析或未确认的内容不能伪装成已导入数据。

现有证据：共享输入迁移源为 `trada/design-system/src/form.tsx`，防回归在 `trada/design-system/test/form-primitives.test.mjs` 和 `trada/design-system/test/ui-unification-guards.test.mjs`；FormDesk 的调用回归为 `frontend/apps/formdesk/src/components/SharedFileInput.test.tsx`。

## 文档处理

`packages/document-text` 有两个长期 adapter：Expenses 用于发票 OCR，ButterCheck 用于即时资料证据。两者共享的稳定不变量仅为受限文档字节、MIME 与页数/字符等处理限额，以及按原图坐标返回的文字和提取证据；它不迁为 `trada/foundation`。发票分类、资料字段解析与核对、会话/权限、存储和审计仍由各 App 保留。删除 Expenses 或 ButterCheck 任一 adapter 后，该字节/MIME/限额/坐标证据不变量仍须由 `packages/document-text` 的回归和边界消费者测试证明；两者都删除时删除此包。Richer 合同识别、Seal 转档和 FormDesk PDF 生成各留所属 App。

公共的文档传输结果只能表达：源文件标识、处理状态、提取文本或结构化候选、提取方法/页码等证据、可显示的失败类别和是否可安全重试。它不得解释发票、合同、用印、客户或财务字段，更不得携带授权结论。

应用 adapter 必须：

- 在调用处理器前验证访问权、类型、体积和业务允许的页数；
- 以 App 规则决定文本是否可用、字段如何解释、是否允许人工覆盖以及最终写入事务；
- 保存必要的来源和审计关联，避免将原始机密、token 或全文写入普通错误；
- 以 App 的超时、队列和资源限制保护本地运行时，不能把这些限制做成跨 App 全局队列。

现有可执行证据为 `packages/document-text/src/index.test.ts`、`packages/document-text/src/timeout.test.ts`、`backend/apps/expenses/server/invoiceRecognition.test.ts`、ButterCheck 的 `backend/apps/buttercheck/server/parser.test.ts` 与 `trada/tooling/scripts/check-boundaries.test.mjs` 的双 adapter/其它消费者拒绝回归。Seal 的转换与渲染回归仍由 `backend/apps/seal/server/documentConverter.test.ts`、`backend/apps/seal/server/previewPdf.test.ts` 负责。

## 导入与导出

导入传输的公共部分只包含：输入来源、格式/大小限制、预检查结果、逐行或逐项诊断、幂等键（如有）、已提交/未提交的明确结果和可下载导出资源的元数据。模板列、业务字段映射、重复定义、计算、权限、事务边界与审计属于调用 App。

- 导入先解析和校验，再由 App 在适当事务中提交；任何部分提交必须明确列出已提交范围，不能以普通失败或成功掩盖未知提交结果。
- 导入来自外部系统时，App 必须记录来源时间、同步范围和数据新鲜度。网络/服务端失败可保留上次已确认数据并标记待确认；权限和参数错误不得伪装成可继续使用的旧数据。
- 导出前重新校验权限和筛选范围；导出内容使用业务可读列名，不能把内部字段、密钥、普通不可见成本或权限 key 带出。
- 大文件、异步导入或导出由 App 声明任务状态、取消语义和恢复方式。不得因此引入跨 App 全局 worker、共享重试队列或共享业务缓存。

Stoka 的传输证据位于 `backend/apps/stoka/server/modules/shared/xlsxImportTransport.ts` 与 `backend/apps/stoka/server/modules/shared/xlsxImportTransport.test.ts`；供需导出在 `backend/apps/stoka/server/modules/inspection/supplyDemandExport.ts`。Expenses 导出由 `backend/apps/expenses/server/invoiceExport.test.ts` 覆盖。需要新增通用 DTO 时，先满足 `trada/foundation/contracts` 的稳定 wire-contract 准入，再迁移。

## 交付检查

改动此范围时，除目标 App 回归外，检查共享 `FileInput` 的键盘、拖拽、粘贴和禁用状态；对新文档或导入流程覆盖拒绝格式、越权、超限、解析失败、未知提交结果和成功后的对象可见性。UI 文案、空值和刷新呈现遵循 [信息与编辑契约](../ui/information-and-editing-contracts.md)。
