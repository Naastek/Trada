# 文件体量门禁

此门禁控制已有技术债的增长，不以拆文件数量或行数降幅评价业务质量。重构仍需保留业务规则、权限、事务、异步时序和 UI 行为。

## 范围与计数

- 枚举 `git ls-files --cached --others --exclude-standard` 中 `frontend/`、`backend/`、`trada/tooling/scripts/` 与 `trada/design-system/` 下的 `.ts/.tsx/.js/.jsx/.mjs/.cjs/.css/.scss/.sql`。
- 包含测试、空行、注释及没有末尾换行符的最后一行；CRLF/LF/CR 按同一物理行口径计算。
- 不纳入 JSON（包括 Drizzle 生成快照和 `trada/design-system/` 的 JSON 目录）、依赖、被忽略的构建产物、数据库或备份。其他共享包和工具目录（包括 `trada/tooling/config-presets/`）不在范围内。
- 新文件上限 1000 行。初始基线来自 `03fa65adcb68870c4deb1fe32089548763fc5d9f`，共 58 个超限文件：36 个运行源码、17 个测试、5 个样式。

## 日常使用

```bash
npm run check:file-size
npm run check:file-size -- --base <prior-commit>
```

根 `test` 首先调用此脚本，继而纳入 `verify` ；CI 也在验证之前显式调用。失败返回非零退出码，不提供自动提高基线、忽略失败或批量接受新值的选项。无 Git 发布归档仍使用原 `build`/架构检查路径，不在服务器重新比较 Git 历史；此门禁在源码检出和 CI 中执行。

修改超限文件时，在同一提交内维护 `trada/tooling/file-size-baseline.json`：

1. 行数不变：无需改基线。
2. 行数减少且仍超限：将该条目降低至当前行数。
3. 降至 1000 行以内或删除：移除条目。
4. 行数增加或新文件超限：拆出职责明确的本 App 模块；不能通过提高额度、补豁免、压缩格式或删除有效测试来通过门禁。

预存超限文件在本次不拆分时，条目同时写入 `reasons` 说明原因；该字段仅供追溯，不参与校验。

检查同时读取此前提交的基线，拒绝额度增加；首次引入基线或扩展范围时，新条目须对照此前提交的真实文件行数验证，且文件当时已超限。默认此前提交为 `HEAD`，适用于未提交改动；验证已经提交的变更必须显式指定其实际变更前的提交。CI 通过 `TRADA_FILE_SIZE_BASE` 传入 PR base 或 main push 的 `event.before`，该变量也传递到根 `test` 中的检查。

空、全零、不存在的基线提交，损坏的基线 JSON、失效条目及无法读取的源码均失败关闭。首次创建 main 分支或无法取得推送前提交时，需先修复比较基线，不能把空 diff 当作已验证。

## 验证边界

门禁回归使用临时 Git 仓库验证：初始基线、新文件、未跟踪文件、已提交的基线增长、缩小后反弹、删除、非法输入和真实 CLI 退出状态。临时仓库各自清理，不访问业务数据库。

```bash
node --test trada/tooling/scripts/check-file-size.test.mjs
```

此检查不替代独立评审、App 测试、视觉基线或线上验收，也不改变受影响范围和发布选择规则。
