import { tuplePredicate } from './delete-auth-user-core.mjs'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'



import { ACCOUNT_ERASURE_TERMINAL_ROOT_NAME, FINAL_ENTRY_MUTATION_PROGRAM, TERMINAL_ENTRY_PREFIX, TERMINAL_MARKER_PREFIX, assertExpensesCoreSchema, expensesFeishuEventSelector, expensesStorageFileStatus, likePattern, sqliteRowsForFingerprint, sqliteTableExists } from './delete-auth-user-core.mjs'

let finalEntryMutationRuntimeVerified = false

function expensesFeishuEventV2Selector(identityLinks, submissionRows) {
  const identityTuples = identityLinks
    .filter((row) => row.connection_id && row.feishu_user_id)
    .map((row) => [row.connection_id, row.feishu_user_id])
  const submissionTuples = submissionRows
    .filter((row) => row.connection_id && row.instance_code)
    .map((row) => [row.connection_id, row.instance_code])
  const identity = tuplePredicate(
    ['connection_id', 'applicant_feishu_user_id'],
    identityTuples,
  )
  const submission = tuplePredicate(['connection_id', 'instance_code'], submissionTuples)
  if (identity.sql === '0' && submission.sql === '0') return null
  return {
    sql: `(${identity.sql}) or (${submission.sql})`,
    params: [...identity.params, ...submission.params],
  }
}

function expensesTargetSnapshot(db, normalized) {
  const identityLinks = sqliteRowsForFingerprint(
    db,
    'select * from expenses_feishu_identity_links where auth_user_id = ? order by connection_id, auth_user_id',
    [normalized],
  )
  const feishuUserIds = [...new Set(identityLinks.map((row) => row.feishu_user_id).filter(Boolean))].sort()
  const submissionRows = sqliteRowsForFingerprint(
    db,
    'select * from expenses_feishu_submissions where owner_auth_user_id = ? order by id',
    [normalized],
  )
  const eventInstanceCodes = [...new Set([
    ...identityLinks.map((row) => row.native_account_source_instance_code),
    ...submissionRows.map((row) => row.instance_code),
  ].filter(Boolean))].sort()
  const eventSelector = expensesFeishuEventSelector(feishuUserIds, eventInstanceCodes)
  const eventRows = eventSelector
    ? sqliteRowsForFingerprint(
      db,
      `select * from expenses_feishu_events
       where ${eventSelector.sql}
       order by id`,
      eventSelector.params,
    )
    : []
  const eventV2Selector = expensesFeishuEventV2Selector(identityLinks, submissionRows)
  const eventV2Rows = eventV2Selector
    ? sqliteRowsForFingerprint(
      db,
      `select * from expenses_feishu_events_v2
       where ${eventV2Selector.sql}
       order by id`,
      eventV2Selector.params,
    )
    : []

  return {
    auditLogs: sqliteRowsForFingerprint(
      db,
      `select * from expenses_audit_logs
       where actor_auth_user_id = ? or category_name = ? or summary like ? order by id`,
      [normalized, normalized, likePattern(normalized)],
    ),
    ruleBackups: sqliteRowsForFingerprint(
      db,
      'select * from expenses_rule_backups where actor_auth_user_id = ? order by id',
      [normalized],
    ),
    settings: sqliteRowsForFingerprint(
      db,
      'select * from expenses_settings where updated_by_auth_user_id = ? order by key',
      [normalized],
    ),
    batches: sqliteRowsForFingerprint(
      db,
      'select * from expenses_batches where owner_auth_user_id = ? order by id',
      [normalized],
    ),
    batchItems: sqliteRowsForFingerprint(
      db,
      `select * from expenses_batch_items where batch_id in (
         select id from expenses_batches where owner_auth_user_id = ?
       ) order by id`,
      [normalized],
    ),
    batchAttachments: sqliteRowsForFingerprint(
      db,
      `select * from expenses_batch_attachments where batch_id in (
         select id from expenses_batches where owner_auth_user_id = ?
       ) order by id`,
      [normalized],
    ),
    exceptions: sqliteRowsForFingerprint(
      db,
      `select * from expenses_exceptions
       where resolved_by = ? or batch_id in (
         select id from expenses_batches where owner_auth_user_id = ?
       ) order by id`,
      [normalized, normalized],
    ),
    feishuIdentityLinks: identityLinks,
    feishuConnectionDrafts: sqliteRowsForFingerprint(
      db,
      'select * from expenses_feishu_connection_drafts where auth_user_id = ? order by auth_user_id',
      [normalized],
    ),
    feishuConnectionDraftsV2: sqliteRowsForFingerprint(
      db,
      'select * from expenses_feishu_connection_drafts_v2 where auth_user_id = ? order by connection_id',
      [normalized],
    ),
    feishuUserDefaults: sqliteRowsForFingerprint(
      db,
      'select * from expenses_feishu_user_defaults where auth_user_id = ? order by auth_user_id',
      [normalized],
    ),
    feishuReceiptAccounts: sqliteRowsForFingerprint(
      db,
      'select * from expenses_feishu_receipt_accounts where auth_user_id = ? order by auth_user_id',
      [normalized],
    ),
    feishuSubmissions: submissionRows,
    ...(sqliteTableExists(db, 'expenses_submission_files')
      ? {
        submissionFiles: sqliteRowsForFingerprint(
          db,
          `select * from expenses_submission_files
           where owner_auth_user_id = ? or batch_id in (
             select id from expenses_batches where owner_auth_user_id = ?
           ) order by id`,
          [normalized, normalized],
        ),
      }
      : {}),
    ...(sqliteTableExists(db, 'expenses_feishu_revisions')
      ? {
        feishuRevisions: sqliteRowsForFingerprint(
          db,
          'select * from expenses_feishu_revisions where owner_auth_user_id = ? order by id',
          [normalized],
        ),
      }
      : {}),
    ...(sqliteTableExists(db, 'expenses_feishu_user_workflow_defaults')
      ? {
        feishuWorkflowDefaults: sqliteRowsForFingerprint(
          db,
          'select * from expenses_feishu_user_workflow_defaults where auth_user_id = ? order by connection_id',
          [normalized],
        ),
      }
      : {}),
    feishuEvents: eventRows,
    feishuEventsV2: eventV2Rows,
  }
}

export function expensesTargetFingerprint(
  db,
  normalized,
  { includeReceiptAccounts = true, includeMultiConnection = true } = {},
) {
  const snapshot = expensesTargetSnapshot(db, normalized)
  if (!includeReceiptAccounts) delete snapshot.feishuReceiptAccounts
  if (!includeMultiConnection) {
    delete snapshot.batchAttachments
    delete snapshot.feishuConnectionDraftsV2
    delete snapshot.feishuUserDefaults
    delete snapshot.feishuEventsV2
    delete snapshot.submissionFiles
    delete snapshot.feishuRevisions
    delete snapshot.feishuWorkflowDefaults
  }
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
}

function assertExpensesStoragePathsSafe(storageDir, storedPaths, statuses) {
  const unsafePaths = new Set(storedPaths.filter((_storedPath, index) => (
    statuses[index] !== 'removable' && statuses[index] !== 'missing'
  )))
  const missingPaths = new Set(storedPaths.filter((_storedPath, index) => statuses[index] === 'missing'))

  if (missingPaths.size) {
    throw new Error(
      `Refusing Expenses deletion: ${missingPaths.size} referenced upload file(s) are missing under ` +
      `${path.resolve(storageDir)}; metadata was not deleted.`,
    )
  }
  if (!unsafePaths.size) return

  throw new Error(
    `Refusing Expenses deletion: ${unsafePaths.size} stored file path(s) are outside or cannot be resolved under ` +
    `the selected storage root (${path.resolve(storageDir)}). Verify the deployment layout and pass ` +
    '--expenses-storage-dir <path>.',
  )
}

function backedUpExpensesFileHashes(backupPath) {
  if (!backupPath) return new Map()

  const backup = new DatabaseSync(backupPath, { readOnly: true })
  try {
    const quickCheck = String(Object.values(backup.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    if (quickCheck !== 'ok') throw new Error(`Expenses file backup verification failed for ${backupPath}`)
    if (!sqliteTableExists(backup, 'expenses_deleted_batch_files')) {
      throw new Error(`Expenses file backup is missing its required table: ${backupPath}`)
    }
    const columns = backup.prepare('pragma table_info(expenses_deleted_batch_files)').all().map((row) => row.name)
    const hashOnly = columns.includes('sha256') && !columns.includes('content')
    const rows = backup.prepare(hashOnly
      ? 'select stored_path, sha256 from expenses_deleted_batch_files order by stored_path'
      : 'select stored_path, content from expenses_deleted_batch_files order by stored_path').all()
    return new Map(rows.map((row) => {
      const hash = hashOnly ? row.sha256 : createHash('sha256').update(row.content).digest('hex')
      if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid Expenses attachment fingerprint')
      return [row.stored_path, hash]
    }))
  } finally {
    backup.close()
  }
}

function assertCurrentExpensesBatchFilesBackedUp(storageDir, storedPaths, backupPath) {
  const statuses = storedPaths.map((storedPath) => expensesStorageFileStatus(storageDir, storedPath))
  assertExpensesStoragePathsSafe(storageDir, storedPaths, statuses)
  const backupHashes = backedUpExpensesFileHashes(backupPath)
  for (const storedPath of new Set(storedPaths)) {
    const status = expensesStorageFileStatus(storageDir, storedPath)
    if (status === 'missing') {
      throw new Error(`Refusing Expenses deletion because a referenced upload file is missing: ${storedPath}`)
    }
    if (status !== 'removable') continue
    const backupHash = backupHashes.get(storedPath)
    if (!backupHash) {
      throw new Error(`Refusing Expenses deletion: current file was not captured in the verified deletion backup: ${storedPath}`)
    }
    const currentHash = createHash('sha256').update(readFileSync(storedPath)).digest('hex')
    if (currentHash !== backupHash) {
      throw new Error(`Refusing Expenses deletion: current file does not match the verified deletion backup: ${storedPath}`)
    }
  }
  return backupHashes
}

function lstatIfExistsNoFollow(filePath) {
  try {
    return lstatSync(filePath, { bigint: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function assertRegularFileIdentityNoFollow(filePath, label) {
  const identity = lstatIfExistsNoFollow(filePath)
  if (!identity) throw new Error(`${label} is missing`)
  if (!identity.isFile() || identity.isSymbolicLink()) {
    throw new Error(`${label} is not a safe regular file`)
  }
  return identity
}

function sameFileIdentity(left, right) {
  return Boolean(left && right && left.dev === right.dev && left.ino === right.ino)
}

function openExpensesSqlite(sqlitePath, { readOnly = false } = {}) {
  let source
  try {
    source = lstatSync(sqlitePath, { bigint: true })
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Expenses database does not exist: ${sqlitePath}`, { cause: error })
    }
    throw error
  }
  if (!source.isFile() || source.isSymbolicLink()) {
    throw new Error(`Expenses database must be an existing regular file, not a symbolic link: ${sqlitePath}`)
  }

  let descriptor = null
  let db = null
  try {
    descriptor = openSync(sqlitePath, constants.O_RDONLY | constants.O_NOFOLLOW)
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isFile() || !sameFileIdentity(source, opened)) {
      throw new Error(`Expenses database changed identity while opening: ${sqlitePath}`)
    }
    db = new DatabaseSync(sqlitePath, { readOnly })
    const finalPathIdentity = lstatSync(sqlitePath, { bigint: true })
    if (
      !finalPathIdentity.isFile() ||
      finalPathIdentity.isSymbolicLink() ||
      !sameFileIdentity(opened, finalPathIdentity)
    ) {
      throw new Error(`Expenses database changed identity while opening: ${sqlitePath}`)
    }
    closeSync(descriptor)
    descriptor = null
    db.exec('pragma foreign_keys = on')
    assertExpensesCoreSchema(db)
    return db
  } catch (error) {
    if (db) db.close()
    if (descriptor !== null) closeSync(descriptor)
    throw error
  }
}

function pathIsWithin(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function expensesFdNamespaceMatches(identity, namespaceIdentity, fdPath) {
  if (sameFileIdentity(identity, namespaceIdentity)) return true
  return (
    process.platform === 'darwin' &&
    fdPath.startsWith('/dev/fd/') &&
    identity.ino === namespaceIdentity.ino &&
    identity.isDirectory() === namespaceIdentity.isDirectory()
  )
}

function expensesFdNamespace(fd, identity) {
  let verifiedPath = null
  for (const namespaceRoot of ['/proc/self/fd', '/dev/fd']) {
    const fdPath = path.join(namespaceRoot, String(fd))
    try {
      const namespaceIdentity = statSync(fdPath, { bigint: true })
      if (!expensesFdNamespaceMatches(identity, namespaceIdentity, fdPath)) continue
      verifiedPath ??= fdPath
      const dotIdentity = statSync(`${fdPath}/.`, { bigint: true })
      if (expensesFdNamespaceMatches(identity, dotIdentity, fdPath)) {
        return { fdPath, traversable: true }
      }
    } catch {
      // Try the other platform namespace.
    }
  }
  return verifiedPath ? { fdPath: verifiedPath, traversable: false } : null
}

function assertExpensesTestFallbackAllowed(storageRoot, allowTestPathFallback) {
  if (!allowTestPathFallback) return false
  const realStorageRoot = realpathSync(storageRoot)
  const realTempRoot = realpathSync(os.tmpdir())
  if (!pathIsWithin(realTempRoot, realStorageRoot)) {
    throw new Error('Expenses test-only path fallback is restricted to the operating-system temp directory')
  }
  return true
}

function openExpensesDirectoryHandle(directory, label, { allowTestPathFallback = false } = {}) {
  const before = lstatIfExistsNoFollow(directory)
  if (!before?.isDirectory() || before.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory, not a symbolic link`)
  }
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    const identity = fstatSync(fd, { bigint: true })
    if (!identity.isDirectory() || !sameFileIdentity(before, identity)) {
      throw new Error(`${label} changed identity while its directory handle was opened`)
    }
    const namespace = expensesFdNamespace(fd, identity)
    if (!namespace) throw new Error(`${label} cannot be represented by a verified directory-fd namespace`)
    if (!namespace.traversable && !allowTestPathFallback) {
      throw new Error(
        'Expenses apply requires traversable /proc/self/fd or /dev/fd directory handles; refusing path-based mutation',
      )
    }
    return {
      directory,
      fd,
      fdPath: namespace.fdPath,
      identity,
      mutationPath: namespace.traversable ? namespace.fdPath : directory,
      testFallback: !namespace.traversable,
    }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function verifyExpensesDirectoryHandle(handle, label) {
  const descriptorIdentity = fstatSync(handle.fd, { bigint: true })
  const namespaceIdentity = statSync(handle.fdPath, { bigint: true })
  if (
    !descriptorIdentity.isDirectory() ||
    !sameFileIdentity(handle.identity, descriptorIdentity) ||
    !expensesFdNamespaceMatches(handle.identity, namespaceIdentity, handle.fdPath)
  ) {
    throw new Error(`${label} directory-fd namespace no longer resolves to its captured inode`)
  }
  if (handle.testFallback) {
    const liveIdentity = lstatIfExistsNoFollow(handle.directory)
    if (
      !liveIdentity?.isDirectory() ||
      liveIdentity.isSymbolicLink() ||
      !sameFileIdentity(handle.identity, liveIdentity)
    ) {
      throw new Error(`${label} ancestor was replaced during the test-only path fallback`)
    }
  }
}

function closeExpensesDirectoryChain(chain) {
  for (let index = chain.handles.length - 1; index >= 0; index -= 1) {
    closeSync(chain.handles[index].fd)
  }
}

function openExpensesDirectoryChain(
  storageDir,
  targetDirectory,
  {
    allowTestPathFallback = false,
    expectedTargetIdentity = null,
    label = 'Expenses storage directory',
  } = {},
) {
  const storageRoot = path.resolve(storageDir)
  const target = path.resolve(targetDirectory)
  if (!pathIsWithin(storageRoot, target)) {
    throw new Error(`${label} is outside the Expenses storage root`)
  }
  const testFallback = assertExpensesTestFallbackAllowed(storageRoot, allowTestPathFallback)
  const handles = []
  try {
    let current = openExpensesDirectoryHandle(storageRoot, 'Expenses storage root', {
      allowTestPathFallback: testFallback,
    })
    handles.push(current)
    const relative = path.relative(storageRoot, target)
    const segments = relative ? relative.split(path.sep) : []
    let conventionalPath = storageRoot
    for (const segment of segments) {
      if (!segment || segment === '.' || segment === '..' || path.basename(segment) !== segment) {
        throw new Error(`${label} contains an unsafe directory segment`)
      }
      verifyExpensesDirectoryHandle(current, label)
      conventionalPath = path.join(conventionalPath, segment)
      const childLookupPath = path.join(current.mutationPath, segment)
      const child = openExpensesDirectoryHandle(childLookupPath, label, {
        allowTestPathFallback: testFallback,
      })
      child.directory = conventionalPath
      if (current.testFallback) child.mutationPath = conventionalPath
      handles.push(child)
      current = child
    }
    if (expectedTargetIdentity && !sameFileIdentity(expectedTargetIdentity, current.identity)) {
      throw new Error(`${label} no longer matches its captured directory inode`)
    }
    const chain = { handles, storageRoot, target: current, targetDirectory: target }
    chain.verify = () => {
      for (const handle of handles) verifyExpensesDirectoryHandle(handle, label)
    }
    chain.verify()
    return chain
  } catch (error) {
    for (let index = handles.length - 1; index >= 0; index -= 1) closeSync(handles[index].fd)
    throw error
  }
}

function withExpensesDirectoryChain(storageDir, targetDirectory, options, work) {
  const chain = openExpensesDirectoryChain(storageDir, targetDirectory, options)
  try {
    return work(chain)
  } finally {
    closeExpensesDirectoryChain(chain)
  }
}

function expensesAnchoredEntryPath(chain, name, label) {
  if (!name || path.basename(name) !== name || name === '.' || name === '..') {
    throw new Error(`${label} has an unsafe directory entry name`)
  }
  chain.verify()
  return path.join(chain.target.mutationPath, name)
}

function withExpensesAnchoredFileLocations(
  storageDir,
  filePaths,
  options,
  work,
) {
  const chains = []
  try {
    const locations = filePaths.map(({ expectedParentIdentity = null, filePath, label }) => {
      const absolutePath = path.resolve(filePath)
      const chain = openExpensesDirectoryChain(storageDir, path.dirname(absolutePath), {
        ...options,
        expectedTargetIdentity: expectedParentIdentity,
        label: `${label} parent`,
      })
      chains.push(chain)
      return {
        chain,
        name: path.basename(absolutePath),
        path: expensesAnchoredEntryPath(chain, path.basename(absolutePath), label),
      }
    })
    return work(locations)
  } finally {
    for (let index = chains.length - 1; index >= 0; index -= 1) {
      closeExpensesDirectoryChain(chains[index])
    }
  }
}

function assertExpensesPrivateDirectoryNoMutation(directory, label) {
  const before = lstatIfExistsNoFollow(directory)
  if (
    !before?.isDirectory() ||
    before.isSymbolicLink() ||
    (before.mode & 0o077n) !== 0n
  ) {
    throw new Error(`${label} must be a private real directory, not a symbolic link`)
  }
  const descriptor = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  )
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    const finalPathIdentity = lstatIfExistsNoFollow(directory)
    if (
      !opened.isDirectory() ||
      !sameFileIdentity(before, opened) ||
      !sameFileIdentity(opened, finalPathIdentity) ||
      (opened.mode & 0o077n) !== 0n ||
      finalPathIdentity?.isSymbolicLink()
    ) {
      throw new Error(`${label} changed identity during inspection`)
    }
    return opened
  } finally {
    closeSync(descriptor)
  }
}

function inspectExpensesRegularFileNoFollow(filePath, label) {
  const before = assertRegularFileIdentityNoFollow(filePath, label)
  const descriptor = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!opened.isFile() || !sameFileIdentity(before, opened)) {
      throw new Error(`${label} changed identity during validation`)
    }
    const sha256 = createHash('sha256').update(readFileSync(descriptor)).digest('hex')
    const afterRead = fstatSync(descriptor, { bigint: true })
    const finalPathIdentity = lstatIfExistsNoFollow(filePath)
    if (
      !sameFileIdentity(opened, afterRead) ||
      opened.size !== afterRead.size ||
      opened.mtimeNs !== afterRead.mtimeNs ||
      !finalPathIdentity?.isFile() ||
      finalPathIdentity.isSymbolicLink() ||
      !sameFileIdentity(opened, finalPathIdentity) ||
      opened.size !== finalPathIdentity.size ||
      opened.mtimeNs !== finalPathIdentity.mtimeNs
    ) {
      throw new Error(`${label} changed during validation`)
    }
    return { identity: opened, sha256 }
  } finally {
    closeSync(descriptor)
  }
}

function assertCreatedPrivateSingleLinkFile(filePath, label) {
  const created = inspectExpensesRegularFileNoFollow(filePath, label)
  if ((created.identity.mode & 0o077n) !== 0n || created.identity.nlink !== 1n) {
    throw new Error(`${label} was not created as a private single-link file`)
  }
  return created
}

function finalEntryExpectation({ identity, sha256 = '-' }, { includeLinkCount = true } = {}) {
  return {
    dev: identity.dev.toString(),
    digest: sha256,
    ino: identity.ino.toString(),
    nlink: includeLinkCount ? identity.nlink.toString() : '-',
  }
}

function verifyFinalEntryMutationRuntime() {
  if (finalEntryMutationRuntimeVerified) return
  const probe = spawnSync('python3', ['-c', FINAL_ENTRY_MUTATION_PROGRAM, 'probe'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (probe.error || probe.status !== 0) {
    const detail = probe.error?.message || probe.stderr?.trim() || `status ${probe.status}`
    throw new Error(
      `Atomic final-entry mutation runtime is unavailable; refusing destructive file changes (${detail})`,
      { cause: probe.error },
    )
  }
  finalEntryMutationRuntimeVerified = true
}

function runFinalEntryMutation({
  destinationChain,
  destinationName,
  expected,
  expectedDestination = null,
  kind = 'file',
  input = undefined,
  operation,
  sourceChain,
  sourceName,
}) {
  verifyFinalEntryMutationRuntime()
  if (!sourceChain?.target || !destinationChain?.target) {
    throw new Error('Atomic final-entry mutation requires bound source and destination directories')
  }
  sourceChain.verify()
  destinationChain.verify()
  const sourceParent = sourceChain.target.identity
  const destinationParent = destinationChain.target.identity
  const destinationExpectation = expectedDestination ?? {
    dev: '-', digest: '-', ino: '-', nlink: '-',
  }
  const result = spawnSync('python3', [
    '-c',
    FINAL_ENTRY_MUTATION_PROGRAM,
    operation,
    kind,
    sourceName,
    destinationName,
    expected.dev,
    expected.ino,
    expected.digest,
    expected.nlink,
    destinationExpectation.dev,
    destinationExpectation.ino,
    destinationExpectation.digest,
    destinationExpectation.nlink,
    sourceParent.dev.toString(),
    sourceParent.ino.toString(),
    destinationParent.dev.toString(),
    destinationParent.ino.toString(),
    input === undefined ? '-' : String(input.length),
  ], {
    encoding: 'utf8',
    input,
    stdio: [
      input === undefined ? 'ignore' : 'pipe',
      'pipe',
      'pipe',
      sourceChain.target.fd,
      destinationChain.target.fd,
    ],
  })
  sourceChain.verify()
  destinationChain.verify()
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || `status ${result.status}`
    throw Object.assign(
      new Error(`Atomic final-entry ${operation} failed: ${detail}`, { cause: result.error }),
      { code: result.error?.code },
    )
  }
  return result.stdout?.trim() ? JSON.parse(result.stdout) : null
}

function ensurePrivateDirectoryAt(parentChain, name) {
  const emptyExpectation = { dev: '-', digest: '-', ino: '-', nlink: '-' }
  return runFinalEntryMutation({
    destinationChain: parentChain,
    destinationName: name,
    expected: emptyExpectation,
    kind: 'directory',
    operation: 'mkdir-private',
    sourceChain: parentChain,
    sourceName: name,
  })
}

function ensureExpensesPrivateDirectoryAnchored(
  storageDir,
  parentDirectory,
  name,
  { allowTestPathFallback = false, label },
) {
  return withExpensesDirectoryChain(
    storageDir,
    parentDirectory,
    { allowTestPathFallback, label: `${label} parent` },
    (parentChain) => {
      const directoryPath = expensesAnchoredEntryPath(parentChain, name, label)
      ensurePrivateDirectoryAt(parentChain, name)
      const conventionalPath = path.join(path.resolve(parentDirectory), name)
      const directoryHandle = openExpensesDirectoryHandle(directoryPath, label, {
        allowTestPathFallback: parentChain.target.testFallback,
      })
      directoryHandle.directory = conventionalPath
      if (parentChain.target.testFallback) directoryHandle.mutationPath = conventionalPath
      try {
        parentChain.verify()
        verifyExpensesDirectoryHandle(directoryHandle, label)
        fchmodSync(directoryHandle.fd, 0o700)
        fsyncSync(directoryHandle.fd)
        parentChain.verify()
        verifyExpensesDirectoryHandle(directoryHandle, label)
        return directoryHandle.identity
      } finally {
        closeSync(directoryHandle.fd)
      }
    },
  )
}

function createPrivateFileAt(parentChain, name, contents) {
  const emptyExpectation = { dev: '-', digest: '-', ino: '-', nlink: '-' }
  return runFinalEntryMutation({
    destinationChain: parentChain,
    destinationName: name,
    expected: emptyExpectation,
    input: Buffer.isBuffer(contents) ? contents : Buffer.from(contents),
    operation: 'create-private-file',
    sourceChain: parentChain,
    sourceName: name,
  })
}

function terminalEntryName() {
  return `${TERMINAL_ENTRY_PREFIX}${randomUUID()}`
}

function renameVerifiedFinalEntry({
  destinationLocation,
  expected,
  kind = 'file',
  sourceLocation,
}) {
  runFinalEntryMutation({
    destinationChain: destinationLocation.chain,
    destinationName: destinationLocation.name,
    expected,
    kind,
    operation: 'rename-verified',
    sourceChain: sourceLocation.chain,
    sourceName: sourceLocation.name,
  })
}

function linkVerifiedFinalEntry({ destinationLocation, expected, sourceLocation }) {
  return runFinalEntryMutation({
    destinationChain: destinationLocation.chain,
    destinationName: destinationLocation.name,
    expected,
    operation: 'link-verified',
    sourceChain: sourceLocation.chain,
    sourceName: sourceLocation.name,
  })
}

function captureAndSanitizeFinalFile({
  beforeStorageMutation,
  expected,
  label,
  location,
  operation,
  tombstoneName = terminalEntryName(),
}) {
  const tombstonePath = expensesAnchoredEntryPath(
    location.chain,
    tombstoneName,
    `${label} terminal tombstone`,
  )
  runFinalEntryMutation({
    destinationChain: location.chain,
    destinationName: tombstoneName,
    expected,
    operation: 'capture-sanitize',
    sourceChain: location.chain,
    sourceName: location.name,
  })
  beforeStorageMutation?.({
    filePath: tombstonePath,
    phase: 'after-terminal-capture',
  })
  return tombstonePath
}

function expensesTerminalMarkerHash() {
  return createHash('sha256').update(TERMINAL_MARKER_PREFIX).digest('hex')
}

function expensesTerminalIdentityRecord(file) {
  return {
    dev: file.identity.dev.toString(),
    ino: file.identity.ino.toString(),
    mode: file.identity.mode.toString(),
    nlink: file.identity.nlink.toString(),
    originalSha256: file.sha256,
  }
}

function expensesTerminalRecordMatchesFile(record, file, { allowMarker = false } = {}) {
  return (
    record.dev === file.identity.dev.toString() &&
    record.ino === file.identity.ino.toString() &&
    [record.nlink, record.pendingNlink].filter(Boolean).includes(file.identity.nlink.toString()) &&
    (
      (
        file.sha256 === record.originalSha256 &&
        record.mode === file.identity.mode.toString()
      ) ||
      (
        allowMarker &&
        file.sha256 === expensesTerminalMarkerHash() &&
        (file.identity.mode & 0o077n) === 0n
      )
    )
  )
}

function openBoundDirectoryChain(directory, label) {
  const before = lstatIfExistsNoFollow(directory)
  if (!before?.isDirectory() || before.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory`)
  }
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd, { bigint: true })
    const finalPath = lstatIfExistsNoFollow(directory)
    if (
      !opened.isDirectory() ||
      !sameFileIdentity(before, opened) ||
      !sameFileIdentity(opened, finalPath) ||
      finalPath?.isSymbolicLink()
    ) {
      throw new Error(`${label} changed identity while binding its directory descriptor`)
    }
    const chain = {
      target: { fd, identity: opened },
      verify() {
        const current = fstatSync(fd, { bigint: true })
        if (!current.isDirectory() || !sameFileIdentity(opened, current)) {
          throw new Error(`${label} bound directory descriptor changed identity`)
        }
      },
    }
    chain.verify()
    return chain
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function ensureGenericTerminalRoot(storageDir, label) {
  const storageRoot = path.resolve(storageDir)
  const terminalRoot = path.join(storageRoot, ACCOUNT_ERASURE_TERMINAL_ROOT_NAME)
  const storageChain = openBoundDirectoryChain(storageRoot, `${label} storage root`)
  try {
    ensurePrivateDirectoryAt(storageChain, ACCOUNT_ERASURE_TERMINAL_ROOT_NAME)
  } finally {
    closeSync(storageChain.target.fd)
  }
  const terminalChain = openBoundDirectoryChain(terminalRoot, `${label} terminal root`)
  try {
    fchmodSync(terminalChain.target.fd, 0o700)
    fsyncSync(terminalChain.target.fd)
  } finally {
    closeSync(terminalChain.target.fd)
  }
  return terminalRoot
}

function expensesFileHash(filePath) {
  return inspectExpensesRegularFileNoFollow(filePath, 'Expenses file').sha256
}

function expensesInodeGroupId(identity) {
  return createHash('sha256')
    .update(`${identity.dev.toString()}:${identity.ino.toString()}`)
    .digest('hex')
}

function inspectExpensesManagedOriginalLinks(storageDir, originalPaths, allowTestPathFallback) {
  return withExpensesAnchoredFileLocations(
    storageDir,
    originalPaths.map((filePath) => ({ filePath, label: 'Expenses managed original file' })),
    { allowTestPathFallback },
    (locations) => {
      const inspected = locations.map((location, index) => ({
        filePath: originalPaths[index],
        ...inspectExpensesRegularFileNoFollow(location.path, 'Expenses managed original file'),
      }))
      const groups = new Map()
      for (const item of inspected) {
        const groupId = expensesInodeGroupId(item.identity)
        const group = groups.get(groupId) ?? { entries: [], identity: item.identity }
        group.entries.push(item)
        groups.set(groupId, group)
      }
      const result = new Map()
      for (const [groupId, group] of groups) {
        const managedLinkCount = group.entries.length
        if (group.identity.nlink !== BigInt(managedLinkCount)) {
          throw new Error(
            'Expenses managed upload inode has unexplained hard links outside the deletion set',
          )
        }
        for (const item of group.entries) {
          result.set(item.filePath, {
            identity: item.identity,
            inodeGroupId: groupId,
            managedLinkCount,
            sha256: item.sha256,
          })
        }
      }
      return result
    },
  )
}

export { finalEntryMutationRuntimeVerified, expensesFeishuEventV2Selector, expensesTargetSnapshot, assertExpensesStoragePathsSafe, backedUpExpensesFileHashes, assertCurrentExpensesBatchFilesBackedUp, lstatIfExistsNoFollow, assertRegularFileIdentityNoFollow, sameFileIdentity, openExpensesSqlite, pathIsWithin, expensesFdNamespaceMatches, expensesFdNamespace, assertExpensesTestFallbackAllowed, openExpensesDirectoryHandle, verifyExpensesDirectoryHandle, closeExpensesDirectoryChain, openExpensesDirectoryChain, withExpensesDirectoryChain, expensesAnchoredEntryPath, withExpensesAnchoredFileLocations, assertExpensesPrivateDirectoryNoMutation, inspectExpensesRegularFileNoFollow, assertCreatedPrivateSingleLinkFile, finalEntryExpectation, verifyFinalEntryMutationRuntime, runFinalEntryMutation, ensurePrivateDirectoryAt, ensureExpensesPrivateDirectoryAnchored, createPrivateFileAt, terminalEntryName, renameVerifiedFinalEntry, linkVerifiedFinalEntry, captureAndSanitizeFinalFile, expensesTerminalMarkerHash, expensesTerminalIdentityRecord, expensesTerminalRecordMatchesFile, openBoundDirectoryChain, ensureGenericTerminalRoot, expensesFileHash, expensesInodeGroupId, inspectExpensesManagedOriginalLinks }
