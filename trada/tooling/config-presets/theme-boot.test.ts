import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import vm from 'node:vm'
import { build } from 'vite'
import { RUNTIME_ENABLED_APPS, type RuntimeEnabledAppKey } from '@trada/shared/appManifest'
import { buildStaticBootShellMarkup, createTradaThemeBootPlugin, injectThemeBootHtml, serveThemeBootScript, THEME_BOOT_SOURCE, themeBootAssetName, themeBootUrl } from './theme-boot.js'

const fixtures: string[] = []
after(async () => { await Promise.all(fixtures.map((root) => rm(root, { recursive: true, force: true }))) })

test('all runtime Apps use one hashed classic script at their manifest base path', () => {
  assert.equal(RUNTIME_ENABLED_APPS.length, 10)
  const hash = createHash('sha256').update(THEME_BOOT_SOURCE).digest('hex').slice(0, 12)
  assert.equal(themeBootAssetName(), `assets/theme-boot.${hash}.js`)
  assert.notEqual(themeBootAssetName(`${THEME_BOOT_SOURCE}// changed\n`), themeBootAssetName())
  assert.doesNotMatch(THEME_BOOT_SOURCE, /sessionStorage|fetch\s*\(|eval\s*\(|Function\s*\(/)
  for (const app of RUNTIME_ENABLED_APPS) {
    const url = themeBootUrl(app.key)
    assert.equal(url, `${app.publicBasePath}assets/theme-boot.${hash}.js`)
    const html = injectThemeBootHtml('<html><head><link rel="stylesheet" href="./assets/app.css"></head><body><div id="root"></div><script type="module" src="./app.js"></script></body></html>', app.key)
    const script = `<script src="${url}"></script>`
    assert.ok(html.indexOf(script) > html.indexOf('<head>'))
    assert.ok(html.indexOf(script) < html.indexOf('<link rel="stylesheet"'))
    assert.ok(html.indexOf(script) < html.indexOf('<script type="module"'))
    assert.ok(html.includes(buildStaticBootShellMarkup(app.key)), `${app.key}: injects static boot shell inside #root`)
    assert.equal((html.match(/theme-boot\./g) || []).length, 1)
    assert.throws(() => injectThemeBootHtml(html, app.key), /already contains/)
  }
})

test('THEME_BOOT_SOURCE safely restores whitelisted theme and sidebar collapse state, and falls back when unauthenticated or previewing', () => {
  const runBoot = (pathname: string, store: Record<string, string>) => {
    const dataset: Record<string, string> = {}
    vm.runInNewContext(THEME_BOOT_SOURCE, {
      document: { documentElement: { dataset } },
      location: { pathname },
      localStorage: { getItem: (key: string) => store[key] ?? null },
      Date,
    })
    return dataset
  }

  // No session -> default turquoise and hide boot shell
  assert.deepEqual(runBoot('/trada/folio/', {}), { theme: 'turquoise', tradaBootNoSession: '1' })

  // Login route -> hide boot shell even with stale session
  const validSession = JSON.stringify({ authUserId: 'u-1', savedAt: Date.now() })
  assert.deepEqual(
    runBoot('/trada/login', { 'trada.shell.session.v1': validSession, 'trada.theme.v1:u-1': JSON.stringify({ version: 1, theme: 'indigo' }) }),
    { theme: 'turquoise', tradaBootNoSession: '1' },
  )

  // Valid session + whitelisted theme + collapsed sidebar
  assert.deepEqual(
    runBoot('/trada/folio/', {
      'trada.shell.session.v1': validSession,
      'trada.theme.v1:u-1': JSON.stringify({ version: 1, theme: 'indigo' }),
      'trada.sidebar.collapsed.v1': '1',
    }),
    { theme: 'indigo', tradaSidebarCollapsed: '1' },
  )

  // Invalid theme value -> fallback to turquoise
  assert.deepEqual(
    runBoot('/trada/folio/', {
      'trada.shell.session.v1': validSession,
      'trada.theme.v1:u-1': JSON.stringify({ version: 1, theme: 'evil-theme' }),
    }),
    { theme: 'turquoise' },
  )

  // Read-only preview -> keep turquoise
  assert.deepEqual(
    runBoot('/trada/folio/', {
      'trada.shell.session.v1': JSON.stringify({ authUserId: 'u-1', savedAt: Date.now(), preview: true }),
      'trada.theme.v1:u-1': JSON.stringify({ version: 1, theme: 'terracotta' }),
    }),
    { theme: 'turquoise' },
  )
})

test('development route returns JavaScript only at the manifest asset URL', () => {
  const url = themeBootUrl('passauth')
  function request(path: string, method = 'GET') {
    let status = 0
    let headers: Record<string, string | number> = {}
    let body: string | undefined
    const response = {
      writeHead(code: number, values: Record<string, string | number>) { status = code; headers = values; return this },
      end(value?: string) { body = value; return this },
    } as unknown as ServerResponse
    const handled = serveThemeBootScript({ url: path, method } as IncomingMessage, response, url)
    return { handled, status, headers, body }
  }
  assert.deepEqual(request('/trada/passauth/theme-boot.js'), { handled: false, status: 0, headers: {}, body: undefined })
  assert.deepEqual(request('/trada/formdesk/' + themeBootAssetName()), { handled: false, status: 0, headers: {}, body: undefined })
  const get = request(`${url}?v=1`)
  assert.equal(get.handled, true)
  assert.equal(get.status, 200)
  assert.equal(get.headers['Content-Type'], 'application/javascript; charset=utf-8')
  assert.equal(get.body, THEME_BOOT_SOURCE)
  assert.equal(request(url, 'HEAD').body, undefined)
  assert.equal(request(url, 'POST').status, 405)
})

test('runtime Apps leave brand and sidebar preset definitions in shared tokens', async () => {
  const repoRoot = resolve(import.meta.dirname, '../../..')
  async function cssFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true })
    const children = await Promise.all(entries.map(async (entry) => {
      const path = join(directory, entry.name)
      return entry.isDirectory() ? cssFiles(path) : entry.isFile() && path.endsWith('.css') ? [path] : []
    }))
    return children.flat()
  }
  for (const app of RUNTIME_ENABLED_APPS) {
    const files = await cssFiles(join(repoRoot, app.frontend.workspace, 'src'))
    assert.ok(files.length > 0, `${app.key} should have CSS sources`)
    for (const file of files) {
      const css = await readFile(file, 'utf8')
      assert.doesNotMatch(css, /--color-(?:brand|sidebar)(?:-[\w-]+)?\s*:/, `${app.key}: ${file}`)
    }
  }
})

async function buildFixture(appKey: RuntimeEnabledAppKey) {
  const root = await mkdtemp(join(tmpdir(), `trada-theme-boot-${appKey}-`))
  fixtures.push(root)
  await writeFile(join(root, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title></head><body><div id="root"></div><script type="module" src="./main.js"></script></body></html>')
  await writeFile(join(root, 'main.js'), "import './style.css'; document.querySelector('#root').textContent = 'ready'\n")
  await writeFile(join(root, 'style.css'), 'body { color: teal }\n')
  await build({ configFile: false, root, base: './', logLevel: 'silent', plugins: [createTradaThemeBootPlugin(appKey)], build: { outDir: 'dist' } })
  return join(root, 'dist')
}

test('all runtime Vite outputs serve the same hashed script over local production-layout HTTP', async () => {
  const name = themeBootAssetName()
  const nginx = await readFile(new URL('../../../docs/ops/nginx-trada-dual-app.conf', import.meta.url), 'utf8')
  const outputs = new Map<string, { directory: string; csp: string }>()
  for (const app of RUNTIME_ENABLED_APPS) {
    const directory = await buildFixture(app.key)
    assert.equal(await readFile(join(directory, name), 'utf8'), THEME_BOOT_SOURCE)
    const html = await readFile(join(directory, 'index.html'), 'utf8')
    const tag = `src="${themeBootUrl(app.key)}"`
    assert.ok(html.indexOf(tag) > 0 && html.indexOf(tag) < html.indexOf('rel="stylesheet"'))
    assert.ok(html.indexOf(tag) < html.indexOf('type="module"'))
    const assetsLocation = nginx.match(new RegExp(`location ${app.publicBasePath}assets/ \\{[\\s\\S]*?\\n    \\}`))?.[0]
    assert.ok(assetsLocation, `${app.key}: assets location`)
    assert.doesNotMatch(assetsLocation, /index\.html/)
    if (app.key === 'stoka') {
      assert.match(assetsLocation, /proxy_pass http:\/\/127\.0\.0\.1:3000\/assets\//)
    } else {
      assert.match(assetsLocation, /try_files \$uri =404;/)
      const rewrite = assetsLocation.match(/rewrite (\S+) (\S+) break;/)
      assert.ok(rewrite)
      assert.equal(themeBootUrl(app.key).replace(new RegExp(rewrite[1]), rewrite[2]), `/${app.key}/${name}`)
    }
    const csp = assetsLocation.match(/add_header Content-Security-Policy "([^"]+)" always;/)?.[1]
    assert.ok(csp?.includes("script-src 'self'"), `${app.key}: same-origin scripts allowed`)
    outputs.set(app.publicBasePath, { directory, csp })
  }
  // This is a local HTTP model of the checked routing policy, not a running Nginx or production proof.
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
      const entry = [...outputs].find(([base]) => path.startsWith(base))
      if (!entry || path.includes('..')) { response.writeHead(404).end(); return }
      const [base, { directory, csp }] = entry
      const relative = path.slice(base.length)
      const file = relative.startsWith('assets/') ? join(directory, relative) : join(directory, 'index.html')
      try {
        const body = await readFile(file)
        response.writeHead(200, { 'Content-Type': extname(file) === '.js' ? 'application/javascript' : 'text/html',
          'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' }).end(body)
      } catch { response.writeHead(404).end() }
    })().catch(() => response.writeHead(500).end())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`
    for (const app of RUNTIME_ENABLED_APPS) {
      const deep = await fetch(`${origin}${app.publicBasePath}records/123`)
      assert.equal(deep.headers.get('content-type'), 'text/html')
      assert.ok((await deep.text()).includes(themeBootUrl(app.key)))
      const script = await fetch(`${origin}${themeBootUrl(app.key)}`)
      assert.equal(script.status, 200)
      assert.equal(script.headers.get('content-type'), 'application/javascript')
      assert.match(script.headers.get('content-security-policy') ?? '', /script-src 'self'/)
      assert.equal(await script.text(), THEME_BOOT_SOURCE)
      assert.equal((await fetch(`${origin}${app.publicBasePath}assets/missing.js`)).status, 404)
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    assert.equal(server.listening, false)
    assert.equal(server.address(), null)
  }
})
