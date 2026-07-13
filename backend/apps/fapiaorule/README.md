# FapiaoRule API

FapiaoRule 是共享的发票报销规则定义工具。所有活跃 PassAuth 账号均可使用；它不使用模块授权或业务角色。内置规则在 `server/data/rules.json`，SQLite 仅保存自定义类别/覆盖和审计记录。

```bash
npm run dev
npm run test:run
```
