# Trada 全系 12 枚 Logo 重绘方案（网页小标 + 独立 PWA 图标）

本目录为 **首轮风格选型预览交付**，覆盖 **Trada 总标** 及 `trada/foundation/shared/src/app-manifest.json` 中全部 **11 款运行中子软件**（共 12 枚标识）。本轮**不修改 `frontend/apps/` 任何正式资源，不改动任何界面组件，不执行生产部署**。

- **交互式预览页**：[index.html](index.html)（零外部依赖，全相对路径，支持在 Todos 分支文件页直接预览）
- **Playwright 真实浏览器渲染核验截图**：见 `screenshots/` 目录

---

## 一、现状问题与重绘目标

1. **全系同色缺乏区分**：现有 12 枚网页小标均采用 `#15241f` 深绿底 + `#f1f5ec` 单色前景，多标签页并行时难以一眼定位。
2. **Calculator 与 Trada 撞标**：`frontend/apps/calculator/public/assets/favicon.svg` 与 `trada-favicon.svg` 完全相同，均为字母 `T`。
3. **16px 小尺寸易糊**：`expenses`、`folio`、`label`、`pacta` 使用 2px 细描边，在 16px 标签栏内细节偏弱。
4. **PWA 桌面图标未拆分**：11 款子软件目前共用 `/trada/install-192.png`，添加到手机/电脑桌面后全部显示相同的「T」。

本轮重绘严格落实用户已确认的范围：
- **仅替换网页小标（favicon）与 PWA 桌面图标**，软件界面内应用切换选单保持现有纯文字紧凑排布不动。
- **总入口用总标，11 款子软件各自独立图标**：每款应用均独立提供 `32×32` 网页小标 SVG 与 `512×512` 全出血 `maskable` PWA 图标 SVG（核心图形严格落在中央 80% 安全圆 `r=204px` 内）。

---

## 二、三套视觉风格方案对比

| 方案 | 风格定位 | 视觉特征 | 优势场景 |
|---|---|---|---|
| **方案 A · 森林色标体系（推荐）** | 矿物/植物深色色标家族 | Trada 总标保持深森绿锚点，11 款子软件配对 11 组同明度深色矿物底 + 暖纸白主体 + 提亮焦点色 | 浏览器 16px 标签栏与 12 枚手机桌面图标的**即时区分度最高**，色彩 + 图形双重编码 |
| **方案 B · 温润纸面印章** | 纸面文具与档案印章感 | 总标深森绿压阵，11 款子软件采用 Trada 暖纸底 `#faf7f0` + 细边框 + 领域深墨与印章焦点色 | 与 Trada 暖纸工作区高度同源，**深色浏览器标签栏下反差最清透** |
| **方案 C · 深岩双色徽章** | 统一深岩极简套件 | 12 枚共用深岩森绿底座，以亮白结构 + 12 色高对比语义焦点色与左上微色点区分模块 | 手机/电脑桌面上**套件整体秩序感最强**，低调克制 |

---

## 三、全系 12 款标识图形隐喻表

| # | 应用 Key | 名称 | 中文名 | 新图形隐喻 | 解决的现状痛点 |
|---|---|---|---|---|---|
| 1 | `trada` | Trada | 总工作区 | 建筑拱心石 `T` 徽标 + 右顶焦点块 | 保留品牌资产并增强辨识，与 Calculator 彻底区隔 |
| 2 | `passauth` | PassAuth | 账号中心 | 对称盾牌 + 钥匙孔 | 告别纯字母 `P`，直观表达账号与授权安全 |
| 3 | `formdesk` | FormDesk | 制单 | 折角外贸单据 + 结构表单栏 | 告别纯字母 `F`，直观表达单据制作 |
| 4 | `stoka` | Stoka | 计划 | 三段错落甘特排产/备货条 | 延续既有条形识别，强化计划与里程碑节奏 |
| 5 | `seal` | Seal | 用印归档 | 双环官方印章 + 印纽顶冠 | 告别纯字母 `S`，直观表达用印与归档 |
| 6 | `expenses` | Expenses | 费用报销 | 齿边报销凭单 + 金额焦点条 | 改实心反白高对比，16px 下依然清晰 |
| 7 | `richer` | Richer | 管理会计 | 递增账簿柱图 + 基准横线 | 告别纯字母 `R`，直观表达财务核算与分析 |
| 8 | `calculator` | Calculator | 盈利测算 | `2×2` 运算键（`+ − ×` 与高亮 `=`） | 彻底消除与 Trada 的 `T` 撞标 |
| 9 | `folio` | Folio | 资料中心 | 带索引耳的归档文件夹 + 分类标条 | 改实心廓形，16px 不粘连 |
| 10 | `buttercheck` | Buttercheck | 为了黄油！ | 切角黄油方砖 + 醒目核验对勾 | 保留趣味气质同时提升 16px 清晰度 |
| 11 | `label` | Label | 样品标签 | 45° 斜角样品吊牌 + 穿孔 + 色带 | 改实心吊牌，16px 轮廓干脆利落 |
| 12 | `pacta` | Pacta | 合同履约 | 双菱互锁契约带 | 与 FormDesk 单据、Seal 印章明确区分 |

---

## 四、文件与 SVG 资产索引

- 预览入口：
  - `docs/previews/logo-redesign-candidates/index.html`
  - `docs/previews/logo-redesign-candidates/styles.css`
  - `docs/previews/logo-redesign-candidates/app.js`
- 现状基线副本（用于离线对照）：
  - `assets/current/<key>.svg`（12 枚现状网页小标）
  - `assets/current/install-192.png`（现状通用 PWA 图标）
- 三套候选方案 SVG（共 72 枚，每套含 `favicon/` 32×32 与 `pwa/` 512×512）：
  - `assets/scheme-a/favicon/<key>.svg`、`assets/scheme-a/pwa/<key>.svg`
  - `assets/scheme-b/favicon/<key>.svg`、`assets/scheme-b/pwa/<key>.svg`
  - `assets/scheme-c/favicon/<key>.svg`、`assets/scheme-c/pwa/<key>.svg`
- Playwright 真实浏览器核验截图：
  - `screenshots/01-scheme-a-overview.png`（方案 A 总览：浅色 16px 标签栏 + iOS/Android 独立 PWA 图标）
  - `screenshots/02-scheme-a-dark-tabs-maskable.png`（方案 A 深色 32px 标签栏 + 深色壁纸 + 80% Maskable 安全圆线）
  - `screenshots/03-scheme-b-overview.png`（方案 B 温润纸面印章总览）
  - `screenshots/04-scheme-c-overview.png`（方案 C 深岩双色徽章总览）
  - `screenshots/05-three-schemes-compare.png`（三方案 12 枚 Logo 横向对照表）

---

## 五、挑定方案后的正式落地范围（供第二轮确认）

用户选定方案（A / B / C 或混合微调）后，第二轮正式替换将覆盖：
1. Trada 总标：`frontend/apps/platform/public/assets/trada-favicon.svg`、维护页图标、`/trada/` 入口的 `install-192.png` / `install-512.png`（含 `maskable` 版本）。
2. 11 款子软件各自独立 `favicon.svg` 及各自的 `manifest.webmanifest` / `apple-touch-icon` / `192px` & `512px`（`any` + `maskable`）PWA 图标资源，以及桌面长按快捷菜单图标。
3. 严格不改动软件界面内「所有应用」切换选单及卡片排布。
