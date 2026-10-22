# AI 开发效率审计（2026-10-22）

本文件记录当前仓库中影响 coding agent 效率的结构性问题、已处理项和后续建议。不是发布规则；规则以 [AGENTS.md](../../AGENTS.md) 和 [发布 Quickstart](release-quickstart.md) 为准。

## 已处理

| 问题 | 处理 |
|---|---|
| 发布前看不到范围、缺说明、read-model 栅栏等隐藏状态 | 新增 `npm run deploy:status` / `npm run deploy:plan`，只读输出生产版本、journal、维护门、锁、范围、blocker 和建议命令 |
| 缺 `Release-Note-Zh` 只在发布最后一步才报错 | 新增 commit-msg 钩子与 `.gitmessage` 模板；`npm run setup:hooks` 安装 |
| AGENTS.md 288 行、40 KB，混装编码规范与发布协议 | 压缩为 203 行，发布细节移到 `release-quickstart.md`，并去重 README/development 的发布段落 |
| 发布错误信息缺少“下一步” | Quickstart 增加错误 → 原因 → 处理对照表 |
| 过期分支干扰“合并所有分支” | 归档后删除 3 个 2026-10-09 CI 诊断分支（见最终交付记录） |

## 仍存在的效率瓶颈

### 1. 验证成本偏高

- `test:api` 顺序运行 10 个后端 App，`test:web` 顺序运行 10 个前端；共享/根依赖改动会升级为 full。
- 所有 Vitest 使用 `--fileParallelism=false`，确定性好但耗时高。
- 本次并发运行 `test:api` + `lint:api` + 前端测试时，FormDesk 的 `folioConsumerRoutes` 出现 3 个瞬时失败；单独重跑全量 324 项通过，说明存在资源/全局 mock 竞争风险。

建议：

- 开发迭代用目标 App 的聚焦测试；`verify:affected --dry-run` 只用于确认范围。
- 不要让 agent 同时启动多个重型测试套件；需要并行时先隔离 Vitest 进程或按 App 串行。
- 后续可评估纯单元测试的分片/并行，但数据库、迁移和发布验证不得缓存或跳过。

### 2. 巨型文件

以下文件超过 1,000 行（2026-10 统计）：

- `frontend/apps/seal/src/App.tsx`（约 3,162 行）
- `frontend/apps/formdesk/src/features/draft/DraftWorkbench.tsx`（约 2,664 行）
- `backend/apps/formdesk/server/repositoryRuntime.ts`（约 3,264 行）
- `backend/apps/richer/server/postgresBusinessRepository.ts`（约 3,187 行）
- `backend/apps/platform/server/createApp.ts`（约 2,566 行）

影响：agent 读取和精确定位成本高、改动冲突概率大。建议按“纯函数/派生逻辑先外提”的方式分批拆分，每次配回归测试；不要一次性重写。

### 3. 文档与历史材料噪声

- `docs/` 约 130 篇，包含计划、审计、验收记录和历史方案；`docs/superpowers/plans`、`docs/product` 与当前规范混放。
- 同一发布规则曾在 AGENTS/README/development/scoped-release 重复，已收敛一部分。

建议：建立 `docs/archive/` 与状态头（历史/当前），并让入口文档只链接当前规范。

### 4. 分支与工作区

- 本地曾有 20 个分支，其中 3 个只有过期 CI 诊断提交。
- 主工作区长期有大量未提交 WIP；agent 需要先判断哪些改动属于当前任务。

建议：每个任务用 `codex/<主题>` 分支或独立 worktree；完成后及时合并/归档；不要把“合并所有分支”当作常规操作。

### 5. 发布状态不可见

已由 `deploy:status` / `deploy:plan` 解决大部分；仍建议把生产 release 与 journal 状态纳入每日备份/巡检输出，避免只靠发布时才发现。

## 使用建议

```bash
npm run setup:hooks        # 每个 clone 一次
npm run deploy:status      # 任何发布/排障前先看
npm run deploy:plan        # 提交后、发布前必看
```

若 `deploy:plan` 显示 `blocked`，按它列出的原因处理；不要用 `--full` 或 `--folio-read-model` 绕过。
