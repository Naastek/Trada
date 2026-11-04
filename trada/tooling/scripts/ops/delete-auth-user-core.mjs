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



const APPLY_CONFIRMATION = '完全删除'

const EXPENSES_SNAPSHOT_MAX_ATTEMPTS = 3

const EXPENSES_SNAPSHOT_RETRY_DELAY_MS = 50

const EXPENSES_QUARANTINE_ROOT_NAME = '.trada-account-erasure-quarantine'

const ACCOUNT_ERASURE_TERMINAL_ROOT_NAME = '.trada-account-erasure-terminal'

const EXPENSES_QUARANTINE_JOURNAL_NAME = 'quarantine-journal.json'

const EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION = 3

const EXPENSES_QUARANTINE_JOURNAL_RECEIPT_ACCOUNT_SCHEMA_VERSION = 4

const EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION = 5

const EXPENSES_JOURNAL_ENVELOPE_MAGIC = 'TRADA_EXPENSES_ERASURE_JOURNAL_V1'

const EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE = 256

const EXPENSES_JOURNAL_SLOT_HEADER_SIZE = 256

const EXPENSES_JOURNAL_MIN_SLOT_SIZE = 64 * 1024

const TERMINAL_ENTRY_PREFIX = '.trada-erased-entry-'

const TERMINAL_OPERATION_PREFIX = '.trada-erased-operation-'

const REMOVING_OPERATION_PREFIX = '.trada-removing-operation-'

const TERMINAL_MARKER_PREFIX = 'TRADA_ERASED_ENTRY_V1\n'

const ACCOUNT_ERASURE_CHECKPOINT_NAME = 'delete-auth-user-checkpoint.json'

const ACCOUNT_ERASURE_CHECKPOINT_LEGACY_SCHEMA_VERSION = 1

const ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION = 2

const ACCOUNT_ERASURE_PHASES = Object.freeze([
  'expenses',
  'label',
  // Persisted schema v1/v2 compatibility slot: retired-state validation only.
  'fapiaorule',
  'seal',
  'formdesk',
  'stoka',
  'platform',
])

const accountErasureCheckpointExpectations = new Map()

const FINAL_ENTRY_MUTATION_PROGRAM = String.raw`
import ctypes
import errno
import hashlib
import json
import os
import platform
import stat
import sys
import tempfile

RENAME_NOREPLACE = 0x00000001
RENAME_EXCHANGE = 0x00000002
RENAME_EXCL = 0x00000004
RENAME_NOFOLLOW_ANY = 0x00000010
TERMINAL_MARKER = b"TRADA_ERASED_ENTRY_V1\n"

def libc_function(name):
    libc = ctypes.CDLL(None, use_errno=True)
    if not hasattr(libc, name):
        raise RuntimeError("required atomic rename primitive is unavailable: " + name)
    return getattr(libc, name)

def rename_no_replace(source_fd, source_name, destination_fd, destination_name):
    source = os.fsencode(source_name)
    destination = os.fsencode(destination_name)
    if platform.system() == "Darwin":
        function = libc_function("renameatx_np")
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        result = function(source_fd, source, destination_fd, destination, RENAME_EXCL | RENAME_NOFOLLOW_ANY)
    else:
        function = libc_function("renameat2")
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        result = function(source_fd, source, destination_fd, destination, RENAME_NOREPLACE)
    if result != 0:
        error_number = ctypes.get_errno()
        raise OSError(error_number, os.strerror(error_number))

def rename_exchange(source_fd, source_name, destination_fd, destination_name):
    source = os.fsencode(source_name)
    destination = os.fsencode(destination_name)
    if platform.system() == "Darwin":
        function = libc_function("renameatx_np")
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        result = function(source_fd, source, destination_fd, destination, RENAME_EXCHANGE | RENAME_NOFOLLOW_ANY)
    else:
        function = libc_function("renameat2")
        function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        function.restype = ctypes.c_int
        result = function(source_fd, source, destination_fd, destination, RENAME_EXCHANGE)
    if result != 0:
        error_number = ctypes.get_errno()
        raise OSError(error_number, os.strerror(error_number))

def assert_basename(value):
    if not value or os.path.basename(value) != value or value in (".", ".."):
        raise RuntimeError("final-entry mutation accepts basenames only")

def assert_parent(fd, expected_dev, expected_ino):
    value = os.fstat(fd)
    if not stat.S_ISDIR(value.st_mode) or str(value.st_dev) != expected_dev or str(value.st_ino) != expected_ino:
        raise RuntimeError("bound parent directory identity changed")

def file_snapshot(fd, name, writable=False):
    flags = (os.O_RDWR if writable else os.O_RDONLY) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(name, flags, dir_fd=fd)
    try:
        value = os.fstat(descriptor)
        if not stat.S_ISREG(value.st_mode):
            raise RuntimeError("captured entry is not a regular file")
        digest = hashlib.sha256()
        while True:
            chunk = os.read(descriptor, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        return descriptor, (str(value.st_dev), str(value.st_ino), digest.hexdigest(), str(value.st_nlink))
    except BaseException:
        os.close(descriptor)
        raise

def directory_snapshot(fd, name):
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(name, flags, dir_fd=fd)
    try:
        value = os.fstat(descriptor)
        if not stat.S_ISDIR(value.st_mode):
            raise RuntimeError("captured entry is not a directory")
        return descriptor, (str(value.st_dev), str(value.st_ino), "-", "-")
    except BaseException:
        os.close(descriptor)
        raise

def mkdir_private(fd, name):
    created = False
    try:
        os.mkdir(name, 0o700, dir_fd=fd)
        created = True
    except FileExistsError:
        pass
    descriptor, captured = directory_snapshot(fd, name)
    try:
        os.fchmod(descriptor, 0o700)
        os.fsync(descriptor)
        final_path = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if str(final_path.st_dev) != captured[0] or str(final_path.st_ino) != captured[1]:
            raise RuntimeError("private directory basename changed during mkdirat capture")
        os.fsync(fd)
        return created, captured
    finally:
        os.close(descriptor)

def write_all(descriptor, contents, writer=os.write):
    offset = 0
    while offset < len(contents):
        written = writer(descriptor, contents[offset:])
        if written <= 0:
            raise RuntimeError("private descriptor write made no progress")
        offset += written

def descriptor_sha256(descriptor):
    digest = hashlib.sha256()
    os.lseek(descriptor, 0, os.SEEK_SET)
    while True:
        chunk = os.read(descriptor, 1024 * 1024)
        if not chunk:
            return digest.hexdigest()
        digest.update(chunk)

def write_terminal_marker(descriptor):
    os.fchmod(descriptor, 0o600)
    os.ftruncate(descriptor, 0)
    os.lseek(descriptor, 0, os.SEEK_SET)
    write_all(descriptor, TERMINAL_MARKER)
    os.fsync(descriptor)
    final_value = os.fstat(descriptor)
    if final_value.st_size != len(TERMINAL_MARKER):
        raise RuntimeError("terminal marker has an unexpected size")
    if descriptor_sha256(descriptor) != hashlib.sha256(TERMINAL_MARKER).hexdigest():
        raise RuntimeError("terminal marker digest verification failed")
    return final_value

def create_private_file(fd, name, contents):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(name, flags, 0o600, dir_fd=fd)
    try:
        write_all(descriptor, contents)
        os.fchmod(descriptor, 0o600)
        os.fsync(descriptor)
        value = os.fstat(descriptor)
        final_path = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if str(final_path.st_dev) != str(value.st_dev) or str(final_path.st_ino) != str(value.st_ino):
            raise RuntimeError("private file basename changed during openat creation")
        os.fsync(fd)
        return (
            str(value.st_dev),
            str(value.st_ino),
            hashlib.sha256(contents).hexdigest(),
            str(value.st_nlink),
        )
    finally:
        os.close(descriptor)

def snapshot(fd, name, kind, writable=False):
    if kind == "file":
        return file_snapshot(fd, name, writable)
    if kind == "directory":
        return directory_snapshot(fd, name)
    raise RuntimeError("unsupported final-entry kind")

def restore_capture(source_fd, source_name, destination_fd, destination_name):
    try:
        rename_no_replace(destination_fd, destination_name, source_fd, source_name)
        return "restored"
    except OSError as error:
        if error.errno == errno.EEXIST:
            return "retained"
        raise

def fsync_parents(source_fd, destination_fd):
    os.fsync(source_fd)
    source_identity = os.fstat(source_fd)
    destination_identity = os.fstat(destination_fd)
    if source_identity.st_dev != destination_identity.st_dev or source_identity.st_ino != destination_identity.st_ino:
        os.fsync(destination_fd)

if sys.argv[1:] == ["probe"]:
    with tempfile.TemporaryDirectory(prefix="trada-final-entry-probe-") as root:
        source_parent = os.path.join(root, "source")
        destination_parent = os.path.join(root, "destination")
        os.mkdir(source_parent, 0o700)
        os.mkdir(destination_parent, 0o700)
        with open(os.path.join(source_parent, "source"), "wb") as handle:
            handle.write(b"source")
            handle.flush()
            os.fsync(handle.fileno())
        with open(os.path.join(destination_parent, "destination"), "wb") as handle:
            handle.write(b"destination")
            handle.flush()
            os.fsync(handle.fileno())
        source_fd = os.open(source_parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        destination_fd = os.open(destination_parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            rename_no_replace(source_fd, "source", destination_fd, "captured")
            rename_exchange(destination_fd, "captured", destination_fd, "destination")
            rename_exchange(destination_fd, "captured", destination_fd, "destination")
            mkdir_private(destination_fd, "private-directory")
            create_private_file(destination_fd, "private-file", b"probe")
            short_descriptor = os.open(
                "short-write-file",
                os.O_RDWR | os.O_CREAT | os.O_EXCL,
                0o600,
                dir_fd=destination_fd,
            )
            try:
                expected_short_contents = b"probe-short-write-loop"
                write_all(
                    short_descriptor,
                    expected_short_contents,
                    lambda descriptor, chunk: os.write(descriptor, chunk[:1]),
                )
                os.fsync(short_descriptor)
                if descriptor_sha256(short_descriptor) != hashlib.sha256(expected_short_contents).hexdigest():
                    raise RuntimeError("short-write loop probe failed")
            finally:
                os.close(short_descriptor)
        finally:
            os.close(source_fd)
            os.close(destination_fd)
    sys.exit(0)

(
    operation,
    kind,
    source_name,
    destination_name,
    expected_dev,
    expected_ino,
    expected_digest,
    expected_nlink,
    expected_destination_dev,
    expected_destination_ino,
    expected_destination_digest,
    expected_destination_nlink,
    source_parent_dev,
    source_parent_ino,
    destination_parent_dev,
    destination_parent_ino,
    input_length,
) = sys.argv[1:]

assert_basename(source_name)
assert_basename(destination_name)
assert_parent(3, source_parent_dev, source_parent_ino)
assert_parent(4, destination_parent_dev, destination_parent_ino)
expected = (expected_dev, expected_ino, expected_digest, expected_nlink)
expected_destination = (
    expected_destination_dev,
    expected_destination_ino,
    expected_destination_digest,
    expected_destination_nlink,
)

if operation == "mkdir-private":
    created, captured = mkdir_private(3, source_name)
    assert_parent(3, source_parent_dev, source_parent_ino)
    print(json.dumps({"created": created, "dev": captured[0], "ino": captured[1]}))
elif operation == "create-private-file":
    expected_input_length = int(input_length)
    contents = sys.stdin.buffer.read(expected_input_length)
    if len(contents) != expected_input_length:
        raise RuntimeError("private file input ended before the declared length")
    captured = create_private_file(3, source_name, contents)
    assert_parent(3, source_parent_dev, source_parent_ino)
    print(json.dumps({
        "dev": captured[0],
        "ino": captured[1],
        "digest": captured[2],
        "nlink": captured[3],
    }))
elif operation == "link-verified":
    source_descriptor, source_before = snapshot(3, source_name, kind)
    os.close(source_descriptor)
    if source_before != expected:
        raise RuntimeError("hard-link source changed before linkat")
    os.link(
        source_name,
        destination_name,
        src_dir_fd=3,
        dst_dir_fd=4,
        follow_symlinks=False,
    )
    fsync_parents(3, 4)
    destination_descriptor, destination_after = snapshot(4, destination_name, kind)
    source_after_descriptor, source_after = snapshot(3, source_name, kind)
    os.close(destination_descriptor)
    os.close(source_after_descriptor)
    expected_after = (
        expected_dev,
        expected_ino,
        expected_digest,
        str(int(expected_nlink) + 1),
    )
    if destination_after != expected_after or source_after != expected_after:
        raise RuntimeError("hard-link publication did not preserve its expected inode")
    print(json.dumps({
        "dev": destination_after[0],
        "ino": destination_after[1],
        "digest": destination_after[2],
        "nlink": destination_after[3],
    }))
elif operation in ("rename-verified", "capture-sanitize", "capture-directory"):
    rename_no_replace(3, source_name, 4, destination_name)
    fsync_parents(3, 4)
    descriptor = None
    try:
        descriptor, captured = snapshot(4, destination_name, kind, operation == "capture-sanitize")
        if captured != expected:
            os.close(descriptor)
            descriptor = None
            disposition = restore_capture(3, source_name, 4, destination_name)
            fsync_parents(3, 4)
            raise RuntimeError("captured final entry did not match the expected identity; FOREIGN entry " + disposition)
        if operation == "capture-sanitize":
            if kind != "file":
                raise RuntimeError("only regular files can be terminally sanitized")
            final_value = write_terminal_marker(descriptor)
            if str(final_value.st_dev) != expected_dev or str(final_value.st_ino) != expected_ino:
                raise RuntimeError("terminal file descriptor changed identity")
            final_path = os.stat(destination_name, dir_fd=4, follow_symlinks=False)
            if str(final_path.st_dev) != expected_dev or str(final_path.st_ino) != expected_ino:
                raise RuntimeError("terminal basename was concurrently replaced; replacement was retained")
        os.close(descriptor)
        descriptor = None
        assert_parent(3, source_parent_dev, source_parent_ino)
        assert_parent(4, destination_parent_dev, destination_parent_ino)
        fsync_parents(3, 4)
    finally:
        if descriptor is not None:
            os.close(descriptor)
elif operation == "sanitize-verified":
    if kind != "file":
        raise RuntimeError("only regular files can be terminally sanitized")
    descriptor, captured = snapshot(3, source_name, kind, True)
    try:
        if captured != expected:
            raise RuntimeError("terminal entry changed before held-fd sanitization")
        final_value = write_terminal_marker(descriptor)
        if str(final_value.st_dev) != expected_dev or str(final_value.st_ino) != expected_ino:
            raise RuntimeError("terminal file descriptor changed identity")
        final_path = os.stat(source_name, dir_fd=3, follow_symlinks=False)
        if str(final_path.st_dev) != expected_dev or str(final_path.st_ino) != expected_ino:
            raise RuntimeError("terminal basename was concurrently replaced; replacement was retained")
        os.fsync(3)
    finally:
        os.close(descriptor)
elif operation == "exchange-verified":
    source_descriptor, source_before = snapshot(3, source_name, kind)
    destination_descriptor, destination_before = snapshot(4, destination_name, kind)
    os.close(source_descriptor)
    os.close(destination_descriptor)
    if source_before != expected:
        raise RuntimeError("replacement source changed before atomic exchange")
    if destination_before != expected_destination:
        raise RuntimeError("replacement destination changed before atomic exchange")
    rename_exchange(3, source_name, 4, destination_name)
    fsync_parents(3, 4)
    destination_after_descriptor, destination_after = snapshot(4, destination_name, kind)
    source_after_descriptor, source_after = snapshot(3, source_name, kind)
    os.close(destination_after_descriptor)
    os.close(source_after_descriptor)
    if destination_after != source_before or source_after != destination_before:
        rename_exchange(3, source_name, 4, destination_name)
        fsync_parents(3, 4)
        raise RuntimeError("atomic exchange verification failed and was restored")
    print(json.dumps({"old": destination_before}))
else:
    raise RuntimeError("unsupported final-entry mutation")
`

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

function nowStamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
}

function withPrivateCreationUmask(work) {
  const previousUmask = process.umask(0o077)
  try {
    return work()
  } finally {
    process.umask(previousUmask)
  }
}

function defaultSqlitePath(envName, localPath) {
  if (process.env[envName]) return process.env[envName]
  return path.join(repoRoot, localPath)
}

function sqliteTableExists(db, tableName) {
  return Boolean(
    db.prepare("select name from sqlite_master where type = 'table' and name = ?").get(tableName)?.name,
  )
}

const PLATFORM_ERASURE_SCHEMA = Object.freeze({
  shared_accounts: ['id', 'username', 'display_name', 'password_hash', 'status'],
  shared_sessions: ['id', 'account_id', 'token_hash'],
  module_grants: ['account_id', 'module_key'],
  platform_audit_logs: ['id', 'actor_account_id', 'target_account_id', 'detail_json'],
  permission_debug_sessions: ['id', 'actor_account_id', 'target_account_id', 'token_hash'],
})

const FORMDESK_ERASURE_SCHEMA = Object.freeze({
  users: ['id', 'username', 'name', 'auth_user_id', 'password_hash', 'initial_password_hash'],
  user_sessions: ['id', 'user_id', 'session_token_hash'],
  user_customer_permissions: ['user_id', 'customer_id'],
  user_permission_overrides: ['user_id', 'permission_key'],
  master_data_visibility_configurations: ['resource_type', 'record_id', 'user_ids'],
  master_data_visibility_audit_logs: [
    'id', 'actor_auth_user_id', 'actor_username', 'actor_display_name', 'old_user_ids', 'new_user_ids',
  ],
  customer_permission_audit_logs: [
    'id', 'actor_auth_user_id', 'actor_username', 'actor_display_name',
    'target_auth_user_id', 'target_user_id',
  ],
  formdesk_permission_audit_logs: [
    'id', 'actor_auth_user_id', 'actor_username', 'actor_display_name',
    'target_auth_user_id', 'target_user_id',
  ],
  customers: ['id', 'created_by_user_id'],
  signing_presets: ['id', 'user_id'],
})

const SEAL_ERASURE_SCHEMA = Object.freeze({
  seal_profiles: ['auth_user_id', 'username', 'display_name'],
  seal_permission_overrides: ['auth_user_id', 'permission_key'],
  seal_cases: ['id', 'operator_auth_user_id', 'operator_username', 'operator_display_name'],
  seal_case_grants: ['id', 'grantee_auth_user_id'],
  seal_cases_fts: ['case_id', 'operator'],
  seal_asset_versions: ['id', 'owner_auth_user_id'],
  seal_audit_logs: ['id', 'actor_auth_user_id', 'actor_username', 'actor_display_name', 'detail_json'],
  seal_feishu_identity_links: ['id', 'connection_id', 'feishu_user_id', 'feishu_user_name', 'auth_user_id'],
  seal_feishu_connections: [
    'id', 'app_secret_ciphertext', 'verification_token_ciphertext', 'updated_by_auth_user_id',
  ],
  seal_feishu_connection_drafts: [
    'auth_user_id', 'app_secret_ciphertext', 'verification_token_ciphertext',
  ],
  seal_feishu_connection_mappings: ['connection_id', 'updated_by_auth_user_id'],
  seal_feishu_approval_batches: [
    'id', 'connection_id', 'instance_code', 'applicant_feishu_user_id', 'operator_auth_user_id',
  ],
  seal_feishu_events: ['id', 'connection_id', 'instance_code', 'applicant_feishu_user_id'],
})

const LABEL_ERASURE_SCHEMA = Object.freeze({
  label_user_templates: ['owner_auth_user_id', 'template_json', 'version', 'updated_at'],
})

function assertSqliteErasureSchema(db, databaseIdentity, contract) {
  const missing = []
  for (const [tableName, requiredColumns] of Object.entries(contract)) {
    if (!sqliteTableExists(db, tableName)) {
      missing.push(tableName)
      continue
    }
    const columns = new Set(db.prepare(`pragma table_info(${tableName})`).all().map((column) => column.name))
    for (const columnName of requiredColumns) {
      if (!columns.has(columnName)) missing.push(`${tableName}.${columnName}`)
    }
  }
  if (missing.length) {
    throw new Error(`${databaseIdentity} schema is incomplete for account erasure: missing ${missing.join(', ')}`)
  }
}

function openSqlite(
  sqlitePath,
  { databaseIdentity = 'SQLite', readOnly = false, schema = null } = {},
) {
  let source
  try {
    source = lstatSync(sqlitePath)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`${databaseIdentity} database does not exist: ${sqlitePath}`, { cause: error })
    }
    throw error
  }
  if (!source.isFile() || source.isSymbolicLink()) {
    throw new Error(`${databaseIdentity} database must be an existing regular file: ${sqlitePath}`)
  }

  const db = new DatabaseSync(sqlitePath, { readOnly })
  try {
    db.exec('pragma foreign_keys = on')
    if (schema) assertSqliteErasureSchema(db, databaseIdentity, schema)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

const EXPENSES_CORE_SCHEMA = Object.freeze({
  expenses_audit_logs: ['actor_auth_user_id', 'actor_display_name', 'category_name', 'summary'],
  expenses_rule_backups: ['actor_auth_user_id', 'actor_display_name'],
  expenses_settings: ['updated_by_auth_user_id'],
  expenses_batches: ['id', 'owner_auth_user_id'],
  expenses_batch_items: ['id', 'batch_id', 'stored_path'],
  expenses_batch_attachments: [
    'id', 'batch_id', 'kind', 'original_filename', 'stored_path', 'stored_size_bytes',
    'media_type', 'content_sha256', 'status', 'created_at', 'updated_at',
  ],
  expenses_exceptions: ['id', 'batch_id', 'resolved_by'],
  expenses_feishu_connections: ['id'],
  expenses_feishu_identity_links: [
    'connection_id',
    'auth_user_id',
    'feishu_user_id',
    'encrypted_native_account_value',
    'native_account_source_instance_code',
    'native_account_sync_pending',
  ],
  expenses_feishu_connection_drafts: ['auth_user_id', 'encrypted_app_secret', 'encrypted_verification_token'],
  expenses_feishu_connection_drafts_v2: ['connection_id', 'auth_user_id'],
  expenses_feishu_user_defaults: ['auth_user_id', 'connection_id', 'updated_at'],
  expenses_feishu_receipt_accounts: ['auth_user_id', 'encrypted_value', 'updated_at'],
  expenses_feishu_submissions: [
    'id', 'batch_id', 'owner_auth_user_id', 'actor_username', 'actor_display_name', 'instance_code',
    'connection_id', 'connection_revision', 'connection_name',
  ],
  expenses_feishu_events: ['id', 'instance_code', 'applicant_feishu_user_id'],
  expenses_feishu_events_v2: [
    'id', 'connection_id', 'instance_code', 'applicant_feishu_user_id', 'event_status',
    'status', 'attempts', 'error_message', 'created_at', 'updated_at',
  ],
})

function assertExpensesCoreSchema(db) {
  const missing = []
  for (const [tableName, requiredColumns] of Object.entries(EXPENSES_CORE_SCHEMA)) {
    if (!sqliteTableExists(db, tableName)) {
      missing.push(tableName)
      continue
    }
    const columns = new Set(db.prepare(`pragma table_info(${tableName})`).all().map((column) => column.name))
    for (const columnName of requiredColumns) {
      if (!columns.has(columnName)) missing.push(`${tableName}.${columnName}`)
    }
  }
  if (missing.length) {
    throw new Error(`Expenses schema is incomplete for account erasure: missing ${missing.join(', ')}`)
  }
}

function scalar(db, sql, params = []) {
  const row = db.prepare(sql).get(...params)
  return Number(row?.value ?? 0)
}

function runTransaction(db, work) {
  db.exec('begin immediate')
  try {
    const result = work()
    db.exec('commit')
    return result
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

class ExpensesRollbackConfirmedError extends Error {
  constructor(cause) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'ExpensesRollbackConfirmedError'
  }
}

class ExpensesRecoveryRequiredError extends Error {
  constructor(stage, cause, rollbackCause = null) {
    super(`Expenses ${stage} outcome is unknown; recovery required before any file compensation`, { cause })
    this.name = 'ExpensesRecoveryRequiredError'
    this.recoveryRequired = true
    this.rollbackCause = rollbackCause
  }
}

class ExpensesPostCommitCleanupRequiredError extends Error {
  constructor(result) {
    super(
      'Expenses database committed but storage cleanup requires recovery; ' +
      'the Expenses phase was not checkpointed and no later App phase was started',
    )
    this.name = 'ExpensesPostCommitCleanupRequiredError'
    this.recoveryRequired = true
    this.result = result
  }
}

function runExpensesDeletionTransaction(
  db,
  work,
  {
    commitTransaction = (database) => database.exec('commit'),
    rollbackTransaction = (database) => database.exec('rollback'),
  } = {},
) {
  db.exec('begin immediate')
  let result
  try {
    result = work()
  } catch (error) {
    try {
      rollbackTransaction(db)
      if (db.isTransaction) {
        throw new Error('SQLite still reports an active transaction after rollback')
      }
    } catch (rollbackError) {
      throw new ExpensesRecoveryRequiredError('rollback', error, rollbackError)
    }
    throw new ExpensesRollbackConfirmedError(error)
  }

  try {
    commitTransaction(db)
  } catch (error) {
    throw new ExpensesRecoveryRequiredError('commit', error)
  }
  if (db.isTransaction) {
    throw new ExpensesRecoveryRequiredError(
      'commit',
      new Error('SQLite still reports an active transaction after commit'),
    )
  }
  return result
}

function likePattern(value) {
  return `%${value}%`
}

function sqliteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function tombstoneUserId(authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const digest = createHash('sha256').update(`formdesk:${normalized}`).digest('hex').slice(0, 16)
  return `deleted-user-${digest}`
}

function targetSnapshotFingerprint(namespace, snapshot) {
  return createHash('sha256')
    .update(`${namespace}\0${JSON.stringify(snapshot)}`)
    .digest('hex')
}

function readTargetBackup({ backupPath, databaseIdentity, schema, snapshot }) {
  if (!backupPath) throw new Error(`Refusing ${databaseIdentity} deletion without its initial metadata backup`)
  const backup = openSqlite(backupPath, { databaseIdentity: `${databaseIdentity} backup`, readOnly: true, schema })
  try {
    const quickCheck = String(Object.values(backup.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    if (quickCheck !== 'ok') throw new Error(`${databaseIdentity} metadata backup verification failed`)
    return snapshot(backup)
  } finally {
    backup.close()
  }
}

function assertTargetMatchesInitialBackup({
  backupPath,
  databaseIdentity,
  liveDb,
  namespace,
  schema,
  snapshot,
}) {
  const backupSnapshot = readTargetBackup({ backupPath, databaseIdentity, schema, snapshot })
  const liveSnapshot = snapshot(liveDb)
  const backupFingerprint = targetSnapshotFingerprint(namespace, backupSnapshot)
  const liveFingerprint = targetSnapshotFingerprint(namespace, liveSnapshot)
  if (backupFingerprint !== liveFingerprint) {
    throw new Error(
      `${databaseIdentity} target changed after the initial backup set; refusing account deletion`,
    )
  }
  return { backupFingerprint, backupSnapshot, liveSnapshot }
}

function scrubIdentityJsonText(raw, {
  authUserId,
  displayNames = [],
  localUserIds = [],
  pseudonym,
  usernames = [],
}) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return String(raw).replaceAll(authUserId, pseudonym)
  }
  const usernameSet = new Set(usernames.filter(Boolean))
  const displayNameSet = new Set(displayNames.filter(Boolean))
  const localUserIdSet = new Set(localUserIds.filter(Boolean))
  const visit = (value, key = '') => {
    if (Array.isArray(value)) return value.map((entry) => visit(entry))
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        visit(entryValue, entryKey),
      ]))
    }
    if (typeof value !== 'string') return value
    let next = value.replaceAll(authUserId, pseudonym)
    if (localUserIdSet.has(next)) next = tombstoneUserId(authUserId)
    if (/username/i.test(key) && usernameSet.has(next)) next = ''
    if (/display.?name|\bname\b/i.test(key) && displayNameSet.has(next)) next = '已删除账号'
    return next
  }
  return JSON.stringify(visit(parsed))
}

function updateIdentityJsonRows(db, {
  authUserId,
  displayNames,
  idColumn = 'id',
  jsonColumn,
  localUserIds,
  pseudonym,
  rows,
  tableName,
  usernames,
}) {
  const update = db.prepare(`update ${tableName} set ${jsonColumn} = ? where ${idColumn} = ?`)
  for (const row of rows) {
    update.run(scrubIdentityJsonText(row[jsonColumn], {
      authUserId,
      displayNames,
      localUserIds,
      pseudonym,
      usernames,
    }), row[idColumn])
  }
}

function expensesStorageFileStatus(storageDir, storedPath) {
  if (typeof storedPath !== 'string' || !path.isAbsolute(storedPath)) return 'unsafe'

  const storageRoot = path.resolve(storageDir)
  const candidate = path.resolve(storedPath)
  const relativePath = path.relative(storageRoot, candidate)
  if (!relativePath || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) return 'unsafe'

  let entry
  try {
    entry = lstatSync(candidate)
  } catch (error) {
    if (error?.code === 'ENOENT') return 'missing'
    throw error
  }
  if (!entry.isFile() && !entry.isSymbolicLink()) return 'unsafe'

  try {
    const realStorageRoot = realpathSync(storageRoot)
    const realParent = realpathSync(path.dirname(candidate))
    const realRelativeParent = path.relative(realStorageRoot, realParent)
    if (realRelativeParent.startsWith(`..${path.sep}`) || path.isAbsolute(realRelativeParent)) return 'unsafe'
  } catch (error) {
    if (error?.code === 'ENOENT') return 'missing'
    throw error
  }

  return entry.isSymbolicLink() ? 'removable-symlink' : 'removable'
}

function sameStoredPathSet(left, right) {
  return left.length === right.length && left.every((storedPath, index) => storedPath === right[index])
}

function snapshotAttemptPath(basePath, attempt) {
  const absoluteBase = path.resolve(basePath)
  return `${absoluteBase}.attempt-${String(attempt).padStart(2, '0')}-${randomUUID()}`
}

function waitBeforeExpensesSnapshotRetry() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, EXPENSES_SNAPSHOT_RETRY_DELAY_MS)
}

function sqliteRowsForFingerprint(db, sql, params = []) {
  return db.prepare(sql).all(...params).map((row) => Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      Buffer.isBuffer(value) ? { type: 'blob', base64: value.toString('base64') } : value,
    ]),
  ))
}

function expensesFeishuEventSelector(feishuUserIds, instanceCodes) {
  const conditions = []
  const params = []
  if (feishuUserIds.length) {
    conditions.push(`applicant_feishu_user_id in (${feishuUserIds.map(() => '?').join(', ')})`)
    params.push(...feishuUserIds)
  }
  if (instanceCodes.length) {
    conditions.push(`instance_code in (${instanceCodes.map(() => '?').join(', ')})`)
    params.push(...instanceCodes)
  }
  return conditions.length ? { sql: conditions.join(' or '), params } : null
}

export { APPLY_CONFIRMATION, EXPENSES_SNAPSHOT_MAX_ATTEMPTS, EXPENSES_SNAPSHOT_RETRY_DELAY_MS, EXPENSES_QUARANTINE_ROOT_NAME, ACCOUNT_ERASURE_TERMINAL_ROOT_NAME, EXPENSES_QUARANTINE_JOURNAL_NAME, EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION, EXPENSES_QUARANTINE_JOURNAL_RECEIPT_ACCOUNT_SCHEMA_VERSION, EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION, EXPENSES_JOURNAL_ENVELOPE_MAGIC, EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE, EXPENSES_JOURNAL_SLOT_HEADER_SIZE, EXPENSES_JOURNAL_MIN_SLOT_SIZE, TERMINAL_ENTRY_PREFIX, TERMINAL_OPERATION_PREFIX, REMOVING_OPERATION_PREFIX, TERMINAL_MARKER_PREFIX, ACCOUNT_ERASURE_CHECKPOINT_NAME, ACCOUNT_ERASURE_CHECKPOINT_LEGACY_SCHEMA_VERSION, ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION, ACCOUNT_ERASURE_PHASES, accountErasureCheckpointExpectations, FINAL_ENTRY_MUTATION_PROGRAM, repoRoot, nowStamp, withPrivateCreationUmask, defaultSqlitePath, sqliteTableExists, PLATFORM_ERASURE_SCHEMA, FORMDESK_ERASURE_SCHEMA, SEAL_ERASURE_SCHEMA, LABEL_ERASURE_SCHEMA, assertSqliteErasureSchema, openSqlite, EXPENSES_CORE_SCHEMA, assertExpensesCoreSchema, scalar, runTransaction, ExpensesRollbackConfirmedError, ExpensesRecoveryRequiredError, ExpensesPostCommitCleanupRequiredError, runExpensesDeletionTransaction, likePattern, sqliteLiteral, tombstoneUserId, targetSnapshotFingerprint, readTargetBackup, assertTargetMatchesInitialBackup, scrubIdentityJsonText, updateIdentityJsonRows, expensesStorageFileStatus, sameStoredPathSet, snapshotAttemptPath, waitBeforeExpensesSnapshotRetry, sqliteRowsForFingerprint, expensesFeishuEventSelector }

function tuplePredicate(columns, tuples) {
  if (!tuples.length) return { params: [], sql: '0' }
  return {
    params: tuples.flatMap((tuple) => tuple),
    sql: tuples.map(() => `(${columns.map((column) => `${column} = ?`).join(' and ')})`).join(' or '),
  }
}

export { tuplePredicate }
