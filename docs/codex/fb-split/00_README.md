# Trada Final Frontend / Backend Split Prompt Pack

目标：让 Codex 按阶段把 Trada 从当前 `apps/*` 混合结构，迁移成标准物理前后端分离 monorepo。

本套件只处理 **前后端物理拆分、workspace、依赖边界、构建/测试/部署路径、最终验证**。
不包含 Claude Design、handoff、UI redesign、Design System 落地任务。

## 最终目标结构

```txt
frontend/
  apps/
    platform/        # @trada/platform-web
    formdesk/        # @trada/formdesk-web
    stoka/           # @trada/stoka-web
  packages/
    ui/              # @trada/ui

backend/
  apps/
    platform/        # @trada/platform-api
    formdesk/        # @trada/formdesk-api
    stoka/           # @trada/stoka-api

packages/
  contracts/         # @trada/contracts
  shared/            # @trada/shared
```

## 你应该放进项目的位置

建议把文件放到：

```txt
docs/codex/fb-split/
  00_README.md
  01_CODEX_GOAL.md
  02_ARCHITECTURE_DECISION.md
  03_DEVELOPMENT_PHASES_FB0_FB12.md
  04_VERIFICATION_GATES_FB0_FB12.md
  05_BOUNDARY_RULES.md
  06_REPORT_TEMPLATES.md
```

也可以只放：

```txt
docs/codex/fb-split/99_ALL_IN_ONE.md
```

## 给 Codex 的用法

Codex Goal 里只粘贴 `01_CODEX_GOAL.md` 的内容。
不要把长文档全部粘进 Goal；让 Codex 读取 repo 内文档执行。

## 强制原则

1. 一个阶段一个验证门。
2. 使用 `git mv` 保留历史。
3. 不做 UI redesign。
4. 不改 API 行为。
5. 不改数据库 schema。
6. 不打印 secrets。
7. 不删除本地 env、数据库、private、backup、generated assets。
8. 如果某个阶段失败，停止并写 blocker report，不要猜。
