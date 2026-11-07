#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

export const RELEASE_METADATA_FILENAME = '.trada-release.json'
export const RELEASE_METADATA_SCHEMA_VERSION = 1

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_REPO_ROOT = resolve(dirname(SCRIPT_PATH), '../../../..')
const POLICY_PATH = 'trada/foundation/shared/releaseVersionPolicy.json'
const APP_MANIFEST_PATH = 'trada/foundation/shared/src/app-manifest.json'
const LEGACY_POLICY_PATH = 'packages/shared/releaseVersionPolicy.json'
const LEGACY_APP_MANIFEST_PATH = 'packages/shared/src/app-manifest.json'
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const BUMP_RANK = { patch: 1, minor: 2, major: 3 }

// Reviewed against the corresponding App diffs. Null hides a historical
// technical-only bump without changing its already assigned version.
const RECENT_APP_SUBJECTS = {
  '1b1450fbd374348862cf0bf55c922d5ad0db6306': {
    passauth: null, formdesk: null, stoka: null, expenses: null, richer: null,
    calculator: null, folio: null, buttercheck: null, label: null,
    seal: '绑定飞书账号时，身份验证未完成会提示联系管理员检查权限后重试。',
  },
  'dfe74aa22902a5c987283ff7ec925626e192c477': {
    passauth: '新增“飞书集成”页面，集中管理个人账号及用印、报销、供应链连接。',
    formdesk: '管理员可从个人菜单打开“只读模拟用户”，减少制单工作区的重复控件。',
    stoka: '飞书接入设置移至账号中心的“飞书集成”，产品详情移除重复摘要。',
    seal: '飞书连接设置移至账号中心，印章清单集中展示图片及编辑、替换和删除操作。',
    expenses: '飞书报销连接和账号绑定移至账号中心，离开未保存的配置时会提示确认。',
    richer: '精简全局台账的重复说明，合同关系说明可按需查看，对账页保留收付款核对提示。',
    calculator: '删除测算记录的按钮移至页头，与保存操作放在一起。',
    buttercheck: '原件预览移除重复说明，让核对内容更集中。',
    label: '编辑不同样品时统一使用“当前样品”切换，移除重复的样品按钮和说明。',
    folio: null,
  },
  'cd5a2185378cc3d20c53e2c1e8adf81312d2a0c2': {
    folio: '新增共同资料导出，修复从业务应用打开资料后切换页面时可能跳回旧记录的问题。',
  },
}

// Reviewed Chinese summaries for the existing version history, keyed by full commit.
const HISTORICAL_RELEASE_NOTES_ZH = {
  "1526c69bc8562e7a9352e61d68f5c74691355f9e": "未设置 NODE_ENV 时按生产环境校验密钥，避免开发令牌兜底进入生产。",
  "6d18d4c17bb59df8250dfd60fd33e16c408517e2": "补齐 Expenses、FormDesk、Seal 的共享分组样式加载，并增加 CSS 可达性护栏。",
  "5d0646a03eed62ca177dcb9068eae63146a7fb71": "固定 Folio 开发端口，并增加 manifest 驱动的文档清单护栏。",
  "a17443863a779be79702901fffbe4dd3614822c0": "FormDesk 支持在应用内创建 Folio 共同资料，并统一资料维护入口。",
  "16640dd66cefb05101910b00370a8d1b0f71eaa7": "招待费支持关联活动类型为“其他”的已通过活动经费申请，保留申请人和流程校验。",
  "b55414c4f7ccfd60c16370249c0c0de37964be86": "加强账号同步与应用异常处理。",
  "44d651eb206a9783adf22e016f4dc610cae485a5": "修复通过符号链接路径运行归档版本工具时的问题。",
  "6805070e3dd198b7432dce23a822febaf7363cd7": "统一账号权限管理，为各应用工作区接入版本记录。",
  "886600e7243894437a6b2cbc080b1eba7722c09a": "删除业务记录时提示相关关联记录，引导处理删除条件。",
  "0c1319298336b5267679b2cfd65275f1e3c2a557": "完善业务地图，明确各类台账的用途。",
  "7305a255aac495db636a54bf4cf91a5c2966615f": "优化共享工作区，完善业务操作流程。",
  "2fdfc348e7b01466a7a149f993eb972bf0bb5761": "统一各计划的放大量设置，优化计划工作区。",
  "6868f5712f772dd396a4ac69d6f0257abcd3370e": "统一计划放大量设置，精简管理工作区布局。",
  "b05da8fd725ea2ac09c68a6474a9de2a4b9f28c4": "移除手工订单录入入口，同步飞书连接状态。",
  "4ac57a2f2e4d7f3f0d16e7da27f0d3c30c6315a8": "移除旧业务流程，加强飞书同步的稳定性。",
  "81656bf6afc26d4aeea5d54c21ada5fcc153b7ac": "统一计划操作控件，完善产品管理与飞书相关流程。",
  "96fca03953abf686a858adc9c9160e5e66ec278c": "支持产品包装配置及客户计划场景。",
  "9b663689963339c0980c810d04a8597b3fd54418": "增加手工数量和单位映射，支持同步预览。",
  "6dafff3c9e5841ba5b9057e2895c7107f03752f4": "修复 PDF 导出与预览的位置和尺寸不一致问题。",
  "b809283cfa76350394bd2df31890869c28591728": "飞书同步支持按客户和产品前缀匹配，完善错误行标识与中文提示。",
  "312906241bf903e4c019f9945c3756c6a7e31438": "修复飞书多维表格选项探查异常，支持主数据下拉选项联动并优化错误提示。",
  "a87686a31e7d367567e04806f242abdee5996b3d": "修复设置页内容溢出，移除箱数及冗余文案，完善全量选项匹配。",
  "bfa7f7a12fd7e657df6e7080e0d15af03f3d1bd2": "增加飞书多维表格的客户和产品映射，以及悬浮刷新按钮。",
  "09f0caa59aae07ead9c6243a9cbb7fd15bf08a51": "简化飞书计划映射，支持月份解析、直接拆分到仓库和产品映射。",
  "3e6477f4fcc2748f574ded4766e9227bccea0a6f": "修复飞书应用标识校验，按应用标识格式验证。",
  "1920fe1f27cd6e17c3a55933ef2b52a167a1a4f5": "在版本说明注释更新后重新生成共享包构建文件。",
  "7bf7909ad13069860a73340128d91c453c4ca863": "完善 Stoka 账号删除时对飞书多维表格关联数据的检查。",
  "751d8965e20b591d705e75ec7a2edf396191df3f": "支持通过探查结果的下拉选项配置飞书列映射。"
}


function fail(message) { throw new Error(`Release metadata: ${message}`) }
function isObject(value) { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function normalizeRepoPath(path) { return path.replaceAll('\\', '/').replace(/^\.\//, '') }
function pathMatches(path, prefix) {
  const normalizedPrefix = normalizeRepoPath(prefix)
  return normalizedPrefix.endsWith('/') ? path.startsWith(normalizedPrefix) : path === normalizedPrefix
}
function readJson(path, label) {
  try { return JSON.parse(readFileSync(path, 'utf8')) }
  catch (error) { fail(`cannot read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`) }
}
function git(repoRoot, args, options = {}) {
  const result = spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: options.encoding ?? 'utf8', input: options.input, maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error && options.allowMissing && result.error.code === 'ENOENT') return { status: 127, stdout: '', stderr: '' }
  if (result.error) fail(`git ${args.join(' ')} failed: ${result.error.message}`)
  if (result.status !== 0 && !options.allowFailure) {
    const detail = String(result.stderr || result.stdout || '').trim()
    fail(`git ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`)
  }
  return result
}
function gitText(repoRoot, args, options = {}) { return String(git(repoRoot, args, options).stdout ?? '').trim() }

function parsePolicy(policy) {
  if (!isObject(policy) || policy.schemaVersion !== 1 || typeof policy.legacyHistoryAfterCommit !== 'string' ||
    typeof policy.baselineCommit !== 'string' || typeof policy.baselineVersion !== 'string' ||
    !SEMVER_PATTERN.test(policy.baselineVersion) || !Array.isArray(policy.allAppsPaths) ||
    (policy.appBumpMode !== undefined && policy.appBumpMode !== 'independent') ||
    (policy.appNotesMode !== undefined && policy.appNotesMode !== 'scoped') ||
    (policy.legacyHistoryPolicyCommit !== undefined && !/^[0-9a-f]{40}$/.test(policy.legacyHistoryPolicyCommit)) ||
    (policy.ignoredPaths !== undefined && !Array.isArray(policy.ignoredPaths)) || !isObject(policy.appPaths)) {
    fail(`${POLICY_PATH} does not match schema version 1`)
  }
  return policy
}
function parseRuntimeApps(manifest) {
  if (!isObject(manifest) || !Array.isArray(manifest.apps)) fail(`${APP_MANIFEST_PATH} does not contain an apps array`)
  const apps = manifest.apps.filter((app) => isObject(app) && app.runtimeEnabled === true)
  if (apps.length === 0) fail('App manifest has no runtime-enabled Apps')
  for (const app of apps) {
    if (typeof app.key !== 'string' || !isObject(app.frontend) || typeof app.frontend.workspace !== 'string' ||
      !isObject(app.backend) || typeof app.backend.workspace !== 'string') {
      fail('runtime-enabled App manifest entries must declare key and frontend/backend workspaces')
    }
  }
  return apps
}
function readPolicy(repoRoot) { return parsePolicy(readJson(join(repoRoot, POLICY_PATH), 'release version policy')) }
function readRuntimeApps(repoRoot) { return parseRuntimeApps(readJson(join(repoRoot, APP_MANIFEST_PATH), 'App manifest')) }
function parseJsonAtCommit(result, commit, path, label) {
  try { return JSON.parse(String(result.stdout)) }
  catch (error) { fail(`${label} ${path} at ${commit} is invalid JSON: ${error instanceof Error ? error.message : String(error)}`) }
}
function readJsonAtCommit(repoRoot, commit, path, legacyPath, label) {
  const result = git(repoRoot, ['show', `${commit}:${path}`], { allowFailure: true })
  // A new-layout file is authoritative when it exists. Do not hide a damaged
  // migration behind an older copy that happens to remain in the Git tree.
  if (result.status === 0) return parseJsonAtCommit(result, commit, path, label)
  const legacyResult = git(repoRoot, ['show', `${commit}:${legacyPath}`], { allowFailure: true })
  if (legacyResult.status === 0) return parseJsonAtCommit(legacyResult, commit, legacyPath, label)
  fail(`${label} is missing from revision ${commit}; checked ${path} and ${legacyPath}`)
}
function readPolicyAtCommit(repoRoot, commit, label) {
  return parsePolicy(readJsonAtCommit(repoRoot, commit, POLICY_PATH, LEGACY_POLICY_PATH, label))
}
function readRuntimeAppsAtCommit(repoRoot, commit, label) {
  return parseRuntimeApps(readJsonAtCommit(repoRoot, commit, APP_MANIFEST_PATH, LEGACY_APP_MANIFEST_PATH, label))
}

/** Map repository paths to runtime Apps. Shared runtime paths affect every App. */
export function classifyReleasePaths(paths, { apps, policy }) {
  const appKeys = apps.map((app) => app.key)
  const affected = new Set()
  for (const path of [...new Set(paths.map(normalizeRepoPath).filter(Boolean))]) {
    if (policy.appBumpMode === 'independent' && isNonRuntimePath(path)) continue
    if ((policy.ignoredPaths ?? []).some((prefix) => pathMatches(path, prefix))) continue
    if (policy.allAppsPaths.some((prefix) => pathMatches(path, prefix))) {
      for (const appKey of appKeys) affected.add(appKey)
      continue
    }
    for (const app of apps) {
      const prefixes = [`${normalizeRepoPath(app.frontend.workspace)}/`, `${normalizeRepoPath(app.backend.workspace)}/`,
        ...((policy.appPaths[app.key] ?? []).map(normalizeRepoPath))]
      if (prefixes.some((prefix) => pathMatches(path, prefix))) affected.add(app.key)
    }
  }
  return appKeys.filter((appKey) => affected.has(appKey))
}

function isNonRuntimePath(path) {
  return /\.(?:md|mdx)$/i.test(path) ||
    /(?:^|\/)(?:test|tests|__tests__|__mocks__|__snapshots__)(?:\/|$)/.test(path) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path) ||
    /(?:^|\/)(?:vitest|playwright|eslint)\.config\./.test(path)
}

function parseVersion(version) {
  const match = SEMVER_PATTERN.exec(version)
  if (!match) fail(`invalid semantic version ${version}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}
function bumpVersion(version, bump) {
  const [major, minor, patch] = parseVersion(version)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}
export function inferReleaseBump(message) {
  const subject = message.split(/\r?\n/, 1)[0].trim()
  const explicit = explicitReleaseBump(message)
  if (explicit) return explicit
  if (/^\w+(?:\([^)]*\))?!:/.test(subject) || /^BREAKING[ -]CHANGE:/im.test(message)) return 'major'
  if (/^feat(?:\([^)]*\))?:/i.test(subject)) return 'minor'
  return 'patch'
}
function explicitReleaseBump(message) {
  const explicit = [...message.matchAll(/^Release-Bump:\s*(patch|minor|major)\s*$/gim)].map((match) => match[1].toLowerCase())
  if (explicit.length > 0) {
    return explicit.reduce((highest, bump) => BUMP_RANK[bump] > BUMP_RANK[highest] ? bump : highest, 'patch')
  }
  return null
}
function highestBump(bumps) {
  return bumps.reduce((highest, bump) => BUMP_RANK[bump] > BUMP_RANK[highest] ? bump : highest, 'patch')
}
function mainlineCommitBump(repoRoot, details) {
  const explicit = explicitReleaseBump(details.message)
  if (explicit) return explicit
  const commitAndParents = gitText(repoRoot, ['rev-list', '--parents', '-n', '1', details.commit]).split(/\s+/)
  if (commitAndParents.length <= 2) return inferReleaseBump(details.message)
  const introducedText = gitText(repoRoot, ['rev-list', details.commit, `^${commitAndParents[1]}`])
  const introduced = introducedText ? introducedText.split(/\r?\n/).filter((commit) => commit && commit !== details.commit) : []
  return highestBump([
    inferReleaseBump(details.message),
    ...introduced.map((commit) => inferReleaseBump(commitDetails(repoRoot, commit).message)),
  ])
}

/** Infer each App's change level from its own code, including commits merged in.
 * A feature in one App must not reset every shared consumer's patch counter.
 * A deliberate global Release-Bump retains its existing override semantics.
 */
function independentAppBumps(repoRoot, details, context, affectedApps) {
  const explicit = explicitReleaseBump(details.message)
  if (explicit) return Object.fromEntries(affectedApps.map((key) => [key, explicit]))
  const parents = gitText(repoRoot, ['rev-list', '--parents', '-n', '1', details.commit]).split(/\s+/)
  const introduced = parents.length > 2
    ? gitText(repoRoot, ['rev-list', details.commit, `^${parents[1]}`]).split(/\r?\n/).filter((commit) => commit && commit !== details.commit)
    : []
  // A merge title describes the combined delivery, not every App's feature level.
  // Conflict-resolution-only paths still receive the default patch below.
  const evidence = (parents.length > 2 ? introduced.map((commit) => commitDetails(repoRoot, commit)) : [details]).map((entry) => {
    const paths = changedPathsForCommit(repoRoot, entry.commit)
    return { entry, affected: classifyReleasePaths(paths, context),
      direct: classifyReleasePaths(paths, { ...context, policy: { ...context.policy, allAppsPaths: [] } }) }
  })
  return Object.fromEntries(affectedApps.map((key) => [key, highestBump(evidence.flatMap(({ entry, affected, direct }) => {
    if (!affected.includes(key)) return []
    const override = explicitReleaseBump(entry.message)
    if (override) return [override]
    const scope = /^\w+\(([^)]+)\)!?:/.exec(entry.subject)?.[1]
    const scopedApp = context.apps.find((app) => app.key === scope || (app.key === 'passauth' && scope === 'platform'))
    if (scopedApp && scopedApp.key !== key) return ['patch']
    const bump = inferReleaseBump(entry.message)
    // Shared breaking contracts affect every consumer; ordinary shared support
    // changes are patches unless an explicit global bump says otherwise.
    return [direct.includes(key) || bump === 'major' ? bump : 'patch']
  }))]))
}

function commitDetails(repoRoot, commit) {
  const separator = '\u001f'
  const output = gitText(repoRoot, ['show', '-s', `--format=%H${separator}%aI${separator}%s${separator}%B`, commit])
  const [hash, committedAt, subject, body = ''] = output.split(separator)
  if (!hash || !committedAt || !subject) fail(`cannot inspect commit ${commit}`)
  return { commit: hash, committedAt, subject, message: body.trim() || subject }
}
function changedPathsForCommit(repoRoot, commit) {
  const commitAndParents = gitText(repoRoot, ['rev-list', '--parents', '-n', '1', commit]).split(/\s+/)
  const output = commitAndParents.length > 1
    ? gitText(repoRoot, ['diff', '--name-only', '-z', commitAndParents[1], commit, '--'])
    : gitText(repoRoot, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', commit])
  return output ? output.split('\0').filter(Boolean) : []
}
function commitsInRange(repoRoot, range) {
  const output = gitText(repoRoot, ['rev-list', '--first-parent', '--reverse', range])
  return output ? output.split(/\r?\n/).filter(Boolean) : []
}
function sha256(value) { return createHash('sha256').update(value).digest('hex') }
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]))
}
function stableStringify(value) { return JSON.stringify(stableValue(value)) }
function withIntegrity(payload) { return { ...payload, integrity: `sha256:${sha256(stableStringify(payload))}` } }

function workingTreeState(repoRoot) {
  const status = git(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'buffer' }).stdout
  if (!status || status.length === 0) return { dirty: false, paths: [], workingTreeHash: null }
  const trackedText = gitText(repoRoot, ['diff', '--name-only', '-z', 'HEAD', '--'])
  const untrackedText = gitText(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'])
  const tracked = trackedText ? trackedText.split('\0').filter(Boolean) : []
  const untracked = untrackedText ? untrackedText.split('\0').filter(Boolean) : []
  const paths = [...new Set([...tracked, ...untracked])].filter((path) => normalizeRepoPath(path) !== RELEASE_METADATA_FILENAME).sort()
  if (paths.length === 0) return { dirty: false, paths: [], workingTreeHash: null }
  const hash = createHash('sha256')
  hash.update(git(repoRoot, ['diff', '--binary', 'HEAD', '--', '.', `:(exclude)${RELEASE_METADATA_FILENAME}`], { encoding: 'buffer' }).stdout ?? Buffer.alloc(0))
  for (const path of untracked.filter((entry) => paths.includes(entry)).sort()) {
    const absolutePath = join(repoRoot, path)
    const stat = lstatSync(absolutePath)
    hash.update(`\0${normalizeRepoPath(path)}\0${stat.mode}\0`)
    if (stat.isSymbolicLink()) hash.update(readlinkSync(absolutePath))
    else if (stat.isFile()) hash.update(readFileSync(absolutePath))
  }
  return { dirty: true, paths, workingTreeHash: sha256(hash.digest()) }
}
function releaseNoteTexts(details) {
  return [...details.message.matchAll(/^Release-Note-Zh:[ \t]*(.+)$/gm)].map((match) => match[1].trim()).filter(Boolean)
}
function fallbackReleaseSubject(details) {
  return HISTORICAL_RELEASE_NOTES_ZH[details.commit]
    ?? details.subject.replace(/^\w+(?:\([^)]*\))?!?:\s*/, '')
}
function isPrimarilyChinese(subject) {
  // Permit product names and common technical abbreviations, but require the
  // explanatory prose to be primarily Chinese, not English with a token Han character.
  const prose = subject.replace(/\b(?:Trada|PassAuth|FormDesk|Stoka|Seal|Expenses|Richer|Calculator|PDF|API|URL|ID|Git|JSON|CSV|XLSX|HTTP|HTTPS|MCP|SQL|UI|UTF-8)\b/gi, '')
  const hanCount = (prose.match(/\p{Script=Han}/gu) ?? []).length
  const latinCount = (prose.match(/[A-Za-z]/g) ?? []).length
  return hanCount >= 2 && hanCount >= latinCount
}

/** User-facing notes declare App releases; path classification is only evidence. */
export function validateAppReleaseNotes(message, paths, { apps, policy }) {
  const appSubjects = {}
  const knownKeys = apps.map((app) => app.key)
  for (const note of releaseNoteTexts({ message })) {
    const match = /^\[([^\]]+)\]\s*(.+)$/.exec(note)
    if (!match) continue // Retain global engineering summaries in the Git archive only.
    const [, key, subject] = match
    if (!knownKeys.includes(key)) fail(`unknown release App [${key}]`)
    if (!isPrimarilyChinese(subject)) fail(`Release-Note-Zh: [${key}] requires a Chinese App update note`)
    appSubjects[key] = appSubjects[key] ? `${appSubjects[key]}；${subject}` : subject
  }
  const internal = [...message.matchAll(/^Release-Internal:[ \t]*(.+)$/gm)].map((match) => match[1].trim())
  if (internal.some((reason) => !isPrimarilyChinese(reason))) fail('Release-Internal requires a Chinese reason')
  const internalApps = internal.flatMap((reason) => {
    const key = /^\[([^\]]+)\]/.exec(reason)?.[1]
    if (key && !knownKeys.includes(key)) fail(`unknown internal App [${key}]`)
    return key ? [key] : []
  })
  const affected = classifyReleasePaths(paths, { apps, policy })
  for (const key of Object.keys(appSubjects)) {
    if (!affected.includes(key)) fail(`App [${key}] has an update note but no corresponding runtime change`)
  }
  const direct = classifyReleasePaths(paths, { apps, policy: { ...policy, allAppsPaths: [] } })
  // Shared/tooling changes without App notes do not create user releases.
  // Deployment scope is independently derived from the actual source diff.
  if (!direct.length && !Object.keys(appSubjects).length) return appSubjects
  if (!Object.keys(appSubjects).length && !internal.length) {
    fail('requires App update notes: Release-Note-Zh: [app-key] 用户可见的变化；App 内部调整使用 Release-Internal: [app-key] 中文原因')
  }
  const missing = direct.filter((key) => !appSubjects[key] && !internalApps.includes(key))
  if (missing.length) fail(`missing App update notes for ${missing.join(', ')}; explain internal-only changes with Release-Internal: [app-key] 中文原因`)
  return appSubjects
}

function scopedAppSubjects(repoRoot, details, paths, context) {
  let message = details.message
  const parents = gitText(repoRoot, ['rev-list', '--parents', '-n', '1', details.commit]).split(/\s+/)
  if (parents.length > 2) {
    const overridden = new Set(releaseNoteTexts(details).map((note) => /^\[([^\]]+)\]/.exec(note)?.[1]).filter(Boolean))
    const candidates = classifyReleasePaths(paths, context)
    const introduced = gitText(repoRoot, ['rev-list', '--reverse', details.commit, `^${parents[1]}`])
      .split(/\r?\n/).filter((commit) => commit && commit !== details.commit)
    const inherited = introduced.flatMap((commit) => commitDetails(repoRoot, commit).message.split(/\r?\n/).filter((line) => {
      if (/^Release-Internal:/.test(line)) return true
      const key = /^Release-Note-Zh:[ \t]*\[([^\]]+)\]/.exec(line)?.[1]
      return key && !overridden.has(key) && (candidates.includes(key) || !context.apps.some((app) => app.key === key))
    }))
    message = [...inherited, message].join('\n')
  }
  return validateAppReleaseNotes(message, paths, context)
}
function inheritedMergeReleaseSubject(repoRoot, details) {
  const parents = gitText(repoRoot, ['rev-list', '--parents', '-n', '1', details.commit]).split(/\s+/)
  if (parents.length <= 2) return null
  const introducedText = gitText(repoRoot, ['rev-list', '--reverse', details.commit, `^${parents[1]}`])
  const introduced = introducedText ? introducedText.split(/\r?\n/).filter((commit) => commit && commit !== details.commit) : []
  const notes = []
  for (const commit of introduced) {
    const entry = commitDetails(repoRoot, commit)
    const explicit = releaseNoteTexts(entry)
    if (explicit.length) notes.push(...explicit)
    else {
      const fallback = fallbackReleaseSubject(entry)
      if (isPrimarilyChinese(fallback)) notes.push(fallback)
    }
  }
  const combined = [...new Set(notes)].join('；')
  return isPrimarilyChinese(combined) ? combined : null
}
function chineseReleaseSubject(details, repoRoot) {
  if (!details) return '本地开发修改，尚未提交。'
  const notes = releaseNoteTexts(details)
  let subject = notes.length > 0 ? notes.join('；') : fallbackReleaseSubject(details)
  if (!isPrimarilyChinese(subject) && repoRoot && /^Merge\b/.test(details.subject)) {
    const inherited = inheritedMergeReleaseSubject(repoRoot, details)
    if (inherited) subject = inherited
  }
  if (!isPrimarilyChinese(subject)) {
    fail(`commit ${details.commit} requires a Chinese update note (Release-Note-Zh: 中文更新说明)`)
  }
  return subject
}
function historyEntry({ kind, details, apps, bump, tradaVersion, appVersions, repoRoot, appSubjects }) {
  const scopedSubjects = appSubjects ?? RECENT_APP_SUBJECTS[details?.commit]
  return { kind, commit: details?.commit ?? null, shortCommit: details?.commit?.slice(0, 8) ?? null,
    committedAt: details?.committedAt ?? null,
    subject: appSubjects ? Object.entries(appSubjects).map(([key, note]) => `${key}：${note}`).join('；') : chineseReleaseSubject(details, repoRoot),
    originalSubject: details?.subject ?? null,
    apps, bump, tradaVersion, appVersions,
    ...(scopedSubjects ? { appSubjects: scopedSubjects } : {}) }
}
function validateGitBaseline(repoRoot, policy, targetCommit) {
  for (const [label, commit] of [['legacy history start', policy.legacyHistoryAfterCommit], ['version baseline', policy.baselineCommit]]) {
    gitText(repoRoot, ['rev-parse', '--verify', `${commit}^{commit}`])
    if (git(repoRoot, ['merge-base', '--is-ancestor', commit, targetCommit], { allowFailure: true }).status !== 0) {
      fail(`${label} ${commit} is not an ancestor of ${targetCommit}`)
    }
  }
}

function resolveFromGit({ repoRoot, revision, includeWorkingTree }) {
  const targetCommit = gitText(repoRoot, ['rev-parse', '--verify', `${revision}^{commit}`])
  const useWorkingConfiguration = includeWorkingTree && revision === 'HEAD'
  const targetPolicy = useWorkingConfiguration
    ? readPolicy(repoRoot)
    : readPolicyAtCommit(repoRoot, targetCommit, 'release version policy')
  const targetApps = useWorkingConfiguration
    ? readRuntimeApps(repoRoot)
    : readRuntimeAppsAtCommit(repoRoot, targetCommit, 'App manifest')
  const targetAppKeys = targetApps.map((app) => app.key)
  validateGitBaseline(repoRoot, targetPolicy, targetCommit)
  const baselineDetails = commitDetails(repoRoot, targetPolicy.baselineCommit)
  const baselineApps = readRuntimeAppsAtCommit(repoRoot, targetPolicy.baselineCommit, 'baseline App manifest')
  const versions = Object.fromEntries(baselineApps.map((app) => [app.key, targetPolicy.baselineVersion]))
  const appMetadata = Object.fromEntries(baselineApps.map((app) => [app.key, { version: targetPolicy.baselineVersion,
    lastChangedCommit: targetPolicy.baselineCommit, lastChangedAt: baselineDetails.committedAt }]))
  let tradaVersion = targetPolicy.baselineVersion
  const history = []
  let legacyPolicy = targetPolicy
  if (targetPolicy.legacyHistoryPolicyCommit) {
    if (git(repoRoot, ['merge-base', '--is-ancestor', targetPolicy.legacyHistoryPolicyCommit, targetCommit], { allowFailure: true }).status !== 0) {
      fail('legacy history policy must reference an ancestor of the target revision')
    }
    legacyPolicy = readPolicyAtCommit(repoRoot, targetPolicy.legacyHistoryPolicyCommit, 'legacy history policy')
  }
  // Backfill only the fixed legacy range. Its ordinals never depend on future
  // commits, and do not change the existing baseline or subsequent versions.
  let legacyOrdinal = 0
  const legacyAppOrdinals = Object.fromEntries(baselineApps.map((app) => [app.key, 0]))
  for (const commit of commitsInRange(repoRoot, `${targetPolicy.legacyHistoryAfterCommit}..${targetPolicy.baselineCommit}`)) {
    const details = commitDetails(repoRoot, commit)
    const affectedApps = classifyReleasePaths(changedPathsForCommit(repoRoot, commit), { apps: baselineApps, policy: legacyPolicy })
    const isBaseline = commit === targetPolicy.baselineCommit
    const historicalVersion = isBaseline ? targetPolicy.baselineVersion : `0.0.${++legacyOrdinal}`
    const historicalAppVersions = Object.fromEntries(affectedApps.map((key) => [key,
      isBaseline ? targetPolicy.baselineVersion : `0.0.${++legacyAppOrdinals[key]}`]))
    history.push(historyEntry({ kind: 'numbered', details, apps: affectedApps,
      bump: null, tradaVersion: historicalVersion, appVersions: historicalAppVersions, repoRoot }))
  }
  let lockedLegacyPolicyCommit
  for (const commit of commitsInRange(repoRoot, `${targetPolicy.baselineCommit}..${targetCommit}`)) {
    const details = commitDetails(repoRoot, commit)
    const commitPolicy = readPolicyAtCommit(repoRoot, commit, 'release version policy')
    if (lockedLegacyPolicyCommit && commitPolicy.legacyHistoryPolicyCommit !== lockedLegacyPolicyCommit) {
      fail('legacy history policy cannot change after it has been pinned')
    }
    lockedLegacyPolicyCommit = commitPolicy.legacyHistoryPolicyCommit
    if (commitPolicy.baselineCommit !== targetPolicy.baselineCommit || commitPolicy.baselineVersion !== targetPolicy.baselineVersion ||
      commitPolicy.legacyHistoryAfterCommit !== targetPolicy.legacyHistoryAfterCommit) {
      fail(`release baseline cannot change after ${targetPolicy.baselineCommit}`)
    }
    const commitApps = readRuntimeAppsAtCommit(repoRoot, commit, 'App manifest')
    for (const app of commitApps) {
      if (versions[app.key]) continue
      versions[app.key] = targetPolicy.baselineVersion
      appMetadata[app.key] = { version: targetPolicy.baselineVersion,
        lastChangedCommit: details.commit, lastChangedAt: details.committedAt }
    }
    const paths = changedPathsForCommit(repoRoot, commit)
    const candidates = classifyReleasePaths(paths, { apps: commitApps, policy: commitPolicy })
    const appSubjects = commitPolicy.appNotesMode === 'scoped' && candidates.length
      ? scopedAppSubjects(repoRoot, details, paths, { apps: commitApps, policy: commitPolicy }) : undefined
    const affectedApps = appSubjects ? candidates.filter((key) => appSubjects[key]) : candidates
    if (affectedApps.length === 0) continue
    const legacyBump = commitPolicy.appBumpMode === 'independent' ? null : mainlineCommitBump(repoRoot, details)
    const appBumps = commitPolicy.appBumpMode === 'independent'
      ? independentAppBumps(repoRoot, details, { apps: commitApps, policy: commitPolicy }, affectedApps)
      : Object.fromEntries(affectedApps.map((key) => [key, legacyBump]))
    const bump = highestBump(Object.values(appBumps))
    tradaVersion = bumpVersion(tradaVersion, bump)
    const changedVersions = {}
    for (const key of affectedApps) {
      versions[key] = bumpVersion(versions[key], appBumps[key])
      changedVersions[key] = versions[key]
      appMetadata[key] = { version: versions[key], lastChangedCommit: details.commit, lastChangedAt: details.committedAt }
    }
    history.push(historyEntry({ kind: 'numbered', details, apps: affectedApps, bump,
      tradaVersion, appVersions: changedVersions, repoRoot, appSubjects }))
  }
  if (lockedLegacyPolicyCommit && targetPolicy.legacyHistoryPolicyCommit !== lockedLegacyPolicyCommit) {
    fail('legacy history policy cannot change after it has been pinned')
  }
  const targetDetails = commitDetails(repoRoot, targetCommit)
  const worktree = includeWorkingTree && revision === 'HEAD' ? workingTreeState(repoRoot) : { dirty: false, paths: [], workingTreeHash: null }
  if (worktree.dirty) {
    for (const app of targetApps) {
      if (versions[app.key]) continue
      versions[app.key] = targetPolicy.baselineVersion
      appMetadata[app.key] = { version: targetPolicy.baselineVersion,
        lastChangedCommit: targetCommit, lastChangedAt: targetDetails.committedAt }
    }
    const affectedApps = classifyReleasePaths(worktree.paths, { apps: targetApps, policy: targetPolicy })
    if (affectedApps.length > 0) {
      const previewBump = targetPolicy.appNotesMode !== 'scoped'
      if (previewBump) tradaVersion = bumpVersion(tradaVersion, 'patch')
      const changedVersions = {}
      for (const key of affectedApps) {
        if (previewBump) versions[key] = bumpVersion(versions[key], 'patch')
        changedVersions[key] = versions[key]
        appMetadata[key] = { ...appMetadata[key], version: versions[key] }
      }
      history.push(historyEntry({ kind: 'development', details: null, apps: affectedApps, bump: 'patch',
        tradaVersion, appVersions: changedVersions, repoRoot }))
    }
  }
  return withIntegrity({
    schemaVersion: RELEASE_METADATA_SCHEMA_VERSION, generatedAt: targetDetails.committedAt,
    source: { kind: worktree.dirty ? 'development' : 'git', commit: targetCommit,
      shortCommit: targetCommit.slice(0, 8), committedAt: targetDetails.committedAt,
      dirty: worktree.dirty, workingTreeHash: worktree.workingTreeHash },
    trada: { version: tradaVersion },
    apps: Object.fromEntries(targetAppKeys.map((key) => [key, appMetadata[key]])),
    history: history.reverse(),
  })
}

function assertMetadataShape(metadata, appKeys) {
  if (!isObject(metadata) || metadata.schemaVersion !== RELEASE_METADATA_SCHEMA_VERSION) fail(`metadata must use schema version ${RELEASE_METADATA_SCHEMA_VERSION}`)
  if (!isObject(metadata.source) || typeof metadata.source.commit !== 'string' || !/^[0-9a-f]{40}$/.test(metadata.source.commit)) fail('metadata source must contain a full Git commit')
  if (typeof metadata.source.dirty !== 'boolean' || typeof metadata.source.committedAt !== 'string') fail('metadata source must contain dirty and committedAt fields')
  if (!isObject(metadata.trada) || typeof metadata.trada.version !== 'string' || !SEMVER_PATTERN.test(metadata.trada.version)) fail('metadata Trada version must be semantic version X.Y.Z')
  if (!isObject(metadata.apps) || !Array.isArray(metadata.history)) fail('metadata apps/history are missing')
  if (Object.keys(metadata.apps).sort().join('\0') !== [...appKeys].sort().join('\0')) fail('metadata App keys do not match the runtime-enabled App manifest')
  for (const key of appKeys) if (!isObject(metadata.apps[key]) || !SEMVER_PATTERN.test(metadata.apps[key].version)) fail(`metadata version for ${key} must be semantic version X.Y.Z`)
  if (typeof metadata.integrity !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(metadata.integrity)) fail('metadata integrity is missing or invalid')
  const { integrity, ...payload } = metadata
  if (integrity !== `sha256:${sha256(stableStringify(payload))}`) fail('metadata integrity check failed')
}
export function validateReleaseMetadata(metadata, { repoRoot = DEFAULT_REPO_ROOT, expectedRevision } = {}) {
  const root = resolve(repoRoot)
  assertMetadataShape(metadata, readRuntimeApps(root).map((app) => app.key))
  if (expectedRevision && metadata.source.commit !== expectedRevision) fail(`metadata commit ${metadata.source.commit} does not match expected revision ${expectedRevision}`)
  if (metadata.source.dirty) fail('archived release metadata cannot describe a dirty working tree')
  return metadata
}
export function loadArchivedReleaseMetadata({ repoRoot = DEFAULT_REPO_ROOT, expectedRevision,
  metadataPath = join(resolve(repoRoot), RELEASE_METADATA_FILENAME) } = {}) {
  const root = resolve(repoRoot)
  const target = isAbsolute(metadataPath) ? metadataPath : join(root, metadataPath)
  return validateReleaseMetadata(readJson(target, 'archived release metadata'), { repoRoot: root, expectedRevision })
}
export function resolveReleaseMetadata({ repoRoot = DEFAULT_REPO_ROOT, revision = 'HEAD',
  includeWorkingTree = revision === 'HEAD', expectedRevision, metadataPath } = {}) {
  const root = resolve(repoRoot)
  const insideGit = git(root, ['rev-parse', '--is-inside-work-tree'], { allowFailure: true, allowMissing: true }).status === 0
  const metadata = insideGit ? resolveFromGit({ repoRoot: root, revision, includeWorkingTree }) :
    loadArchivedReleaseMetadata({ repoRoot: root, expectedRevision, metadataPath })
  if (expectedRevision && metadata.source.commit !== expectedRevision) fail(`resolved commit ${metadata.source.commit} does not match expected revision ${expectedRevision}`)
  return metadata
}
export function serializeReleaseMetadata(metadata) { return `${JSON.stringify(metadata, null, 2)}\n` }
function writeAtomically(path, contents) {
  mkdirSync(dirname(path), { recursive: true })
  const temporaryPath = `${path}.tmp-${process.pid}`
  writeFileSync(temporaryPath, contents, 'utf8')
  renameSync(temporaryPath, path)
}
function parseArguments(argv) {
  const options = { repoRoot: DEFAULT_REPO_ROOT, revision: 'HEAD', includeWorkingTree: false }
  let writePath = null; let checkPath = null; let printJson = false
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]; const value = argv[index + 1]
    if (argument === '--repo-root' && value) { options.repoRoot = value; index += 1 }
    else if (argument === '--revision' && value) { options.revision = value; index += 1 }
    else if (argument === '--expected-revision' && value) { options.expectedRevision = value; index += 1 }
    else if (argument === '--write' && value) { writePath = value; index += 1 }
    else if (argument === '--check' && value) { checkPath = value; index += 1 }
    else if (argument === '--include-working-tree') options.includeWorkingTree = true
    else if (argument === '--json') printJson = true
    else fail(`unknown or incomplete argument ${argument}`)
  }
  return { options, writePath, checkPath, printJson }
}
function runCli() {
  const { options, writePath, checkPath, printJson } = parseArguments(process.argv.slice(2))
  const metadata = checkPath ? loadArchivedReleaseMetadata({ repoRoot: options.repoRoot,
    expectedRevision: options.expectedRevision, metadataPath: checkPath }) : resolveReleaseMetadata(options)
  if (writePath) {
    const outputPath = isAbsolute(writePath) ? writePath : join(resolve(options.repoRoot), writePath)
    writeAtomically(outputPath, serializeReleaseMetadata(metadata))
  }
  if (printJson || (!writePath && !checkPath)) process.stdout.write(serializeReleaseMetadata(metadata))
}
// Node canonicalizes the module URL, while argv can retain a symlinked temp path.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(SCRIPT_PATH)) {
  try { runCli() }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1 }
}
