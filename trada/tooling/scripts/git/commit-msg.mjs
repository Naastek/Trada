#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateAppReleaseNotes } from '../release/resolve-release-metadata.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const RUNTIME_PATH = /^(?:frontend\/apps\/[^/]+\/|frontend\/integrations\/|backend\/apps\/[^/]+\/|backend\/integrations\/feishu-ingress\/|trada\/design-system\/|trada\/foundation\/(?:shared|contracts|backend-kit)\/|packages\/(?:document-text|formdesk-domain|feishu-identity)\/|package\.json$|package-lock\.json$)/
const NON_RUNTIME_PATH = /\.(?:md|mdx)$|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|tests|__tests__|__mocks__|__snapshots__)(?:\/|$)/
const IGNORED_PATH = /^(?:trada\/tooling\/|scripts\/|docs\/|trada\/docs\/)/

function git(args) {
  const result = spawnSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8' })
  if (result.error) throw new Error('git ' + args.join(' ') + ' failed: ' + result.error.message)
  if (result.status !== 0) throw new Error(String(result.stderr || result.stdout).trim())
  return String(result.stdout).trim()
}

export function requiresReleaseNote(paths) {
  return paths.some((path) => RUNTIME_PATH.test(path) && !NON_RUNTIME_PATH.test(path) && !IGNORED_PATH.test(path))
}

export function releaseNotes(message) {
  return [...String(message).matchAll(/^Release-Note-Zh:[ \t]*(.+)$/gm)].map((match) => match[1].trim()).filter(Boolean)
}

export function isPrimarilyChinese(subject) {
  const prose = String(subject).replace(/\b(?:Trada|PassAuth|FormDesk|Stoka|Seal|Expenses|Richer|Calculator|Folio|Buttercheck|Label|PDF|API|URL|ID|Git|JSON|CSV|XLSX|HTTP|HTTPS|SQL|UI|CI|CD)\b/gi, '')
  const han = (prose.match(/\p{Script=Han}/gu) || []).length
  const latin = (prose.match(/[A-Za-z]/g) || []).length
  return han >= 2 && han >= latin
}

export function validateCommitMessage(message, paths, { merge = false, releaseContext } = {}) {
  if (merge) return null
  if (!requiresReleaseNote(paths)) return null
  if (releaseContext?.policy.appNotesMode === 'scoped') {
    try { validateAppReleaseNotes(message, paths, releaseContext); return null }
    catch (error) { return error instanceof Error ? error.message : String(error) }
  }
  const notes = releaseNotes(message)
  if (notes.some((note) => isPrimarilyChinese(note))) return null
  const subject = String(message).split(/\r?\n/, 1)[0].replace(/^\w+(?:\([^)]*\))?!?:\s*/, '')
  if (isPrimarilyChinese(subject)) return null
  return '影响 App 的提交缺少 Release-Note-Zh: 中文更新说明。'
}

function stagedPaths() {
  return git(['diff', '--cached', '--name-only', '--diff-filter=ACMRD']).split(/\r?\n/).filter(Boolean)
}

function isMergeCommit() {
  return existsSync(resolve(REPO_ROOT, '.git/MERGE_HEAD'))
}

function main(argv) {
  const messageFile = argv[0]
  if (!messageFile) throw new Error('commit message file path is required')
  const message = readFileSync(messageFile, 'utf8')
  const releaseContext = {
    policy: JSON.parse(git(['show', ':trada/foundation/shared/releaseVersionPolicy.json'])),
    apps: JSON.parse(git(['show', ':trada/foundation/shared/src/app-manifest.json'])).apps.filter((app) => app.runtimeEnabled),
  }
  const error = validateCommitMessage(message, stagedPaths(), { merge: isMergeCommit(), releaseContext })
  if (error) {
    process.stderr.write(error + '\n')
    process.stderr.write('示例：\n\nfix(expenses): refresh state after upload\n\nRelease-Note-Zh: [expenses] 修复报销附件上传后状态未刷新的问题。\n')
    process.exitCode = 1
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try { main(process.argv.slice(2)) } catch (error) { process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n'); process.exitCode = 1 }
}
