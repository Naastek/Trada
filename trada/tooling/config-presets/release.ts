import { cp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { preparePublicStatic } from '../scripts/ops/public-static-files.mjs'
import { resolveReleaseMetadata } from '../scripts/release/resolve-release-metadata.mjs'

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))
type ReleaseMetadata = Awaited<ReturnType<typeof resolveReleaseMetadata>>
export const PUBLIC_RELEASE_HISTORY_LIMIT = 100

export function publicReleaseMetadata(metadata: ReleaseMetadata, appKey: string) {
  if (!metadata.apps[appKey]) throw new Error(`Unknown release App: ${appKey}`)
  const history = metadata.history.flatMap((entry) => {
    if (!entry.apps.includes(appKey) || entry.appSubjects?.[appKey] === null) return []
    const { originalSubject: _original, appSubjects: _subjects, ...record } = entry
    return [{ ...record, subject: entry.appSubjects?.[appKey] ?? entry.subject,
      apps: [appKey], appVersions: { [appKey]: entry.appVersions[appKey] } }]
  })
  return { ...metadata, history: history.slice(0, PUBLIC_RELEASE_HISTORY_LIMIT), historyTotal: history.length, integrity: 'public-view' }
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

/** Changes only the version element; the launcher's CSP-protected script stays byte-identical. */
export function renderReleaseLauncher(template: string, metadata: ReleaseMetadata): string {
  const marker = /<p class="launcher-version"[^>]*>[\s\S]*?<\/p>/g
  if ([...template.matchAll(marker)].length !== 1) throw new Error('Launcher must contain exactly one version element')
  const label = `Trada v${metadata.trada.version}`
  const detail = `${metadata.source.commit}，${metadata.source.committedAt}${metadata.source.dirty ? '；本地开发，尚未发布' : ''}`
  return template.replace(marker, `<p class="launcher-version" aria-label="${escapeHtml(`Trada 版本 v${metadata.trada.version}`)}" title="${escapeHtml(detail)}">${escapeHtml(label)}${metadata.source.dirty ? '（开发）' : ''}</p>`)
}

/** The selector is copied, not bundled by Vite; ship shared tokens and fonts in its own root. */
export async function copyLauncherTypography(repoRoot: string, output: string): Promise<void> {
  const stylesheet = resolve(output, 'styles.css')
  const css = await readFile(stylesheet, 'utf8')
  const importPattern = /@import ["']@trada\/ui\/styles\/foundation\.css["'];/g
  if ([...css.matchAll(importPattern)].length !== 1) throw new Error('Launcher must import shared foundation exactly once')
  const source = resolve(repoRoot, 'trada/design-system/src/styles')
  await cp(resolve(source, 'fonts'), resolve(output, 'fonts'), { recursive: true })
  const copied = new Set<string>()
  async function copyStyle(file: string): Promise<void> {
    const sourceFile = resolve(source, file)
    const local = relative(source, sourceFile)
    if (local === '..' || local.startsWith(`..${sep}`)) throw new Error('Launcher stylesheet escaped shared styles')
    if (copied.has(local)) return
    copied.add(local)
    const content = await readFile(sourceFile, 'utf8')
    await mkdir(dirname(resolve(output, local)), { recursive: true })
    await cp(sourceFile, resolve(output, local))
    for (const [, dependency] of content.matchAll(/@import\s+["']([^"']+)["'];/g)) {
      if (!dependency.startsWith('.')) throw new Error('Launcher stylesheet must be self-contained')
      await copyStyle(relative(source, resolve(dirname(sourceFile), dependency)))
    }
  }
  await copyStyle('foundation.css')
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
    generateBundle() {
      const identity = publicReleaseIdentity(metadata, appKey)
      this.emitFile({ type: 'asset', fileName: 'release-metadata.json', source: `${JSON.stringify(identity, null, 2)}\n` })
    },
    async closeBundle() {
      if (!building) return
      preparePublicStatic(appOutput)
      if (!launcher) return
      const output = resolve(appRoot, 'dist-selector')
      const source = resolve(appRoot, 'static')
      const template = await readFile(resolve(source, 'index.html'), 'utf8')
      await rm(output, { recursive: true, force: true })
      await mkdir(output, { recursive: true })
      await cp(source, output, { recursive: true, filter: filename => !/\.test\.[cm]?[jt]sx?$/.test(filename) })
      await copyLauncherTypography(repoRoot, output)
      await writeFile(resolve(output, 'index.html'), renderReleaseLauncher(template, metadata))
      preparePublicStatic(output)
    },
  }
}
