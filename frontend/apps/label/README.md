# Label 食品样品标签

Label 是独立的样品标签编辑及 A4 打印工具。使用共享 AppShell、字段、日期、选择控件、通知和会话保护。普通账号需在 PassAuth 明确开通 Label；模板按登录账号保存在 Label 独立 SQLite 中，带版本冲突保护。当前代码已接入运行入口，生产部署单独授权。

公司从 Folio 我方主体选择，生产商从可用主体选择，联系人从 Folio 独立联系人资料选择。保存标签保留稳定 ID、资料版本与显示内容，不按名称匹配；打印前重新读取 Folio，失效或版本变化时须明确更新所选资料。联系人维护位于 Folio 的“联系人”，不在 Label 改共同资料。

内置标题、公司、联系人、生产日期、有效期、储存方式、备注、生产商，可删除、添加和上下移动；自定义输入框可重复添加（最多 40 字段）。默认标题“样品”，其他事实留空；字段支持自设默认值及恢复默认值。保存默认模板会保存当前内容、字段默认值、有效期配置及排版，下次打开载入。一个账号一份模板，没有标签档案或共享模板。

有效期支持生产日期加天/月/年及直接到期日期。月/年加法取对应日，目标月无该日则取月底，不隐含“减一天”的行业规则；打印前由使用者确认食品实际日期。生产日期为空时只显示保质期，不猜到期日。日期使用现有共享日期控件。

A4 可横竖向、毫米尺寸、25%–200% 整体缩放、纸张边距、标签间距、密铺一页，或指定 1–500 张自动分页。每张保留完整裁剪边框；内容溢出时阻断打印。打印对话框选择 A4、实际大小（100%），关闭页眉页脚；实体打印机的不可打印边距需自行保留。

## 开发与验收

正常开发运行 `npm run dev:label`，前端为 `http://127.0.0.1:5184/trada/label/`，后端默认 8799；需配置真实本地 PassAuth、Label 授权和 Folio 服务令牌。配置见后端 README。

以下仅用于隔离本地验收，从仓库根目录分别运行。前两个命令仅允许 `NODE_ENV=development`，使用固定的合成身份 `qa:label`（不需登录密码），只写 `.codex-local/label-qa/`，不会修改真实资料或产品 seed；它们不能证明真实 PassAuth 已部署。

```bash
NODE_ENV=development node --import tsx backend/apps/folio/scripts/labelQa.ts
NODE_ENV=development node --import tsx backend/apps/label/scripts/labelQa.ts
LABEL_DEV_SERVER_URL=http://127.0.0.1:18899 npm --workspace ./frontend/apps/label run dev -- --port 5184 --strictPort
FOLIO_DEV_SERVER_URL=http://127.0.0.1:18897 npm --workspace ./frontend/apps/folio run dev -- --port 5185 --strictPort
```

Label 地址 `http://127.0.0.1:5184/trada/label/`；联系人入口 `http://127.0.0.1:5185/trada/folio/?view=contacts`。样例为“样品公司（验收）”“样品生产商（验收）”“样品联系人”，脚本幂等复用且不覆盖人工改动。各终端 Ctrl-C 停止本次服务；保留验收库与样张，若需重置只在核对独占且完成备份后处理 `.codex-local/label-qa/`，不删除其他应用资料。

验证：`npm --workspace ./frontend/apps/label run test:run`、`npm --workspace ./frontend/apps/label run lint`、`npm --workspace ./frontend/apps/label run build`。打印验收使用实际 CSS A4 页面，自动化 PDF 导出需 `preferCSSPageSize: true`，不能使用 Playwright 默认 Letter 纸张。

文案分类：字段名、毫米/百分比单位、未保存、资料失效/版本变化、内容溢出与保存失败直接显示；默认值含义、日历加法及打印设置放在对应 Panel 的帮助入口；实现与接入说明仅留在本文件。
