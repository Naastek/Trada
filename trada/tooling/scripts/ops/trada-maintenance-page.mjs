// 默认松石绿主题，取自 trada/design-system/src/styles/tokens.css。
// 维护响应由 Nginx 单独提供，页面资源随响应嵌入。
const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>系统维护中 | Trada</title>
<style>
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center;
  padding: 24px; background: #e8e4db; color: #1c2a25;
  font: 16px/1.6 system-ui, sans-serif;
}
main {
  width: min(100%, 420px); padding: clamp(24px, 7vw, 40px);
  background: #fbf9f4; border: 1px solid rgba(28, 42, 37, .16);
  border-radius: 12px;
}
.brand {
  display: inline-block; padding: 4px 12px; border-radius: 7px;
  background: #15241f; color: #f1f5ec; font-weight: 700;
}
h1 { margin: 24px 0 8px; font-size: 28px; line-height: 1.25; }
p { margin: 0 0 24px; color: #565f59; }
a {
  display: inline-flex; align-items: center; min-height: 44px;
  padding: 0 16px; border-radius: 7px; color: #f7f7ef;
  background: #1c4a3f; font-weight: 600; text-decoration: none;
}
a:hover { background: #15241f; }
a:focus-visible { outline: 2px solid #1c4a3f; outline-offset: 3px; }
</style>
</head>
<body>
<main>
  <span class="brand">Trada</span>
  <h1>系统维护中</h1>
  <p>Trada 暂时无法使用，请稍后重新加载。</p>
  <a href="">重新加载</a>
</main>
</body>
</html>`

export const maintenanceContentType = '"text/html; charset=utf-8"'
export const maintenanceResponse = 'return 503 ' + JSON.stringify(page.replace(/\n\s*/g, ' '))
