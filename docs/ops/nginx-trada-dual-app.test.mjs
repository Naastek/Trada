import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const config = await readFile(new URL('./nginx-trada-dual-app.conf', import.meta.url), 'utf8')
const selectorHtml = await readFile(new URL('../../frontend/apps/platform/static/index.html', import.meta.url), 'utf8')
const appManifest = JSON.parse(
  await readFile(new URL('../../trada/foundation/shared/src/app-manifest.json', import.meta.url), 'utf8'),
)
const runtimeEnabledApps = appManifest.apps.filter((app) => app.runtimeEnabled)
const appEntryHtml = Object.fromEntries(
  await Promise.all(
    runtimeEnabledApps.map(async (app) => [
      app.key,
      await readFile(new URL(`../../${app.frontend.workspace}/index.html`, import.meta.url), 'utf8'),
    ]),
  ),
)
const selectorInlineScript = selectorHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1]
assert.equal(selectorInlineScript, undefined, 'expected selector to use external /trada/install.js without inline scripts')
assert.match(selectorHtml, /<script type="module" src="\/trada\/install\.js"><\/script>/)

function locationBlock(path) {
  const escapedPath = path.replaceAll('/', '\\/')
  const match = config.match(new RegExp(`location\\s+(?:=\\s+)?${escapedPath}\\s+\\{[\\s\\S]*?\\n    \\}`, 'm'))
  assert.ok(match, `expected location ${path} to exist`)
  return match[0]
}

function serverSegment(listen) {
  const header = `server {\n    listen ${listen}`
  const start = config.indexOf(header)
  assert.ok(start >= 0, `expected ${listen} server`)
  const nextServer = config.indexOf('\nserver {', start + header.length)
  return config.slice(start, nextServer < 0 ? undefined : nextServer)
}

function locationBlocksIn(source, path) {
  const escapedPath = path.replaceAll('/', '\\/')
  return [...source.matchAll(new RegExp(`location\\s+(?:=\\s+)?${escapedPath}\\s+\\{[\\s\\S]*?\\n    \\}`, 'gm'))].map((match) => match[0])
}

test('Folio consumer gateway is reachable internally without HTTP redirect and denied externally', () => {
  const blocks = [...config.matchAll(/location \/trada\/folio\/internal\/consumers\/ \{([\s\S]*?)\n    \}/g)]
  assert.equal(blocks.length, 2)
  for (const [, block] of blocks) {
    assert.match(block, /allow 127\.0\.0\.1;/)
    assert.match(block, /allow 172\.16\.0\.0\/12;/)
    assert.match(block, /deny all;/)
    assert.match(block, /proxy_pass http:\/\/127\.0\.0\.1:8797\/internal\/consumers\/;/)
    assert.doesNotMatch(block, /return 30[128]|allow all;/)
  }
})

test('static release identities have exact JSON routes without SPA fallback', () => {
  assert.doesNotMatch(config, /location\s+=\s+\/trada\/stoka\/release-metadata\.json/)
  for (const app of runtimeEnabledApps.filter((app) => app.key !== 'stoka')) {
    const uri = `/trada/${app.key}/release-metadata.json`
    const block = locationBlock(uri)
    assert.ok(block.startsWith(`location = ${uri} {`), `expected exact identity route for ${app.key}`)
    assert.match(block, /root\s+\/path\/to\/trada-web-roots;/)
    assert.ok(block.includes(`try_files /${app.key}/release-metadata.json =404;`))
    assert.match(block, /add_header\s+Cache-Control\s+"no-cache"\s+always;/)
    assert.match(block, /default_type\s+application\/json;/)
    assert.equal(config.split(`location = ${uri} {`).length - 1, 1)
    assert.doesNotMatch(block, /index\.html|proxy_pass|rewrite/)
  }
})

test('HTTP redirects to HTTPS while ACME challenge files stay reachable', () => {
  assert.match(config, /listen\s+80\s+default_server;/)
  assert.match(config, /location\s+\^~\s+\/\.well-known\/acme-challenge\//)
  assert.match(config, /root\s+\/path\/to\/acme-webroot;/)
  assert.doesNotMatch(config, /if\s+\(\$request_uri/)
  assert.match(locationBlock('/'), /return\s+308\s+https:\/\/\$host\$request_uri;/)
  assert.match(config, /listen\s+443\s+ssl\s+http2\s+default_server;/)
  assert.match(config, /listen\s+\[::\]:443\s+ssl\s+http2\s+default_server;/)
  assert.match(config, /server_name\s+example\.invalid\s+_;/)
  assert.match(config, /ssl_certificate\s+\/etc\/letsencrypt\/live\/example\.invalid\/fullchain\.pem;/)
  assert.match(config, /ssl_certificate_key\s+\/etc\/letsencrypt\/live\/example\.invalid\/privkey\.pem;/)
})

test('FormDesk hashed assets use immutable caching from /path/to/trada-web-roots', () => {
  const block = locationBlock('/trada/formdesk/assets/')

  assert.match(block, /root\s+\/path\/to\/trada-web-roots;/)
  assert.match(block, /rewrite\s+\^\/trada\/\(formdesk\/assets\/\.\*\)\$\s+\/\$1\s+break;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.doesNotMatch(block, /expires\s+1y;/)
  assert.match(block, /try_files\s+\$uri\s+=404;/)
})

test('Stoka hashed assets use immutable caching through the app asset proxy', () => {
  const block = locationBlock('/trada/stoka/assets/')

  assert.match(block, /proxy_pass\s+http:\/\/127\.0\.0\.1:3000\/assets\/;/)
  assert.match(block, /proxy_http_version\s+1\.1;/)
  assert.match(block, /proxy_hide_header\s+Cache-Control;/)
  assert.match(block, /proxy_hide_header\s+Expires;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable"\s+always;/)
})

test('HTML app shells stay no-cache', () => {
  assert.match(locationBlock('/trada/'), /root\s+\/path\/to\/passauth-web;/)
  assert.match(locationBlock('/trada/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/login'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/account-center'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/passauth/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/formdesk/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/stoka/'), /proxy_hide_header\s+Cache-Control;/)
  assert.match(locationBlock('/trada/stoka/'), /proxy_hide_header\s+Expires;/)
  assert.match(locationBlock('/trada/stoka/'), /add_header\s+Cache-Control\s+"no-cache"\s+always;/)
  assert.match(locationBlock('/trada/seal/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/richer/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/calculator/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/folio/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/label/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/buttercheck/'), /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(locationBlock('/trada/pacta/'), /add_header\s+Cache-Control\s+"no-cache";/)
})

test('selector foundation stylesheet resolves from its own static root', () => {
  const foundation = locationBlock('/trada/foundation.css')
  assert.ok(foundation.startsWith('location = /trada/foundation.css {'))
  assert.match(foundation, /root\s+\/path\/to\/trada-selector;/)
  assert.match(foundation, /try_files\s+\/foundation\.css\s+=404;/)
  assert.match(foundation, /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(foundation, /add_header\s+X-Content-Type-Options\s+"nosniff"\s+always;/)
  assert.doesNotMatch(foundation, /proxy_pass|rewrite/)
})

test('selector typography and vendored font files resolve only from its own static root', () => {
  const typography = locationBlock('/trada/typography.css')

  assert.ok(typography.startsWith('location = /trada/typography.css {'))
  assert.match(typography, /root\s+\/path\/to\/trada-selector;/)
  assert.match(typography, /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(typography, /try_files\s+\/typography\.css\s+=404;/)
  assert.doesNotMatch(typography, /proxy_pass|rewrite/)

  const woff2Location = 'location ~ ^/trada/fonts/([a-z0-9-]+)/([A-Za-z0-9._-]+\\.woff2)$ {'
  const fontLocation = 'location ~ ^/trada/fonts/([a-z0-9-]+)/(face\\.css|[A-Za-z0-9._-]+\\.woff2)$ {'
  assert.ok(config.includes(woff2Location), 'expected immutable woff2 font route')
  assert.ok(config.includes(fontLocation), 'expected the selector font route to allow only declared family CSS and woff2 files')
  const woff2Start = config.indexOf(woff2Location)
  const start = config.indexOf(fontLocation)
  assert.ok(woff2Start < start, 'immutable woff2 route must precede no-cache face.css fallback')
  const woff2Block = config.slice(woff2Start, config.indexOf('\n    }', woff2Start) + '\n    }'.length)
  assert.match(woff2Block, /root\s+\/path\/to\/trada-selector;/)
  assert.match(woff2Block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.match(woff2Block, /try_files\s+\/fonts\/\$1\/\$2\s+=404;/)
  assert.doesNotMatch(woff2Block, /proxy_pass|rewrite/)

  const fonts = config.slice(start, config.indexOf('\n    }', start) + '\n    }'.length)
  assert.match(fonts, /root\s+\/path\/to\/trada-selector;/)
  assert.match(fonts, /add_header\s+Cache-Control\s+"no-cache";/)
  assert.match(fonts, /try_files\s+\/fonts\/\$1\/\$2\s+=404;/)
  assert.doesNotMatch(fonts, /proxy_pass|rewrite/)
})

test('static Trada app shells resolve directly to deployed index files', () => {
  assert.match(locationBlock('/trada/passauth/'), /try_files\s+\/passauth\/index\.html\s+=404;/)
  assert.match(locationBlock('/trada/formdesk/'), /try_files\s+\/formdesk\/index\.html\s+=404;/)
  assert.match(locationBlock('/trada/seal/'), /try_files\s+\/seal\/index\.html\s+=404;/)
  assert.match(locationBlock('/trada/richer/'), /try_files\s+\/richer\/index\.html\s+=404;/)
  assert.match(locationBlock('/trada/calculator/'), /try_files\s+\/calculator\/index\.html\s+=404;/)
  assert.match(locationBlock('/trada/label/'), /try_files\s+\/label\/index\.html\s+=404;/)
  assert.match(locationBlock('/trada/buttercheck/'), /try_files\s+\/buttercheck\/index\.html\s+=404;/)
  assert.match(locationBlock('/trada/pacta/'), /try_files\s+\/pacta\/index\.html\s+=404;/)
})

test('PassAuth API routes proxy to the platform service without root /api compatibility', () => {
  assert.match(locationBlock('/trada/passauth/api/auth/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/api\/auth\/;/)
  assert.match(locationBlock('/trada/passauth/api/passauth/'), /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/api\/passauth\/;/)
  assert.doesNotMatch(config, /location\s+\/api\/\s+\{/)
})

test('Trada public routes are isolated under the /trada shared-server prefix', () => {
  assert.match(locationBlock('/Trada'), /return\s+308\s+\/trada\/\$is_args\$args;/)
  assert.match(config, /location\s+~\s+\^\/Trada\(\?<trada_suffix>\/\.\*\)\$\s+\{[\s\S]*return\s+308\s+\/trada\$trada_suffix\$is_args\$args;/)
  assert.match(locationBlock('/trada'), /return\s+308\s+\/trada\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/passauth'), /return\s+308\s+\/trada\/passauth\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/formdesk'), /return\s+308\s+\/trada\/formdesk\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/stoka'), /return\s+308\s+\/trada\/stoka\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/seal'), /return\s+308\s+\/trada\/seal\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/richer'), /return\s+308\s+\/trada\/richer\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/calculator'), /return\s+308\s+\/trada\/calculator\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/label'), /return\s+308\s+\/trada\/label\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/buttercheck'), /return\s+308\s+\/trada\/buttercheck\/\$is_args\$args;/)
  assert.match(locationBlock('/trada/pacta'), /return\s+308\s+\/trada\/pacta\/\$is_args\$args;/)
  assert.doesNotMatch(config, /location\s+=\s+\/login\s+\{/)
  assert.doesNotMatch(config, /location\s+=\s+\/formdesk\s+\{/)
  assert.doesNotMatch(config, /location\s+=\s+\/stoka\s+\{/)
  assert.doesNotMatch(config, /location\s+=\s+\/seal\s+\{/)
})

test('sanitized template does not carry non-Trada shared-server routes', () => {
  assert.doesNotMatch(config, /BEGIN .*backend/)
  assert.doesNotMatch(config, /127\.0\.0\.1:3101/)
  assert.doesNotMatch(config, /127\.0\.0\.1:18080/)
})

test('FormDesk app session cookies are scoped to /trada/formdesk under the shared origin', () => {
  const block = locationBlock('/trada/formdesk/api/')
  const preservePrefixedPath = block.indexOf('proxy_cookie_path /formdesk /trada/formdesk;')
  const rewriteRootPath = block.indexOf('proxy_cookie_path / /trada/formdesk;')

  assert.ok(preservePrefixedPath >= 0, 'expected /formdesk cookies to be scoped to /trada/formdesk')
  assert.ok(rewriteRootPath >= 0, 'expected backend root cookies to be scoped to /trada/formdesk')
  assert.ok(
    preservePrefixedPath < rewriteRootPath,
    'expected the /formdesk no-op cookie path rule before the root rewrite rule',
  )
})

test('Stoka app session cookies are scoped to /trada/stoka under the shared origin', () => {
  const block = locationBlock('/trada/stoka/api/')
  const preservePrefixedPath = block.indexOf('proxy_cookie_path /stoka /trada/stoka;')
  const rewriteRootPath = block.indexOf('proxy_cookie_path / /trada/stoka;')

  assert.ok(preservePrefixedPath >= 0, 'expected /stoka cookies to be scoped to /trada/stoka')
  assert.ok(rewriteRootPath >= 0, 'expected backend root cookies to be scoped to /trada/stoka')
  assert.ok(
    preservePrefixedPath < rewriteRootPath,
    'expected the /stoka no-op cookie path rule before the root rewrite rule',
  )
})

test('Seal app session cookies are scoped to /trada/seal under the shared origin', () => {
  const block = locationBlock('/trada/seal/api/')
  const preservePrefixedPath = block.indexOf('proxy_cookie_path /seal /trada/seal;')
  const rewriteRootPath = block.indexOf('proxy_cookie_path / /trada/seal;')

  assert.ok(preservePrefixedPath >= 0, 'expected /seal cookies to be scoped to /trada/seal')
  assert.ok(rewriteRootPath >= 0, 'expected backend root cookies to be scoped to /trada/seal')
  assert.ok(
    preservePrefixedPath < rewriteRootPath,
    'expected the /seal no-op cookie path rule before the root rewrite rule',
  )
})

test('internal PassAuth module checks are limited to localhost and Docker bridge clients', () => {
  const block = locationBlock('/internal/passauth/')

  assert.match(block, /allow\s+127\.0\.0\.1;/)
  assert.match(block, /allow\s+172\.16\.0\.0\/12;/)
  assert.match(block, /deny\s+all;/)
  assert.match(block, /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/internal\/passauth\/;/)
})

test('PassAuth hashed assets are cacheable from both login and /passauth shells', () => {
  assert.match(locationBlock('/trada/assets/'), /root\s+\/path\/to\/passauth-web;/)
  assert.match(locationBlock('/trada/assets/'), /Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.match(locationBlock('/trada/passauth/assets/'), /root\s+\/path\/to\/trada-web-roots;/)
  assert.match(locationBlock('/trada/passauth/assets/'), /Cache-Control\s+"public, max-age=31536000, immutable";/)
})

test('browser identity assets use routes that Nginx serves as files', () => {
  assert.match(selectorHtml, /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/trada-favicon\.svg" \/>/)
  assert.match(locationBlock('/trada/assets/'), /try_files\s+\$uri\s+=404;/)

  for (const [appKey, html] of Object.entries(appEntryHtml)) {
    assert.match(
      html,
      /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/favicon\.svg" \/>/,
      `expected ${appKey} favicon to use its routed assets directory`,
    )
    assert.match(
      html,
      /<link rel="manifest" href="\.\/assets\/manifest\.json" vite-ignore \/>/,
      `expected ${appKey} PWA manifest to use its routed assets directory`,
    )
    assert.match(
      html,
      /<link rel="apple-touch-icon" href="\.\/assets\/install-192\.png" vite-ignore \/>/,
      `expected ${appKey} apple-touch-icon to use its routed assets directory`,
    )
    assert.ok(locationBlock(`/trada/${appKey}/assets/`), `expected ${appKey} assets route`)
  }
})

test('Seal hashed assets use immutable caching from /path/to/trada-web-roots', () => {
  const block = locationBlock('/trada/seal/assets/')

  assert.match(block, /root\s+\/path\/to\/trada-web-roots;/)
  assert.match(block, /add_header\s+Cache-Control\s+"public, max-age=31536000, immutable";/)
  assert.match(block, /try_files\s+\$uri\s+=404;/)
})

test('unknown workspace paths terminate without falling through to shared-server roots', () => {
  const block = config.match(/location \/trada\/ \{[^}]*\}/)?.[0]
  assert.ok(block)
  assert.match(block, /return\s+404;/)
  assert.doesNotMatch(block, /proxy_pass|try_files|alias|rewrite/)
})

test('Expenses routes proxy the independent API and serve the independent static SPA', () => {
  assert.match(locationBlock('/trada/expenses'), /return\s+308\s+\/trada\/expenses\/\$is_args\$args;/)

  const api = locationBlock('/trada/expenses/api/')
  assert.match(api, /client_max_body_size\s+82m;/)
  assert.match(api, /proxy_read_timeout\s+180s;/)
  assert.match(api, /proxy_pass\s+http:\/\/127\.0\.0\.1:8794\/api\//)
  assert.ok(api.indexOf('proxy_cookie_path /expenses /trada/expenses;') < api.indexOf('proxy_cookie_path / /trada/expenses;'))

  const assets = locationBlock('/trada/expenses/assets/')
  assert.match(assets, /rewrite\s+\^\/trada\/expenses\/\(assets\/\.\*\)\$\s+\/expenses\/\$1\s+break;/)
  assert.match(assets, /Cache-Control\s+"public, max-age=31536000, immutable";/)

  const shell = locationBlock('/trada/expenses/')
  assert.match(shell, /Cache-Control\s+"no-cache";/)
  assert.match(shell, /try_files\s+\/expenses\/index\.html\s+=404;/)
})

test('Richer routes proxy the dedicated API and serve the independent static SPA', () => {
  assert.match(locationBlock('/trada/richer'), /return\s+308\s+\/trada\/richer\/\$is_args\$args;/)

  const api = locationBlock('/trada/richer/api/')
  assert.match(api, /proxy_pass\s+http:\/\/127\.0\.0\.1:8795\/api\//)
  assert.match(api, /proxy_read_timeout\s+420s;/)
  assert.match(api, /proxy_send_timeout\s+420s;/)
  assert.ok(api.indexOf('proxy_cookie_path /richer /trada/richer;') < api.indexOf('proxy_cookie_path / /trada/richer;'))

  const assets = locationBlock('/trada/richer/assets/')
  assert.match(assets, /rewrite\s+\^\/trada\/richer\/\(assets\/\.\*\)\$\s+\/richer\/\$1\s+break;/)
  assert.match(assets, /Cache-Control\s+"public, max-age=31536000, immutable";/)

  const shell = locationBlock('/trada/richer/')
  assert.match(shell, /Cache-Control\s+"no-cache";/)
  assert.match(shell, /try_files\s+\/richer\/index\.html\s+=404;/)
})

test('Calculator routes proxy the dedicated API and serve the independent static SPA', () => {
  assert.match(locationBlock('/trada/calculator'), /return\s+308\s+\/trada\/calculator\/\$is_args\$args;/)

  const api = locationBlock('/trada/calculator/api/')
  assert.match(api, /proxy_pass\s+http:\/\/127\.0\.0\.1:8796\/api\//)
  assert.ok(api.indexOf('proxy_cookie_path /calculator /trada/calculator;') < api.indexOf('proxy_cookie_path / /trada/calculator;'))

  const assets = locationBlock('/trada/calculator/assets/')
  assert.match(assets, /rewrite\s+\^\/trada\/calculator\/\(assets\/\.\*\)\$\s+\/calculator\/\$1\s+break;/)
  assert.match(assets, /Cache-Control\s+"public, max-age=31536000, immutable";/)

  const shell = locationBlock('/trada/calculator/')
  assert.match(shell, /Cache-Control\s+"no-cache";/)
  assert.match(shell, /try_files\s+\/calculator\/index\.html\s+=404;/)
})

test('Folio routes proxy its dedicated API and serve independent static identity', () => {
  assert.match(locationBlock('/trada/folio'), /return\s+308\s+\/trada\/folio\/\$is_args\$args;/)
  const api = locationBlock('/trada/folio/api/')
  assert.match(api, /proxy_pass\s+http:\/\/127\.0\.0\.1:8797\/api\//)
  assert.ok(api.indexOf('proxy_cookie_path /folio /trada/folio;') < api.indexOf('proxy_cookie_path / /trada/folio;'))
  assert.match(locationBlock('/trada/folio/assets/'), /rewrite\s+\^\/trada\/folio\/\(assets\/\.\*\)\$\s+\/folio\/\$1\s+break;/)
  assert.match(locationBlock('/trada/folio/'), /try_files\s+\/folio\/index\.html\s+=404;/)
})

test('Label routes proxy only its public API and reject internal paths', () => {
  assert.match(locationBlock('/trada/label'), /return\s+308\s+\/trada\/label\/\$is_args\$args;/)
  const api = locationBlock('/trada/label/api/')
  assert.match(api, /proxy_pass\s+http:\/\/127\.0\.0\.1:8799\/api\//)
  assert.ok(api.indexOf('proxy_cookie_path /label /trada/label;') < api.indexOf('proxy_cookie_path / /trada/label;'))
  assert.match(locationBlock('/trada/label/assets/'), /rewrite\s+\^\/trada\/label\/\(assets\/\.\*\)\$\s+\/label\/\$1\s+break;/)
  assert.match(locationBlock('/trada/label/'), /try_files\s+\/label\/index\.html\s+=404;/)
  const nestedInternal = locationBlock('/trada/label/internal/')
  assert.match(nestedInternal, /return\s+404;/)
  assert.doesNotMatch(nestedInternal, /proxy_pass|try_files|rewrite/)
  for (const [protocol, source] of [['HTTP', serverSegment('80 default_server;')], ['HTTPS', serverSegment('443 ssl http2 default_server;')]]) {
    const blocks = locationBlocksIn(source, '/internal/label/')
    assert.equal(blocks.length, 1, `expected one ${protocol} Label internal rejection gate`)
    assert.match(blocks[0], /return\s+404;/)
    assert.doesNotMatch(blocks[0], /proxy_pass|try_files|rewrite/)
  }
})

test('ButterCheck routes bound uploads to its memory-only API and serve independent static identity', () => {
  assert.match(locationBlock('/trada/buttercheck'), /return\s+308\s+\/trada\/buttercheck\/\$is_args\$args;/)
  const api = locationBlock('/trada/buttercheck/api/')
  assert.match(api, /client_max_body_size\s+52m;/)
  assert.match(api, /proxy_read_timeout\s+180s;/)
  assert.match(api, /proxy_send_timeout\s+180s;/)
  assert.match(api, /proxy_request_buffering\s+off;/)
  assert.match(api, /proxy_buffering\s+off;/)
  assert.match(api, /proxy_pass\s+http:\/\/127\.0\.0\.1:8798\/api\//)
  assert.ok(api.indexOf('proxy_cookie_path /buttercheck /trada/buttercheck;') < api.indexOf('proxy_cookie_path / /trada/buttercheck;'))
  assert.match(locationBlock('/trada/buttercheck/assets/'), /rewrite\s+\^\/trada\/buttercheck\/\(assets\/\.\*\)\$\s+\/buttercheck\/\$1\s+break;/)
  assert.match(locationBlock('/trada/buttercheck/'), /try_files\s+\/buttercheck\/index\.html\s+=404;/)
})

test('Pacta routes proxy its dedicated API and reject internal paths', () => {
  assert.match(locationBlock('/trada/pacta'), /return\s+308\s+\/trada\/pacta\/\$is_args\$args;/)
  const api = locationBlock('/trada/pacta/api/')
  assert.match(api, /client_max_body_size\s+20m;/)
  assert.match(api, /proxy_read_timeout\s+180s;/)
  assert.match(api, /proxy_send_timeout\s+180s;/)
  assert.match(api, /proxy_pass\s+http:\/\/127\.0\.0\.1:8800\/api\//)
  assert.ok(api.indexOf('proxy_cookie_path /pacta /trada/pacta;') < api.indexOf('proxy_cookie_path / /trada/pacta;'))
  assert.match(locationBlock('/trada/pacta/assets/'), /rewrite\s+\^\/trada\/pacta\/\(assets\/\.\*\)\$\s+\/pacta\/\$1\s+break;/)
  assert.match(locationBlock('/trada/pacta/'), /try_files\s+\/pacta\/index\.html\s+=404;/)
  const nestedInternal = locationBlock('/trada/pacta/internal/')
  assert.match(nestedInternal, /return\s+404;/)
  assert.doesNotMatch(nestedInternal, /proxy_pass|try_files|rewrite/)
})

test('baseline security headers are present at server scope and on HTML shells', () => {
  // Server scope is inherited by locations without their own add_header (API proxies).
  assert.match(config, /add_header\s+X-Content-Type-Options\s+"nosniff"\s+always;/)
  assert.match(config, /add_header\s+X-Frame-Options\s+"SAMEORIGIN"\s+always;/)
  assert.match(config, /add_header\s+Referrer-Policy\s+"strict-origin-when-cross-origin"\s+always;/)
  assert.match(config, /add_header\s+Strict-Transport-Security\s+"max-age=31536000"\s+always;/)
  assert.match(config, /add_header\s+Content-Security-Policy\s+"default-src 'self';[^\n]+object-src 'none';[^\n]+frame-ancestors 'self';[^\n]+"\s+always;/)
  assert.match(config, /add_header\s+Permissions-Policy\s+"camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\)"\s+always;/)
  assert.match(config, /script-src 'self'/)

  // Nginx does not merge add_header across levels, so HTML shells that set their
  // own Cache-Control header must also repeat the clickjacking/sniffing headers.
  for (const shell of ['/trada/login', '/trada/formdesk/', '/trada/stoka/', '/trada/seal/', '/trada/expenses/', '/trada/richer/', '/trada/calculator/', '/trada/folio/', '/trada/label/', '/trada/pacta/']) {
    const block = locationBlock(shell)
    assert.match(block, /add_header\s+X-Frame-Options\s+"SAMEORIGIN"\s+always;/, `expected X-Frame-Options in ${shell}`)
    assert.match(block, /add_header\s+X-Content-Type-Options\s+"nosniff"\s+always;/, `expected nosniff in ${shell}`)
    assert.match(block, /add_header\s+Content-Security-Policy\s+/, `expected CSP in ${shell}`)
    assert.match(block, /add_header\s+Permissions-Policy\s+/, `expected Permissions-Policy in ${shell}`)
  }
})

test('every location with add_header repeats the complete security baseline', () => {
  const locationBlocks = [...config.matchAll(/^    location[^\n]*\{[\s\S]*?^    \}/gm)].map((match) => match[0])
  const blocksWithHeaders = locationBlocks.filter((block) => /add_header\s+/.test(block))

  assert.ok(blocksWithHeaders.length > 0, 'expected locations with explicit add_header directives')
  for (const block of blocksWithHeaders) {
    const label = block.match(/^    location\s+([^\{]+)/)?.[1]?.trim() ?? 'unknown location'
    assert.match(block, /add_header\s+X-Content-Type-Options\s+"nosniff"\s+always;/, `expected nosniff in ${label}`)
    assert.match(block, /add_header\s+X-Frame-Options\s+"SAMEORIGIN"\s+always;/, `expected frame protection in ${label}`)
    assert.match(block, /add_header\s+Referrer-Policy\s+"strict-origin-when-cross-origin"\s+always;/, `expected referrer policy in ${label}`)
    assert.match(block, /add_header\s+Strict-Transport-Security\s+"max-age=31536000"\s+always;/, `expected HSTS in ${label}`)
    assert.match(block, /add_header\s+Content-Security-Policy\s+/, `expected CSP in ${label}`)
    assert.match(block, /add_header\s+Permissions-Policy\s+/, `expected Permissions-Policy in ${label}`)
  }
})

test('gzip is enabled for text app assets and API responses', () => {
  assert.match(config, /gzip\s+on;/)
  assert.match(config, /gzip_types[\s\S]*text\/css/)
  assert.match(config, /gzip_types[\s\S]*(application\/javascript|text\/javascript)/)
  assert.match(config, /gzip_types[\s\S]*application\/json/)
  assert.match(config, /gzip_types[\s\S]*(image\/svg\+xml|svg\/xml)/)
})


test('product Feishu settings use the deployed PassAuth API proxy namespace', async () => {
  const settings = await readFile(new URL('../../frontend/integrations/feishuIdentity/FeishuSettingsDialog.tsx', import.meta.url), 'utf8')
  const publicRoutes = [...settings.matchAll(/\/trada\/passauth\/api\/[^'"`\s]+/g)].map(match => match[0])
  assert.ok(publicRoutes.length > 0, 'identity UI must use a deployed API route')
  for (const route of publicRoutes) {
    const prefix = ['/trada/passauth/api/auth/', '/trada/passauth/api/passauth/'].find(value => route.startsWith(value))
    assert.ok(prefix, `No deployed API proxy for ${route}`)
    assert.match(locationBlock(prefix), /proxy_pass\s+http:\/\/127\.0\.0\.1:5176\/api\/(?:auth|passauth)\/;/)
  }
})
