import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { cp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'
import { preparePublicStatic } from '../scripts/ops/public-static-files.mjs'
import { resolveReleaseMetadata } from '../scripts/release/resolve-release-metadata.mjs'

const PRECOMPRESS_MIN_BYTES = 1024
const PRECOMPRESS_EXTENSIONS = /\.(?:[cm]?js|css|svg|json|wasm)$/i

/** Pre-generates level-9 `.gz` siblings for compressible static assets so Nginx `gzip_static` / Express serve them at zero CPU cost. */
export async function precompressStaticAssets(root: string, { onlyAssetsDir = true } = {}): Promise<string[]> {
  const targetRoot = onlyAssetsDir ? join(root, 'assets') : root
  const generated: string[] = []
  async function visit(directory: string, prefix: string): Promise<void> {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue
      const fullPath = join(directory, entry.name)
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await visit(fullPath, relative)
        continue
      }
      if (!entry.isFile() || !PRECOMPRESS_EXTENSIONS.test(entry.name)) continue
      const raw = await readFile(fullPath)
      if (raw.byteLength < PRECOMPRESS_MIN_BYTES) continue
      const compressed = gzipSync(raw, { level: 9 })
      if (compressed.byteLength >= raw.byteLength) continue
      await writeFile(`${fullPath}.gz`, compressed)
      generated.push(`${relative}.gz`)
    }
  }
  await visit(targetRoot, onlyAssetsDir ? 'assets' : '')
  return generated
}

const SHARED_FONT_ROUTE = /^\/trada\/fonts\/([a-z0-9-]+)\/(face\.css|[A-Za-z0-9._-]+\.woff2)$/

export async function serveSharedFontAsset(
  request: IncomingMessage,
  response: ServerResponse,
  repoRoot = repositoryRoot,
): Promise<boolean> {
  const pathname = request.url?.split('?')[0] ?? ''
  const match = SHARED_FONT_ROUTE.exec(pathname)
  if (!match) return false
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return true
  }
  const [, family, file] = match
  const assetPath = resolve(repoRoot, 'trada/design-system/src/styles/fonts', family, file)
  try {
    const bytes = await readFile(assetPath)
    const isWoff2 = file.endsWith('.woff2')
    response.writeHead(200, {
      'Content-Type': isWoff2 ? 'font/woff2' : 'text/css; charset=utf-8',
      'Content-Length': bytes.byteLength,
      'Cache-Control': isWoff2 ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(request.method === 'HEAD' ? undefined : bytes)
  } catch {
    response.writeHead(404).end()
  }
  return true
}

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))
type ReleaseMetadata = Awaited<ReturnType<typeof resolveReleaseMetadata>>
export function publicReleaseMetadata(metadata: ReleaseMetadata, appKey: string) {
  if (!metadata.apps[appKey]) throw new Error(`Unknown release App: ${appKey}`)
  return { schemaVersion: metadata.schemaVersion, generatedAt: metadata.generatedAt,
    source: metadata.source, trada: metadata.trada, apps: metadata.apps, integrity: 'public-view' }
}

export function publicReleaseIdentity(metadata: ReleaseMetadata, appKey: string) {
  if (!metadata.apps[appKey]) throw new Error(`Unknown release App: ${appKey}`)
  return { schemaVersion: 1, source: metadata.source, trada: metadata.trada, app: { key: appKey, ...metadata.apps[appKey] } }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!)
}

/** Injects the release identity into the static launcher template. */
export function renderReleaseLauncher(template: string, metadata: ReleaseMetadata): string {
  const marker = /<p class="launcher-version"[^>]*>[\s\S]*?<\/p>/g
  if ([...template.matchAll(marker)].length !== 1) throw new Error('Launcher must contain exactly one version element')
  const label = `Trada v${metadata.trada.version}`
  const detail = `${metadata.source.commit}，${metadata.source.committedAt}${metadata.source.dirty ? '；本地开发，尚未发布' : ''}`
  return template.replace(marker, `<p class="launcher-version" aria-label="${escapeHtml(`Trada 版本 v${metadata.trada.version}`)}" title="${escapeHtml(detail)}">${escapeHtml(label)}${metadata.source.dirty ? '（开发）' : ''}</p>`)
}

const LAUNCHER_FONT_IMPORTS = [
  '@import "./fonts/hanken-grotesk/face.css";',
  '@import "./fonts/newsreader/face.css";',
  '@import "./fonts/noto-sans-sc/face.css";',
  '@import "./fonts/noto-serif-sc/face.css";',
  '@import "./fonts/space-grotesk/face.css";',
  '@import "./fonts/spline-sans-mono/face.css";',
].join('\n')

/** The selector is copied, not bundled by Vite; ship shared tokens and fonts in its own root. */
export async function copyLauncherTypography(repoRoot: string, output: string): Promise<void> {
  const stylesheet = resolve(output, 'styles.css')
  const css = await readFile(stylesheet, 'utf8')
  const importPattern = /@import ["']@trada\/ui\/styles\/foundation\.css["'];/g
  if ([...css.matchAll(importPattern)].length !== 1) throw new Error('Launcher must import shared foundation exactly once')
  const source = resolve(repoRoot, 'trada/design-system/src/styles')
  await cp(resolve(source, 'fonts'), resolve(output, 'fonts'), { recursive: true })
  const typographySource = await readFile(resolve(source, 'typography.css'), 'utf8')
  await writeFile(resolve(output, 'typography.css'), `${LAUNCHER_FONT_IMPORTS}\n\n${typographySource}`)
  const typographyImport = '@import "./typography.css";'
  const foundation = await readFile(resolve(source, 'foundation.css'), 'utf8')
  let bundled = ''
  let offset = 0
  // The selector exposes typography and fonts but no routes for foundation's other imports.
  // Inline same-directory CSS without changing import order or URL bases.
  for (const match of foundation.matchAll(/@import\s+["']\.\/([a-z-]+\.css)["'];/g)) {
    const [statement, file] = match
    bundled += foundation.slice(offset, match.index)
    if (file === 'typography.css') {
      bundled += typographyImport
    } else {
      const content = await readFile(resolve(source, file), 'utf8')
      if (/@import\b/i.test(content)) throw new Error(`Unexpected nested launcher stylesheet import in ${file}`)
      bundled += content
    }
    offset = match.index + statement.length
  }
  bundled += foundation.slice(offset)
  if (/@import\b/i.test(bundled.replace(typographyImport, ''))) {
    throw new Error('Unexpected launcher foundation stylesheet import')
  }
  await writeFile(resolve(output, 'foundation.css'), bundled)
  await writeFile(stylesheet, css.replace(importPattern, '@import "./foundation.css";'))
}

/** All frontends receive the same immutable build identity, including backend-only changes. */
export function createTradaReleasePlugin({ appKey = 'passauth', launcher = false, repoRoot = repositoryRoot } = {}): Plugin {
  let metadata: ReleaseMetadata
  let appRoot = ''
  let appOutput = ''
  let building = false
  return {
    name: 'trada-release-metadata',
    async config(_config, environment) {
      building = environment.command === 'build'
      metadata = await resolveReleaseMetadata({ repoRoot, includeWorkingTree: true })
      const expectedCommit = process.env.TRADA_RELEASE_COMMIT
      if (expectedCommit && (!/^[0-9a-f]{40}$/.test(expectedCommit) || metadata.source.dirty || metadata.source.commit !== expectedCommit)) {
        throw new Error('Release metadata does not match the confirmed production commit')
      }
      return { define: { __TRADA_RELEASE_METADATA__: JSON.stringify(publicReleaseMetadata(metadata, appKey)) } }
    },
    configResolved(config) {
      appRoot = config.root
      appOutput = resolve(config.root, config.build.outDir)
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        void serveSharedFontAsset(request, response, repoRoot).then((handled) => {
          if (!handled) next()
        })
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use((request, response, next) => {
        void serveSharedFontAsset(request, response, repoRoot).then((handled) => {
          if (!handled) next()
        })
      })
    },
    generateBundle() {
      const identity = publicReleaseIdentity(metadata, appKey)
      this.emitFile({ type: 'asset', fileName: 'release-metadata.json', source: `${JSON.stringify(identity, null, 2)}\n` })
    },
    async closeBundle() {
      if (!building) return
      await precompressStaticAssets(appOutput, { onlyAssetsDir: true })
      preparePublicStatic(appOutput)
      if (!launcher) return
      const output = resolve(appRoot, 'dist-selector')
      const source = resolve(appRoot, 'static')
      const template = await readFile(resolve(source, 'index.html'), 'utf8')
      await rm(output, { recursive: true, force: true })
      await mkdir(output, { recursive: true })
      await cp(source, output, { recursive: true, filter: filename => !/\.test\.[cm]?[jt]sx?$/.test(filename) })
      const [mobileRefresh, install] = await Promise.all([
        readFile(resolve(repoRoot, 'trada/design-system/src/mobileRefresh.ts'), 'utf8'),
        readFile(resolve(source, 'install.js'), 'utf8'),
      ])
      const { outputText } = transpileModule(mobileRefresh, {
        compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ESNext },
      })
      await writeFile(resolve(output, 'install.js'), `${outputText}\n${install}`)
      await copyLauncherTypography(repoRoot, output)
      await writeFile(resolve(output, 'index.html'), renderReleaseLauncher(template, metadata))
      await precompressStaticAssets(output, { onlyAssetsDir: false })
      preparePublicStatic(output)
    },
  }
}
