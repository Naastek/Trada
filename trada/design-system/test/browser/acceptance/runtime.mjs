import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer as createNetServer } from 'node:net'
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url))
export const runnerRoot = dirname(fileURLToPath(import.meta.url))
export const sha256 = value => createHash('sha256').update(value).digest('hex')
export const apiPath = path => /^(?:\/api\/|\/trada\/[^/]+\/api\/)/.test(path)
const git = args => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trimEnd()
const runnablePath = path => /^(?:frontend\/|backend\/|packages\/|trada\/(?:foundation\/|design-system\/|tooling\/))/.test(path)
  || ['package.json', 'package-lock.json', 'tsconfig.json'].includes(path)

export async function provenance() {
  const files = [...new Set(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(path => path && runnablePath(path)))].sort()
  const hashes = []
  for (const path of files) {
    try { if ((await stat(resolve(repoRoot, path))).isFile()) hashes.push({ path, sha256: sha256(await readFile(resolve(repoRoot, path))) }) }
    catch (error) { if (error.code !== 'ENOENT') throw error; hashes.push({ path, sha256: null }) }
  }
  const runnerHashes = hashes.filter(item => item.path.startsWith('trada/design-system/test/browser/acceptance/'))
  const fixtureHashes = hashes.filter(item => /^(?:trada\/design-system\/test\/browser\/(?!acceptance\/)|backend\/apps\/folio\/scripts\/fixtures\/|frontend\/apps\/[^/]+\/src\/designMode)/.test(item.path))
  const changed = new Set([...git(['diff', '--name-only', 'HEAD', '-z']).split('\0'), ...git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0')].filter(Boolean))
  return {
    sourceCommit: git(['rev-parse', 'HEAD']), headTree: git(['rev-parse', 'HEAD^{tree}']),
    runnableInputSha256: sha256(JSON.stringify(hashes)), runnableFileCount: hashes.length,
    dirtyRunnableInputs: hashes.filter(item => changed.has(item.path)), runnerHashes, fixtureHashes,
    lockfileSha256: sha256(await readFile(resolve(repoRoot, 'package-lock.json'))),
    scope: 'All frontend, backend, packages, trada foundation/design-system/tooling, and root package/lock/tsconfig inputs. Root-owned documentation/evidence is excluded.',
  }
}

export async function loadPlaywright(specifier = process.env.TRADA_PLAYWRIGHT_MODULE || 'playwright') {
  const require = createRequire(import.meta.url)
  let entry
  try { entry = specifier.startsWith('file:') ? fileURLToPath(specifier) : require.resolve(specifier) }
  catch { throw new Error('Playwright is not available. Supply --playwright-module <existing module path/specifier>, TRADA_PLAYWRIGHT_MODULE, or NODE_PATH for an existing installation; this runner installs no dependencies.') }
  const module = await import(pathToFileURL(entry).href)
  const chromium = module.chromium || module.default?.chromium
  assert.ok(chromium, 'The supplied module must export Playwright chromium')
  let directory = dirname(entry), version = null
  for (let level = 0; level < 4; level++, directory = dirname(directory)) {
    try { const value = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8')); if (value.name === 'playwright') { version = value.version; break } }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return { chromium, packageVersion: version, moduleSha256: sha256(await readFile(entry)) }
}

export async function freshOutput(requested) {
  if (!requested) return mkdtemp(resolve(tmpdir(), 'trada-design-system-replay-'))
  const output = resolve(requested)
  const inside = relative(repoRoot, output)
  if (inside === '' || (!inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside))) {
    try { git(['check-ignore', '--quiet', '--', `${inside}/`]) }
    catch { throw new Error('Output inside the repository must be Git-ignored; use a fresh temporary directory so SQLite/media cannot enter source control.') }
  }
  await mkdir(dirname(output), { recursive: true })
  await mkdir(output) // Refuse reuse, including an empty directory: preserve every old receipt.
  return output
}

export async function portFree(port) {
  return new Promise(resolveResult => {
    const server = createNetServer()
    server.once('error', () => resolveResult(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolveResult(true)))
  })
}
async function freshPort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(error => error ? reject(error) : resolvePort(port)) })
  })
}

export class Replay {
  constructor(output, options) {
    this.output = output; this.options = options; this.browser = null; this.closers = []
    this.report = { schemaVersion: 1, evidenceStatus: 'replayed', startedAt: new Date().toISOString(),
      environment: { node: process.version, platform: process.platform, arch: process.arch, headless: true },
      cases: [], suites: [], resources: [], cleanupErrors: [], browserClosed: false }
  }
  cleanError(error) {
    return String(error?.stack || error).replaceAll(repoRoot, '<repo>/').replaceAll(this.output, '<output>')
      .replace(/(?:file:\/\/)?\/[^\s()]*\/node_modules\//g, '<runtime>/node_modules/')
  }
  async save() { await writeFile(resolve(this.output, 'results.json'), `${JSON.stringify(this.report, null, 2)}\n`) }
  own(resource, close) {
    this.report.resources.push(resource)
    let closed = false
    const finish = async () => {
      if (closed) return
      await close(resource); resource.closed = true; closed = true
      await this.save()
    }
    this.closers.push(finish)
    return finish
  }
  async startVite(app, define = {}) {
    const { createServer } = await import('vite')
    const port = await freshPort(), root = app ? resolve(repoRoot, 'frontend/apps', app) : resolve(repoRoot, 'trada/design-system/test/browser')
    const envDir = resolve(this.output, 'empty-env'); await mkdir(envDir, { recursive: true })
    const server = await createServer({ root, configFile: app ? resolve(root, 'vite.config.ts') : false,
      envDir, mode: 'development', define, cacheDir: resolve(this.output, 'vite-cache', app || 'catalog'),
      clearScreen: false, logLevel: 'error', server: { host: '127.0.0.1', port, strictPort: true, fs: { allow: [repoRoot] } },
      plugins: [{ name: 'acceptance-block-api-proxies', enforce: 'post', configResolved(config) { config.server.proxy = {} },
        configureServer(vite) { vite.middlewares.use((request, response, next) => {
          if (!apiPath(new URL(request.url, 'http://127.0.0.1').pathname)) return next()
          response.statusCode = 501; response.setHeader('content-type', 'application/json')
          response.end(JSON.stringify({ message: 'Acceptance requires an explicit synthetic API route' }))
        }) } }],
    })
    const resource = { kind: 'vite', app: app || 'catalog', pid: process.pid, port, cwd: relative(repoRoot, root), closed: false }
    const close = this.own(resource, async record => {
      await server.close(); record.portReleased = await portFree(port)
      assert.equal(record.portReleased, true, `Task-owned port ${port} was not released`)
    })
    try { await server.listen(); assert.equal(server.httpServer.address().port, port); await this.save() }
    catch (error) { await close(); throw error }
    return { origin: `http://127.0.0.1:${port}`, close }
  }
  async runCase(meta, execute) {
    if (!this.browser?.isConnected()) throw new Error('Browser disconnected or replay was interrupted')
    const result = { ...meta, passed: false, checks: [], pageErrors: [], unexpectedRequests: [], expectedSyntheticErrors: [] }
    this.report.cases.push(result)
    let context
    try {
      context = await this.browser.newContext({ viewport: { width: meta.width, height: 900 }, reducedMotion: meta.reducedMotion, serviceWorkers: 'block' })
      context.on('page', page => { page.setDefaultTimeout(12_000); page.on('pageerror', error => result.pageErrors.push(this.cleanError(error))) })
      await execute(context, result)
      assert.deepEqual(result.pageErrors, [], `${meta.suite}/${meta.app}: browser errors`)
      assert.deepEqual(result.unexpectedRequests, [], `${meta.suite}/${meta.app}: unexpected requests`)
      result.passed = true
    } catch (error) { result.failure = this.cleanError(error) }
    finally {
      if (context) try { await context.close(); result.contextClosed = true } catch (error) { result.passed = false; result.failure = this.cleanError(error) }
      await this.save()
      console.log(`${meta.suite} ${meta.app} ${meta.width} ${meta.reducedMotion}${meta.preview === undefined ? '' : ` preview=${meta.preview}`}: ${result.passed ? 'PASS' : 'FAIL'}`)
    }
    return result
  }
  async environment(page, result) {
    result.actualEnvironment = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches }))
    assert.deepEqual(result.actualEnvironment, { width: result.width, height: 900, reducedMotion: result.reducedMotion === 'reduce' })
  }
  async capture(page, name) {
    if (!this.options.screenshots) return
    const directory = resolve(this.output, 'screenshots'); await mkdir(directory, { recursive: true })
    await page.screenshot({ path: resolve(directory, `${name}.png`), fullPage: true })
  }
  async guard(context, origins, result, handleApi) {
    const allowed = new Set(origins)
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      if (['data:', 'blob:'].includes(url.protocol)) return route.continue()
      if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !allowed.has(url.origin)) {
        result.unexpectedRequests.push(`${request.method()} ${url.origin}${url.pathname}`)
        return route.abort()
      }
      if (!apiPath(url.pathname)) return route.continue()
      try {
        if (handleApi && await handleApi(route, url)) return
        result.unexpectedRequests.push(`${request.method()} ${url.pathname}`)
        await route.fulfill({ status: 501, json: { message: 'Unconfigured synthetic API' } })
      } catch (error) {
        result.unexpectedRequests.push(`${request.method()} ${url.pathname}: ${this.cleanError(error)}`)
        await route.abort().catch(() => {})
      }
    })
    if (context.routeWebSocket) await context.routeWebSocket('**/*', socket => {
      const url = new URL(socket.url()); const origin = `http://${url.host}`
      if (url.protocol === 'ws:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && allowed.has(origin)) socket.connectToServer()
      else { result.unexpectedRequests.push(`WS ${url.origin}${url.pathname}`); socket.close() }
    })
  }
  async close() {
    if (this.browser) try { await this.browser.close(); this.report.browserClosed = !this.browser.isConnected() }
    catch (error) { this.report.cleanupErrors.push(this.cleanError(error)) }
    for (const close of [...this.closers].reverse()) try { await close() } catch (error) { this.report.cleanupErrors.push(this.cleanError(error)) }
    this.report.finishedAt = new Date().toISOString()
    this.report.passed = this.report.cases.length > 0 && this.report.cases.every(result => result.passed)
      && this.report.browserClosed && this.report.cleanupErrors.length === 0
    await this.save()
  }
}
