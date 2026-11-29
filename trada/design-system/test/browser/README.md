# SearchField scroll regression

Run from the repository root, with dependencies installed:

```sh
npm exec vite -- trada/design-system/test/browser --host 127.0.0.1 --port 5199 --strictPort
```

Open `http://127.0.0.1:5199/search-field-scroll.html` in a real browser. At a desktop
viewport of at least 1024 CSS pixels, the page asserts that below-fold search
labels do not enlarge the document, jumping to the orders section scrolls only
the main region, the sidebar stays at the top, and focusing the search input
preserves visibility. At mobile widths it checks document scrolling and input
visibility instead. Both paths check horizontal overflow. The result is shown
on the page and in `document.documentElement.dataset.result` (`pass` or `fail`).

Append `?baseline=1` to remove SearchField's positioning boundary **in this test
only**. At desktop widths this must fail with document overflow and shell
displacement, reproducing the original bug. Reload without the parameter to
verify the current implementation. The fixture renders the real shared
`SearchField` and `Page`, and loads the full shared stylesheet. It uses no API,
account, database or persisted data. Stop the Vite process with Ctrl-C to clean
up; there is no data to remove.

## Sidebar bottom regression

Using the same Vite command, open `http://127.0.0.1:5199/sidebar-bottom.html`.
This renders the real AppShell with synthetic navigation and the selected app's
stylesheet; it does not exercise authentication or business APIs.
Use `?app=folio`, `formdesk`, `stoka`, `seal`, `expenses`, `richer`, `calculator`,
or `scaffold`. FormDesk includes multiple navigation roots. Append `&long=1`
for overflow and `&collapsed=1` for collapsed navigation. Check desktop and
mobile viewports. The visible result and `data-result` must report `pass`.
The checks measure footer bottom alignment, version clearance, scrollability,
last-item reachability, and footer stability while scrolling.
`?app=folio&baseline=1` removes the new navigation container in the fixture only;
it must fail desktop bottom alignment, proving the original regression is caught.
The data is synthetic and in memory; no account or cleanup script is needed.

## Dynamic summary regression

Using the same Vite command, open `http://127.0.0.1:5199/dynamic-summary.html?app=expenses&container=540&count=5`.
The `app` parameter accepts every runtime App key and loads its real stylesheet.
Check desktop and 390px viewports, including a 540px container inside the desktop:
metrics must wrap within their container without horizontal page overflow; five
items have no expand action, while `count=6` expands from five to six and collapses
back. In summary settings, both switch tracks must align on the right and remain
stationary when toggled. A details-only item must still be accessible by expanding.
The fixture uses synthetic metrics and session-only preferences, without API or
business writes. Stop only the Vite process started for this check.

## HelpTip compatibility

Using the same Vite command, open `http://127.0.0.1:5199/help-tip.html?app=stoka`.
The `app` parameter accepts every runtime frontend key from the app manifest,
including `passauth`. Each page loads that app's real stylesheet and renders the
shared icon and text help triggers with synthetic explanations. Check hover,
keyboard focus, click/touch, Escape, pointer movement into the bubble, and narrow
viewport containment. The text button must have a dotted underline and no icon;
the existing icon button must remain 24 by 24 CSS pixels. This fixture checks
shared control compatibility, not app authentication or business flows. It uses
no API, account, database or persisted data; stop Vite to clean up.

## Full App stylesheet compatibility catalog

Using the same Vite command, open `http://127.0.0.1:5199/design-system.html?app=folio`.
The manifest supplies all ten valid runtime App keys. This independent fixture
loads each App's real stylesheet and renders shared fields, choices, buttons,
HelpTip, states and a Modal. Check default/disabled/invalid controls, keyboard
selection, Escape and focus return, and the explicit error/retry transition at
desktop and narrow widths. Append `&clearable=1` to exercise the opt-in search
clear action and verify focus returns to the input. Use both normal and reduced motion. The fixture has
no API, business account or persisted data; it proves shared control compatibility,
not authentication or complete App workflows. Stop only the Vite process you started.


## Manual browser replay

From the repository root with the existing Node 22 dependencies and an already
installed Playwright browser, use the portable runner. Set `PLAYWRIGHT_MODULE`
to the installed Playwright module's path or resolvable package specifier.
No package or browser download is performed by the runner.

```sh
node --import tsx trada/design-system/test/browser/acceptance/run.mjs --suite pilots --output "$PWD/output/design-system-replay-$(date +%Y%m%d-%H%M%S)" --playwright-module "$PLAYWRIGHT_MODULE"
```

The output directory must be new. `--suite compatibility`, `pilots`, or `identity`
runs one suite; `--apps` is supported only with `compatibility` or `identity`.
The `pilots` and `all` suites reject `--apps` so a partial selection cannot be
reported as full acceptance. The compatibility suite compares current
measurements with an explicit `--baseline` JSON, which compatibility and all
suites require; the historical baseline is no longer checked in. A subset is not
full-batch acceptance. Results record their actual environment and source
provenance. Screenshots are opt-in with `--screenshots`; videos, databases, logs
and browser output are never committed. The runner uses synthetic data, new
loopback ports and empty env files; it closes owned browsers/services and retains
its synthetic SQLite. A successful replay proves the specified frontend tasks,
not real OAuth, backend RBAC, production behavior or every App workflow.

## 布局回归（`navigation-width.mjs`）

现有受影响检查扫描应用 CSS 对共享页面外沿和内容流的间距覆写。运行 `node trada/design-system/test/browser/navigation-width.mjs`，在 Chromium 中加载实际应用 CSS，覆盖折叠导航和软件切换、Stoka 筛选条边距、Label 窄屏操作。浏览器依赖通过 `TRADA_PLAYWRIGHT_MODULE` 指定。涉及特定权限、动态工具条或吸顶遮挡时，在真实页面按主规范「顶部工作区 Tab」规则复核。

## 本地全 App 滚动回归（`scrolling-acceptance.mjs`）

`trada/design-system/test/browser/scrolling-acceptance.mjs` 使用真实本地 App 与后端、已登录的隔离测试账号，不模拟 API 响应。通过 `TRADA_UI_ACCEPTANCE_BASE_URL` 指定本机入口，`TRADA_UI_ACCEPTANCE_STORAGE_STATE` 指定私有 Playwright 会话文件，`TRADA_UI_ACCEPTANCE_OUTPUT` 指定全新且被 Git 忽略的证据目录；Playwright 路径可用既有 `TRADA_PLAYWRIGHT_MODULE` 指定。带参数的页面必须通过 `TRADA_UI_ACCEPTANCE_FIXTURES` 提供真实 URL 状态、目标元素及身份参数断言；未提供的参数场景明确记为 skipped，不能计入通过。`--focus` 只运行纸内编辑焦点、窄屏吸顶和已提供的业务详情 Tab 回归，不能替代全量验收。运行 `node trada/design-system/test/browser/scrolling-acceptance.mjs`，检查全部运行 App 的桌面和窄屏页面、下拉键盘可见性、搜索清除、移动导航与原生滚动遗漏，并记录运行前后源码指纹。目录路由中需要真实对象 ID 的详情仍须准备对应样例，不能把缺少对象时的回退页面计作详情验收。
