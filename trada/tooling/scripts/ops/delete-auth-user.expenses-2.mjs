import { eraseAccountCapabilities, validateCapabilityTables } from './account-capability-erasure.mjs'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  writeSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  pathEntryExistsNoFollow,
  readPrivateRegularFileStable,
  securePrivateDirectory,
  verifyStokaPostgresPlainDump,
  verifyStokaPostgresPlainDumpFile,
} from './backup-integrity.mjs'
import { acquireFeishuIdentityLifecycleLock } from './feishu-identity-lifecycle.mjs'
import { normalizeAuthUserId, pgLiteral, stokaAuthSqlExpression, stokaPseudonymSqlExpression, pseudonymizedAuthUserId, buildStokaTargetSnapshotSql, buildStokaSummarySql, buildStokaOperationLogScrubSql, buildStokaRetiredModelAuditScrubSql, buildStokaApplySql } from './delete-auth-user.stoka-sql.mjs'
import { STOKA_USER_REFERENCE_CONTRACT, stokaUserReferenceDiscoveryFromSql, stokaUserReferenceContractExpression, buildStokaUserReferenceContractSql, stokaUserReferenceContract, assertStokaUserReferenceContract, assertStokaErasureSummary } from './delete-auth-user.stoka-contract.mjs'


import { ACCOUNT_ERASURE_TERMINAL_ROOT_NAME, EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE, EXPENSES_JOURNAL_ENVELOPE_MAGIC, EXPENSES_JOURNAL_MIN_SLOT_SIZE, EXPENSES_JOURNAL_SLOT_HEADER_SIZE, EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION, EXPENSES_QUARANTINE_JOURNAL_NAME, EXPENSES_QUARANTINE_JOURNAL_RECEIPT_ACCOUNT_SCHEMA_VERSION, EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION, EXPENSES_QUARANTINE_ROOT_NAME, REMOVING_OPERATION_PREFIX, TERMINAL_ENTRY_PREFIX, TERMINAL_OPERATION_PREFIX, scalar } from './delete-auth-user-core.mjs'
import { assertExpensesPrivateDirectoryNoMutation, assertRegularFileIdentityNoFollow, ensureExpensesPrivateDirectoryAnchored, expensesInodeGroupId, expensesTerminalMarkerHash, expensesTerminalRecordMatchesFile, finalEntryExpectation, inspectExpensesRegularFileNoFollow, lstatIfExistsNoFollow, renameVerifiedFinalEntry, runFinalEntryMutation, sameFileIdentity, withExpensesAnchoredFileLocations, withExpensesDirectoryChain } from './delete-auth-user.expenses-1.mjs'

function expensesRelativePath(storageRoot, absolutePath, label) {
  if (typeof absolutePath !== 'string' || !path.isAbsolute(absolutePath)) {
    throw new Error(`${label} must be an absolute path under the Expenses storage root`)
  }
  const resolved = path.resolve(absolutePath)
  const relative = path.relative(storageRoot, resolved)
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} is outside the Expenses storage root`)
  }
  return relative
}

function expensesAbsoluteJournalPath(storageRoot, relativePath, label) {
  if (
    typeof relativePath !== 'string' ||
    !relativePath ||
    path.isAbsolute(relativePath) ||
    relativePath.startsWith(`..${path.sep}`) ||
    relativePath === '..'
  ) {
    throw new Error(`${label} is not a safe relative path`)
  }
  const resolved = path.resolve(storageRoot, relativePath)
  const relative = path.relative(storageRoot, resolved)
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} escapes the Expenses storage root`)
  }
  return resolved
}

function emitExpensesQuarantinePhase(onQuarantinePhase, phase, entryIndex = null) {
  onQuarantinePhase?.({ entryIndex, phase })
}

function serializableExpensesJournal(operation) {
  return operation.journal
}

function expensesJournalSlotSize(payloadLength) {
  const required = payloadLength + EXPENSES_JOURNAL_SLOT_HEADER_SIZE + 16 * 1024
  let slotSize = EXPENSES_JOURNAL_MIN_SLOT_SIZE
  while (slotSize < required * 4) slotSize *= 2
  return slotSize
}

function writeFixedJsonHeader(target, value, label) {
  const contents = Buffer.from(`${JSON.stringify(value)}\n`)
  if (contents.length > target.length) {
    throw new Error(`${label} exceeds its fixed header capacity`)
  }
  target.fill(0)
  contents.copy(target)
}

function parseFixedJsonHeader(contents, label) {
  const separator = contents.indexOf(0x0a)
  if (separator < 0) throw new Error(`${label} is missing its terminator`)
  try {
    return JSON.parse(contents.subarray(0, separator).toString('utf8'))
  } catch (error) {
    throw new Error(`${label} is invalid`, { cause: error })
  }
}

function encodeExpensesJournalSlot(payload, generation, slotSize) {
  const payloadBuffer = Buffer.from(payload)
  const capacity = slotSize - EXPENSES_JOURNAL_SLOT_HEADER_SIZE
  if (payloadBuffer.length > capacity) {
    throw new Error('Expenses quarantine journal exceeded its durable slot capacity')
  }
  const slot = Buffer.alloc(slotSize)
  writeFixedJsonHeader(
    slot.subarray(0, EXPENSES_JOURNAL_SLOT_HEADER_SIZE),
    {
      generation,
      length: payloadBuffer.length,
      sha256: createHash('sha256').update(payloadBuffer).digest('hex'),
    },
    'Expenses quarantine journal slot header',
  )
  payloadBuffer.copy(slot, EXPENSES_JOURNAL_SLOT_HEADER_SIZE)
  return slot
}

function encodeInitialExpensesJournalEnvelope(payload) {
  const slotSize = expensesJournalSlotSize(Buffer.byteLength(payload))
  const envelope = Buffer.alloc(
    EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE + (2 * slotSize),
  )
  writeFixedJsonHeader(
    envelope.subarray(0, EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE),
    { magic: EXPENSES_JOURNAL_ENVELOPE_MAGIC, slotSize },
    'Expenses quarantine journal envelope header',
  )
  encodeExpensesJournalSlot(payload, 1, slotSize).copy(
    envelope,
    EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE,
  )
  return { contents: envelope, generation: 1, slotIndex: 0, slotSize }
}

function decodeExpensesJournalEnvelope(contents) {
  if (!Buffer.isBuffer(contents)) contents = Buffer.from(contents)
  if (contents.length < EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE) {
    throw new Error('Expenses quarantine journal envelope is truncated')
  }
  const header = parseFixedJsonHeader(
    contents.subarray(0, EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE),
    'Expenses quarantine journal envelope header',
  )
  if (
    header.magic !== EXPENSES_JOURNAL_ENVELOPE_MAGIC ||
    !Number.isSafeInteger(header.slotSize) ||
    header.slotSize < EXPENSES_JOURNAL_MIN_SLOT_SIZE ||
    contents.length !== EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE + (2 * header.slotSize)
  ) {
    throw new Error('Expenses quarantine journal envelope geometry is invalid')
  }
  const validSlots = []
  for (let slotIndex = 0; slotIndex < 2; slotIndex += 1) {
    const offset = EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE + (slotIndex * header.slotSize)
    const slot = contents.subarray(offset, offset + header.slotSize)
    let metadata
    try {
      metadata = parseFixedJsonHeader(
        slot.subarray(0, EXPENSES_JOURNAL_SLOT_HEADER_SIZE),
        'Expenses quarantine journal slot header',
      )
    } catch {
      continue
    }
    if (
      !Number.isSafeInteger(metadata.generation) ||
      metadata.generation < 1 ||
      !Number.isSafeInteger(metadata.length) ||
      metadata.length < 1 ||
      metadata.length > header.slotSize - EXPENSES_JOURNAL_SLOT_HEADER_SIZE ||
      !/^[a-f0-9]{64}$/.test(metadata.sha256 ?? '')
    ) continue
    const payload = slot.subarray(
      EXPENSES_JOURNAL_SLOT_HEADER_SIZE,
      EXPENSES_JOURNAL_SLOT_HEADER_SIZE + metadata.length,
    )
    if (createHash('sha256').update(payload).digest('hex') !== metadata.sha256) continue
    validSlots.push({
      generation: metadata.generation,
      payload: payload.toString('utf8'),
      slotIndex,
    })
  }
  if (!validSlots.length) {
    throw new Error('Expenses quarantine journal has no valid durable generation')
  }
  validSlots.sort((left, right) => right.generation - left.generation)
  if (
    validSlots.length > 1 &&
    validSlots[0].generation === validSlots[1].generation &&
    validSlots[0].payload !== validSlots[1].payload
  ) {
    throw new Error('Expenses quarantine journal has conflicting durable generations')
  }
  return { ...validSlots[0], slotSize: header.slotSize }
}

function readDescriptorBytes(descriptor, size) {
  const contents = Buffer.alloc(Number(size))
  let offset = 0
  while (offset < contents.length) {
    const count = readSync(descriptor, contents, offset, contents.length - offset, offset)
    if (count <= 0) throw new Error('Expenses quarantine journal descriptor read was truncated')
    offset += count
  }
  return contents
}

function writeDescriptorBytes(descriptor, contents, position) {
  let offset = 0
  while (offset < contents.length) {
    const count = writeSync(
      descriptor,
      contents,
      offset,
      contents.length - offset,
      position + offset,
    )
    if (count <= 0) throw new Error('Expenses quarantine journal descriptor write made no progress')
    offset += count
  }
}

function privateJournalContentsNoMutation(journalPath, { expectedLinkCount = 1n } = {}) {
  const before = assertRegularFileIdentityNoFollow(journalPath, 'Expenses quarantine journal')
  if ((before.mode & 0o077n) !== 0n || before.nlink !== expectedLinkCount) {
    throw new Error('Expenses quarantine journal has an unexpected private link count')
  }
  const descriptor = openSync(journalPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor, { bigint: true })
    if (!sameFileIdentity(before, opened)) throw new Error('Expenses quarantine journal changed identity')
    const contents = readFileSync(descriptor)
    const afterRead = fstatSync(descriptor, { bigint: true })
    const finalPathIdentity = lstatIfExistsNoFollow(journalPath)
    if (
      !sameFileIdentity(opened, afterRead) ||
      opened.size !== afterRead.size ||
      opened.mtimeNs !== afterRead.mtimeNs ||
      !sameFileIdentity(opened, finalPathIdentity) ||
      afterRead.nlink !== expectedLinkCount ||
      finalPathIdentity?.nlink !== expectedLinkCount ||
      (afterRead.mode & 0o077n) !== 0n ||
      (finalPathIdentity.mode & 0o077n) !== 0n
    ) {
      throw new Error('Expenses quarantine journal changed during inspection')
    }
    return decodeExpensesJournalEnvelope(contents).payload
  } finally {
    closeSync(descriptor)
  }
}

export function readExpensesQuarantineJournal(journalPath) {
  return JSON.parse(privateJournalContentsNoMutation(journalPath))
}

function expensesQuarantineRoot(storageDir) {
  return path.join(path.resolve(storageDir), EXPENSES_QUARANTINE_ROOT_NAME)
}

function validateExpensesJournalObject(journal, directory, storageDir) {
  if (
    !journal ||
    ![
      EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION,
      EXPENSES_QUARANTINE_JOURNAL_RECEIPT_ACCOUNT_SCHEMA_VERSION,
      EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION,
    ].includes(journal.schemaVersion)
  ) {
    throw new Error('Unsupported Expenses quarantine journal schema')
  }
  const directoryName = path.basename(directory)
  if (
    typeof journal.operationId !== 'string' ||
    (
      journal.operationId !== directoryName &&
      !directoryName.startsWith(`${REMOVING_OPERATION_PREFIX}${journal.operationId}-`)
    )
  ) {
    throw new Error('Expenses quarantine journal operation identity mismatch')
  }
  if (!/^auth-user-deleted-[a-f0-9]{16}$/.test(journal.targetPseudonym ?? '')) {
    throw new Error('Expenses quarantine journal target identity is invalid')
  }
  if (!/^[a-f0-9]{64}$/.test(journal.targetFingerprint ?? '')) {
    throw new Error('Expenses quarantine journal target fingerprint is invalid')
  }
  if (!Array.isArray(journal.entries) || !journal.entries.length) {
    throw new Error('Expenses quarantine journal has no file entries')
  }
  if (!journal.rowRefs || typeof journal.rowRefs !== 'object' || !journal.summary) {
    throw new Error('Expenses quarantine journal is missing row identities or summary')
  }
  if (
    !Array.isArray(journal.terminalEntries) ||
    journal.terminalEntries.some((entry) => (
      !entry ||
      typeof entry.name !== 'string' ||
      !entry.name.startsWith(TERMINAL_ENTRY_PREFIX) ||
      path.basename(entry.name) !== entry.name ||
      !['capture-sanitize', 'retain'].includes(entry.intent) ||
      !['reserved', 'retained', 'sanitizing', 'marker'].includes(entry.phase) ||
      !/^\d+$/.test(entry.dev ?? '') ||
      !/^\d+$/.test(entry.ino ?? '') ||
      !/^\d+$/.test(entry.mode ?? '') ||
      !/^[1-9]\d*$/.test(entry.nlink ?? '') ||
      (entry.pendingNlink !== undefined && !/^[1-9]\d*$/.test(entry.pendingNlink)) ||
      !/^[a-f0-9]{64}$/.test(entry.originalSha256 ?? '')
    )) ||
    new Set(journal.terminalEntries.map(({ name }) => name)).size !== journal.terminalEntries.length
  ) {
    throw new Error('Expenses quarantine journal contains invalid terminal entry inventory')
  }
  const arrayRefNames = [
    'batches',
    'batchItems',
    ...(journal.schemaVersion === EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION ? ['batchAttachments'] : []),
    'exceptions',
    'identityConnections',
    'submissions',
    'events',
    ...(journal.schemaVersion === EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION
      ? ['connectionDraftsV2', 'eventsV2']
      : []),
  ]
  for (const refName of arrayRefNames) {
    const refs = journal.rowRefs[refName]
    if (
      !Array.isArray(refs) ||
      refs.some((rowId) => typeof rowId !== 'string' || !rowId) ||
      new Set(refs).size !== refs.length
    ) {
      throw new Error(`Expenses quarantine journal contains invalid ${refName} row identities`)
    }
  }
  if (typeof journal.rowRefs.connectionDraft !== 'boolean') {
    throw new Error('Expenses quarantine journal contains an invalid connection draft identity')
  }
  if (
    [
      EXPENSES_QUARANTINE_JOURNAL_RECEIPT_ACCOUNT_SCHEMA_VERSION,
      EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION,
    ].includes(journal.schemaVersion) &&
    typeof journal.rowRefs.receiptAccount !== 'boolean'
  ) {
    throw new Error('Expenses quarantine journal contains an invalid receipt account identity')
  }
  if (
    journal.schemaVersion === EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION &&
    journal.rowRefs.receiptAccount !== undefined &&
    typeof journal.rowRefs.receiptAccount !== 'boolean'
  ) {
    throw new Error('Expenses quarantine journal contains an invalid legacy receipt account identity')
  }
  if (
    journal.schemaVersion === EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION &&
    typeof journal.rowRefs.userDefault !== 'boolean'
  ) {
    throw new Error('Expenses quarantine journal contains an invalid user default identity')
  }
  const validOperationPhases = new Set([
    'prepared',
    'files-quarantined',
    'db-committed',
    'recovery-required',
    'restored',
    'complete',
  ])
  const validEntryPhases = new Set(['pending', 'linked', 'quarantined', 'restored', 'cleaned'])
  if (!validOperationPhases.has(journal.phase)) {
    throw new Error('Expenses quarantine journal contains an invalid operation phase')
  }
  const storageRoot = path.resolve(storageDir)
  const quarantineRoot = expensesQuarantineRoot(storageDir)
  const originalPaths = new Set()
  const quarantinePaths = new Set()
  const associatedRowIds = new Set()
  const inodeGroupEntryCounts = new Map()
  for (let index = 0; index < journal.entries.length; index += 1) {
    const entry = journal.entries[index]
    if (!/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) {
      throw new Error('Expenses quarantine journal contains an invalid file hash')
    }
    if (
      !/^[a-f0-9]{64}$/.test(entry.inodeGroupId ?? '') ||
      (
        entry.legacyInodeGroupId !== undefined &&
        !/^[a-f0-9]{64}$/.test(entry.legacyInodeGroupId)
      ) ||
      !Number.isSafeInteger(entry.managedLinkCount) ||
      entry.managedLinkCount < 1
    ) {
      throw new Error('Expenses quarantine journal contains invalid inode-link metadata')
    }
    if (!entry.legacyInodeGroupId) {
      inodeGroupEntryCounts.set(
        entry.inodeGroupId,
        (inodeGroupEntryCounts.get(entry.inodeGroupId) ?? 0) + 1,
      )
    }
    if (
      !Array.isArray(entry.rowIds) ||
      !entry.rowIds.length ||
      entry.rowIds.some((rowId) => typeof rowId !== 'string' || !rowId) ||
      new Set(entry.rowIds).size !== entry.rowIds.length ||
        entry.rowIds.some((rowId) => ![
          ...journal.rowRefs.batchItems,
          ...(journal.rowRefs.batchAttachments ?? []),
        ].includes(rowId))
    ) {
      throw new Error('Expenses quarantine journal contains invalid associated row IDs')
    }
    if (!validEntryPhases.has(entry.phase)) {
      throw new Error('Expenses quarantine journal contains an invalid file phase')
    }
    const originalPath = expensesAbsoluteJournalPath(
      storageRoot,
      entry.originalRelativePath,
      'Expenses original journal path',
    )
    const quarantinePath = expensesAbsoluteJournalPath(
      storageRoot,
      entry.quarantineRelativePath,
      'Expenses quarantine journal path',
    )
    const originalOperationDirectory = path.join(quarantineRoot, journal.operationId)
    if (
      path.dirname(quarantinePath) !== directory &&
      path.dirname(quarantinePath) !== originalOperationDirectory
    ) {
      throw new Error('Expenses quarantine journal path does not belong to its operation directory')
    }
    if (
      originalPath === quarantineRoot ||
      originalPath.startsWith(`${quarantineRoot}${path.sep}`)
    ) {
      throw new Error('Expenses quarantine journal original path overlaps recovery control data')
    }
    const expectedQuarantineName = (
      `${String(index).padStart(4, '0')}-${createHash('sha256')
        .update(originalPath)
        .digest('hex')
        .slice(0, 24)}`
    )
    if (path.basename(quarantinePath) !== expectedQuarantineName) {
      throw new Error('Expenses quarantine journal contains an unexpected quarantine filename')
    }
    if (originalPaths.has(originalPath) || quarantinePaths.has(quarantinePath)) {
      throw new Error('Expenses quarantine journal contains duplicate file paths')
    }
    originalPaths.add(originalPath)
    quarantinePaths.add(quarantinePath)
    for (const rowId of entry.rowIds) associatedRowIds.add(rowId)
  }
  if (
    associatedRowIds.size !== [
      ...journal.rowRefs.batchItems,
      ...(journal.rowRefs.batchAttachments ?? []),
    ].length ||
    [...journal.rowRefs.batchItems, ...(journal.rowRefs.batchAttachments ?? [])]
      .some((rowId) => !associatedRowIds.has(rowId))
  ) {
    throw new Error('Expenses quarantine journal file associations do not cover every batch item row')
  }
  for (const entry of journal.entries) {
    if (entry.legacyInodeGroupId) continue
    if (inodeGroupEntryCounts.get(entry.inodeGroupId) !== entry.managedLinkCount) {
      throw new Error('Expenses quarantine journal managed link counts do not match its distinct paths')
    }
  }
  return journal
}

function expensesTerminalRoot(storageDir) {
  return path.join(path.resolve(storageDir), ACCOUNT_ERASURE_TERMINAL_ROOT_NAME)
}

function scanExpensesQuarantineOperations(
  storageDir,
  { allowTestPathFallback = false, beforeStorageMutation } = {},
) {
  const root = expensesQuarantineRoot(storageDir)
  const rootIdentity = lstatIfExistsNoFollow(root)
  if (!rootIdentity) return []
  const stableRootIdentity = assertExpensesPrivateDirectoryNoMutation(root, 'Expenses quarantine root')

  return readdirSync(root, { withFileTypes: true }).map((entry) => {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error('Expenses quarantine root contains an unsafe entry')
    }
    const directory = path.join(root, entry.name)
    const directoryIdentity = assertExpensesPrivateDirectoryNoMutation(
      directory,
      'Expenses quarantine operation directory',
    )
    const journalPath = path.join(directory, EXPENSES_QUARANTINE_JOURNAL_NAME)
    const names = readdirSync(directory)
    const terminalFilePaths = names
      .filter((name) => name.startsWith(TERMINAL_ENTRY_PREFIX))
      .map((name) => path.join(directory, name))
    const controlTempPaths = names
      .filter((name) => (
        name.startsWith(`.${EXPENSES_QUARANTINE_JOURNAL_NAME}.`) && name.endsWith('.tmp')
      ))
      .map((name) => path.join(directory, name))
    if (controlTempPaths.length) {
      throw new Error(
        'Expenses quarantine operation contains an unauthenticated control temporary file; ' +
        'recovery required with offline review',
      )
    }
    if (!pathEntryExistsNoFollow(journalPath)) {
      if (
        !names.length &&
        /^\d{8}-\d{6}-\d+-[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(entry.name)
      ) {
        return {
          allowTestPathFallback,
          beforeStorageMutation,
          controlTempPaths: [],
          directory,
          directoryIdentity,
          journal: null,
          journalPath,
          orphaned: true,
          root,
          rootIdentity: stableRootIdentity,
          storageDir,
          terminalFilePaths: [],
        }
      }
      if (
        entry.name.startsWith(REMOVING_OPERATION_PREFIX) &&
        names.every((name) => name.startsWith(TERMINAL_ENTRY_PREFIX))
      ) {
        const groups = new Map()
        for (const terminalFilePath of terminalFilePaths) {
          const terminal = inspectExpensesRegularFileNoFollow(
            terminalFilePath,
            'Expenses staged terminal-only marker',
          )
          if (
            terminal.sha256 !== expensesTerminalMarkerHash() ||
            (terminal.identity.mode & 0o077n) !== 0n
          ) {
            throw new Error(
              'Expenses staged operation without a journal contains non-terminal bytes; ' +
              'recovery required with offline review',
            )
          }
          const groupId = expensesInodeGroupId(terminal.identity)
          const group = groups.get(groupId) ?? { count: 0, identity: terminal.identity }
          group.count += 1
          groups.set(groupId, group)
        }
        if ([...groups.values()].some(({ count, identity }) => identity.nlink !== BigInt(count))) {
          throw new Error(
            'Expenses staged terminal-only marker retains an unexplained external hard link',
          )
        }
        return {
          allowTestPathFallback,
          beforeStorageMutation,
          controlTempPaths: [],
          directory,
          directoryIdentity,
          journal: null,
          journalPath,
          orphaned: false,
          root,
          rootIdentity: stableRootIdentity,
          stagedTerminalOnly: true,
          storageDir,
          terminalFilePaths,
        }
      }
      throw new Error(
        'Expenses quarantine operation has no authenticated durable journal; ' +
        'recovery required with offline review',
      )
    }
    const journalIdentity = assertRegularFileIdentityNoFollow(journalPath, 'Expenses quarantine journal')
    const journalFileExpectation = inspectExpensesRegularFileNoFollow(
      journalPath,
      'Expenses quarantine journal',
    )
    let sameJournalTempLinks = 0n
    for (const controlTempPath of controlTempPaths) {
      const tempIdentity = assertRegularFileIdentityNoFollow(
        controlTempPath,
        'Expenses quarantine atomic temporary file',
      )
      if ((tempIdentity.mode & 0o077n) !== 0n) {
        throw new Error('Expenses quarantine atomic temporary file is not private')
      }
      if (sameFileIdentity(journalIdentity, tempIdentity)) sameJournalTempLinks += 1n
      else if (tempIdentity.nlink !== 1n) {
        throw new Error('Expenses quarantine atomic temporary file has an unsafe hard link')
      }
    }
    let journal
    try {
      journal = JSON.parse(privateJournalContentsNoMutation(journalPath, {
        expectedLinkCount: 1n + sameJournalTempLinks,
      }))
    } catch (error) {
      throw new Error('Expenses quarantine journal is invalid', { cause: error })
    }
    validateExpensesJournalObject(journal, directory, storageDir)
    const terminalRecords = new Map(journal.terminalEntries.map((record) => [record.name, record]))
    for (const terminalFilePath of terminalFilePaths) {
      const record = terminalRecords.get(path.basename(terminalFilePath))
      if (!record) {
        throw new Error(
          'Expenses quarantine operation contains an unauthenticated terminal entry; ' +
          'recovery required with offline review',
        )
      }
      const terminal = inspectExpensesRegularFileNoFollow(
        terminalFilePath,
        'Expenses authenticated terminal entry',
      )
      if (
        !expensesTerminalRecordMatchesFile(record, terminal, { allowMarker: true }) ||
        (record.phase === 'marker' && terminal.sha256 !== expensesTerminalMarkerHash())
      ) {
        throw new Error(
          'Expenses authenticated terminal entry no longer matches its durable state',
        )
      }
    }
    const presentTerminalNames = new Set(terminalFilePaths.map((filePath) => path.basename(filePath)))
    if (journal.terminalEntries.some((record) => (
      record.phase !== 'reserved' && !presentTerminalNames.has(record.name)
    ))) {
      throw new Error('Expenses authenticated terminal entry is missing from its operation directory')
    }
    return {
      allowTestPathFallback,
      beforeStorageMutation,
      controlTempPaths,
      directory,
      directoryIdentity,
      journal,
      journalFileExpectation,
      journalPath,
      orphaned: false,
      root,
      rootIdentity: stableRootIdentity,
      storageDir,
      terminalFilePaths,
    }
  })
}

function captureExpensesTerminalOnlyOperation(operation) {
  const sourceName = path.basename(operation.directory)
  const names = readdirSync(operation.directory)
  if (names.some((name) => !name.startsWith(TERMINAL_ENTRY_PREFIX))) {
    throw new Error('Expenses terminal-only operation contains a non-terminal entry')
  }
  operation.beforeStorageMutation?.({
    directory: operation.directory,
    phase: 'before-terminal-operation-capture',
  })
  const groups = new Map()
  for (const name of names) {
    const terminal = inspectExpensesRegularFileNoFollow(
      path.join(operation.directory, name),
      'Expenses final terminal marker',
    )
    if (
      terminal.sha256 !== expensesTerminalMarkerHash() ||
      (terminal.identity.mode & 0o077n) !== 0n
    ) {
      throw new Error('Expenses final terminal marker changed before directory capture')
    }
    const groupId = expensesInodeGroupId(terminal.identity)
    const group = groups.get(groupId) ?? { count: 0, identity: terminal.identity }
    group.count += 1
    groups.set(groupId, group)
  }
  if ([...groups.values()].some(({ count, identity }) => identity.nlink !== BigInt(count))) {
    throw new Error('Expenses final terminal marker retains an unexplained external hard link')
  }

  const terminalRoot = expensesTerminalRoot(operation.storageDir)
  const terminalRootIdentity = ensureExpensesPrivateDirectoryAnchored(
    operation.storageDir,
    path.resolve(operation.storageDir),
    ACCOUNT_ERASURE_TERMINAL_ROOT_NAME,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      label: 'Expenses account-erasure terminal root',
    },
  )
  const terminalName = `${TERMINAL_OPERATION_PREFIX}${randomUUID()}`
  withExpensesDirectoryChain(
    operation.storageDir,
    operation.root,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      expectedTargetIdentity: operation.rootIdentity,
      label: 'Expenses quarantine root',
    },
    (rootChain) => withExpensesDirectoryChain(
      operation.storageDir,
      terminalRoot,
      {
        allowTestPathFallback: operation.allowTestPathFallback,
        expectedTargetIdentity: terminalRootIdentity,
        label: 'Expenses terminal root',
      },
      (terminalChain) => {
        runFinalEntryMutation({
          destinationChain: terminalChain,
          destinationName: terminalName,
          expected: finalEntryExpectation(
            { identity: operation.directoryIdentity },
            { includeLinkCount: false },
          ),
          kind: 'directory',
          operation: 'capture-directory',
          sourceChain: rootChain,
          sourceName,
        })
        operation.beforeStorageMutation?.({
          directory: path.join(terminalRoot, terminalName),
          phase: 'after-terminal-operation-capture',
        })
      },
    ),
  )
}

function journalEntryPaths(operation, entry) {
  const storageRoot = path.resolve(operation.storageDir)
  let quarantinePath = expensesAbsoluteJournalPath(
    storageRoot,
    entry.quarantineRelativePath,
    'Expenses quarantine journal path',
  )
  if (
    path.dirname(quarantinePath) !== operation.directory &&
    path.basename(operation.directory).startsWith(REMOVING_OPERATION_PREFIX)
  ) {
    quarantinePath = path.join(operation.directory, path.basename(quarantinePath))
  }
  return {
    originalPath: expensesAbsoluteJournalPath(
      storageRoot,
      entry.originalRelativePath,
      'Expenses original journal path',
    ),
    quarantinePath,
  }
}

function assertExpensesOperationManagedLinks(operation) {
  const fileLocations = operation.journal.entries.flatMap((entry) => {
    const { originalPath, quarantinePath } = journalEntryPaths(operation, entry)
    return [
      { entry, filePath: originalPath, kind: 'original' },
      { entry, filePath: quarantinePath, kind: 'quarantine' },
    ]
  })
  const terminalPaths = lstatIfExistsNoFollow(operation.directory)
    ? readdirSync(operation.directory)
      .filter((name) => name.startsWith(TERMINAL_ENTRY_PREFIX))
      .map((name) => path.join(operation.directory, name))
    : []
  const terminalRecords = new Map(
    (operation.journal.terminalEntries ?? []).map((entry) => [entry.name, entry]),
  )
  if (terminalPaths.some((filePath) => !terminalRecords.has(path.basename(filePath)))) {
    throw new Error(
      'Expenses managed quarantine set contains an unauthenticated terminal entry; ' +
      'recovery required with offline review',
    )
  }
  const presentTerminalNames = new Set(terminalPaths.map((filePath) => path.basename(filePath)))
  if ([...terminalRecords.values()].some((record) => (
    record.phase !== 'reserved' && !presentTerminalNames.has(record.name)
  ))) {
    throw new Error('Expenses authenticated terminal entry is missing from its operation directory')
  }
  operation.terminalFilePaths = terminalPaths
  for (const filePath of terminalPaths) {
    fileLocations.push({
      entry: terminalRecords.get(path.basename(filePath)),
      filePath,
      kind: 'terminal',
    })
  }
  return withExpensesAnchoredFileLocations(
    operation.storageDir,
    fileLocations.map(({ filePath, kind }) => ({
      expectedParentIdentity: ['quarantine', 'terminal'].includes(kind)
        ? operation.directoryIdentity
        : null,
      filePath,
      label: `Expenses managed ${kind} file`,
    })),
    { allowTestPathFallback: operation.allowTestPathFallback },
    (locations) => {
      const groups = new Map()
      for (let index = 0; index < locations.length; index += 1) {
        const identity = lstatIfExistsNoFollow(locations[index].path)
        if (!identity) continue
        if (!identity.isFile() || identity.isSymbolicLink()) {
          throw new Error('Expenses managed quarantine set contains a non-regular file')
        }
        const actualGroupId = expensesInodeGroupId(identity)
        const record = fileLocations[index].entry
        const expectedGroupId = fileLocations[index].kind === 'terminal'
          ? null
          : record?.inodeGroupId
        if (expectedGroupId && actualGroupId !== expectedGroupId) {
          throw new Error('Expenses managed quarantine inode identity no longer matches its journal')
        }
        if (fileLocations[index].kind === 'terminal') {
          const terminal = inspectExpensesRegularFileNoFollow(
            locations[index].path,
            'Expenses authenticated terminal entry',
          )
          const allowMarker = ['reserved', 'retained', 'sanitizing', 'marker'].includes(record.phase)
          if (
            !expensesTerminalRecordMatchesFile(record, terminal, { allowMarker }) ||
            (record.phase === 'marker' && terminal.sha256 !== expensesTerminalMarkerHash()) ||
            (record.phase === 'retained' && ![
              record.originalSha256,
              expensesTerminalMarkerHash(),
            ].includes(terminal.sha256))
          ) {
            throw new Error('Expenses terminal entry changed from its authenticated journal state')
          }
        }
        const group = groups.get(actualGroupId) ?? { count: 0, identity }
        group.count += 1
        groups.set(actualGroupId, group)
      }
      for (const group of groups.values()) {
        if (group.identity.nlink !== BigInt(group.count)) {
          throw new Error('Expenses managed quarantine inode has an unexplained external hard link')
        }
      }
    },
  )
}

function noReplaceLinkMove({
  beforeStorageMutation,
  destinationPath,
  expectedHash,
  onLinked,
  onMoved,
  operation,
  sourcePath,
}) {
  return withExpensesAnchoredFileLocations(
    operation.storageDir,
    [
      {
        expectedParentIdentity: path.dirname(sourcePath) === operation.directory
          ? operation.directoryIdentity
          : null,
        filePath: sourcePath,
        label: 'Expenses move source',
      },
      {
        expectedParentIdentity: path.dirname(destinationPath) === operation.directory
          ? operation.directoryIdentity
          : null,
        filePath: destinationPath,
        label: 'Expenses move destination',
      },
    ],
    { allowTestPathFallback: operation.allowTestPathFallback },
    ([sourceLocation, destinationLocation]) => {
      const source = inspectExpensesRegularFileNoFollow(sourceLocation.path, 'Expenses move source')
      if (source.sha256 !== expectedHash) {
        throw new Error('Expenses move source hash does not match the verified backup')
      }
      beforeStorageMutation?.({ phase: 'before-link', sourcePath, destinationPath })
      sourceLocation.chain.verify()
      destinationLocation.chain.verify()
      onLinked?.()
      beforeStorageMutation?.({ phase: 'before-unlink', sourcePath, destinationPath })
      renameVerifiedFinalEntry({
        destinationLocation,
        expected: finalEntryExpectation(source),
        sourceLocation,
      })
      if (lstatIfExistsNoFollow(sourceLocation.path)) throw new Error('Expenses move source still exists')
      const finalDestination = inspectExpensesRegularFileNoFollow(
        destinationLocation.path,
        'Expenses move destination',
      )
      if (
        !sameFileIdentity(source.identity, finalDestination.identity) ||
        finalDestination.sha256 !== expectedHash
      ) {
        throw new Error('Expenses move destination changed after source unlink')
      }
      assertExpensesOperationManagedLinks(operation)
      onMoved?.()
    },
  )
}

function countExpensesJournalIds(db, tableName, columnName, rowIds) {
  if (!rowIds.length) return 0
  return scalar(
    db,
    `select count(*) as value from ${tableName} where ${columnName} in (${rowIds.map(() => '?').join(', ')})`,
    rowIds,
  )
}

export { expensesRelativePath, expensesAbsoluteJournalPath, emitExpensesQuarantinePhase, serializableExpensesJournal, expensesJournalSlotSize, writeFixedJsonHeader, parseFixedJsonHeader, encodeExpensesJournalSlot, encodeInitialExpensesJournalEnvelope, decodeExpensesJournalEnvelope, readDescriptorBytes, writeDescriptorBytes, privateJournalContentsNoMutation, expensesQuarantineRoot, validateExpensesJournalObject, expensesTerminalRoot, scanExpensesQuarantineOperations, captureExpensesTerminalOnlyOperation, journalEntryPaths, assertExpensesOperationManagedLinks, noReplaceLinkMove, countExpensesJournalIds }
