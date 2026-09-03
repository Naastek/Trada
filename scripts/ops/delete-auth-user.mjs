#!/usr/bin/env node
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

const APPLY_CONFIRMATION = '完全删除'
const FAPIAO_SNAPSHOT_MAX_ATTEMPTS = 3
const FAPIAO_SNAPSHOT_RETRY_DELAY_MS = 50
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
  'fapiaorule',
  'seal',
  'formdesk',
  'stoka',
  'platform',
])
const STOKA_USER_REFERENCE_CONTRACT = Object.freeze([
  'public.actual_pickups.cancelled_by:YES:NO ACTION',
  'public.actual_pickups.created_by:YES:NO ACTION',
  'public.allocations.adjusted_by:YES:NO ACTION',
  'public.backup_files.created_by:YES:NO ACTION',
  'public.calculation_runs.triggered_by:YES:NO ACTION',
  'public.customer_plan_split_templates.created_by:YES:NO ACTION',
  'public.customer_plans.created_by:YES:NO ACTION',
  'public.feishu_bitable_settings.updated_by:YES:NO ACTION',
  'public.feishu_bitable_sync_runs.triggered_by:YES:NO ACTION',
  'public.inventory_import_previews.actor_id:NO:CASCADE',
  'public.inventory_import_templates.created_by:YES:NO ACTION',
  'public.inventory_snapshots.operator_id:YES:NO ACTION',
  'public.operation_logs.user_id:YES:NO ACTION',
  'public.platform_session_reauth_blocks.stoka_user_id:NO:NO ACTION',
  'public.restore_jobs.requested_by:YES:NO ACTION',
  'public.shipment_import_mappings.updated_by:YES:NO ACTION',
  'public.shipment_schedule_previews.actor_id:NO:CASCADE',
  'public.shipment_schedule_snapshots.confirmed_by:YES:NO ACTION',
  'public.shipments.inventory_entered_by:YES:NO ACTION',
  'public.shipments.inventory_reminder_notified_by:YES:NO ACTION',
  'public.user_customer_scopes.user_id:NO:CASCADE',
  'public.user_default_managed_customers.user_id:NO:CASCADE',
  'public.user_permission_overrides.user_id:NO:CASCADE',
  'public.user_preferences.user_id:NO:CASCADE',
])
const STOKA_ERASURE_SUMMARY_KEYS = Object.freeze([
  'actual_pickups_cancelled_by',
  'actual_pickups_created_by',
  'alerts_owner',
  'allocations_adjusted_by',
  'backup_files_created_by',
  'calculation_runs_triggered_by',
  'customer_plan_split_templates_created_by',
  'customer_plans_created_by',
  'feishu_bitable_settings_updated_by',
  'feishu_bitable_sync_runs_triggered_by',
  'inventory_import_previews',
  'inventory_import_templates_created_by',
  'inventory_snapshots_operator_id',
  'operation_logs',
  'platform_session_reauth_blocks',
  'restore_jobs_requested_by',
  'shipment_import_mappings_updated_by',
  'shipment_schedule_previews',
  'shipment_schedule_snapshots_confirmed_by',
  'shipments_inventory_entered_by',
  'shipments_inventory_reminder_notified_by',
  'shortages_owner',
  'user_customer_scopes',
  'user_default_managed_customers',
  'user_permission_overrides',
  'user_preferences',
  'users',
])

let finalEntryMutationRuntimeVerified = false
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
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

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

function assertCreatedPrivateSingleLinkFile(filePath, label) {
  const created = inspectExpensesRegularFileNoFollow(filePath, label)
  if ((created.identity.mode & 0o077n) !== 0n || created.identity.nlink !== 1n) {
    throw new Error(`${label} was not created as a private single-link file`)
  }
  return created
}

function normalizeAuthUserId(authUserId) {
  const normalized = String(authUserId ?? '').trim()
  if (!normalized) {
    throw new Error('--auth-user-id is required')
  }
  if (!normalized.startsWith('auth-user-')) {
    throw new Error('--auth-user-id must start with auth-user-')
  }
  return normalized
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

const FAPIAO_ERASURE_SCHEMA = Object.freeze({
  fapiaorule_audit_logs: ['id', 'actor_auth_user_id', 'actor_display_name'],
  fapiaorule_rule_backups: ['id', 'actor_auth_user_id', 'actor_display_name'],
  fapiaorule_settings: ['key', 'updated_by_auth_user_id'],
  fapiaorule_batches: ['id', 'owner_auth_user_id'],
  fapiaorule_batch_items: ['id', 'batch_id', 'stored_path'],
  fapiaorule_exceptions: ['id', 'batch_id', 'resolved_by'],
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

class FapiaoPostCommitCleanupRequiredError extends Error {
  constructor(cause) {
    super(
      'Fapiao database committed but file cleanup requires recovery; ' +
      'the Fapiao phase was not checkpointed and no later App phase was started',
      { cause },
    )
    this.name = 'FapiaoPostCommitCleanupRequiredError'
    this.recoveryRequired = true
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

function pgLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function sqliteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function stokaAuthSqlExpression(authUserId) {
  return authUserId ? pgLiteral(normalizeAuthUserId(authUserId)) : ":'auth_user_id'"
}

export function pseudonymizedAuthUserId(authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  return `auth-user-deleted-${digest}`
}

function tombstoneUserId(authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const digest = createHash('sha256').update(`formdesk:${normalized}`).digest('hex').slice(0, 16)
  return `deleted-user-${digest}`
}

function stokaPseudonymSqlExpression(authUserId) {
  return authUserId ? pgLiteral(pseudonymizedAuthUserId(authUserId)) : ":'pseudonym_auth_user_id'"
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

function platformTargetSnapshot(db, normalized) {
  return {
    accounts: sqliteRowsForFingerprint(db, 'select * from shared_accounts where id = ? order by id', [normalized]),
    sessions: sqliteRowsForFingerprint(db, 'select * from shared_sessions where account_id = ? order by id', [normalized]),
    grants: sqliteRowsForFingerprint(
      db,
      'select * from module_grants where account_id = ? order by module_key',
      [normalized],
    ),
    debugSessions: sqliteRowsForFingerprint(
      db,
      `select * from permission_debug_sessions
       where actor_account_id = ? or target_account_id = ? order by id`,
      [normalized, normalized],
    ),
    auditLogs: sqliteRowsForFingerprint(
      db,
      `select * from platform_audit_logs
       where actor_account_id = ? or target_account_id = ? or detail_json like ? order by id`,
      [normalized, normalized, likePattern(normalized)],
    ),
  }
}

function platformTargetIsErased(db, normalized) {
  return Object.values(platformTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

function platformSummaryFromSnapshot(snapshot) {
  return {
    sharedAccounts: snapshot.accounts.length,
    sharedSessions: snapshot.sessions.length,
    moduleGrants: snapshot.grants.length,
    permissionDebugSessions: snapshot.debugSessions.length,
    platformAuditLogs: snapshot.auditLogs.length,
  }
}

export function purgePlatformSqlite({
  sqlitePath,
  authUserId,
  apply = false,
  metadataBackupPath = null,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'PassAuth',
    readOnly: !apply,
    schema: PLATFORM_ERASURE_SCHEMA,
  })

  try {
    let targetSnapshot = platformTargetSnapshot(db, normalized)
    let summary = platformSummaryFromSnapshot(targetSnapshot)

    if (!apply) return summary

    runTransaction(db, () => {
      const backupSnapshot = readTargetBackup({
        backupPath: metadataBackupPath,
        databaseIdentity: 'PassAuth',
        schema: PLATFORM_ERASURE_SCHEMA,
        snapshot: (backup) => platformTargetSnapshot(backup, normalized),
      })
      targetSnapshot = platformTargetSnapshot(db, normalized)
      summary = platformSummaryFromSnapshot(backupSnapshot)
      if (
        targetSnapshotFingerprint('passauth-target-v1', targetSnapshot) !==
        targetSnapshotFingerprint('passauth-target-v1', backupSnapshot)
      ) {
        if (platformTargetIsErased(db, normalized)) return
        throw new Error('PassAuth target changed after the initial backup set; refusing account deletion')
      }
      const accounts = targetSnapshot.accounts
      updateIdentityJsonRows(db, {
        authUserId: normalized,
        displayNames: accounts.map((row) => row.display_name),
        jsonColumn: 'detail_json',
        localUserIds: [],
        pseudonym,
        rows: targetSnapshot.auditLogs,
        tableName: 'platform_audit_logs',
        usernames: accounts.map((row) => row.username),
      })
      db.prepare(
        `update platform_audit_logs
         set actor_account_id = case when actor_account_id = ? then ? else actor_account_id end,
             target_account_id = case when target_account_id = ? then ? else target_account_id end
         where actor_account_id = ?
            or target_account_id = ?
            or detail_json like ?`,
      ).run(normalized, pseudonym, normalized, pseudonym, normalized, normalized, likePattern(normalized))
      db.prepare(
        `delete from permission_debug_sessions
         where actor_account_id = ? or target_account_id = ?`,
      ).run(normalized, normalized)
      db.prepare('delete from shared_sessions where account_id = ?').run(normalized)
      db.prepare('delete from module_grants where account_id = ?').run(normalized)
      db.prepare('delete from shared_accounts where id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

export function freezePlatformAccountForDeletion({ sqlitePath, authUserId }) {
  const normalized = normalizeAuthUserId(authUserId)
  const db = openSqlite(sqlitePath)

  try {
    const account = db.prepare('select status from shared_accounts where id = ?').get(normalized)
    if (!account) return { sharedAccounts: 0, previousStatus: null, revokedSessions: 0 }

    let revokedSessions = 0
    runTransaction(db, () => {
      db.prepare(
        "update shared_accounts set status = 'disabled', updated_at = datetime('now') where id = ?",
      ).run(normalized)
      if (sqliteTableExists(db, 'shared_sessions')) {
        revokedSessions = Number(
          db.prepare(
            "update shared_sessions set revoked_at = datetime('now') where account_id = ? and revoked_at is null",
          ).run(normalized).changes,
        )
      }
    })

    return { sharedAccounts: 1, previousStatus: account.status, revokedSessions }
  } finally {
    db.close()
  }
}

function parseStringArray(value) {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : []
  } catch {
    return []
  }
}

function formdeskTargetSnapshot(db, normalized) {
  const users = sqliteRowsForFingerprint(
    db,
    'select * from users where auth_user_id = ? order by id',
    [normalized],
  )
  const userIds = users.map((row) => row.id)
  const userIdSet = new Set(userIds)
  const byUserIds = (tableName, orderBy = 'rowid') => userIds.length
    ? sqliteRowsForFingerprint(
      db,
      `select * from ${tableName} where user_id in (${userIds.map(() => '?').join(', ')}) order by ${orderBy}`,
      userIds,
    )
    : []
  const auditByTarget = (tableName) => sqliteRowsForFingerprint(
    db,
    `select * from ${tableName}
     where actor_auth_user_id = ? or target_auth_user_id = ?${
       userIds.length ? ` or target_user_id in (${userIds.map(() => '?').join(', ')})` : ''
     } order by id`,
    [normalized, normalized, ...userIds],
  )
  const visibilityConfigurations = sqliteRowsForFingerprint(
    db,
    'select * from master_data_visibility_configurations order by resource_type, record_id',
  ).filter((row) => parseStringArray(row.user_ids).some((userId) => userIdSet.has(userId)))
  const visibilityAuditLogs = sqliteRowsForFingerprint(
    db,
    'select * from master_data_visibility_audit_logs order by id',
  ).filter((row) => (
    row.actor_auth_user_id === normalized ||
    parseStringArray(row.old_user_ids).some((userId) => userIdSet.has(userId)) ||
    parseStringArray(row.new_user_ids).some((userId) => userIdSet.has(userId))
  ))
  return {
    users,
    userSessions: byUserIds('user_sessions', 'id'),
    userCustomerPermissions: byUserIds('user_customer_permissions', 'customer_id'),
    userPermissionOverrides: byUserIds('user_permission_overrides', 'permission_key'),
    visibilityConfigurations,
    visibilityAuditLogs,
    customerPermissionAuditLogs: auditByTarget('customer_permission_audit_logs'),
    permissionAuditLogs: auditByTarget('formdesk_permission_audit_logs'),
    signingPresets: byUserIds('signing_presets', 'id'),
    customersWithCreator: userIds.length
      ? sqliteRowsForFingerprint(
        db,
        `select * from customers where created_by_user_id in (${userIds.map(() => '?').join(', ')}) order by id`,
        userIds,
      )
      : [],
  }
}

function formdeskSummaryFromSnapshot(snapshot) {
  return {
    users: snapshot.users.length,
    userSessions: snapshot.userSessions.length,
    userCustomerPermissions: snapshot.userCustomerPermissions.length,
    userPermissionOverrides: snapshot.userPermissionOverrides.length,
    masterDataVisibilityConfigurations: snapshot.visibilityConfigurations.length,
    masterDataVisibilityAuditLogs: snapshot.visibilityAuditLogs.length,
    signingPresets: snapshot.signingPresets.length,
    customersWithCreator: snapshot.customersWithCreator.length,
    customerPermissionAuditLogs: snapshot.customerPermissionAuditLogs.length,
    formdeskPermissionAuditLogs: snapshot.permissionAuditLogs.length,
  }
}

function formdeskTargetIsErased(db, normalized) {
  return Object.values(formdeskTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

function replaceFormdeskAuditUserIds(value, targetUserIds, replacement) {
  return JSON.stringify(parseStringArray(value).map((userId) => (
    targetUserIds.has(userId) ? replacement : userId
  )))
}

export function purgeFormdeskSqlite({
  sqlitePath,
  authUserId,
  apply = false,
  metadataBackupPath = null,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const deletedUserId = tombstoneUserId(normalized)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'FormDesk',
    readOnly: !apply,
    schema: FORMDESK_ERASURE_SCHEMA,
  })

  try {
    let targetSnapshot = formdeskTargetSnapshot(db, normalized)
    let summary = formdeskSummaryFromSnapshot(targetSnapshot)

    if (!apply) return summary

    runTransaction(db, () => {
      const backupSnapshot = readTargetBackup({
        backupPath: metadataBackupPath,
        databaseIdentity: 'FormDesk',
        schema: FORMDESK_ERASURE_SCHEMA,
        snapshot: (backup) => formdeskTargetSnapshot(backup, normalized),
      })
      targetSnapshot = formdeskTargetSnapshot(db, normalized)
      summary = formdeskSummaryFromSnapshot(backupSnapshot)
      if (
        targetSnapshotFingerprint('formdesk-target-v1', targetSnapshot) !==
        targetSnapshotFingerprint('formdesk-target-v1', backupSnapshot)
      ) {
        if (formdeskTargetIsErased(db, normalized)) return
        throw new Error('FormDesk target changed after the initial backup set; refusing account deletion')
      }
      const targetUserIds = new Set(targetSnapshot.users.map((row) => row.id))
      if (summary.customerPermissionAuditLogs > 0 || summary.formdeskPermissionAuditLogs > 0) {
        db.prepare(
          `insert into users (
            id, username, role, name, auth_user_id, password_hash, created_at, updated_at
          ) values (?, ?, 'deleted', '已删除账号', null, '', datetime('now'), datetime('now'))
          on conflict(id) do nothing`,
        ).run(deletedUserId, deletedUserId)
      }
      const updateVisibilityConfiguration = db.prepare(
        `update master_data_visibility_configurations
         set user_ids = ? where resource_type = ? and record_id = ?`,
      )
      for (const row of targetSnapshot.visibilityConfigurations) {
        updateVisibilityConfiguration.run(
          JSON.stringify(parseStringArray(row.user_ids).filter((userId) => !targetUserIds.has(userId))),
          row.resource_type,
          row.record_id,
        )
      }
      const updateVisibilityAudit = db.prepare(
        `update master_data_visibility_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
             old_user_ids = ?, new_user_ids = ?
         where id = ?`,
      )
      for (const row of targetSnapshot.visibilityAuditLogs) {
        updateVisibilityAudit.run(
          normalized,
          pseudonym,
          normalized,
          normalized,
          replaceFormdeskAuditUserIds(row.old_user_ids, targetUserIds, deletedUserId),
          replaceFormdeskAuditUserIds(row.new_user_ids, targetUserIds, deletedUserId),
          row.id,
        )
      }
      db.prepare(
        `update customer_permission_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
             target_auth_user_id = case when target_auth_user_id = ? then ? else target_auth_user_id end,
             target_user_id = case
               when target_user_id in (select id from users where auth_user_id = ?) then ?
               else target_user_id
             end
         where actor_auth_user_id = ?
            or target_auth_user_id = ?
            or target_user_id in (select id from users where auth_user_id = ?)`,
      ).run(
        normalized,
        pseudonym,
        normalized,
        normalized,
        normalized,
        pseudonym,
        normalized,
        deletedUserId,
        normalized,
        normalized,
        normalized,
      )
      db.prepare(
        `update formdesk_permission_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
             target_auth_user_id = case when target_auth_user_id = ? then ? else target_auth_user_id end,
             target_user_id = case
               when target_user_id in (select id from users where auth_user_id = ?) then ?
               else target_user_id
             end
         where actor_auth_user_id = ?
            or target_auth_user_id = ?
            or target_user_id in (select id from users where auth_user_id = ?)`,
      ).run(
        normalized,
        pseudonym,
        normalized,
        normalized,
        normalized,
        pseudonym,
        normalized,
        deletedUserId,
        normalized,
        normalized,
        normalized,
      )
      db.prepare(
        `delete from signing_presets
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `update customers
         set created_by_user_id = ''
         where created_by_user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_sessions
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_customer_permissions
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from user_permission_overrides
         where user_id in (select id from users where auth_user_id = ?)`,
      ).run(normalized)
      db.prepare('delete from users where auth_user_id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

function tuplePredicate(columns, tuples) {
  if (!tuples.length) return { params: [], sql: '0' }
  return {
    params: tuples.flatMap((tuple) => tuple),
    sql: tuples.map(() => `(${columns.map((column) => `${column} = ?`).join(' and ')})`).join(' or '),
  }
}

function sealTargetSnapshot(db, normalized) {
  const profiles = sqliteRowsForFingerprint(
    db,
    'select * from seal_profiles where auth_user_id = ? order by auth_user_id',
    [normalized],
  )
  const cases = sqliteRowsForFingerprint(
    db,
    'select * from seal_cases where operator_auth_user_id = ? order by id',
    [normalized],
  )
  const caseIds = cases.map((row) => row.id)
  const identityLinks = sqliteRowsForFingerprint(
    db,
    'select * from seal_feishu_identity_links where auth_user_id = ? order by id',
    [normalized],
  )
  const feishuIdentity = tuplePredicate(
    ['connection_id', 'applicant_feishu_user_id'],
    identityLinks.map((row) => [row.connection_id, row.feishu_user_id]),
  )
  const approvalBatches = sqliteRowsForFingerprint(
    db,
    `select * from seal_feishu_approval_batches
     where operator_auth_user_id = ? or (${feishuIdentity.sql}) order by id`,
    [normalized, ...feishuIdentity.params],
  )
  const eventIdentityTuples = [
    ...identityLinks.map((row) => [row.connection_id, row.feishu_user_id]),
    ...approvalBatches.map((row) => [row.connection_id, row.applicant_feishu_user_id]),
  ]
  const eventBatchTuples = approvalBatches.map((row) => [row.connection_id, row.instance_code])
  const eventIdentity = tuplePredicate(
    ['connection_id', 'applicant_feishu_user_id'],
    eventIdentityTuples,
  )
  const eventBatch = tuplePredicate(['connection_id', 'instance_code'], eventBatchTuples)
  return {
    profiles,
    permissionOverrides: sqliteRowsForFingerprint(
      db,
      'select * from seal_permission_overrides where auth_user_id = ? order by permission_key',
      [normalized],
    ),
    cases,
    caseFtsRows: caseIds.length
      ? sqliteRowsForFingerprint(
        db,
        `select rowid, * from seal_cases_fts
         where case_id in (${caseIds.map(() => '?').join(', ')}) order by rowid`,
        caseIds,
      )
      : [],
    caseGrants: sqliteRowsForFingerprint(
      db,
      'select * from seal_case_grants where grantee_auth_user_id = ? order by id',
      [normalized],
    ),
    assetVersions: sqliteRowsForFingerprint(
      db,
      'select * from seal_asset_versions where owner_auth_user_id = ? order by id',
      [normalized],
    ),
    auditLogs: sqliteRowsForFingerprint(
      db,
      `select * from seal_audit_logs
       where actor_auth_user_id = ? or detail_json like ? order by id`,
      [normalized, likePattern(normalized)],
    ),
    feishuIdentityLinks: identityLinks,
    feishuConnectionDrafts: sqliteRowsForFingerprint(
      db,
      'select * from seal_feishu_connection_drafts where auth_user_id = ? order by auth_user_id',
      [normalized],
    ),
    feishuConnectionsUpdatedBy: sqliteRowsForFingerprint(
      db,
      'select * from seal_feishu_connections where updated_by_auth_user_id = ? order by id',
      [normalized],
    ),
    feishuMappingsUpdatedBy: sqliteRowsForFingerprint(
      db,
      'select * from seal_feishu_connection_mappings where updated_by_auth_user_id = ? order by connection_id',
      [normalized],
    ),
    feishuApprovalBatches: approvalBatches,
    feishuEvents: sqliteRowsForFingerprint(
      db,
      `select * from seal_feishu_events
       where (${eventIdentity.sql}) or (${eventBatch.sql}) order by id`,
      [...eventIdentity.params, ...eventBatch.params],
    ),
  }
}

function sealSummaryFromSnapshot(snapshot) {
  return {
    profiles: snapshot.profiles.length,
    permissionOverrides: snapshot.permissionOverrides.length,
    cases: snapshot.cases.length,
    caseFtsRows: snapshot.caseFtsRows.length,
    caseGrants: snapshot.caseGrants.length,
    assetVersions: snapshot.assetVersions.length,
    auditLogs: snapshot.auditLogs.length,
    feishuIdentityLinks: snapshot.feishuIdentityLinks.length,
    feishuConnectionDrafts: snapshot.feishuConnectionDrafts.length,
    feishuConnectionsUpdatedBy: snapshot.feishuConnectionsUpdatedBy.length,
    feishuMappingsUpdatedBy: snapshot.feishuMappingsUpdatedBy.length,
    feishuApprovalBatches: snapshot.feishuApprovalBatches.length,
    feishuEvents: snapshot.feishuEvents.length,
  }
}

function sealTargetIsErased(db, normalized) {
  return Object.values(sealTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

export function purgeSealSqlite({
  sqlitePath,
  authUserId,
  apply = false,
  metadataBackupPath = null,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'Seal',
    readOnly: !apply,
    schema: SEAL_ERASURE_SCHEMA,
  })

  try {
    let targetSnapshot = sealTargetSnapshot(db, normalized)
    let summary = sealSummaryFromSnapshot(targetSnapshot)
    if (!apply) return summary

    runTransaction(db, () => {
      const backupSnapshot = readTargetBackup({
        backupPath: metadataBackupPath,
        databaseIdentity: 'Seal',
        schema: SEAL_ERASURE_SCHEMA,
        snapshot: (backup) => sealTargetSnapshot(backup, normalized),
      })
      targetSnapshot = sealTargetSnapshot(db, normalized)
      summary = sealSummaryFromSnapshot(backupSnapshot)
      if (
        targetSnapshotFingerprint('seal-target-v1', targetSnapshot) !==
        targetSnapshotFingerprint('seal-target-v1', backupSnapshot)
      ) {
        if (sealTargetIsErased(db, normalized)) return
        throw new Error('Seal target changed after the initial backup set; refusing account deletion')
      }

      const profiles = targetSnapshot.profiles
      updateIdentityJsonRows(db, {
        authUserId: normalized,
        displayNames: profiles.map((row) => row.display_name),
        jsonColumn: 'detail_json',
        localUserIds: [],
        pseudonym,
        rows: targetSnapshot.auditLogs,
        tableName: 'seal_audit_logs',
        usernames: profiles.map((row) => row.username),
      })
      db.prepare(
        `update seal_audit_logs
         set actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
             actor_username = case when actor_auth_user_id = ? then '' else actor_username end,
             actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end
         where actor_auth_user_id = ? or detail_json like ?`,
      ).run(normalized, pseudonym, normalized, normalized, normalized, likePattern(normalized))
      db.prepare(
        `update seal_cases
         set operator_auth_user_id = ?, operator_username = '', operator_display_name = '已删除账号',
             updated_at = datetime('now')
         where operator_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      const replaceFts = db.prepare(
        `insert into seal_cases_fts(
          case_id, title, seal_reason, operator, source_file_name, asset_names, content
        ) values(?, ?, ?, '已删除账号', ?, ?, ?)`,
      )
      for (const row of targetSnapshot.caseFtsRows) {
        db.prepare('delete from seal_cases_fts where rowid = ?').run(row.rowid)
        replaceFts.run(
          row.case_id,
          row.title,
          row.seal_reason,
          row.source_file_name,
          row.asset_names,
          row.content,
        )
      }
      db.prepare('delete from seal_case_grants where grantee_auth_user_id = ?').run(normalized)
      db.prepare(
        'update seal_asset_versions set owner_auth_user_id = ? where owner_auth_user_id = ?',
      ).run(pseudonym, normalized)
      db.prepare(
        'update seal_feishu_connections set updated_by_auth_user_id = ? where updated_by_auth_user_id = ?',
      ).run(pseudonym, normalized)
      db.prepare(
        `update seal_feishu_connection_mappings
         set updated_by_auth_user_id = ? where updated_by_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      for (const row of targetSnapshot.feishuEvents) {
        db.prepare('delete from seal_feishu_events where id = ?').run(row.id)
      }
      for (const row of targetSnapshot.feishuApprovalBatches) {
        db.prepare('delete from seal_feishu_approval_batches where id = ?').run(row.id)
      }
      db.prepare('delete from seal_feishu_identity_links where auth_user_id = ?').run(normalized)
      db.prepare('delete from seal_feishu_connection_drafts where auth_user_id = ?').run(normalized)
      db.prepare('delete from seal_permission_overrides where auth_user_id = ?').run(normalized)
      db.prepare('delete from seal_profiles where auth_user_id = ?').run(normalized)
    })

    return summary
  } finally {
    db.close()
  }
}

function fapiaoStorageFileStatus(storageDir, storedPath) {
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

function isRemovableFapiaoStorageFile(status) {
  return status === 'removable'
}

function assertFapiaoStoragePathsSafe(storageDir, storedPaths, statuses) {
  const unsafePaths = new Set(
    storedPaths.filter((_storedPath, index) => statuses[index] === 'unsafe'),
  )
  if (!unsafePaths.size) return

  throw new Error(
    `Refusing Fapiao deletion: ${unsafePaths.size} stored file path(s) are outside or cannot be resolved under ` +
    `the selected storage root (${path.resolve(storageDir)}). Verify the deployment layout and pass ` +
    '--fapiaorule-storage-dir <path>.',
  )
}

function backedUpFapiaoFileHashes(backupPath) {
  if (!backupPath) return new Map()

  const backup = new DatabaseSync(backupPath, { readOnly: true })
  try {
    const quickCheck = String(Object.values(backup.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    if (quickCheck !== 'ok') {
      throw new Error(`Fapiao file backup verification failed for ${backupPath}`)
    }
    if (!sqliteTableExists(backup, 'fapiaorule_deleted_batch_files')) {
      throw new Error(`Fapiao file backup is missing its required table: ${backupPath}`)
    }
    return new Map(
      backup.prepare(
        'select stored_path, content from fapiaorule_deleted_batch_files order by stored_path',
      ).all().map((row) => [
        row.stored_path,
        createHash('sha256').update(row.content).digest('hex'),
      ]),
    )
  } finally {
    backup.close()
  }
}

function assertCurrentFapiaoBatchFilesBackedUp(
  storageDir,
  storedPaths,
  backupPath,
  { allowSanitizedMarker = false } = {},
) {
  const fileStatuses = storedPaths.map((storedPath) => fapiaoStorageFileStatus(storageDir, storedPath))
  assertFapiaoStoragePathsSafe(storageDir, storedPaths, fileStatuses)
  const backupHashes = backedUpFapiaoFileHashes(backupPath)

  for (const storedPath of new Set(storedPaths)) {
    if (fapiaoStorageFileStatus(storageDir, storedPath) !== 'removable') continue

    const backupHash = backupHashes.get(storedPath)
    if (!backupHash) {
      throw new Error(
        `Refusing Fapiao deletion: current file was not captured in the verified deletion backup: ${storedPath}`,
      )
    }
    const currentHash = createHash('sha256').update(readFileSync(storedPath)).digest('hex')
    if (
      currentHash !== backupHash &&
      !(allowSanitizedMarker && currentHash === expensesTerminalMarkerHash())
    ) {
      throw new Error(
        `Refusing Fapiao deletion: current file does not match the verified deletion backup: ${storedPath}`,
      )
    }
  }

  return backupHashes
}

function removeFapiaoBatchFiles(
  storageDir,
  storedPaths,
  backupHashes,
  { beforeStorageMutation } = {},
) {
  for (const storedPath of new Set(storedPaths)) {
    const status = fapiaoStorageFileStatus(storageDir, storedPath)
    if (status === 'missing') continue
    if (status !== 'removable') {
      throw new Error(
        `Refusing Fapiao metadata deletion because a stored file is no longer a safe regular file: ${storedPath}`,
      )
    }

    const backupHash = backupHashes.get(storedPath)
    if (!backupHash) {
      throw new Error(
        `Refusing Fapiao metadata deletion because a stored file was not captured in the deletion backup: ${storedPath}`,
      )
    }
    const currentHash = createHash('sha256').update(readFileSync(storedPath)).digest('hex')
    if (currentHash !== backupHash && currentHash !== expensesTerminalMarkerHash()) {
      throw new Error(
        `Refusing Fapiao metadata deletion because a stored file changed after the deletion backup: ${storedPath}`,
      )
    }

    terminallyEraseVerifiedFile({
      beforeStorageMutation,
      expectedHash: backupHash,
      filePath: storedPath,
      label: 'Fapiao managed batch file',
      storageDir,
    })
    if (fapiaoStorageFileStatus(storageDir, storedPath) !== 'missing') {
      throw new Error(`Refusing Fapiao metadata deletion because a stored file still exists: ${storedPath}`)
    }
  }

  return []
}

export function backupFapiaoBatchFiles({ sqlitePath, storageDir = path.join(path.dirname(sqlitePath), 'uploads'), authUserId, backupPath }) {
  const normalized = normalizeAuthUserId(authUserId)
  const source = openSqlite(sqlitePath, {
    databaseIdentity: 'Fapiao',
    readOnly: true,
    schema: FAPIAO_ERASURE_SCHEMA,
  })
  let storedPaths
  try {
    if (!sqliteTableExists(source, 'fapiaorule_batches') || !sqliteTableExists(source, 'fapiaorule_batch_items')) {
      return null
    }
    storedPaths = source.prepare(
      `select distinct stored_path
       from fapiaorule_batch_items
       where batch_id in (
         select id from fapiaorule_batches where owner_auth_user_id = ?
       )`,
    ).all(normalized).map((row) => row.stored_path)
  } finally {
    source.close()
  }

  const statuses = storedPaths.map((storedPath) => fapiaoStorageFileStatus(storageDir, storedPath))
  assertFapiaoStoragePathsSafe(storageDir, storedPaths, statuses)
  const files = storedPaths.filter((_storedPath, index) => statuses[index] === 'removable')
  if (!files.length) return null

  withPrivateCreationUmask(() => {
    const backup = new DatabaseSync(backupPath)
    try {
      backup.exec(`
        pragma journal_mode = delete;
        create table fapiaorule_deleted_batch_files (
          stored_path text primary key,
          content blob not null
        );
      `)
      const insert = backup.prepare('insert into fapiaorule_deleted_batch_files (stored_path, content) values (?, ?)')
      for (const storedPath of files) {
        if (fapiaoStorageFileStatus(storageDir, storedPath) !== 'removable') {
          throw new Error(`Fapiao storage file changed while backing up: ${storedPath}`)
        }
        insert.run(storedPath, readFileSync(storedPath))
      }
    } finally {
      backup.close()
    }
  })

  assertCreatedPrivateSingleLinkFile(backupPath, 'Fapiao file backup')
  const verified = new DatabaseSync(backupPath, { readOnly: true })
  let quickCheck
  try {
    quickCheck = String(Object.values(verified.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    const table = verified
      .prepare("select name from sqlite_master where type = 'table' and name = 'fapiaorule_deleted_batch_files'")
      .get()
    const backedUpFiles = scalar(verified, 'select count(*) as value from fapiaorule_deleted_batch_files')
    if (quickCheck !== 'ok' || !table || backedUpFiles !== files.length) {
      throw new Error(`Fapiao file backup verification failed for ${backupPath}`)
    }
  } finally {
    verified.close()
  }

  return {
    path: backupPath,
    sizeBytes: statSync(backupPath).size,
    sha256: createHash('sha256').update(readFileSync(backupPath)).digest('hex'),
    quickCheck,
  }
}

function fapiaoOwnedStoredPaths(sqlitePath, authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'Fapiao snapshot',
    readOnly: true,
    schema: FAPIAO_ERASURE_SCHEMA,
  })

  try {
    if (!sqliteTableExists(db, 'fapiaorule_batches') || !sqliteTableExists(db, 'fapiaorule_batch_items')) {
      return []
    }
    return [...new Set(db.prepare(
      `select stored_path
       from fapiaorule_batch_items
       where batch_id in (
         select id from fapiaorule_batches where owner_auth_user_id = ?
       )`,
    ).all(normalized).map((row) => row.stored_path))].sort()
  } finally {
    db.close()
  }
}

function sameStoredPathSet(left, right) {
  return left.length === right.length && left.every((storedPath, index) => storedPath === right[index])
}

function snapshotAttemptPath(basePath, attempt) {
  const absoluteBase = path.resolve(basePath)
  return `${absoluteBase}.attempt-${String(attempt).padStart(2, '0')}-${randomUUID()}`
}

function waitBeforeFapiaoSnapshotRetry() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FAPIAO_SNAPSHOT_RETRY_DELAY_MS)
}

export function backupStableFapiaoSnapshotPair({
  sqlitePath,
  storageDir,
  authUserId,
  sqliteBackupPath,
  fileBackupPath,
  afterMetadataSnapshot,
}) {
  for (let attempt = 1; attempt <= FAPIAO_SNAPSHOT_MAX_ATTEMPTS; attempt += 1) {
    const attemptSqliteBackupPath = snapshotAttemptPath(sqliteBackupPath, attempt)
    const attemptFileBackupPath = snapshotAttemptPath(fileBackupPath, attempt)
    const sqliteBackup = backupSqliteDatabase(sqlitePath, attemptSqliteBackupPath, {
      databaseIdentity: 'fapiaorule',
      requiredTable: 'fapiaorule_audit_logs',
    })
    afterMetadataSnapshot?.({ attempt, sqliteBackupPath: attemptSqliteBackupPath })
    const fileBackup = backupFapiaoBatchFiles({
      sqlitePath,
      storageDir,
      authUserId,
      backupPath: attemptFileBackupPath,
    })
    // Missing metadata references need no file artifact. Re-check after the file scan so a
    // referenced file that appears mid-snapshot keeps the pair unstable and forces a retry.
    const metadataPaths = fapiaoOwnedStoredPaths(sqliteBackup.path, authUserId)
      .filter((storedPath) => isRemovableFapiaoStorageFile(
        fapiaoStorageFileStatus(storageDir, storedPath),
      ))
    const backedUpFilePaths = fileBackup
      ? [...backedUpFapiaoFileHashes(fileBackup.path).keys()].sort()
      : []

    if (sameStoredPathSet(metadataPaths, backedUpFilePaths)) {
      return { sqliteBackup, fileBackup }
    }

    // Every attempt uses a private UUID basename. An unstable attempt is retained for
    // offline exclusive maintenance instead of mutating a final basename again.
    if (attempt < FAPIAO_SNAPSHOT_MAX_ATTEMPTS) waitBeforeFapiaoSnapshotRetry()
  }

  throw new Error(
    `Unable to capture a mutually consistent Fapiao metadata and file backup after ` +
    `${FAPIAO_SNAPSHOT_MAX_ATTEMPTS} attempts; no deletion was started.`,
  )
}

function fapiaoTargetSnapshot(db, normalized) {
  const batches = sqliteRowsForFingerprint(
    db,
    'select * from fapiaorule_batches where owner_auth_user_id = ? order by id',
    [normalized],
  )
  const batchIds = batches.map((row) => row.id)
  return {
    auditLogs: sqliteRowsForFingerprint(
      db,
      'select * from fapiaorule_audit_logs where actor_auth_user_id = ? order by id',
      [normalized],
    ),
    ruleBackups: sqliteRowsForFingerprint(
      db,
      'select * from fapiaorule_rule_backups where actor_auth_user_id = ? order by id',
      [normalized],
    ),
    settings: sqliteRowsForFingerprint(
      db,
      'select * from fapiaorule_settings where updated_by_auth_user_id = ? order by key',
      [normalized],
    ),
    batches,
    batchItems: batchIds.length
      ? sqliteRowsForFingerprint(
        db,
        `select * from fapiaorule_batch_items
         where batch_id in (${batchIds.map(() => '?').join(', ')}) order by id`,
        batchIds,
      )
      : [],
    exceptions: sqliteRowsForFingerprint(
      db,
      `select * from fapiaorule_exceptions
       where resolved_by = ?${batchIds.length
    ? ` or batch_id in (${batchIds.map(() => '?').join(', ')})`
    : ''} order by id`,
      [normalized, ...batchIds],
    ),
  }
}

function fapiaoTargetIsErased(db, normalized) {
  return Object.values(fapiaoTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

function fapiaoSummaryFromSnapshot(snapshot, storageDir) {
  const batchStoredPaths = snapshot.batchItems.map((row) => row.stored_path)
  const fileStatuses = batchStoredPaths.map((storedPath) => fapiaoStorageFileStatus(storageDir, storedPath))
  return {
    auditLogs: snapshot.auditLogs.length,
    ruleBackups: snapshot.ruleBackups.length,
    settings: snapshot.settings.length,
    batches: snapshot.batches.length,
    batchItems: batchStoredPaths.length,
    batchFiles: new Set(batchStoredPaths).size,
    removableBatchFiles: new Set(
      batchStoredPaths.filter((storedPath, index) => isRemovableFapiaoStorageFile(fileStatuses[index])),
    ).size,
    skippedBatchFiles: new Set(
      batchStoredPaths.filter((_storedPath, index) => !isRemovableFapiaoStorageFile(fileStatuses[index])),
    ).size,
    unsafeBatchFiles: new Set(
      batchStoredPaths.filter((_storedPath, index) => fileStatuses[index] === 'unsafe'),
    ).size,
    exceptions: snapshot.exceptions.length,
  }
}

function inspectFapiaoDeletion(db, storageDir, normalized) {
  const targetSnapshot = fapiaoTargetSnapshot(db, normalized)
  const batchStoredPaths = targetSnapshot.batchItems.map((row) => row.stored_path)
  return {
    batchStoredPaths,
    fileStatuses: batchStoredPaths.map((storedPath) => fapiaoStorageFileStatus(storageDir, storedPath)),
    summary: fapiaoSummaryFromSnapshot(targetSnapshot, storageDir),
    targetSnapshot,
  }
}

export function purgeFapiaoSqlite({
  sqlitePath,
  storageDir = path.join(path.dirname(sqlitePath), 'uploads'),
  authUserId,
  apply = false,
  metadataBackupPath = null,
  fileBackupPath = null,
  beforeStorageMutation,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'Fapiao',
    readOnly: !apply,
    schema: FAPIAO_ERASURE_SCHEMA,
  })

  try {
    if (!apply) return inspectFapiaoDeletion(db, storageDir, normalized).summary

    let deletion
    let backupHashes
    runTransaction(db, () => {
      const backupSnapshot = readTargetBackup({
        backupPath: metadataBackupPath,
        databaseIdentity: 'Fapiao',
        schema: FAPIAO_ERASURE_SCHEMA,
        snapshot: (backup) => fapiaoTargetSnapshot(backup, normalized),
      })
      const liveSnapshot = fapiaoTargetSnapshot(db, normalized)
      deletion = {
        batchStoredPaths: backupSnapshot.batchItems.map((row) => row.stored_path),
        summary: fapiaoSummaryFromSnapshot(backupSnapshot, storageDir),
      }
      const targetMatchesBackup = (
        targetSnapshotFingerprint('fapiao-target-v1', liveSnapshot) ===
        targetSnapshotFingerprint('fapiao-target-v1', backupSnapshot)
      )
      if (!targetMatchesBackup && !fapiaoTargetIsErased(db, normalized)) {
        throw new Error('Fapiao target changed after the initial backup set; refusing account deletion')
      }
      const { batchStoredPaths } = deletion
      backupHashes = assertCurrentFapiaoBatchFilesBackedUp(
        storageDir,
        batchStoredPaths,
        fileBackupPath,
        { allowSanitizedMarker: !targetMatchesBackup },
      )
      if (!targetMatchesBackup) return
      db.prepare(
        `update fapiaorule_audit_logs
         set actor_auth_user_id = ?,
             actor_display_name = '已删除账号'
         where actor_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      db.prepare(
        `update fapiaorule_rule_backups
         set actor_auth_user_id = ?, actor_display_name = '已删除账号'
         where actor_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      db.prepare(
        `update fapiaorule_settings
         set updated_by_auth_user_id = ? where updated_by_auth_user_id = ?`,
      ).run(pseudonym, normalized)
      db.prepare(
        `update fapiaorule_exceptions
         set resolved_by = ?
         where resolved_by = ?
           and batch_id not in (select id from fapiaorule_batches where owner_auth_user_id = ?)`,
      ).run(pseudonym, normalized, normalized)
      db.prepare(
        `delete from fapiaorule_exceptions
         where batch_id in (select id from fapiaorule_batches where owner_auth_user_id = ?)`,
      ).run(normalized)
      db.prepare(
        `delete from fapiaorule_batch_items
         where batch_id in (select id from fapiaorule_batches where owner_auth_user_id = ?)`,
      ).run(normalized)
      db.prepare('delete from fapiaorule_batches where owner_auth_user_id = ?').run(normalized)
    })

    let warnings
    try {
      warnings = removeFapiaoBatchFiles(
        storageDir,
        deletion.batchStoredPaths,
        backupHashes,
        { beforeStorageMutation },
      )
    } catch (error) {
      throw new FapiaoPostCommitCleanupRequiredError(error)
    }

    return {
      ...deletion.summary,
      warnings,
      ...(warnings.length ? { recoveryRequired: true } : {}),
    }
  } finally {
    db.close()
  }
}

function expensesStorageFileStatus(storageDir, storedPath) {
  return fapiaoStorageFileStatus(storageDir, storedPath)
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
  }
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
}

function assertExpensesMetadataMatchesBackup(liveDb, metadataBackupPath, storageDir, normalized) {
  if (!metadataBackupPath) {
    throw new Error('Refusing Expenses deletion without a verified metadata backup')
  }
  const backup = openExpensesSqlite(metadataBackupPath, { readOnly: true })
  try {
    const quickCheck = String(Object.values(backup.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    if (quickCheck !== 'ok') throw new Error(`Expenses metadata backup verification failed: ${metadataBackupPath}`)
    const backupSnapshot = expensesTargetSnapshot(backup, normalized)
    const targetMatchesBackup = (
      expensesTargetFingerprint(liveDb, normalized) === expensesTargetFingerprint(backup, normalized)
    )
    if (targetMatchesBackup) return { alreadyCommitted: false, summary: null }
    if (!expensesTargetSnapshotIsEmpty(liveDb, normalized)) {
      throw new Error('Refusing Expenses deletion: live target rows drifted from the verified metadata backup')
    }
    const ownedStoredPaths = [...new Set([
      ...backupSnapshot.batchItems.map((row) => row.stored_path),
      ...backupSnapshot.batchAttachments.map((row) => row.stored_path),
    ])]
    const remainingOwnedUploads = ownedStoredPaths.filter(
      (storedPath) => expensesStorageFileStatus(storageDir, storedPath) !== 'missing',
    )
    if (remainingOwnedUploads.length) {
      throw new Error(
        `Refusing Expenses deletion recovery: ${remainingOwnedUploads.length} orphaned owned upload(s) ` +
        'still exists after the live target metadata disappeared',
      )
    }
    return {
      alreadyCommitted: true,
      summary: inspectExpensesDeletion(backup, storageDir, normalized).summary,
    }
  } finally {
    backup.close()
  }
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
    return new Map(backup.prepare(
      'select stored_path, content from expenses_deleted_batch_files order by stored_path',
    ).all().map((row) => [row.stored_path, createHash('sha256').update(row.content).digest('hex')]))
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

function writeDeleteAuthPrivateFileNoReplace(
  filePath,
  contents,
  { beforeStorageMutation, label, phase } = {},
) {
  const absolutePath = path.resolve(filePath)
  const directory = path.dirname(absolutePath)
  securePrivateDirectory(directory, { label: `${label ?? 'Delete-auth file'} directory` })
  const targetName = path.basename(absolutePath)
  const temporaryName = `.trada-delete-auth-${randomUUID()}.tmp`
  const temporaryPath = path.join(directory, temporaryName)
  const directoryChain = openBoundDirectoryChain(directory, `${label ?? 'Delete-auth file'} directory`)
  let expected
  try {
    expected = createPrivateFileAt(directoryChain, temporaryName, contents)
    beforeStorageMutation?.({
      filePath: absolutePath,
      phase: phase ?? 'before-delete-auth-file-publish',
      temporaryPath,
    })
    runFinalEntryMutation({
      destinationChain: directoryChain,
      destinationName: targetName,
      expected,
      operation: 'rename-verified',
      sourceChain: directoryChain,
      sourceName: temporaryName,
    })
  } finally {
    closeSync(directoryChain.target.fd)
  }
  const published = inspectExpensesRegularFileNoFollow(
    absolutePath,
    label ?? 'Published delete-auth file',
  )
  if (
    published.identity.nlink !== 1n ||
    (published.identity.mode & 0o077n) !== 0n ||
    !finalEntryExpectationMatchesFile(expected, published)
  ) {
    throw new Error(`${label ?? 'Published delete-auth file'} changed after no-replace publication`)
  }
  return published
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

function sanitizeSourceThenCapture({
  beforeStorageMutation,
  destinationChain,
  destinationName,
  expected,
  label,
  sourceChain,
  sourceName,
  sourcePath,
  terminalPath,
}) {
  runFinalEntryMutation({
    destinationChain: sourceChain,
    destinationName: sourceName,
    expected,
    operation: 'sanitize-verified',
    sourceChain,
    sourceName,
  })
  beforeStorageMutation?.({
    filePath: sourcePath,
    phase: 'after-source-sanitize-before-capture',
    terminalPath,
  })
  const sanitized = inspectExpensesRegularFileNoFollow(
    sourcePath,
    `${label} sanitized source`,
  )
  const markerExpected = {
    ...expected,
    digest: expensesTerminalMarkerHash(),
  }
  if (
    !finalEntryExpectationMatchesFile(markerExpected, sanitized) ||
    sanitized.sha256 !== expensesTerminalMarkerHash() ||
    (sanitized.identity.mode & 0o077n) !== 0n
  ) {
    throw new Error(`${label} source basename changed after held-inode sanitization`)
  }
  runFinalEntryMutation({
    destinationChain,
    destinationName,
    expected: markerExpected,
    operation: 'rename-verified',
    sourceChain,
    sourceName,
  })
  return markerExpected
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

function prepareExpensesTerminalNlinkTransition(operation, identity, nextNlink) {
  let changed = false
  for (const record of operation.journal.terminalEntries) {
    if (
      record.dev === identity.dev.toString() &&
      record.ino === identity.ino.toString()
    ) {
      record.pendingNlink = nextNlink.toString()
      changed = true
    }
  }
  if (changed) persistExpensesQuarantineJournal(operation)
}

function settleExpensesTerminalNlinkTransition(operation, identity) {
  let changed = false
  const actualNlink = identity.nlink.toString()
  for (const record of operation.journal.terminalEntries) {
    if (
      record.dev === identity.dev.toString() &&
      record.ino === identity.ino.toString() &&
      record.pendingNlink
    ) {
      if (![record.nlink, record.pendingNlink].includes(actualNlink)) {
        throw new Error('Expenses terminal inode left its durable link-count transition')
      }
      record.nlink = actualNlink
      delete record.pendingNlink
      changed = true
    }
  }
  if (changed) persistExpensesQuarantineJournal(operation)
}

function reserveExpensesTerminalEntry(operation, terminalName, expectedFile, intent) {
  operation.journal.terminalEntries ??= []
  const existing = operation.journal.terminalEntries.find(({ name }) => name === terminalName)
  const record = {
    name: terminalName,
    intent,
    phase: 'reserved',
    ...expensesTerminalIdentityRecord(expectedFile),
  }
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(record)) {
      throw new Error('Expenses terminal entry reservation conflicts with its durable identity')
    }
  } else {
    operation.journal.terminalEntries.push(record)
    operation.journal.terminalEntries.sort((left, right) => left.name.localeCompare(right.name))
    persistExpensesQuarantineJournal(operation)
  }
}

function markExpensesTerminalEntryCaptured(operation, terminalName, expectedPhase) {
  const record = operation.journal.terminalEntries.find(({ name }) => name === terminalName)
  if (!record || record.phase !== 'reserved') {
    throw new Error('Expenses terminal entry has no matching durable reservation')
  }
  const terminalPath = path.join(operation.directory, terminalName)
  const file = inspectExpensesRegularFileNoFollow(
    terminalPath,
    'Expenses captured terminal entry',
  )
  const allowMarker = expectedPhase === 'marker'
  if (
    !expensesTerminalRecordMatchesFile(record, file, { allowMarker }) ||
    (expectedPhase === 'marker' && file.sha256 !== expensesTerminalMarkerHash()) ||
    (expectedPhase === 'retained' && file.sha256 !== record.originalSha256)
  ) {
    throw new Error('Expenses captured terminal entry no longer matches its durable identity')
  }
  record.phase = expectedPhase
  persistExpensesQuarantineJournal(operation)
}

function transitionExpensesTerminalGroup(operation, expectedFile, phase) {
  const matchingRecords = operation.journal.terminalEntries.filter((record) => (
    record.dev === expectedFile.identity.dev.toString() &&
    record.ino === expectedFile.identity.ino.toString()
  ))
  if (!matchingRecords.length) {
    throw new Error('Expenses terminal inode has no authenticated journal records')
  }
  for (const record of matchingRecords) record.phase = phase
  persistExpensesQuarantineJournal(operation)
}

function sanitizeVerifiedTerminalFile({ beforeStorageMutation, expected, location, operation }) {
  const before = inspectExpensesRegularFileNoFollow(
    location.path,
    'Expenses terminal entry before sanitization',
  )
  transitionExpensesTerminalGroup(operation, before, 'sanitizing')
  runFinalEntryMutation({
    destinationChain: location.chain,
    destinationName: location.name,
    expected,
    operation: 'sanitize-verified',
    sourceChain: location.chain,
    sourceName: location.name,
  })
  beforeStorageMutation?.({ filePath: location.path, phase: 'after-terminal-sanitize' })
  const after = inspectExpensesRegularFileNoFollow(
    location.path,
    'Expenses terminal entry after sanitization',
  )
  if (
    !sameFileIdentity(before.identity, after.identity) ||
    after.sha256 !== expensesTerminalMarkerHash()
  ) {
    throw new Error('Expenses terminal entry did not reach its authenticated marker state')
  }
  transitionExpensesTerminalGroup(operation, after, 'marker')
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

function terminallyEraseVerifiedFile({
  beforeStorageMutation,
  expectedFile: pinnedExpectedFile = null,
  expectedHash,
  filePath,
  label,
  storageDir,
}) {
  const absolutePath = path.resolve(filePath)
  const storageRoot = path.resolve(storageDir)
  if (!pathIsWithin(storageRoot, absolutePath)) {
    throw new Error(`${label} is outside its storage root`)
  }
  const liveFile = inspectExpensesRegularFileNoFollow(absolutePath, label)
  const alreadySanitized = (
    liveFile.sha256 === expensesTerminalMarkerHash() &&
    liveFile.identity.nlink === 1n &&
    (liveFile.identity.mode & 0o077n) === 0n
  )
  if (
    pinnedExpectedFile && (
      !sameFileIdentity(pinnedExpectedFile.identity, liveFile.identity) ||
      (
        !alreadySanitized && (
          pinnedExpectedFile.identity.size !== liveFile.identity.size ||
          pinnedExpectedFile.identity.mtimeNs !== liveFile.identity.mtimeNs ||
          pinnedExpectedFile.sha256 !== liveFile.sha256
        )
      )
    )
  ) {
    throw new Error(`${label} no longer matches its creation-time verified identity`)
  }
  const expectedFile = liveFile
  if (!alreadySanitized && expectedFile.sha256 !== expectedHash) {
    throw new Error(`${label} no longer matches its verified content`)
  }
  if (expectedFile.identity.nlink !== 1n) {
    throw new Error(`${label} has an unexplained hard link`)
  }
  const terminalRoot = ensureGenericTerminalRoot(storageRoot, label)
  const sourceChain = openBoundDirectoryChain(path.dirname(absolutePath), `${label} parent`)
  const terminalChain = openBoundDirectoryChain(terminalRoot, `${label} terminal root`)
  const terminalName = terminalEntryName()
  const terminalPath = path.join(terminalRoot, terminalName)
  try {
    beforeStorageMutation?.({
      filePath: absolutePath,
      phase: 'before-final-entry-capture',
      terminalPath,
    })
    sanitizeSourceThenCapture({
      beforeStorageMutation,
      destinationChain: terminalChain,
      destinationName: terminalName,
      expected: finalEntryExpectation(expectedFile),
      label,
      sourceChain,
      sourceName: path.basename(absolutePath),
      sourcePath: absolutePath,
      terminalPath,
    })
    beforeStorageMutation?.({
      filePath: terminalPath,
      phase: 'after-terminal-capture',
    })
  } finally {
    closeSync(terminalChain.target.fd)
    closeSync(sourceChain.target.fd)
  }
  return terminalPath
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

function persistExpensesQuarantineJournal(operation, { initial = false } = {}) {
  return withExpensesDirectoryChain(
    operation.storageDir,
    operation.directory,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      expectedTargetIdentity: operation.directoryIdentity,
      label: 'Expenses quarantine operation directory',
    },
    (directoryChain) => {
      const journalPath = expensesAnchoredEntryPath(
        directoryChain,
        EXPENSES_QUARANTINE_JOURNAL_NAME,
        'Expenses quarantine journal',
      )
      const payload = `${JSON.stringify(serializableExpensesJournal(operation), null, 2)}\n`
      operation.beforeStorageMutation?.({
        directory: operation.directory,
        filePath: operation.journalPath,
        phase: initial ? 'before-journal-publish' : 'before-journal-replace',
      })
      directoryChain.verify()
      if (initial) {
        const envelope = encodeInitialExpensesJournalEnvelope(payload)
        const createdExpectation = createPrivateFileAt(
          directoryChain,
          EXPENSES_QUARANTINE_JOURNAL_NAME,
          envelope.contents,
        )
        const published = inspectExpensesRegularFileNoFollow(
          journalPath,
          'Expenses quarantine journal',
        )
        if (!finalEntryExpectationMatchesFile(createdExpectation, published)) {
          throw new Error('Published Expenses quarantine journal changed after creation')
        }
        operation.journalGeneration = envelope.generation
        operation.journalSlotSize = envelope.slotSize
        operation.journalFileExpectation = published
        return operation.journalPath
      }

      const liveExisting = inspectExpensesRegularFileNoFollow(
        journalPath,
        'Expenses quarantine journal',
      )
      const existingExpected = operation.journalFileExpectation ?? liveExisting
      if (
        !sameFileIdentity(liveExisting.identity, existingExpected.identity) ||
        liveExisting.sha256 !== existingExpected.sha256
      ) {
        throw new Error('Expenses quarantine journal changed from its captured generation')
      }
      const descriptor = openSync(
        journalPath,
        constants.O_RDWR | constants.O_NOFOLLOW,
      )
      try {
        const opened = fstatSync(descriptor, { bigint: true })
        if (!sameFileIdentity(opened, liveExisting.identity)) {
          throw new Error('Expenses quarantine journal changed while opening its durable descriptor')
        }
        const currentContents = readDescriptorBytes(descriptor, opened.size)
        const current = decodeExpensesJournalEnvelope(currentContents)
        const nextGeneration = current.generation + 1
        const nextSlotIndex = current.slotIndex === 0 ? 1 : 0
        const nextSlot = encodeExpensesJournalSlot(payload, nextGeneration, current.slotSize)
        const nextPosition = (
          EXPENSES_JOURNAL_ENVELOPE_HEADER_SIZE + (nextSlotIndex * current.slotSize)
        )
        writeDescriptorBytes(descriptor, nextSlot, nextPosition)
        fsyncSync(descriptor)
        operation.beforeStorageMutation?.({
          directory: operation.directory,
          filePath: operation.journalPath,
          generation: nextGeneration,
          phase: 'after-journal-slot-write',
        })
        const afterWrite = fstatSync(descriptor, { bigint: true })
        const finalPath = lstatIfExistsNoFollow(journalPath)
        if (
          !sameFileIdentity(opened, afterWrite) ||
          !sameFileIdentity(afterWrite, finalPath) ||
          afterWrite.size !== opened.size ||
          (afterWrite.mode & 0o077n) !== 0n ||
          afterWrite.nlink !== 1n
        ) {
          throw new Error('Expenses quarantine journal changed during durable slot publication')
        }
        const verifiedContents = readDescriptorBytes(descriptor, afterWrite.size)
        const verified = decodeExpensesJournalEnvelope(verifiedContents)
        if (verified.generation !== nextGeneration || verified.payload !== payload) {
          throw new Error('Expenses quarantine journal durable slot verification failed')
        }
        operation.journalGeneration = verified.generation
        operation.journalSlotSize = verified.slotSize
      } finally {
        closeSync(descriptor)
      }
      directoryChain.verify()
      const published = inspectExpensesRegularFileNoFollow(
        journalPath,
        'Expenses quarantine journal',
      )
      if (
        !sameFileIdentity(published.identity, liveExisting.identity) ||
        (published.identity.mode & 0o077n) !== 0n ||
        published.identity.nlink !== 1n
      ) {
        throw new Error('Published Expenses quarantine journal is not a private single-link file')
      }
      operation.journalFileExpectation = published
      return operation.journalPath
    },
  )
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

function expensesQuarantineRoot(storageDir) {
  return path.join(path.resolve(storageDir), EXPENSES_QUARANTINE_ROOT_NAME)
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

function removeExpensesQuarantineAtomicTemps(operation) {
  let journalIdentity = assertRegularFileIdentityNoFollow(
    operation.journalPath,
    'Expenses quarantine journal',
  )
  const hasJournalAlias = (operation.controlTempPaths ?? []).some((controlTempPath) => {
    const identity = assertRegularFileIdentityNoFollow(
      controlTempPath,
      'Expenses quarantine atomic temporary file',
    )
    return sameFileIdentity(journalIdentity, identity)
  })
  if (hasJournalAlias) {
    persistExpensesQuarantineJournal(operation)
    journalIdentity = assertRegularFileIdentityNoFollow(
      operation.journalPath,
      'Expenses quarantine journal',
    )
  }
  for (const controlTempPath of operation.controlTempPaths ?? []) {
    const tempIdentity = assertRegularFileIdentityNoFollow(
      controlTempPath,
      'Expenses quarantine atomic temporary file',
    )
    if (!sameFileIdentity(journalIdentity, tempIdentity) && tempIdentity.nlink !== 1n) {
      const accountedLinks = readdirSync(operation.directory).filter((name) => {
        const identity = lstatIfExistsNoFollow(path.join(operation.directory, name))
        return sameFileIdentity(identity, tempIdentity)
      }).length
      if (BigInt(accountedLinks) !== tempIdentity.nlink) {
        throw new Error('Expenses quarantine atomic temporary file has an unsafe hard link')
      }
    }
    unlinkExpensesFileAndFsync(
      operation,
      controlTempPath,
      'Expenses quarantine atomic temporary file',
      operation.beforeStorageMutation,
    )
  }
  operation.controlTempPaths = []
  const stableJournal = assertRegularFileIdentityNoFollow(
    operation.journalPath,
    'Expenses quarantine journal',
  )
  if (stableJournal.nlink !== 1n) {
    throw new Error('Expenses quarantine journal retains an unsafe hard link after recovery')
  }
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

function removeExpensesQuarantineOperation(operation) {
  const stagedName = `${REMOVING_OPERATION_PREFIX}${operation.journal?.operationId ?? 'orphan'}-${randomUUID()}`
  const stagedDirectory = path.join(operation.root, stagedName)
  operation.beforeStorageMutation?.({
    directory: operation.directory,
    phase: 'before-operation-rmdir',
  })
  withExpensesDirectoryChain(
    operation.storageDir,
    operation.root,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      expectedTargetIdentity: operation.rootIdentity,
      label: 'Expenses quarantine root',
    },
    (rootChain) => {
      runFinalEntryMutation({
        destinationChain: rootChain,
        destinationName: stagedName,
        expected: finalEntryExpectation(
          { identity: operation.directoryIdentity },
          { includeLinkCount: false },
        ),
        kind: 'directory',
        operation: 'capture-directory',
        sourceChain: rootChain,
        sourceName: path.basename(operation.directory),
      })
    },
  )
  operation.directory = stagedDirectory
  operation.journalPath = path.join(stagedDirectory, EXPENSES_QUARANTINE_JOURNAL_NAME)
  operation.controlTempPaths = (operation.controlTempPaths ?? []).map(
    (filePath) => path.join(stagedDirectory, path.basename(filePath)),
  )
  operation.terminalFilePaths = (operation.terminalFilePaths ?? []).map(
    (filePath) => path.join(stagedDirectory, path.basename(filePath)),
  )

  withExpensesDirectoryChain(
    operation.storageDir,
    operation.directory,
    {
      allowTestPathFallback: operation.allowTestPathFallback,
      expectedTargetIdentity: operation.directoryIdentity,
      label: 'Expenses staged quarantine operation directory',
    },
    (operationChain) => {
        for (const name of readdirSync(operationChain.target.mutationPath)) {
          if (name.startsWith(TERMINAL_ENTRY_PREFIX)) continue
          if (
            name !== EXPENSES_QUARANTINE_JOURNAL_NAME &&
            !(name.startsWith(`.${EXPENSES_QUARANTINE_JOURNAL_NAME}.`) && name.endsWith('.tmp'))
          ) {
            throw new Error('Expenses quarantine operation still contains recoverable files')
          }
          const entryPath = expensesAnchoredEntryPath(
            operationChain,
            name,
            'Expenses quarantine control file',
          )
          const controlFile = inspectExpensesRegularFileNoFollow(
            entryPath,
            'Expenses quarantine control file',
          )
          if (controlFile.identity.nlink !== 1n) {
            throw new Error('Expenses quarantine control file has an unsafe hard link')
          }
          operation.beforeStorageMutation?.({ phase: 'before-control-unlink', filePath: path.join(operation.directory, name) })
          unlinkExpensesFileAndFsync(
            operation,
            path.join(operation.directory, name),
            'Expenses quarantine control file',
            operation.beforeStorageMutation,
            controlFile,
            { recordTerminalEntry: false },
          )
          operation.beforeStorageMutation?.({
            phase: 'after-control-capture',
            filePath: path.join(operation.directory, name),
          })
        }
        for (const name of readdirSync(operationChain.target.mutationPath)) {
          if (!name.startsWith(TERMINAL_ENTRY_PREFIX)) {
            throw new Error('Expenses quarantine operation still contains recoverable files')
          }
          const terminalPath = expensesAnchoredEntryPath(
            operationChain,
            name,
            'Expenses terminal entry',
          )
          const terminalIdentity = assertRegularFileIdentityNoFollow(
            terminalPath,
            'Expenses terminal entry',
          )
          if ((terminalIdentity.mode & 0o077n) !== 0n) {
            throw new Error('Expenses terminal entry is not private')
          }
        }
        operationChain.verify()
    },
  )

  captureExpensesTerminalOnlyOperation(operation)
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

function unlinkExpensesFileAndFsync(
  operation,
  filePath,
  label,
  beforeStorageMutation,
  expectedFile = null,
  { recordTerminalEntry = true } = {},
) {
  return withExpensesAnchoredFileLocations(
    operation.storageDir,
    [{
      expectedParentIdentity: path.dirname(filePath) === operation.directory
        ? operation.directoryIdentity
        : null,
      filePath,
      label,
    }],
    { allowTestPathFallback: operation.allowTestPathFallback },
    ([location]) => {
      const capturedFile = expectedFile ?? inspectExpensesRegularFileNoFollow(location.path, label)
      const tombstoneName = terminalEntryName()
      if (recordTerminalEntry) {
        reserveExpensesTerminalEntry(
          operation,
          tombstoneName,
          capturedFile,
          capturedFile.identity.nlink === 1n ? 'capture-sanitize' : 'retain',
        )
      }
      beforeStorageMutation?.({ phase: 'before-unlink', filePath })
      location.chain.verify()
      let tombstonePath
      if (capturedFile.identity.nlink === 1n) {
        tombstonePath = captureAndSanitizeFinalFile({
          beforeStorageMutation,
          expected: finalEntryExpectation(capturedFile),
          label,
          location,
          operation,
          tombstoneName,
        })
      } else {
        tombstonePath = expensesAnchoredEntryPath(
          location.chain,
          tombstoneName,
          `${label} retained terminal tombstone`,
        )
        renameVerifiedFinalEntry({
          destinationLocation: {
            chain: location.chain,
            name: tombstoneName,
            path: tombstonePath,
          },
          expected: finalEntryExpectation(capturedFile),
          sourceLocation: location,
        })
        beforeStorageMutation?.({ filePath: tombstonePath, phase: 'after-terminal-capture' })
      }
      operation.terminalFilePaths ??= []
      operation.terminalFilePaths.push(tombstonePath)
      if (recordTerminalEntry) {
        markExpensesTerminalEntryCaptured(
          operation,
          tombstoneName,
          capturedFile.identity.nlink === 1n ? 'marker' : 'retained',
        )
      }
      if (lstatIfExistsNoFollow(location.path)) throw new Error(`${label} still exists after capture`)
      return tombstonePath
    },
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

function detachExpensesRestoredHardLink(
  operation,
  entry,
  originalPath,
  quarantinePath,
  { deferOldInodeSanitization = false } = {},
) {
  return withExpensesAnchoredFileLocations(
    operation.storageDir,
    [
      { filePath: originalPath, label: 'Expenses recovery original' },
      {
        expectedParentIdentity: operation.directoryIdentity,
        filePath: quarantinePath,
        label: 'Expenses recovery duplicate',
      },
    ],
    { allowTestPathFallback: operation.allowTestPathFallback },
    ([originalLocation, quarantineLocation]) => {
      const original = inspectExpensesRegularFileNoFollow(
        originalLocation.path,
        'Expenses recovery original',
      )
      const quarantine = inspectExpensesRegularFileNoFollow(
        quarantineLocation.path,
        'Expenses recovery duplicate',
      )
      if (
        !sameFileIdentity(original.identity, quarantine.identity) ||
        original.sha256 !== entry.sha256 ||
        quarantine.sha256 !== entry.sha256
      ) {
        throw new Error('Expenses recovery duplicate no longer matches its original')
      }

      operation.beforeStorageMutation?.({ phase: 'before-unlink', filePath: quarantinePath })
      const retainedName = terminalEntryName()
      reserveExpensesTerminalEntry(operation, retainedName, quarantine, 'retain')
      const retainedPath = expensesAnchoredEntryPath(
        quarantineLocation.chain,
        retainedName,
        'Expenses recovery retained terminal duplicate',
      )
      renameVerifiedFinalEntry({
        destinationLocation: {
          chain: quarantineLocation.chain,
          name: retainedName,
          path: retainedPath,
        },
        expected: finalEntryExpectation(quarantine),
        sourceLocation: quarantineLocation,
      })
      operation.terminalFilePaths ??= []
      operation.terminalFilePaths.push(retainedPath)
      operation.beforeStorageMutation?.({ filePath: retainedPath, phase: 'after-terminal-capture' })
      markExpensesTerminalEntryCaptured(operation, retainedName, 'retained')

      const copyName = `.trada-restore-copy-${randomUUID()}`
      const copyPath = expensesAnchoredEntryPath(
        originalLocation.chain,
        copyName,
        'Expenses recovery detached copy',
      )
      let sourceDescriptor
      let copyExpected = null
      try {
        sourceDescriptor = openSync(originalLocation.path, constants.O_RDONLY | constants.O_NOFOLLOW)
        const heldOriginal = fstatSync(sourceDescriptor, { bigint: true })
        if (!sameFileIdentity(heldOriginal, original.identity)) {
          throw new Error('Expenses recovery original changed before detached copy')
        }
        const copyContents = readFileSync(sourceDescriptor)
        const heldOriginalAfterRead = fstatSync(sourceDescriptor, { bigint: true })
        if (
          !sameFileIdentity(heldOriginal, heldOriginalAfterRead) ||
          heldOriginal.size !== heldOriginalAfterRead.size ||
          heldOriginal.mtimeNs !== heldOriginalAfterRead.mtimeNs
        ) {
          throw new Error('Expenses recovery original changed while detached copy bytes were read')
        }
        const createdExpectation = createPrivateFileAt(
          originalLocation.chain,
          copyName,
          copyContents,
        )
        closeSync(sourceDescriptor)
        sourceDescriptor = undefined
        copyExpected = inspectExpensesRegularFileNoFollow(
          copyPath,
          'Expenses recovery detached copy',
        )
        if (
          !finalEntryExpectationMatchesFile(createdExpectation, copyExpected) ||
          copyExpected.sha256 !== entry.sha256
        ) {
          copyExpected = null
          throw new Error('Expenses recovery detached copy hash mismatch')
        }
        runFinalEntryMutation({
          destinationChain: originalLocation.chain,
          destinationName: originalLocation.name,
          expected: finalEntryExpectation(copyExpected),
          expectedDestination: finalEntryExpectation(original),
          operation: 'exchange-verified',
          sourceChain: originalLocation.chain,
          sourceName: copyName,
        })
        const oldOriginalAtCopy = inspectExpensesRegularFileNoFollow(
          copyPath,
          'Expenses detached former original',
        )
        if (!sameFileIdentity(oldOriginalAtCopy.identity, original.identity)) {
          throw new Error('Expenses detached former original identity mismatch')
        }
        const sanitizedName = terminalEntryName()
        reserveExpensesTerminalEntry(
          operation,
          sanitizedName,
          oldOriginalAtCopy,
          deferOldInodeSanitization ? 'retain' : 'capture-sanitize',
        )
        const sanitizedPath = expensesAnchoredEntryPath(
          quarantineLocation.chain,
          sanitizedName,
          'Expenses detached duplicate terminal entry',
        )
        runFinalEntryMutation({
          destinationChain: quarantineLocation.chain,
          destinationName: sanitizedName,
          expected: finalEntryExpectation(oldOriginalAtCopy),
          operation: deferOldInodeSanitization ? 'rename-verified' : 'capture-sanitize',
          sourceChain: originalLocation.chain,
          sourceName: copyName,
        })
        operation.terminalFilePaths.push(sanitizedPath)
        operation.beforeStorageMutation?.({ filePath: sanitizedPath, phase: 'after-terminal-capture' })
        markExpensesTerminalEntryCaptured(
          operation,
          sanitizedName,
          deferOldInodeSanitization ? 'retained' : 'marker',
        )
        const detachedOriginal = inspectExpensesRegularFileNoFollow(
          originalLocation.path,
          'Expenses detached recovery original',
        )
        if (detachedOriginal.sha256 !== entry.sha256 || detachedOriginal.identity.nlink !== 1n) {
          throw new Error('Expenses detached recovery original failed verification')
        }
        entry.inodeGroupId = expensesInodeGroupId(detachedOriginal.identity)
        entry.managedLinkCount = 1
        return {
          oldExpected: oldOriginalAtCopy,
          oldInodeGroupId: expensesInodeGroupId(oldOriginalAtCopy.identity),
          terminalPaths: [retainedPath, sanitizedPath],
        }
      } finally {
        if (sourceDescriptor !== undefined) closeSync(sourceDescriptor)
        if (lstatIfExistsNoFollow(copyPath)) {
          if (!copyExpected) {
            throw new Error('Expenses detached recovery copy has no captured identity')
          }
          const cleanupName = terminalEntryName()
          reserveExpensesTerminalEntry(operation, cleanupName, copyExpected, 'capture-sanitize')
          const cleanupPath = expensesAnchoredEntryPath(
            quarantineLocation.chain,
            cleanupName,
            'Expenses detached recovery copy terminal entry',
          )
          runFinalEntryMutation({
            destinationChain: quarantineLocation.chain,
            destinationName: cleanupName,
            expected: finalEntryExpectation(copyExpected),
            operation: 'capture-sanitize',
            sourceChain: originalLocation.chain,
            sourceName: copyName,
          })
          operation.terminalFilePaths.push(cleanupPath)
          markExpensesTerminalEntryCaptured(operation, cleanupName, 'marker')
        }
      }
    },
  )
}

function detachExpensesLegacyHardLinkGroup(operation, entries) {
  const legacyGroupId = entries[0].legacyInodeGroupId ?? entries[0].inodeGroupId
  if (entries.some((entry) => (
    entry.legacyInodeGroupId && entry.legacyInodeGroupId !== legacyGroupId
  ))) {
    throw new Error('Expenses legacy hard-link recovery journal has conflicting group identities')
  }
  let states = entries.map((entry) => {
    const paths = journalEntryPaths(operation, entry)
    const original = lstatIfExistsNoFollow(paths.originalPath)
    const quarantine = lstatIfExistsNoFollow(paths.quarantinePath)
    return { entry, ...paths, original, quarantine }
  })
  const hasLegacyPair = states.some(({ original, quarantine }) => (
    original && quarantine && sameFileIdentity(original, quarantine)
  ))
  const hasDurableLegacyIntent = entries.some((entry) => entry.legacyInodeGroupId)
  if (!hasLegacyPair && !hasDurableLegacyIntent) {
    return false
  }
  if (entries.some((entry) => entry.legacyInodeGroupId !== legacyGroupId)) {
    for (const entry of entries) entry.legacyInodeGroupId = legacyGroupId
    persistExpensesQuarantineJournal(operation)
  }

  for (const state of states) {
    const { entry, originalPath, quarantinePath } = state
    let original = lstatIfExistsNoFollow(originalPath)
    let quarantine = lstatIfExistsNoFollow(quarantinePath)
    if (!original && quarantine) {
      if (
        !quarantine.isFile() || quarantine.isSymbolicLink() ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses legacy recovery found an invalid quarantine-only entry')
      }
      noReplaceLinkMove({
        beforeStorageMutation: operation.beforeStorageMutation,
        destinationPath: originalPath,
        expectedHash: entry.sha256,
        operation,
        sourcePath: quarantinePath,
      })
      original = lstatIfExistsNoFollow(originalPath)
      quarantine = null
    }
    if (original && !quarantine) {
      const currentGroupId = expensesInodeGroupId(original)
      if (currentGroupId !== legacyGroupId) {
        if (
          entry.inodeGroupId !== currentGroupId ||
          original.nlink !== 1n ||
          expensesFileHash(originalPath) !== entry.sha256
        ) {
          throw new Error('Expenses detached legacy original no longer matches its journal')
        }
        continue
      }
      withExpensesAnchoredFileLocations(
        operation.storageDir,
        [
          { filePath: originalPath, label: 'Expenses legacy recovery original' },
          {
            expectedParentIdentity: operation.directoryIdentity,
            filePath: quarantinePath,
            label: 'Expenses legacy recovery duplicate',
          },
        ],
        { allowTestPathFallback: operation.allowTestPathFallback },
        ([originalLocation, quarantineLocation]) => {
          const source = inspectExpensesRegularFileNoFollow(
            originalLocation.path,
            'Expenses legacy recovery original',
          )
          if (
            expensesInodeGroupId(source.identity) !== legacyGroupId ||
            source.sha256 !== entry.sha256
          ) {
            throw new Error('Expenses legacy recovery original left its authenticated inode group')
          }
          prepareExpensesTerminalNlinkTransition(
            operation,
            source.identity,
            source.identity.nlink + 1n,
          )
          linkVerifiedFinalEntry({
            destinationLocation: quarantineLocation,
            expected: finalEntryExpectation(source),
            sourceLocation: originalLocation,
          })
          operation.beforeStorageMutation?.({
            phase: 'after-legacy-duplicate-link',
            sourcePath: originalPath,
            destinationPath: quarantinePath,
          })
          const linked = inspectExpensesRegularFileNoFollow(
            originalLocation.path,
            'Expenses legacy recovery linked original',
          )
          settleExpensesTerminalNlinkTransition(operation, linked.identity)
        },
      )
    } else if (!original && !quarantine) {
      throw new Error('Expenses legacy recovery is missing both managed file paths')
    }
  }

  states = entries.map((entry) => {
    const paths = journalEntryPaths(operation, entry)
    const original = lstatIfExistsNoFollow(paths.originalPath)
    const quarantine = lstatIfExistsNoFollow(paths.quarantinePath)
    return { entry, ...paths, original, quarantine }
  })
  const pendingStates = states.filter(({ original }) => (
    original && expensesInodeGroupId(original) === legacyGroupId
  ))
  if (
    states.some(({ entry, original, quarantine, originalPath }) => (
      !original?.isFile() || original.isSymbolicLink() ||
      expensesFileHash(originalPath) !== entry.sha256 ||
      (
        expensesInodeGroupId(original) !== legacyGroupId &&
        (quarantine || original.nlink !== 1n || entry.inodeGroupId !== expensesInodeGroupId(original))
      )
    )) ||
    pendingStates.some(({ entry, original, quarantine, quarantinePath }) => (
      !quarantine?.isFile() || quarantine.isSymbolicLink() ||
      !sameFileIdentity(original, quarantine) ||
      expensesFileHash(quarantinePath) !== entry.sha256
    ))
  ) {
    throw new Error(
      'Expenses legacy multi-entry hard-link recovery has mixed state; refusing to sanitize any inode',
    )
  }

  const detached = pendingStates.map(({ entry, originalPath, quarantinePath }) => (
    detachExpensesRestoredHardLink(
      operation,
      entry,
      originalPath,
      quarantinePath,
      { deferOldInodeSanitization: true },
    )
  ))
  const oldGroupIds = new Set(detached.map((result) => result.oldInodeGroupId))
  if (oldGroupIds.size > 1 || (oldGroupIds.size === 1 && !oldGroupIds.has(legacyGroupId))) {
    throw new Error('Expenses legacy hard-link group changed identity while detaching originals')
  }
  const terminalPaths = operation.journal.terminalEntries
    .filter((record) => (
      expensesInodeGroupId({ dev: BigInt(record.dev), ino: BigInt(record.ino) }) === legacyGroupId &&
      lstatIfExistsNoFollow(path.join(operation.directory, record.name))
    ))
    .map((record) => path.join(operation.directory, record.name))
  if (!terminalPaths.length) {
    throw new Error('Expenses legacy hard-link group has no authenticated terminal aliases')
  }
  withExpensesAnchoredFileLocations(
    operation.storageDir,
    terminalPaths.map((filePath) => ({
      expectedParentIdentity: operation.directoryIdentity,
      filePath,
      label: 'Expenses detached legacy hard-link terminal entry',
    })),
    { allowTestPathFallback: operation.allowTestPathFallback },
    (locations) => {
      const inspected = locations.map((location) => ({
        location,
        file: inspectExpensesRegularFileNoFollow(
          location.path,
          'Expenses detached legacy hard-link terminal entry',
        ),
      }))
      const groupIds = new Set(inspected.map(({ file }) => expensesInodeGroupId(file.identity)))
      if (
        groupIds.size !== 1 ||
        !groupIds.has(legacyGroupId) ||
        inspected[0].file.identity.nlink !== BigInt(inspected.length)
      ) {
        throw new Error(
          'Expenses detached legacy hard-link inode retains an unexplained non-terminal link',
        )
      }
      settleExpensesTerminalNlinkTransition(operation, inspected[0].file.identity)
      sanitizeVerifiedTerminalFile({
        beforeStorageMutation: operation.beforeStorageMutation,
        expected: finalEntryExpectation(inspected[0].file),
        location: inspected[0].location,
        operation,
      })
    },
  )
  for (const { entry } of states) entry.phase = 'restored'
  for (const { entry } of states) delete entry.legacyInodeGroupId
  persistExpensesQuarantineJournal(operation)
  return true
}

function restoreExpensesJournalOperation(operation) {
  assertExpensesOperationManagedLinks(operation)
  const processedEntries = new Set()
  const groups = new Map()
  for (const entry of operation.journal.entries) {
    const groupId = entry.legacyInodeGroupId ?? entry.inodeGroupId
    const group = groups.get(groupId) ?? []
    group.push(entry)
    groups.set(groupId, group)
  }
  for (const entries of groups.values()) {
    if (entries.length < 2) continue
    if (detachExpensesLegacyHardLinkGroup(operation, entries)) {
      for (const entry of entries) processedEntries.add(entry)
      assertExpensesOperationManagedLinks(operation)
    }
  }
  for (let index = operation.journal.entries.length - 1; index >= 0; index -= 1) {
    const entry = operation.journal.entries[index]
    if (processedEntries.has(entry)) continue
    const { originalPath, quarantinePath } = journalEntryPaths(operation, entry)
    const originalIdentity = lstatIfExistsNoFollow(originalPath)
    const quarantineIdentity = lstatIfExistsNoFollow(quarantinePath)

    if (originalIdentity && quarantineIdentity) {
      if (
        !originalIdentity.isFile() || originalIdentity.isSymbolicLink() ||
        !quarantineIdentity.isFile() || quarantineIdentity.isSymbolicLink() ||
        !sameFileIdentity(originalIdentity, quarantineIdentity) ||
        expensesFileHash(originalPath) !== entry.sha256 ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses quarantine recovery found a conflicting no-replace destination')
      }
      detachExpensesRestoredHardLink(operation, entry, originalPath, quarantinePath)
    } else if (originalIdentity) {
      if (
        !originalIdentity.isFile() || originalIdentity.isSymbolicLink() ||
        expensesFileHash(originalPath) !== entry.sha256
      ) {
        throw new Error('Expenses quarantine recovery found an invalid original file')
      }
    } else if (quarantineIdentity) {
      if (
        !quarantineIdentity.isFile() || quarantineIdentity.isSymbolicLink() ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses quarantine recovery found an invalid quarantined file')
      }
      noReplaceLinkMove({
        beforeStorageMutation: operation.beforeStorageMutation,
        destinationPath: originalPath,
        expectedHash: entry.sha256,
        operation,
        sourcePath: quarantinePath,
      })
    } else {
      throw new Error('Expenses quarantine recovery is missing both file copies')
    }

    assertExpensesOperationManagedLinks(operation)
    entry.phase = 'restored'
    persistExpensesQuarantineJournal(operation)
  }
  operation.journal.phase = 'restored'
  persistExpensesQuarantineJournal(operation)
  removeExpensesQuarantineOperation(operation)
}

function sanitizeCommittedExpensesManagedTerminalGroups(operation) {
  const expectedGroups = new Set(operation.journal.entries.map((entry) => entry.inodeGroupId))
  const terminalNames = readdirSync(operation.directory)
    .filter((name) => name.startsWith(TERMINAL_ENTRY_PREFIX))
  if (!terminalNames.length) return
  withExpensesAnchoredFileLocations(
    operation.storageDir,
    terminalNames.map((name) => ({
      expectedParentIdentity: operation.directoryIdentity,
      filePath: path.join(operation.directory, name),
      label: 'Expenses committed terminal file',
    })),
    { allowTestPathFallback: operation.allowTestPathFallback },
    (locations) => {
      const groups = new Map()
      for (const location of locations) {
        const inspected = inspectExpensesRegularFileNoFollow(
          location.path,
          'Expenses committed terminal file',
        )
        const groupId = expensesInodeGroupId(inspected.identity)
        const group = groups.get(groupId) ?? { inspected, locations: [] }
        group.locations.push(location)
        groups.set(groupId, group)
      }
      for (const [groupId, group] of groups) {
        if (!expectedGroups.has(groupId)) continue
        if (group.inspected.identity.nlink !== BigInt(group.locations.length)) {
          throw new Error('Expenses committed terminal inode has an unexplained external hard link')
        }
        if (group.inspected.sha256 === createHash('sha256').update(TERMINAL_MARKER_PREFIX).digest('hex')) {
          continue
        }
        sanitizeVerifiedTerminalFile({
          beforeStorageMutation: operation.beforeStorageMutation,
          expected: finalEntryExpectation(group.inspected),
          location: group.locations[0],
          operation,
        })
      }
    },
  )
  assertExpensesOperationManagedLinks(operation)
}

function cleanupCommittedExpensesJournalOperation(
  operation,
  { onQuarantinePhase } = {},
) {
  assertExpensesOperationManagedLinks(operation)
  for (let index = 0; index < operation.journal.entries.length; index += 1) {
    const entry = operation.journal.entries[index]
    const { originalPath, quarantinePath } = journalEntryPaths(operation, entry)
    const originalIdentity = lstatIfExistsNoFollow(originalPath)
    const quarantineIdentity = lstatIfExistsNoFollow(quarantinePath)
    if (originalIdentity) {
      throw new Error('Expenses committed quarantine recovery found an unexpected original file')
    }
    if (quarantineIdentity) {
      if (
        !quarantineIdentity.isFile() || quarantineIdentity.isSymbolicLink() ||
        expensesFileHash(quarantinePath) !== entry.sha256
      ) {
        throw new Error('Expenses committed quarantine recovery found an invalid quarantined file')
      }
      unlinkExpensesFileAndFsync(
        operation,
        quarantinePath,
        'Expenses committed quarantine file',
        operation.beforeStorageMutation,
      )
      emitExpensesQuarantinePhase(onQuarantinePhase, 'quarantine-file-cleaned', index)
    }
    assertExpensesOperationManagedLinks(operation)
    entry.phase = 'cleaned'
    persistExpensesQuarantineJournal(operation)
  }
  sanitizeCommittedExpensesManagedTerminalGroups(operation)
  operation.journal.phase = 'complete'
  persistExpensesQuarantineJournal(operation)
  removeExpensesQuarantineOperation(operation)
}

function preserveExpensesRecoveryRequiredJournal(operation) {
  if (!operation) return
  assertExpensesOperationManagedLinks(operation)
  operation.journal.phase = 'recovery-required'
  persistExpensesQuarantineJournal(operation)
  assertExpensesOperationManagedLinks(operation)
}

function countExpensesJournalIds(db, tableName, columnName, rowIds) {
  if (!rowIds.length) return 0
  return scalar(
    db,
    `select count(*) as value from ${tableName} where ${columnName} in (${rowIds.map(() => '?').join(', ')})`,
    rowIds,
  )
}

function expensesJournalRowState(db, operation, normalized) {
  const refs = operation.journal.rowRefs
  const batchAttachments = refs.batchAttachments ?? []
  const connectionDraftsV2 = refs.connectionDraftsV2 ?? []
  const eventsV2 = refs.eventsV2 ?? []
  const userDefault = refs.userDefault ?? false
  const expected = (
    refs.batches.length +
    refs.batchItems.length +
    batchAttachments.length +
    refs.exceptions.length +
    refs.identityConnections.length +
    (refs.connectionDraft ? 1 : 0) +
    connectionDraftsV2.length +
    (userDefault ? 1 : 0) +
    (refs.receiptAccount ? 1 : 0) +
    refs.submissions.length +
    refs.events.length +
    eventsV2.length
  )
  if (!expected) throw new Error('Expenses quarantine journal has no recoverable target rows')

  const present = (
    countExpensesJournalIds(db, 'expenses_batches', 'id', refs.batches) +
    countExpensesJournalIds(db, 'expenses_batch_items', 'id', refs.batchItems) +
    countExpensesJournalIds(db, 'expenses_batch_attachments', 'id', batchAttachments) +
    countExpensesJournalIds(db, 'expenses_exceptions', 'id', refs.exceptions) +
    (refs.identityConnections.length
      ? scalar(
        db,
        `select count(*) as value from expenses_feishu_identity_links
         where auth_user_id = ? and connection_id in (${refs.identityConnections.map(() => '?').join(', ')})`,
        [normalized, ...refs.identityConnections],
      )
      : 0) +
    (refs.connectionDraft
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_connection_drafts where auth_user_id = ?',
        [normalized],
      )
      : 0) +
    (connectionDraftsV2.length
      ? scalar(
        db,
        `select count(*) as value from expenses_feishu_connection_drafts_v2
         where auth_user_id = ? and connection_id in (${connectionDraftsV2.map(() => '?').join(', ')})`,
        [normalized, ...connectionDraftsV2],
      )
      : 0) +
    (userDefault
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_user_defaults where auth_user_id = ?',
        [normalized],
      )
      : 0) +
    (refs.receiptAccount
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
        [normalized],
      )
      : 0) +
    countExpensesJournalIds(db, 'expenses_feishu_submissions', 'id', refs.submissions) +
    countExpensesJournalIds(db, 'expenses_feishu_events', 'id', refs.events) +
    countExpensesJournalIds(db, 'expenses_feishu_events_v2', 'id', eventsV2)
  )
  return { expected, present }
}

function expensesTargetSnapshotIsEmpty(db, normalized) {
  return Object.values(expensesTargetSnapshot(db, normalized)).every((rows) => rows.length === 0)
}

function isLegacyExpensesReceiptAccountJournal(journal) {
  return (
    journal.schemaVersion === EXPENSES_QUARANTINE_JOURNAL_LEGACY_SCHEMA_VERSION &&
    journal.rowRefs.receiptAccount === undefined
  )
}

function recoverPendingExpensesQuarantine({
  db,
  normalized,
  onQuarantinePhase,
  operations,
}) {
  if (operations.length > 1) {
    throw new Error('Expenses account erasure found multiple pending quarantine operations; refusing ambiguous recovery')
  }
  const operation = operations[0]
  if (!operation) return { committedSummary: null, restored: false }
  if (operation.stagedTerminalOnly) {
    captureExpensesTerminalOnlyOperation(operation)
    return { committedSummary: null, restored: false }
  }
  if (operation.orphaned) {
    removeExpensesQuarantineOperation(operation)
    return { committedSummary: null, restored: false }
  }
  if (operation.journal.targetPseudonym !== pseudonymizedAuthUserId(normalized)) {
    throw new Error('Expenses quarantine journal target identity does not match this account')
  }

  const { expected, present } = expensesJournalRowState(db, operation, normalized)
  const legacyReceiptAccountJournal = isLegacyExpensesReceiptAccountJournal(operation.journal)
  const legacyMultiConnectionJournal = (
    operation.journal.schemaVersion !== EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION
  )
  if (present === expected) {
    if (
      expensesTargetFingerprint(db, normalized, {
        includeReceiptAccounts: !legacyReceiptAccountJournal,
        includeMultiConnection: !legacyMultiConnectionJournal,
      }) !== operation.journal.targetFingerprint
    ) {
      throw new Error('Expenses quarantine recovery target rows no longer match the journal fingerprint')
    }
    removeExpensesQuarantineAtomicTemps(operation)
    restoreExpensesJournalOperation(operation)
    return { committedSummary: null, restored: true }
  }
  const targetRowsAreEmpty = legacyReceiptAccountJournal
    ? Object.values(
      Object.fromEntries(
        Object.entries(expensesTargetSnapshot(db, normalized))
          .filter(([key]) => key !== 'feishuReceiptAccounts'),
      ),
    ).every((rows) => rows.length === 0)
    : expensesTargetSnapshotIsEmpty(db, normalized)
  if (present === 0 && targetRowsAreEmpty) {
    const legacyReceiptAccountCount = legacyReceiptAccountJournal
      ? scalar(
        db,
        'select count(*) as value from expenses_feishu_receipt_accounts where auth_user_id = ?',
        [normalized],
      )
      : 0
    if (legacyReceiptAccountCount) {
      db.prepare(
        'delete from expenses_feishu_receipt_accounts where auth_user_id = ?',
      ).run(normalized)
    }
    removeExpensesQuarantineAtomicTemps(operation)
    cleanupCommittedExpensesJournalOperation(operation, { onQuarantinePhase })
    return {
      committedSummary: {
        ...operation.journal.summary,
        ...(legacyReceiptAccountJournal
          ? { feishuReceiptAccounts: legacyReceiptAccountCount }
          : {}),
      },
      restored: false,
    }
  }
  throw new Error(
    'Expenses quarantine recovery found mixed or identity-mismatched SQLite target row state; refusing file changes',
  )
}

function prepareExpensesQuarantineOperation({
  allowTestPathFallback,
  authUserId,
  backupHashes,
  beforeStorageMutation,
  db,
  deletion,
  onQuarantinePhase,
  storageDir,
}) {
  const uniquePaths = [...new Set(deletion.batchStoredPaths.map((storedPath) => path.resolve(storedPath)))]
  const fileRows = [...deletion.batchItemRows, ...deletion.batchAttachmentRows]
  if (!uniquePaths.length) return null
  const storageRoot = path.resolve(storageDir)
  const root = expensesQuarantineRoot(storageDir)
  const operationId = `${nowStamp()}-${process.pid}-${randomUUID()}`
  const directory = path.join(root, operationId)
  const managedOriginalFiles = inspectExpensesManagedOriginalLinks(
    storageDir,
    uniquePaths,
    allowTestPathFallback,
  )
  const entries = uniquePaths.map((originalPath, index) => {
    const storedAliases = deletion.batchStoredPaths.filter(
      (storedPath) => path.resolve(storedPath) === originalPath,
    )
    const managedFile = managedOriginalFiles.get(originalPath)
    const sha256 = backupHashes.get(storedAliases[0])
    if (
      !sha256 ||
      !managedFile ||
      storedAliases.some((storedPath) => backupHashes.get(storedPath) !== sha256) ||
      managedFile.sha256 !== sha256
    ) {
      throw new Error('Expenses file no longer matches the verified deletion backup')
    }
    const quarantinePath = path.join(
      directory,
      `${String(index).padStart(4, '0')}-${createHash('sha256').update(originalPath).digest('hex').slice(0, 24)}`,
    )
    return {
      inodeGroupId: managedFile.inodeGroupId,
      managedLinkCount: managedFile.managedLinkCount,
      originalRelativePath: expensesRelativePath(storageRoot, originalPath, 'Expenses original file'),
      phase: 'pending',
      quarantineRelativePath: expensesRelativePath(storageRoot, quarantinePath, 'Expenses quarantine file'),
      rowIds: fileRows
        .filter((row) => path.resolve(row.stored_path) === originalPath)
        .map((row) => row.id)
        .sort(),
      sha256,
    }
  })
  const targetFingerprint = expensesTargetFingerprint(db, authUserId)
  const rootIdentity = ensureExpensesPrivateDirectoryAnchored(
    storageDir,
    storageRoot,
    EXPENSES_QUARANTINE_ROOT_NAME,
    {
    allowTestPathFallback,
    label: 'Expenses account-erasure quarantine root',
    },
  )
  const directoryIdentity = ensureExpensesPrivateDirectoryAnchored(storageDir, root, operationId, {
    allowTestPathFallback,
    label: 'Expenses account-erasure quarantine directory',
  })
  const journal = {
    schemaVersion: EXPENSES_QUARANTINE_JOURNAL_SCHEMA_VERSION,
    operationId,
    targetPseudonym: pseudonymizedAuthUserId(authUserId),
    targetFingerprint,
    phase: 'prepared',
    rowRefs: deletion.journalRows,
    summary: deletion.summary,
    entries,
    terminalEntries: [],
  }
  const operation = {
    allowTestPathFallback,
    beforeStorageMutation,
    directory,
    directoryIdentity,
    journal,
    journalPath: path.join(directory, EXPENSES_QUARANTINE_JOURNAL_NAME),
    orphaned: false,
    root,
    rootIdentity,
    storageDir,
    terminalFilePaths: [],
  }
  persistExpensesQuarantineJournal(operation, { initial: true })
  assertExpensesOperationManagedLinks(operation)
  emitExpensesQuarantinePhase(onQuarantinePhase, 'journal-prepared')
  return operation
}

function quarantineExpensesOperationFiles(
  operation,
  { onQuarantinePhase } = {},
) {
  for (let index = 0; index < operation.journal.entries.length; index += 1) {
    const entry = operation.journal.entries[index]
    const { originalPath, quarantinePath } = journalEntryPaths(operation, entry)
    noReplaceLinkMove({
      beforeStorageMutation: operation.beforeStorageMutation,
      destinationPath: quarantinePath,
      expectedHash: entry.sha256,
      onLinked: () => {
        emitExpensesQuarantinePhase(onQuarantinePhase, 'file-linked', index)
        entry.phase = 'linked'
        persistExpensesQuarantineJournal(operation)
      },
      onMoved: () => {
        entry.phase = 'quarantined'
        persistExpensesQuarantineJournal(operation)
      },
      operation,
      sourcePath: originalPath,
    })
  }
  operation.journal.phase = 'files-quarantined'
  persistExpensesQuarantineJournal(operation)
  emitExpensesQuarantinePhase(onQuarantinePhase, 'files-quarantined')
}

export function backupExpensesBatchFiles({ sqlitePath, storageDir = path.join(path.dirname(sqlitePath), 'uploads'), authUserId, backupPath }) {
  const normalized = normalizeAuthUserId(authUserId)
  const source = openExpensesSqlite(sqlitePath, { readOnly: true })
  let storedPaths
  try {
    storedPaths = source.prepare(
      `select distinct stored_path from (
        select stored_path from expenses_batch_items where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
        union
        select stored_path from expenses_batch_attachments where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
      )`,
    ).all(normalized, normalized).map((row) => row.stored_path)
  } finally {
    source.close()
  }

  const statuses = storedPaths.map((storedPath) => expensesStorageFileStatus(storageDir, storedPath))
  assertExpensesStoragePathsSafe(storageDir, storedPaths, statuses)
  const files = storedPaths.filter((_storedPath, index) => statuses[index] === 'removable')
  if (!files.length) return null

  withPrivateCreationUmask(() => {
    const backup = new DatabaseSync(backupPath)
    try {
      backup.exec(`
        pragma journal_mode = delete;
        create table expenses_deleted_batch_files (stored_path text primary key, content blob not null);
      `)
      const insert = backup.prepare('insert into expenses_deleted_batch_files (stored_path, content) values (?, ?)')
      for (const storedPath of files) {
        if (expensesStorageFileStatus(storageDir, storedPath) !== 'removable') {
          throw new Error(`Expenses storage file changed while backing up: ${storedPath}`)
        }
        insert.run(storedPath, readFileSync(storedPath))
      }
    } finally {
      backup.close()
    }
  })

  assertCreatedPrivateSingleLinkFile(backupPath, 'Expenses file backup')
  const verified = new DatabaseSync(backupPath, { readOnly: true })
  let quickCheck
  try {
    quickCheck = String(Object.values(verified.prepare('pragma quick_check').get() ?? {})[0] ?? '')
    const table = verified.prepare(
      "select name from sqlite_master where type = 'table' and name = 'expenses_deleted_batch_files'",
    ).get()
    const backedUpFiles = scalar(verified, 'select count(*) as value from expenses_deleted_batch_files')
    if (quickCheck !== 'ok' || !table || backedUpFiles !== files.length) {
      throw new Error(`Expenses file backup verification failed for ${backupPath}`)
    }
  } finally {
    verified.close()
  }

  return {
    path: backupPath,
    sizeBytes: statSync(backupPath).size,
    sha256: createHash('sha256').update(readFileSync(backupPath)).digest('hex'),
    quickCheck,
  }
}

function expensesOwnedStoredPaths(sqlitePath, authUserId) {
  const normalized = normalizeAuthUserId(authUserId)
  const db = openExpensesSqlite(sqlitePath, { readOnly: true })
  try {
    return [...new Set(db.prepare(
      `select stored_path from (
        select stored_path from expenses_batch_items where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
        union
        select stored_path from expenses_batch_attachments where batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        )
      )`,
    ).all(normalized, normalized).map((row) => row.stored_path))].sort()
  } finally {
    db.close()
  }
}

function backupExpensesSqliteDatabase(sqlitePath, backupPath) {
  const source = openExpensesSqlite(sqlitePath, { readOnly: true })
  source.close()
  const result = backupSqliteDatabase(sqlitePath, backupPath, {
    databaseIdentity: 'expenses',
    requiredTable: 'expenses_audit_logs',
  })
  const backup = new DatabaseSync(backupPath, { readOnly: true })
  try {
    assertExpensesCoreSchema(backup)
  } finally {
    backup.close()
  }
  return result
}

function backupStableExpensesSnapshotPair({
  sqlitePath,
  storageDir,
  authUserId,
  sqliteBackupPath,
  fileBackupPath,
}) {
  for (let attempt = 1; attempt <= FAPIAO_SNAPSHOT_MAX_ATTEMPTS; attempt += 1) {
    const attemptSqliteBackupPath = snapshotAttemptPath(sqliteBackupPath, attempt)
    const attemptFileBackupPath = snapshotAttemptPath(fileBackupPath, attempt)
    const sqliteBackup = backupExpensesSqliteDatabase(sqlitePath, attemptSqliteBackupPath)
    const fileBackup = backupExpensesBatchFiles({
      sqlitePath,
      storageDir,
      authUserId,
      backupPath: attemptFileBackupPath,
    })
    const metadataPaths = expensesOwnedStoredPaths(sqliteBackup.path, authUserId)
      .filter((storedPath) => expensesStorageFileStatus(storageDir, storedPath) === 'removable')
    const backedUpPaths = fileBackup ? [...backedUpExpensesFileHashes(fileBackup.path).keys()].sort() : []
    if (sameStoredPathSet(metadataPaths, backedUpPaths)) return { sqliteBackup, fileBackup }
    // Keep unstable UUID attempts untouched. They are sensitive backup evidence and may
    // only be removed later during offline exclusive maintenance.
    if (attempt < FAPIAO_SNAPSHOT_MAX_ATTEMPTS) waitBeforeFapiaoSnapshotRetry()
  }
  throw new Error(
    `Unable to capture a mutually consistent Expenses metadata and file backup after ${FAPIAO_SNAPSHOT_MAX_ATTEMPTS} attempts; no deletion was started.`,
  )
}

function expensesTableCount(db, tableName, sql, params) {
  return sqliteTableExists(db, tableName) ? scalar(db, sql, params) : 0
}

function inspectExpensesDeletion(db, storageDir, normalized) {
  const hasBatches = sqliteTableExists(db, 'expenses_batches')
  const hasBatchItems = sqliteTableExists(db, 'expenses_batch_items')
  const hasBatchAttachments = sqliteTableExists(db, 'expenses_batch_attachments')
  const hasExceptions = sqliteTableExists(db, 'expenses_exceptions')
  const identityRows = db.prepare(
    `select connection_id, feishu_user_id, native_account_source_instance_code
     from expenses_feishu_identity_links where auth_user_id = ?`,
  ).all(normalized)
  const submissionRows = db.prepare(
    'select id, connection_id, instance_code from expenses_feishu_submissions where owner_auth_user_id = ? order by id',
  ).all(normalized)
  const feishuUserIds = [...new Set(identityRows.map((row) => row.feishu_user_id).filter(Boolean))].sort()
  const eventInstanceCodes = [...new Set([
    ...identityRows.map((row) => row.native_account_source_instance_code),
    ...submissionRows.map((row) => row.instance_code),
  ].filter(Boolean))].sort()
  const eventSelector = expensesFeishuEventSelector(feishuUserIds, eventInstanceCodes)
  const feishuEventIds = eventSelector
    ? db.prepare(`select id from expenses_feishu_events where ${eventSelector.sql} order by id`)
      .all(...eventSelector.params).map((row) => row.id)
    : []
  const eventV2Selector = expensesFeishuEventV2Selector(identityRows, submissionRows)
  const feishuEventV2Ids = eventV2Selector
    ? db.prepare(`select id from expenses_feishu_events_v2 where ${eventV2Selector.sql} order by id`)
      .all(...eventV2Selector.params).map((row) => row.id)
    : []
  const batchRows = hasBatches
    ? db.prepare('select id from expenses_batches where owner_auth_user_id = ? order by id').all(normalized)
    : []
  const batchItemRows = hasBatches && hasBatchItems
    ? db.prepare(`select id, batch_id, stored_path from expenses_batch_items where batch_id in (
      select id from expenses_batches where owner_auth_user_id = ?
    ) order by id`).all(normalized)
    : []
  const batchAttachmentRows = hasBatches && hasBatchAttachments
    ? db.prepare(`select id, batch_id, stored_path from expenses_batch_attachments where batch_id in (
      select id from expenses_batches where owner_auth_user_id = ?
    ) order by id`).all(normalized)
    : []
  const exceptionRows = hasExceptions
    ? (hasBatches
      ? db.prepare(`select id from expenses_exceptions where resolved_by = ? or batch_id in (
          select id from expenses_batches where owner_auth_user_id = ?
        ) order by id`).all(normalized, normalized)
      : db.prepare('select id from expenses_exceptions where resolved_by = ? order by id').all(normalized))
    : []
  const deletedExceptionRows = hasBatches && hasExceptions
    ? db.prepare(`select id from expenses_exceptions where batch_id in (
        select id from expenses_batches where owner_auth_user_id = ?
      ) order by id`).all(normalized)
    : []
  const batchStoredPaths = [...batchItemRows, ...batchAttachmentRows].map((row) => row.stored_path)
  const statuses = batchStoredPaths.map((storedPath) => expensesStorageFileStatus(storageDir, storedPath))
  const hasConnectionDraft = Boolean(db.prepare(
    'select auth_user_id from expenses_feishu_connection_drafts where auth_user_id = ?',
  ).get(normalized))
  const hasReceiptAccount = Boolean(db.prepare(
    'select auth_user_id from expenses_feishu_receipt_accounts where auth_user_id = ?',
  ).get(normalized))
  const connectionDraftsV2 = db.prepare(
    'select connection_id from expenses_feishu_connection_drafts_v2 where auth_user_id = ? order by connection_id',
  ).all(normalized).map((row) => row.connection_id)
  const hasUserDefault = Boolean(db.prepare(
    'select auth_user_id from expenses_feishu_user_defaults where auth_user_id = ?',
  ).get(normalized))
  return {
    batchItemRows,
    batchAttachmentRows,
    batchStoredPaths,
    feishuEventIds,
    feishuEventV2Ids,
    hasBatches,
    hasBatchItems,
    hasBatchAttachments,
    hasExceptions,
    journalRows: {
      batches: batchRows.map((row) => row.id).sort(),
      batchItems: batchItemRows.map((row) => row.id).sort(),
      batchAttachments: batchAttachmentRows.map((row) => row.id).sort(),
      exceptions: deletedExceptionRows.map((row) => row.id).sort(),
      identityConnections: identityRows.map((row) => row.connection_id).sort(),
      connectionDraft: hasConnectionDraft,
      connectionDraftsV2,
      userDefault: hasUserDefault,
      receiptAccount: hasReceiptAccount,
      submissions: submissionRows.map((row) => row.id).sort(),
      events: [...feishuEventIds].sort(),
      eventsV2: [...feishuEventV2Ids].sort(),
    },
    summary: {
      auditLogs: expensesTableCount(db, 'expenses_audit_logs', 'select count(*) as value from expenses_audit_logs where actor_auth_user_id = ? or category_name = ? or summary like ?', [normalized, normalized, likePattern(normalized)]),
      ruleBackups: expensesTableCount(db, 'expenses_rule_backups', 'select count(*) as value from expenses_rule_backups where actor_auth_user_id = ?', [normalized]),
      settings: expensesTableCount(db, 'expenses_settings', 'select count(*) as value from expenses_settings where updated_by_auth_user_id = ?', [normalized]),
      batches: batchRows.length,
      batchItems: batchItemRows.length,
      batchAttachments: batchAttachmentRows.length,
      batchFiles: new Set(batchStoredPaths).size,
      removableBatchFiles: new Set(batchStoredPaths.filter((_path, index) => statuses[index] === 'removable')).size,
      skippedBatchFiles: new Set(batchStoredPaths.filter((_path, index) => statuses[index] !== 'removable')).size,
      unsafeBatchFiles: new Set(batchStoredPaths.filter((_path, index) => statuses[index] === 'unsafe')).size,
      exceptions: exceptionRows.length,
      feishuIdentityLinks: identityRows.length,
      feishuConnectionDrafts: hasConnectionDraft ? 1 : 0,
      feishuConnectionDraftsV2: connectionDraftsV2.length,
      feishuUserDefaults: hasUserDefault ? 1 : 0,
      feishuReceiptAccounts: hasReceiptAccount ? 1 : 0,
      feishuSubmissions: submissionRows.length,
      feishuEvents: feishuEventIds.length,
      feishuEventsV2: feishuEventV2Ids.length,
    },
  }
}

export function purgeExpensesSqlite({
  allowTestPathFallback = false,
  sqlitePath,
  storageDir = path.join(path.dirname(sqlitePath), 'uploads'),
  authUserId,
  apply = false,
  beforeStorageMutation,
  commitTransaction,
  fileBackupPath = null,
  initialSummary = null,
  metadataBackupPath = null,
  onQuarantinePhase,
  rollbackTransaction,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const pseudonym = pseudonymizedAuthUserId(normalized)
  const db = openExpensesSqlite(sqlitePath, { readOnly: !apply })
  try {
    const pendingOperations = scanExpensesQuarantineOperations(storageDir, {
      allowTestPathFallback,
      beforeStorageMutation,
    })
    if (!apply) {
      return {
        ...inspectExpensesDeletion(db, storageDir, normalized).summary,
        pendingQuarantines: pendingOperations.length,
      }
    }
    let deletion
    let quarantine = null
    let committedRecoverySummary = null
    try {
      runExpensesDeletionTransaction(db, () => {
        const recovery = recoverPendingExpensesQuarantine({
          db,
          normalized,
          onQuarantinePhase,
          operations: pendingOperations,
        })
        if (recovery.committedSummary) {
          committedRecoverySummary = recovery.committedSummary
          return
        }
        const metadataState = assertExpensesMetadataMatchesBackup(
          db,
          metadataBackupPath,
          storageDir,
          normalized,
        )
        if (metadataState.alreadyCommitted) {
          committedRecoverySummary = initialSummary ?? metadataState.summary
          return
        }
        deletion = inspectExpensesDeletion(db, storageDir, normalized)
        const {
          batchStoredPaths,
          feishuEventIds,
          feishuEventV2Ids,
          hasBatches,
          hasBatchItems,
          hasBatchAttachments,
          hasExceptions,
        } = deletion
        const backupHashes = assertCurrentExpensesBatchFilesBackedUp(storageDir, batchStoredPaths, fileBackupPath)
        quarantine = prepareExpensesQuarantineOperation({
          allowTestPathFallback,
          authUserId: normalized,
          backupHashes,
          beforeStorageMutation,
          db,
          deletion,
          onQuarantinePhase,
          storageDir,
        })
        if (quarantine) {
          quarantineExpensesOperationFiles(quarantine, {
            onQuarantinePhase,
          })
        }
        if (sqliteTableExists(db, 'expenses_audit_logs')) {
          db.prepare(`update expenses_audit_logs set
            actor_auth_user_id = case when actor_auth_user_id = ? then ? else actor_auth_user_id end,
            actor_display_name = case when actor_auth_user_id = ? then '已删除账号' else actor_display_name end,
            category_name = replace(category_name, ?, ?),
            summary = replace(summary, ?, ?)
            where actor_auth_user_id = ? or category_name = ? or summary like ?`).run(
            normalized, pseudonym, normalized, normalized, pseudonym, normalized, pseudonym,
            normalized, normalized, likePattern(normalized),
          )
        }
        if (sqliteTableExists(db, 'expenses_rule_backups')) {
          db.prepare(`update expenses_rule_backups set actor_auth_user_id = ?, actor_display_name = '已删除账号'
            where actor_auth_user_id = ?`).run(pseudonym, normalized)
        }
        if (sqliteTableExists(db, 'expenses_settings')) {
          db.prepare('update expenses_settings set updated_by_auth_user_id = ? where updated_by_auth_user_id = ?').run(pseudonym, normalized)
        }
        if (feishuEventIds.length) {
          db.prepare(
            `delete from expenses_feishu_events
             where id in (${feishuEventIds.map(() => '?').join(', ')})`,
          ).run(...feishuEventIds)
        }
        if (feishuEventV2Ids.length) {
          db.prepare(
            `delete from expenses_feishu_events_v2
             where id in (${feishuEventV2Ids.map(() => '?').join(', ')})`,
          ).run(...feishuEventV2Ids)
        }
        if (sqliteTableExists(db, 'expenses_feishu_identity_links')) {
          db.prepare('delete from expenses_feishu_identity_links where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_connection_drafts')) {
          db.prepare('delete from expenses_feishu_connection_drafts where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_connection_drafts_v2')) {
          db.prepare('delete from expenses_feishu_connection_drafts_v2 where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_user_defaults')) {
          db.prepare('delete from expenses_feishu_user_defaults where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_receipt_accounts')) {
          db.prepare('delete from expenses_feishu_receipt_accounts where auth_user_id = ?').run(normalized)
        }
        if (sqliteTableExists(db, 'expenses_feishu_submissions')) {
          db.prepare('delete from expenses_feishu_submissions where owner_auth_user_id = ?').run(normalized)
        }
        if (hasBatches && hasExceptions) {
          db.prepare(`update expenses_exceptions set resolved_by = ? where resolved_by = ?
            and batch_id not in (select id from expenses_batches where owner_auth_user_id = ?)`).run(pseudonym, normalized, normalized)
          db.prepare('delete from expenses_exceptions where batch_id in (select id from expenses_batches where owner_auth_user_id = ?)').run(normalized)
        } else if (hasExceptions) {
          db.prepare('update expenses_exceptions set resolved_by = ? where resolved_by = ?').run(pseudonym, normalized)
        }
        if (hasBatches && hasBatchItems) {
          db.prepare('delete from expenses_batch_items where batch_id in (select id from expenses_batches where owner_auth_user_id = ?)').run(normalized)
        }
        if (hasBatches && hasBatchAttachments) {
          db.prepare('delete from expenses_batch_attachments where batch_id in (select id from expenses_batches where owner_auth_user_id = ?)').run(normalized)
        }
        if (hasBatches) db.prepare('delete from expenses_batches where owner_auth_user_id = ?').run(normalized)
      }, { commitTransaction, rollbackTransaction })
    } catch (error) {
      if (error instanceof ExpensesRecoveryRequiredError) {
        try {
          preserveExpensesRecoveryRequiredJournal(quarantine)
        } catch (journalError) {
          throw new ExpensesRecoveryRequiredError(
            `${error.message}; journal persistence`,
            journalError,
          )
        }
        throw error
      }
      const originalError = error instanceof ExpensesRollbackConfirmedError ? error.cause : error
      if (quarantine) {
        try {
          restoreExpensesJournalOperation(quarantine)
        } catch (restorationError) {
          throw new Error(
            `${originalError instanceof Error ? originalError.message : String(originalError)}; ` +
            `Expenses quarantine restoration failed: ${restorationError instanceof Error ? restorationError.message : String(restorationError)}`,
            { cause: originalError },
          )
        }
      }
      throw originalError
    }
    if (committedRecoverySummary) return { ...committedRecoverySummary, warnings: [] }

    const warnings = []
    if (quarantine) {
      emitExpensesQuarantinePhase(onQuarantinePhase, 'db-committed')
      quarantine.journal.phase = 'db-committed'
      try {
        persistExpensesQuarantineJournal(quarantine)
      } catch (error) {
        const code = typeof error?.code === 'string' ? ` (${error.code})` : ''
        warnings.push(`Expenses database committed but quarantine journal phase persistence failed${code}.`)
      }
      try {
        cleanupCommittedExpensesJournalOperation(quarantine, { onQuarantinePhase })
      } catch (error) {
        const code = typeof error?.code === 'string' ? ` (${error.code})` : ''
        warnings.push(
          `Expenses database committed but retained recoverable quarantine file state for the next apply${code}.`,
        )
      }
    }
    return {
      ...deletion.summary,
      warnings,
      ...(warnings.length ? { recoveryRequired: true } : {}),
    }
  } finally {
    db.close()
  }
}

function recoverExpensesQuarantineBeforeBackup({
  allowTestPathFallback,
  authUserId,
  beforeStorageMutation,
  sqlitePath,
  storageDir,
}) {
  const normalized = normalizeAuthUserId(authUserId)
  const operations = scanExpensesQuarantineOperations(storageDir, {
    allowTestPathFallback,
    beforeStorageMutation,
  })
  if (!operations.length) return null
  const db = openExpensesSqlite(sqlitePath)
  try {
    return runTransaction(db, () => recoverPendingExpensesQuarantine({
      db,
      normalized,
      operations,
    }).committedSummary)
  } finally {
    db.close()
  }
}

function calculatorTargetRows(db, authUserId) {
  return db.prepare(
    'select * from calculator_saved_calculations where owner_auth_user_id = ? order by id',
  ).all(normalizeAuthUserId(authUserId))
}

function calculatorTargetFingerprint(db, authUserId) {
  return targetSnapshotFingerprint('calculator-target-v1', calculatorTargetRows(db, authUserId))
}

function inspectCalculatorDeletion(sqlitePath, authUserId, { required = false } = {}) {
  if (typeof sqlitePath !== 'string' || sqlitePath.length === 0 || !pathEntryExistsNoFollow(sqlitePath)) {
    if (required) throw new Error(`Calculator database does not exist: ${sqlitePath || '<unset>'}`)
    return { skipped: true, savedCalculations: 0 }
  }
  const db = openSqlite(sqlitePath, {
    databaseIdentity: 'Calculator account erasure',
    readOnly: true,
  })
  try {
    if (!sqliteTableExists(db, 'calculator_saved_calculations')) {
      throw new Error('Calculator account erasure schema identity is missing calculator_saved_calculations')
    }
    return { skipped: false, savedCalculations: calculatorTargetRows(db, authUserId).length }
  } finally {
    db.close()
  }
}

function backupCalculatorErasureAdapter({ options, paths }) {
  if (
    typeof options.calculatorSqlite !== 'string'
    || options.calculatorSqlite.length === 0
    || !pathEntryExistsNoFollow(options.calculatorSqlite)
  ) return { calculator: null }
  return {
    calculator: {
      ...backupSqliteDatabase(options.calculatorSqlite, paths.calculator, {
        databaseIdentity: 'calculator',
        requiredTable: 'calculator_saved_calculations',
      }),
      databaseIdentity: 'calculator',
      format: 'sqlite3',
      schemaIdentity: 'calculator_saved_calculations',
      source: 'calculator-sqlite',
    },
  }
}

export function purgeCalculatorSqlite({ sqlitePath, authUserId, apply, metadataBackupPath }) {
  const inspection = inspectCalculatorDeletion(sqlitePath, authUserId)
  if (inspection.skipped || !apply) return inspection
  if (!metadataBackupPath) throw new Error('Calculator deletion requires its verified SQLite backup')
  const backup = openSqlite(metadataBackupPath, {
    databaseIdentity: 'Calculator account erasure backup',
    readOnly: true,
  })
  const db = openSqlite(sqlitePath, { databaseIdentity: 'Calculator account erasure' })
  try {
    const expectedFingerprint = calculatorTargetFingerprint(backup, authUserId)
    return runTransaction(db, () => {
      const currentRows = calculatorTargetRows(db, authUserId)
      if (currentRows.length === 0) {
        return { skipped: false, savedCalculations: 0 }
      }
      if (targetSnapshotFingerprint('calculator-target-v1', currentRows) !== expectedFingerprint) {
        throw new Error('Calculator target changed after its deletion backup was captured')
      }
      db.prepare('delete from calculator_saved_calculations where owner_auth_user_id = ?')
        .run(normalizeAuthUserId(authUserId))
      if (calculatorTargetRows(db, authUserId).length !== 0) {
        throw new Error('Calculator account erasure postcondition failed')
      }
      return inspection
    })
  } finally {
    db.close()
    backup.close()
  }
}

function backupFapiaoErasureAdapter({
  options,
  paths,
  afterFapiaoMetadataSnapshot,
}) {
  if (inspectFapiaoRetirementState(options).retired) {
    return { fapiaorule: null, fapiaoruleFiles: null }
  }
  if (!options.authUserId) {
    return {
      fapiaorule: {
        ...backupSqliteDatabase(options.fapiaoruleSqlite, paths.fapiaorule, {
          databaseIdentity: 'fapiaorule',
          requiredTable: 'fapiaorule_audit_logs',
        }),
        databaseIdentity: 'fapiaorule', format: 'sqlite3', schemaIdentity: 'fapiaorule_audit_logs', source: 'fapiaorule-sqlite',
      },
      fapiaoruleFiles: null,
    }
  }
  const snapshot = backupStableFapiaoSnapshotPair({
    sqlitePath: options.fapiaoruleSqlite,
    storageDir: options.fapiaoruleStorageDir,
    authUserId: options.authUserId,
    sqliteBackupPath: paths.fapiaorule,
    fileBackupPath: paths.fapiaoruleFiles,
    afterMetadataSnapshot: afterFapiaoMetadataSnapshot,
  })
  return {
    fapiaorule: {
      ...snapshot.sqliteBackup,
      databaseIdentity: 'fapiaorule', format: 'sqlite3', schemaIdentity: 'fapiaorule_audit_logs', source: 'fapiaorule-sqlite',
    },
    fapiaoruleFiles: snapshot.fileBackup && {
      ...snapshot.fileBackup,
      databaseIdentity: 'fapiaorule-files', format: 'sqlite3', schemaIdentity: 'fapiaorule_deleted_batch_files', source: 'fapiaorule-storage',
    },
  }
}

export function inspectFapiaoRetirementState(options) {
  const sqlitePresent = pathEntryExistsNoFollow(options.fapiaoruleSqlite)
  const sqliteSidecarPresent = ['-wal', '-shm', '-journal']
    .some((suffix) => pathEntryExistsNoFollow(`${options.fapiaoruleSqlite}${suffix}`))
  const storagePresent = typeof options.fapiaoruleStorageDir === 'string' &&
    pathEntryExistsNoFollow(options.fapiaoruleStorageDir)
  if (!sqlitePresent && (sqliteSidecarPresent || storagePresent)) {
    throw new Error(
      'Retired Fapiao data is incomplete: SQLite sidecars or upload storage remain after the database was removed',
    )
  }
  return {
    retired: !sqlitePresent,
    skipped: !sqlitePresent,
  }
}

function purgeFapiaoErasureAdapter({ options, apply, backups }) {
  const retirement = inspectFapiaoRetirementState(options)
  if (retirement.retired) return retirement
  return purgeFapiaoSqlite({
    sqlitePath: options.fapiaoruleSqlite,
    storageDir: options.fapiaoruleStorageDir,
    authUserId: options.authUserId,
    apply,
    metadataBackupPath: backups?.artifacts.fapiaorule?.path ?? null,
    fileBackupPath: backups?.artifacts.fapiaoruleFiles?.path ?? null,
  })
}

function backupExpensesErasureAdapter({ options, paths }) {
  if (!options.authUserId) {
    return {
      expenses: {
        ...backupExpensesSqliteDatabase(options.expensesSqlite, paths.expenses),
        databaseIdentity: 'expenses', format: 'sqlite3', schemaIdentity: 'expenses_audit_logs', source: 'expenses-sqlite',
      },
      expensesFiles: null,
    }
  }
  const snapshot = backupStableExpensesSnapshotPair({
    sqlitePath: options.expensesSqlite,
    storageDir: options.expensesStorageDir,
    authUserId: options.authUserId,
    sqliteBackupPath: paths.expenses,
    fileBackupPath: paths.expensesFiles,
  })
  return {
    expenses: {
      ...snapshot.sqliteBackup,
      databaseIdentity: 'expenses', format: 'sqlite3', schemaIdentity: 'expenses_audit_logs', source: 'expenses-sqlite',
    },
    expensesFiles: snapshot.fileBackup && {
      ...snapshot.fileBackup,
      databaseIdentity: 'expenses-files', format: 'sqlite3', schemaIdentity: 'expenses_deleted_batch_files', source: 'expenses-storage',
    },
  }
}

// The orchestrator owns only deletion invariants. Each App adapter owns its local
// tables, files, and retention semantics; no App business code is shared here.
const ACCOUNT_ERASURE_ADAPTERS = Object.freeze([
  {
    key: 'calculator',
    backup: backupCalculatorErasureAdapter,
  },
  {
    key: 'fapiaorule',
    backup: backupFapiaoErasureAdapter,
    purge: purgeFapiaoErasureAdapter,
  },
  {
    key: 'expenses',
    backup: backupExpensesErasureAdapter,
    purge: ({ options, apply, backups, checkpoint }) => purgeExpensesSqlite({
      allowTestPathFallback: options.allowExpensesTestPathFallback ?? false,
      beforeStorageMutation: options.beforeExpensesStorageMutation,
      sqlitePath: options.expensesSqlite,
      storageDir: options.expensesStorageDir,
      authUserId: options.authUserId,
      apply,
      fileBackupPath: backups?.artifacts.expensesFiles?.path ?? null,
      initialSummary: checkpoint?.initialSummaries?.expenses ?? null,
      metadataBackupPath: backups?.artifacts.expenses?.path ?? null,
    }),
  },
])

function stokaUserReferenceDiscoveryFromSql() {
  return `
    from information_schema.table_constraints tc
    join information_schema.key_column_usage kcu
      on tc.constraint_name = kcu.constraint_name
     and tc.constraint_schema = kcu.constraint_schema
    join information_schema.constraint_column_usage ccu
      on ccu.constraint_name = tc.constraint_name
     and ccu.constraint_schema = tc.constraint_schema
    join information_schema.columns cols
      on cols.table_schema = tc.table_schema
     and cols.table_name = tc.table_name
     and cols.column_name = kcu.column_name
    join information_schema.referential_constraints rc
      on rc.constraint_name = tc.constraint_name
     and rc.constraint_schema = tc.constraint_schema
    where tc.constraint_type = 'FOREIGN KEY'
      and ccu.table_schema = 'public'
      and ccu.table_name = 'users'
      and ccu.column_name = 'id'`
}

function stokaUserReferenceContractExpression() {
  return `coalesce(string_agg(
    tc.table_schema || '.' || tc.table_name || '.' || kcu.column_name || ':' ||
      cols.is_nullable || ':' || rc.delete_rule,
    '|' order by tc.table_schema, tc.table_name, kcu.column_name
  ), '')`
}

export function buildStokaUserReferenceContractSql() {
  return `select 'users_fk_contract', ${stokaUserReferenceContractExpression()}${stokaUserReferenceDiscoveryFromSql()};`
}

export function stokaUserReferenceContract() {
  return [...STOKA_USER_REFERENCE_CONTRACT]
}

export function assertStokaUserReferenceContract(serializedContract) {
  if (typeof serializedContract !== 'string') {
    throw new Error('Stoka users foreign-key contract query did not return a string')
  }
  const actual = serializedContract ? serializedContract.split('|') : []
  const expected = [...STOKA_USER_REFERENCE_CONTRACT]
  if (JSON.stringify(actual) === JSON.stringify(expected)) return true
  const unknown = actual.filter((reference) => !expected.includes(reference))
  const missing = expected.filter((reference) => !actual.includes(reference))
  const detail = [
    unknown.length ? `unknown: ${unknown.join(', ')}` : null,
    missing.length ? `missing: ${missing.join(', ')}` : null,
  ].filter(Boolean).join('; ')
  throw new Error(
    `Stoka users foreign-key schema changed outside the explicit account-erasure contract (${detail})`,
  )
}

export function assertStokaErasureSummary(summary, { requireErased = false } = {}) {
  const actualKeys = Object.keys(summary ?? {}).sort()
  const expectedKeys = [...STOKA_ERASURE_SUMMARY_KEYS].sort()
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new Error('Stoka account-erasure summary does not match the explicit ownership contract')
  }
  const invalid = Object.entries(summary).filter(
    ([_key, value]) => !Number.isSafeInteger(value) || value < 0,
  )
  if (invalid.length) throw new Error('Stoka account-erasure summary contains invalid counts')
  const residual = Object.entries(summary).filter(([_key, value]) => value !== 0)
  if (requireErased && residual.length) {
    throw new Error(
      `Stoka account-erasure postcondition failed; residual ownership remains in: ` +
      residual.map(([key]) => key).join(', '),
    )
  }
  return { erased: residual.length === 0 }
}

function stokaOperationLogPredicate(authExpr) {
  return `(
    user_id in (select id from target)
    or pg_temp.trada_jsonb_contains_identity(old_value, ${authExpr})
    or pg_temp.trada_jsonb_contains_identity(new_value, ${authExpr})
    or strpos(coalesce(reason, ''), ${authExpr}) > 0
    or pg_temp.trada_jsonb_contains_identity(old_value, (select id from target limit 1))
    or pg_temp.trada_jsonb_contains_identity(new_value, (select id from target limit 1))
    or strpos(coalesce(reason, ''), (select id from target limit 1)) > 0
    or exists (
      select 1 from target
      where (
        target.username <> '' and (
          pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.username)
          or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.username)
          or strpos(coalesce(operation_logs.reason, ''), target.username) > 0
        )
      ) or (
        target.display_name <> '' and (
          pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.display_name)
          or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.display_name)
          or strpos(coalesce(operation_logs.reason, ''), target.display_name) > 0
        )
      )
    )
  )`
}

function stokaOwnerPredicate(authExpr) {
  return `owner = ${authExpr}
    or owner in (select id from target)
    or owner in (select username from target)
    or owner in (select display_name from target)`
}

function stokaJsonRows(tableName, predicate, orderColumn = 'id') {
  return `(select coalesce(jsonb_agg(to_jsonb(row_value) order by row_value.${orderColumn}), '[]'::jsonb)
    from (select * from ${tableName} where ${predicate}) row_value)`
}

function stokaTargetSnapshotExpression(authExpr) {
  const operationLogPredicate = stokaOperationLogPredicate(authExpr)
  const ownerPredicate = stokaOwnerPredicate(authExpr)
  return `(with target as (select * from users where auth_user_id = ${authExpr})
    select jsonb_build_object(
      'users', ${stokaJsonRows('users', `auth_user_id = ${authExpr}`)},
      'user_customer_scopes', ${stokaJsonRows('user_customer_scopes', 'user_id in (select id from target)')},
      'user_permission_overrides', ${stokaJsonRows('user_permission_overrides', 'user_id in (select id from target)')},
      'user_preferences', ${stokaJsonRows('user_preferences', 'user_id in (select id from target)', 'user_id')},
      'user_default_managed_customers', ${stokaJsonRows('user_default_managed_customers', 'user_id in (select id from target)')},
      'customer_plans', ${stokaJsonRows('customer_plans', 'created_by in (select id from target)')},
      'customer_plan_split_templates', ${stokaJsonRows('customer_plan_split_templates', 'created_by in (select id from target)')},
      'feishu_bitable_settings', ${stokaJsonRows('feishu_bitable_settings', 'updated_by in (select id from target)')},
      'feishu_bitable_sync_runs', ${stokaJsonRows('feishu_bitable_sync_runs', 'triggered_by in (select id from target)')},
      'actual_pickups', ${stokaJsonRows('actual_pickups', 'created_by in (select id from target) or cancelled_by in (select id from target)')},
      'inventory_import_previews', ${stokaJsonRows('inventory_import_previews', 'actor_id in (select id from target)', 'token_hash')},
      'inventory_import_templates', ${stokaJsonRows('inventory_import_templates', 'created_by in (select id from target)')},
      'inventory_snapshots', ${stokaJsonRows('inventory_snapshots', 'operator_id in (select id from target)')},
      'shipment_import_mappings', ${stokaJsonRows('shipment_import_mappings', 'updated_by in (select id from target)')},
      'shipment_schedule_previews', ${stokaJsonRows('shipment_schedule_previews', 'actor_id in (select id from target)', 'token_hash')},
      'shipment_schedule_snapshots', ${stokaJsonRows('shipment_schedule_snapshots', 'confirmed_by in (select id from target)')},
      'shipments', ${stokaJsonRows('shipments', 'inventory_reminder_notified_by in (select id from target) or inventory_entered_by in (select id from target)')},
      'calculation_runs', ${stokaJsonRows('calculation_runs', 'triggered_by in (select id from target)')},
      'allocations', ${stokaJsonRows('allocations', 'adjusted_by in (select id from target)')},
      'shortages', ${stokaJsonRows('shortages', ownerPredicate)},
      'alerts', ${stokaJsonRows('alerts', ownerPredicate)},
      'operation_logs', ${stokaJsonRows('operation_logs', operationLogPredicate)},
      'backup_files', ${stokaJsonRows('backup_files', 'created_by in (select id from target)')},
      'restore_jobs', ${stokaJsonRows('restore_jobs', 'requested_by in (select id from target)')},
      'platform_session_reauth_blocks', ${stokaJsonRows(
    'platform_session_reauth_blocks',
    `stoka_user_id in (select id from target) or platform_account_id = ${authExpr}`,
    'session_fingerprint',
  )}
    )::text)`
}

export function buildStokaTargetSnapshotSql(authUserId) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  return `${stokaIdentityMatchFunctionSql()}
select 'target_snapshot', encode(convert_to(${stokaTargetSnapshotExpression(authExpr)}, 'UTF8'), 'base64');`
}

export function buildStokaSummarySql(authUserId) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  const operationLogPredicate = stokaOperationLogPredicate(authExpr)
  const ownerPredicate = stokaOwnerPredicate(authExpr)
  return `
${stokaIdentityMatchFunctionSql()}
with target as (select * from users where auth_user_id = ${authExpr})
select 'users', count(*)::bigint from target
union all select 'user_customer_scopes', count(*)::bigint from user_customer_scopes where user_id in (select id from target)
union all select 'user_permission_overrides', count(*)::bigint from user_permission_overrides where user_id in (select id from target)
union all select 'user_preferences', count(*)::bigint from user_preferences where user_id in (select id from target)
union all select 'user_default_managed_customers', count(*)::bigint from user_default_managed_customers where user_id in (select id from target)
union all select 'customer_plans_created_by', count(*)::bigint from customer_plans where created_by in (select id from target)
union all select 'customer_plan_split_templates_created_by', count(*)::bigint from customer_plan_split_templates where created_by in (select id from target)
union all select 'feishu_bitable_settings_updated_by', count(*)::bigint from feishu_bitable_settings where updated_by in (select id from target)
union all select 'feishu_bitable_sync_runs_triggered_by', count(*)::bigint from feishu_bitable_sync_runs where triggered_by in (select id from target)
union all select 'actual_pickups_created_by', count(*)::bigint from actual_pickups where created_by in (select id from target)
union all select 'actual_pickups_cancelled_by', count(*)::bigint from actual_pickups where cancelled_by in (select id from target)
union all select 'inventory_import_previews', count(*)::bigint from inventory_import_previews where actor_id in (select id from target)
union all select 'inventory_import_templates_created_by', count(*)::bigint from inventory_import_templates where created_by in (select id from target)
union all select 'inventory_snapshots_operator_id', count(*)::bigint from inventory_snapshots where operator_id in (select id from target)
union all select 'shipment_import_mappings_updated_by', count(*)::bigint from shipment_import_mappings where updated_by in (select id from target)
union all select 'shipment_schedule_previews', count(*)::bigint from shipment_schedule_previews where actor_id in (select id from target)
union all select 'shipment_schedule_snapshots_confirmed_by', count(*)::bigint from shipment_schedule_snapshots where confirmed_by in (select id from target)
union all select 'shipments_inventory_reminder_notified_by', count(*)::bigint from shipments where inventory_reminder_notified_by in (select id from target)
union all select 'shipments_inventory_entered_by', count(*)::bigint from shipments where inventory_entered_by in (select id from target)
union all select 'calculation_runs_triggered_by', count(*)::bigint from calculation_runs where triggered_by in (select id from target)
union all select 'allocations_adjusted_by', count(*)::bigint from allocations where adjusted_by in (select id from target)
union all select 'shortages_owner', count(*)::bigint from shortages where ${ownerPredicate}
union all select 'alerts_owner', count(*)::bigint from alerts where ${ownerPredicate}
union all select 'operation_logs', count(*)::bigint from operation_logs where ${operationLogPredicate}
union all select 'backup_files_created_by', count(*)::bigint from backup_files where created_by in (select id from target)
union all select 'restore_jobs_requested_by', count(*)::bigint from restore_jobs where requested_by in (select id from target)
union all select 'platform_session_reauth_blocks', count(*)::bigint from platform_session_reauth_blocks where stoka_user_id in (select id from target) or platform_account_id = ${authExpr}
order by 1;
`
}

function stokaIdentityMatchFunctionSql() {
  return `
create or replace function pg_temp.trada_jsonb_contains_identity(
  input_value jsonb,
  identity_text text
) returns boolean
language plpgsql
immutable
as $trada_contains_identity$
declare
  contains_identity boolean;
begin
  if input_value is null or identity_text is null or identity_text = '' then return false; end if;
  case jsonb_typeof(input_value)
    when 'object' then
      select coalesce(bool_or(
        strpos(entry.key, identity_text) > 0
        or pg_temp.trada_jsonb_contains_identity(entry.value, identity_text)
      ), false) into contains_identity
      from jsonb_each(input_value) as entry;
      return contains_identity;
    when 'array' then
      select coalesce(bool_or(
        pg_temp.trada_jsonb_contains_identity(item.value, identity_text)
      ), false) into contains_identity
      from jsonb_array_elements(input_value) as item;
      return contains_identity;
    when 'string' then
      return strpos(input_value #>> '{}', identity_text) > 0;
    else
      return false;
  end case;
end
$trada_contains_identity$;
`
}

function stokaIdentityScrubFunctionsSql() {
  return `
create or replace function pg_temp.trada_scrub_identity_text(
  input_value text,
  target_auth_user_id text,
  target_pseudonym text,
  target_local_user_id text,
  target_username text,
  target_display_name text
) returns text
language plpgsql
immutable
as $trada_scrub_text$
declare
  scrubbed text := input_value;
begin
  if scrubbed is null then return null; end if;
  if target_auth_user_id is not null and target_auth_user_id <> '' then
    scrubbed := replace(scrubbed, target_auth_user_id, target_pseudonym);
  end if;
  if target_local_user_id is not null and target_local_user_id <> '' then
    scrubbed := replace(scrubbed, target_local_user_id, target_pseudonym);
  end if;
  if target_display_name is not null and target_display_name <> '' then
    scrubbed := replace(scrubbed, target_display_name, '已删除账号');
  end if;
  if target_username is not null and target_username <> '' then
    scrubbed := replace(scrubbed, target_username, '');
  end if;
  return scrubbed;
end
$trada_scrub_text$;

create or replace function pg_temp.trada_scrub_identity_jsonb(
  input_value jsonb,
  target_auth_user_id text,
  target_pseudonym text,
  target_local_user_id text,
  target_username text,
  target_display_name text
) returns jsonb
language plpgsql
immutable
as $trada_scrub_jsonb$
declare
  scrubbed jsonb;
begin
  if input_value is null then return null; end if;
  case jsonb_typeof(input_value)
    when 'object' then
      select coalesce(
        jsonb_object_agg(
          pg_temp.trada_scrub_identity_text(
            entry.key,
            target_auth_user_id,
            target_pseudonym,
            target_local_user_id,
            target_username,
            target_display_name
          ),
          pg_temp.trada_scrub_identity_jsonb(
            entry.value,
            target_auth_user_id,
            target_pseudonym,
            target_local_user_id,
            target_username,
            target_display_name
          )
        ),
        '{}'::jsonb
      ) into scrubbed
      from jsonb_each(input_value) as entry;
      return scrubbed;
    when 'array' then
      select coalesce(
        jsonb_agg(
          pg_temp.trada_scrub_identity_jsonb(
            item.value,
            target_auth_user_id,
            target_pseudonym,
            target_local_user_id,
            target_username,
            target_display_name
          ) order by item.ordinality
        ),
        '[]'::jsonb
      ) into scrubbed
      from jsonb_array_elements(input_value) with ordinality as item(value, ordinality);
      return scrubbed;
    when 'string' then
      return to_jsonb(pg_temp.trada_scrub_identity_text(
        input_value #>> '{}',
        target_auth_user_id,
        target_pseudonym,
        target_local_user_id,
        target_username,
        target_display_name
      ));
    else
      return input_value;
  end case;
end
$trada_scrub_jsonb$;
`
}

export function buildStokaOperationLogScrubSql() {
  return `
with target as (
  select id, username, display_name
  from users where auth_user_id = current_setting('trada.auth_user_id')
),
updated as (
  update operation_logs
  set user_id = case
        when operation_logs.user_id = target.id then null
        else operation_logs.user_id
      end,
      old_value = pg_temp.trada_scrub_identity_jsonb(
        old_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        target.id,
        target.username,
        target.display_name
      ),
      new_value = pg_temp.trada_scrub_identity_jsonb(
        new_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        target.id,
        target.username,
        target.display_name
      ),
      reason = pg_temp.trada_scrub_identity_text(
        reason,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        target.id,
        target.username,
        target.display_name
      )
  from target
  where operation_logs.user_id = target.id
     or pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, current_setting('trada.auth_user_id'))
     or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, current_setting('trada.auth_user_id'))
     or strpos(coalesce(operation_logs.reason, ''), current_setting('trada.auth_user_id')) > 0
     or pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.id)
     or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.id)
     or strpos(coalesce(operation_logs.reason, ''), target.id) > 0
     or (
       target.username <> '' and (
         pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.username)
         or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.username)
         or strpos(coalesce(operation_logs.reason, ''), target.username) > 0
       )
     )
     or (
       target.display_name <> '' and (
         pg_temp.trada_jsonb_contains_identity(operation_logs.old_value, target.display_name)
         or pg_temp.trada_jsonb_contains_identity(operation_logs.new_value, target.display_name)
         or strpos(coalesce(operation_logs.reason, ''), target.display_name) > 0
       )
     )
  returning 1
)
select 'operation_logs', count(*)::bigint from updated;

with updated as (
  update operation_logs
  set old_value = pg_temp.trada_scrub_identity_jsonb(
        old_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        null,
        null,
        null
      ),
      new_value = pg_temp.trada_scrub_identity_jsonb(
        new_value,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        null,
        null,
        null
      ),
      reason = pg_temp.trada_scrub_identity_text(
        reason,
        current_setting('trada.auth_user_id'),
        current_setting('trada.pseudonym_auth_user_id'),
        null,
        null,
        null
      )
  where pg_temp.trada_jsonb_contains_identity(old_value, current_setting('trada.auth_user_id'))
     or pg_temp.trada_jsonb_contains_identity(new_value, current_setting('trada.auth_user_id'))
     or strpos(coalesce(reason, ''), current_setting('trada.auth_user_id')) > 0
  returning 1
)
select 'operation_logs_residual_auth', count(*)::bigint from updated;
`
}

export function buildStokaApplySql(authUserId, expectedTargetSnapshotBase64 = null) {
  const authExpr = stokaAuthSqlExpression(authUserId)
  const pseudonymExpr = stokaPseudonymSqlExpression(authUserId)
  const expectedSnapshotExpr = expectedTargetSnapshotBase64
    ? pgLiteral(expectedTargetSnapshotBase64)
    : ":'expected_target_snapshot'"
  return `
begin;
select set_config('trada.auth_user_id', ${authExpr}, true);
select set_config('trada.pseudonym_auth_user_id', ${pseudonymExpr}, true);
select set_config('trada.expected_target_snapshot', ${expectedSnapshotExpr}, true);

do $users_fk_contract_guard$
declare
  actual_contract text;
  expected_contract text := ${pgLiteral(STOKA_USER_REFERENCE_CONTRACT.join('|'))};
begin
  select ${stokaUserReferenceContractExpression()} into actual_contract
  ${stokaUserReferenceDiscoveryFromSql()};
  if actual_contract is distinct from expected_contract then
    raise exception 'Stoka users foreign-key schema changed outside the explicit account-erasure contract';
  end if;
end
$users_fk_contract_guard$;

${stokaIdentityMatchFunctionSql()}
${stokaIdentityScrubFunctionsSql()}

do $target_snapshot_guard$
declare
  actual_snapshot text;
  expected_snapshot text := convert_from(
    decode(current_setting('trada.expected_target_snapshot'), 'base64'),
    'UTF8'
  );
begin
  select ${stokaTargetSnapshotExpression("current_setting('trada.auth_user_id')")} into actual_snapshot;
  if actual_snapshot is distinct from expected_snapshot then
    raise exception 'Stoka target changed after the initial backup set; refusing account deletion';
  end if;
end
$target_snapshot_guard$;

${buildStokaOperationLogScrubSql()}

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update customer_plans
  set created_by = null,
      updated_at = now()
  where created_by in (select id from target)
  returning 1
)
select 'customer_plans_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update customer_plan_split_templates
  set created_by = null,
      updated_at = now()
  where created_by in (select id from target)
  returning 1
)
select 'customer_plan_split_templates_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update feishu_bitable_settings
  set updated_by = null,
      updated_at = now()
  where updated_by in (select id from target)
  returning 1
)
select 'feishu_bitable_settings_updated_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update feishu_bitable_sync_runs
  set triggered_by = null
  where triggered_by in (select id from target)
  returning 1
)
select 'feishu_bitable_sync_runs_triggered_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update actual_pickups
  set created_by = null,
      cancelled_by = null
  where created_by in (select id from target)
     or cancelled_by in (select id from target)
  returning 1
)
select 'actual_pickups_user_refs', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from inventory_import_previews
  where actor_id in (select id from target)
  returning 1
)
select 'inventory_import_previews', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update inventory_import_templates
  set created_by = null,
      updated_at = now()
  where created_by in (select id from target)
  returning 1
)
select 'inventory_import_templates_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update inventory_snapshots
  set operator_id = null
  where operator_id in (select id from target)
  returning 1
)
select 'inventory_snapshots_operator_id', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update shipment_import_mappings
  set updated_by = null,
      updated_at = now()
  where updated_by in (select id from target)
  returning 1
)
select 'shipment_import_mappings_updated_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from shipment_schedule_previews
  where actor_id in (select id from target)
  returning 1
)
select 'shipment_schedule_previews', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update shipment_schedule_snapshots
  set confirmed_by = null
  where confirmed_by in (select id from target)
  returning 1
)
select 'shipment_schedule_snapshots_confirmed_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update shipments
  set inventory_reminder_notified_by = null,
      inventory_entered_by = null,
      updated_at = now()
  where inventory_reminder_notified_by in (select id from target)
     or inventory_entered_by in (select id from target)
  returning 1
)
select 'shipments_user_refs', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update calculation_runs
  set triggered_by = null
  where triggered_by in (select id from target)
  returning 1
)
select 'calculation_runs_triggered_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update allocations
  set adjusted_by = null
  where adjusted_by in (select id from target)
  returning 1
)
select 'allocations_adjusted_by', count(*)::bigint from updated;

with target as (
  select id, username, display_name
  from users where auth_user_id = current_setting('trada.auth_user_id')
), updated as (
  update shortages
  set owner = '已删除账号'
  where owner = current_setting('trada.auth_user_id')
     or owner in (select id from target)
     or owner in (select username from target)
     or owner in (select display_name from target)
  returning 1
)
select 'shortages_owner', count(*)::bigint from updated;

with target as (
  select id, username, display_name
  from users where auth_user_id = current_setting('trada.auth_user_id')
), updated as (
  update alerts
  set owner = '已删除账号'
  where owner = current_setting('trada.auth_user_id')
     or owner in (select id from target)
     or owner in (select username from target)
     or owner in (select display_name from target)
  returning 1
)
select 'alerts_owner', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update backup_files
  set created_by = null
  where created_by in (select id from target)
  returning 1
)
select 'backup_files_created_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
updated as (
  update restore_jobs
  set requested_by = null
  where requested_by in (select id from target)
  returning 1
)
select 'restore_jobs_requested_by', count(*)::bigint from updated;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from platform_session_reauth_blocks
  where stoka_user_id in (select id from target)
     or platform_account_id = current_setting('trada.auth_user_id')
  returning 1
)
select 'platform_session_reauth_blocks', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_customer_scopes
  where user_id in (select id from target)
  returning 1
)
select 'user_customer_scopes', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_permission_overrides
  where user_id in (select id from target)
  returning 1
)
select 'user_permission_overrides', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_preferences
  where user_id in (select id from target)
  returning 1
)
select 'user_preferences', count(*)::bigint from deleted;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from user_default_managed_customers
  where user_id in (select id from target)
  returning 1
)
select 'user_default_managed_customers', count(*)::bigint from deleted;

do $stoka_erasure_postcondition$
begin
  if exists (
    with target as (
      select id, username, display_name
      from users where auth_user_id = current_setting('trada.auth_user_id')
    )
    select 1 from user_customer_scopes where user_id in (select id from target)
    union all select 1 from user_permission_overrides where user_id in (select id from target)
    union all select 1 from user_preferences where user_id in (select id from target)
    union all select 1 from user_default_managed_customers where user_id in (select id from target)
    union all select 1 from customer_plans where created_by in (select id from target)
    union all select 1 from customer_plan_split_templates where created_by in (select id from target)
    union all select 1 from feishu_bitable_settings where updated_by in (select id from target)
    union all select 1 from feishu_bitable_sync_runs where triggered_by in (select id from target)
    union all select 1 from actual_pickups where created_by in (select id from target) or cancelled_by in (select id from target)
    union all select 1 from inventory_import_previews where actor_id in (select id from target)
    union all select 1 from inventory_import_templates where created_by in (select id from target)
    union all select 1 from inventory_snapshots where operator_id in (select id from target)
    union all select 1 from shipment_import_mappings where updated_by in (select id from target)
    union all select 1 from shipment_schedule_previews where actor_id in (select id from target)
    union all select 1 from shipment_schedule_snapshots where confirmed_by in (select id from target)
    union all select 1 from shipments where inventory_reminder_notified_by in (select id from target) or inventory_entered_by in (select id from target)
    union all select 1 from calculation_runs where triggered_by in (select id from target)
    union all select 1 from allocations where adjusted_by in (select id from target)
    union all select 1 from shortages where ${stokaOwnerPredicate("current_setting('trada.auth_user_id')")}
    union all select 1 from alerts where ${stokaOwnerPredicate("current_setting('trada.auth_user_id')")}
    union all select 1 from operation_logs where ${stokaOperationLogPredicate("current_setting('trada.auth_user_id')")}
    union all select 1 from backup_files where created_by in (select id from target)
    union all select 1 from restore_jobs where requested_by in (select id from target)
    union all select 1 from platform_session_reauth_blocks
      where stoka_user_id in (select id from target)
         or platform_account_id = current_setting('trada.auth_user_id')
    limit 1
  ) then
    raise exception 'Stoka account-erasure postcondition failed; retained target ownership remains';
  end if;
end
$stoka_erasure_postcondition$;

with target as (select id from users where auth_user_id = current_setting('trada.auth_user_id')),
deleted as (
  delete from users
  where id in (select id from target)
  returning 1
)
select 'users', count(*)::bigint from deleted;

do $stoka_user_deletion_postcondition$
begin
  if exists (select 1 from users where auth_user_id = current_setting('trada.auth_user_id')) then
    raise exception 'Stoka account-erasure postcondition failed; target user still exists';
  end if;
end
$stoka_user_deletion_postcondition$;

commit;
`
}

function parseKeyValueRows(output) {
  const result = {}
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('\t')) continue
    const [key, value] = line.split('\t')
    if (!key) continue
    result[key] = /^-?\d+$/.test(value) ? Number(value) : value
  }
  return result
}

function externalCommandFailure(label, command, result) {
  const commandName = path.basename(String(command || 'unknown')) || 'unknown'
  const status = Number.isInteger(result?.status) ? String(result.status) : 'unavailable'
  const signal = typeof result?.signal === 'string' && /^[A-Z0-9]+$/.test(result.signal)
    ? result.signal
    : 'none'
  const spawnCode = typeof result?.error?.code === 'string' && /^[A-Z0-9_]+$/.test(result.error.code)
    ? result.error.code
    : 'none'
  return new Error(
    `${label} failed (command=${commandName}, status=${status}, signal=${signal}, ` +
    `spawnCode=${spawnCode}); command arguments and process output were redacted`,
    { cause: result?.error },
  )
}

function runCommand(command, args, options = {}) {
  const spawnCommand = options.spawnCommand ?? spawnSync
  const result = spawnCommand(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 20,
    stdio: options.stdio ?? 'pipe',
  })

  if (result.status !== 0) {
    throw externalCommandFailure(options.label ?? 'External command', command, result)
  }

  return result
}

export function runStokaPsql({
  sql,
  authUserId,
  composeDir,
  envFile,
  dbUser,
  dbName,
  useSudo,
  spawnCommand,
}) {
  const dockerArgs = [
    'docker',
    'compose',
    '--env-file',
    envFile,
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    dbUser,
    '-d',
    dbName,
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    `auth_user_id=${authUserId}`,
    '-v',
    `pseudonym_auth_user_id=${pseudonymizedAuthUserId(authUserId)}`,
    '-qAt',
    '-F',
    '\t',
    '-c',
    sql,
  ]
  const command = useSudo ? 'sudo' : dockerArgs.shift()
  const args = useSudo ? dockerArgs : dockerArgs
  const result = runCommand(command, args, {
    cwd: composeDir,
    label: 'Stoka psql',
    spawnCommand,
  })
  return parseKeyValueRows(result.stdout)
}

export function backupSqliteDatabase(sqlitePath, backupPath, identity = undefined) {
  const db = openSqlite(sqlitePath)
  try {
    withPrivateCreationUmask(() => {
      db.exec(`vacuum into ${sqliteLiteral(backupPath)}`)
    })
  } finally {
    db.close()
  }
  assertCreatedPrivateSingleLinkFile(backupPath, 'SQLite backup')

  const backup = new DatabaseSync(backupPath, { readOnly: true })
  let quickCheck
  try {
    const result = backup.prepare('pragma quick_check').get()
    quickCheck = String(Object.values(result ?? {})[0] ?? '')
    if (identity) {
      const table = backup
        .prepare("select name from sqlite_master where type = 'table' and name = ?")
        .get(identity.requiredTable)
      if (table?.name !== identity.requiredTable) {
        throw new Error(
          `SQLite backup schema identity failed for ${identity.databaseIdentity}: expected ${identity.requiredTable}`,
        )
      }
    }
  } finally {
    backup.close()
  }

  const sizeBytes = statSync(backupPath).size
  if (sizeBytes <= 0 || quickCheck !== 'ok') {
    throw new Error(`SQLite backup verification failed for ${backupPath}`)
  }

  return {
    path: backupPath,
    sizeBytes,
    sha256: createHash('sha256').update(readFileSync(backupPath)).digest('hex'),
    quickCheck,
  }
}

export function parseArgs(argv) {
  const [mode, ...rest] = argv
  if (!['dry-run', 'apply'].includes(mode)) {
    throw new Error('Usage: node scripts/ops/delete-auth-user.mjs <dry-run|apply> --auth-user-id <auth-user-id> [--platform-sqlite path] [--formdesk-sqlite path] [--seal-sqlite path] [--fapiaorule-sqlite path] [--fapiaorule-storage-dir path] [--expenses-sqlite path] [--expenses-storage-dir path] [--calculator-sqlite path]')
  }

  const defaultFapiaoruleSqlite = defaultSqlitePath(
    'FAPIAORULE_SQLITE_PATH',
    'backend/apps/fapiaorule/data/fapiaorule.sqlite',
  )
  const defaultExpensesSqlite = defaultSqlitePath(
    'EXPENSES_SQLITE_PATH',
    'backend/apps/expenses/data/expenses.sqlite',
  )
  const options = {
    mode,
    authUserId: '',
    platformSqlite: defaultSqlitePath(
      'PLATFORM_SQLITE_PATH',
      'backend/apps/platform/data/platform.sqlite',
    ),
    formdeskSqlite: defaultSqlitePath(
      'FORMDESK_SQLITE_PATH',
      'backend/apps/formdesk/data/formdesk.sqlite',
    ),
    sealSqlite: defaultSqlitePath(
      'SEAL_SQLITE_PATH',
      'backend/apps/seal/data/seal.sqlite',
    ),
    fapiaoruleSqlite: defaultFapiaoruleSqlite,
    fapiaoruleStorageDir: process.env.FAPIAORULE_STORAGE_DIR || path.join(
      path.dirname(defaultFapiaoruleSqlite),
      'uploads',
    ),
    expensesSqlite: defaultExpensesSqlite,
    calculatorSqlite: process.env.CALCULATOR_SQLITE_PATH
      || process.env.TRADA_CALCULATOR_SQLITE_PATH
      || path.join(repoRoot, 'backend/apps/calculator/data/calculator.sqlite'),
    calculatorRequired: Boolean(process.env.CALCULATOR_SQLITE_PATH || process.env.TRADA_CALCULATOR_SQLITE_PATH),
    expensesStorageDir: process.env.EXPENSES_STORAGE_DIR || path.join(
      path.dirname(defaultExpensesSqlite),
      'uploads',
    ),
    backupDir: process.env.TRADA_BACKUP_DIR || path.join(repoRoot, '.codex-local/backups', `auth-user-delete-${nowStamp()}`),
    stokaMode: 'docker',
    stokaComposeDir: path.join(repoRoot, 'backend/apps/stoka'),
    stokaEnvFile: '.env',
    stokaDbUser: 'stoka',
    stokaDbName: 'stoka',
    stokaSudo: true,
    confirmation: '',
  }
  let fapiaoruleSqliteFlag = false
  let fapiaoruleStorageDirFlag = false
  let expensesSqliteFlag = false
  let expensesStorageDirFlag = false

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    const next = () => {
      index += 1
      if (index >= rest.length) throw new Error(`${arg} requires a value`)
      return rest[index]
    }

    if (arg === '--auth-user-id') options.authUserId = next()
    else if (arg === '--platform-sqlite') options.platformSqlite = next()
    else if (arg === '--formdesk-sqlite') options.formdeskSqlite = next()
    else if (arg === '--seal-sqlite') options.sealSqlite = next()
    else if (arg === '--fapiaorule-sqlite') {
      options.fapiaoruleSqlite = next()
      fapiaoruleSqliteFlag = true
    } else if (arg === '--fapiaorule-storage-dir') {
      options.fapiaoruleStorageDir = next()
      fapiaoruleStorageDirFlag = true
    } else if (arg === '--expenses-sqlite') {
      options.expensesSqlite = next()
      expensesSqliteFlag = true
    } else if (arg === '--expenses-storage-dir') {
      options.expensesStorageDir = next()
      expensesStorageDirFlag = true
    } else if (arg === '--calculator-sqlite') {
      options.calculatorSqlite = next()
      options.calculatorRequired = true
    } else if (arg === '--backup-dir') options.backupDir = next()
    else if (arg === '--skip-stoka') options.stokaMode = 'none'
    else if (arg === '--stoka-compose-dir') options.stokaComposeDir = next()
    else if (arg === '--stoka-env-file') options.stokaEnvFile = next()
    else if (arg === '--stoka-db-user') options.stokaDbUser = next()
    else if (arg === '--stoka-db-name') options.stokaDbName = next()
    else if (arg === '--no-stoka-sudo') options.stokaSudo = false
    else if (arg === '--confirmation') options.confirmation = next()
    else throw new Error(`Unknown argument: ${arg}`)
  }

  if (fapiaoruleSqliteFlag && !fapiaoruleStorageDirFlag) {
    options.fapiaoruleStorageDir = path.join(path.dirname(options.fapiaoruleSqlite), 'uploads')
  }
  if (expensesSqliteFlag && !expensesStorageDirFlag) {
    options.expensesStorageDir = path.join(path.dirname(options.expensesSqlite), 'uploads')
  }
  options.authUserId = normalizeAuthUserId(options.authUserId)
  if (options.mode === 'apply' && options.confirmation !== APPLY_CONFIRMATION) {
    throw new Error(`apply requires --confirmation ${APPLY_CONFIRMATION}`)
  }

  return options
}

function writeDeleteAuthStokaBackup(contents, filePath, { beforeStorageMutation } = {}) {
  verifyStokaPostgresPlainDump(contents)
  writeDeleteAuthPrivateFileNoReplace(filePath, contents, {
    beforeStorageMutation,
    label: 'Stoka PostgreSQL backup artifact',
    phase: 'before-stoka-backup-publish',
  })
  return verifyStokaPostgresPlainDumpFile(filePath)
}

function writeDeleteAuthBackupIntegrityManifest({
  artifacts,
  beforeStorageMutation,
  directory,
  operation,
}) {
  securePrivateDirectory(directory, {
    create: true,
    label: 'Account deletion backup directory',
  })
  const resolvedDirectory = path.resolve(directory)
  const manifestArtifacts = {}
  for (const [key, artifact] of Object.entries(artifacts)) {
    if (
      !artifact?.path ||
      !artifact.databaseIdentity ||
      !artifact.format ||
      !artifact.schemaIdentity ||
      !artifact.source
    ) {
      throw new Error(`Backup artifact metadata is incomplete for ${key}`)
    }
    const resolvedArtifactPath = path.resolve(artifact.path)
    if (path.dirname(resolvedArtifactPath) !== resolvedDirectory) {
      throw new Error(`Backup artifact must be contained directly in its backup directory for ${key}`)
    }
    const contents = readPrivateRegularFileStable(artifact.path, {
      label: `${key} backup artifact`,
    })
    if (contents.length !== artifact.sizeBytes || digestBuffer(contents) !== artifact.sha256) {
      throw new Error(`Backup artifact size or SHA-256 mismatch for ${key}`)
    }
    const { path: _artifactPath, ...metadata } = artifact
    manifestArtifacts[key] = {
      ...metadata,
      filename: path.basename(artifact.path),
    }
  }
  const manifest = {
    schemaVersion: 2,
    operation,
    artifacts: manifestArtifacts,
  }
  const manifestPath = path.join(resolvedDirectory, 'backup-manifest.json')
  writeDeleteAuthPrivateFileNoReplace(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    {
      beforeStorageMutation,
      label: 'Account deletion backup manifest',
      phase: 'before-manifest-publish',
    },
  )
  return { manifest, manifestPath }
}

export function backupBeforeApply(
  options,
  { afterFapiaoMetadataSnapshot, beforeBackupControlMutation } = {},
) {
  securePrivateDirectory(options.backupDir, {
    create: true,
    label: 'Account deletion backup directory',
  })
  const stamp = nowStamp()
  const paths = {
    platform: path.join(options.backupDir, `passauth-${stamp}.sqlite`),
    formdesk: path.join(options.backupDir, `formdesk-${stamp}.sqlite`),
    seal: path.join(options.backupDir, `seal-${stamp}.sqlite`),
    fapiaorule: path.join(options.backupDir, `fapiaorule-${stamp}.sqlite`),
    fapiaoruleFiles: path.join(options.backupDir, `fapiaorule-batch-files-${stamp}.sqlite`),
    expenses: path.join(options.backupDir, `expenses-${stamp}.sqlite`),
    expensesFiles: path.join(options.backupDir, `expenses-batch-files-${stamp}.sqlite`),
    calculator: path.join(options.backupDir, `calculator-${stamp}.sqlite`),
    stoka: options.stokaMode === 'docker' ? path.join(options.backupDir, `stoka-${stamp}.sql`) : null,
  }

  const artifacts = {
    platform: {
      ...backupSqliteDatabase(options.platformSqlite, paths.platform, {
        databaseIdentity: 'passauth',
        requiredTable: 'shared_accounts',
      }),
      databaseIdentity: 'passauth',
      format: 'sqlite3',
      schemaIdentity: 'shared_accounts',
      source: 'passauth-sqlite',
    },
    formdesk: {
      ...backupSqliteDatabase(options.formdeskSqlite, paths.formdesk, {
        databaseIdentity: 'formdesk',
        requiredTable: 'users',
      }),
      databaseIdentity: 'formdesk',
      format: 'sqlite3',
      schemaIdentity: 'users',
      source: 'formdesk-sqlite',
    },
    seal: {
      ...backupSqliteDatabase(options.sealSqlite, paths.seal, {
        databaseIdentity: 'seal',
        requiredTable: 'seal_profiles',
      }),
      databaseIdentity: 'seal',
      format: 'sqlite3',
      schemaIdentity: 'seal_profiles',
      source: 'seal-sqlite',
    },
    fapiaorule: null,
    fapiaoruleFiles: null,
    expenses: null,
    expensesFiles: null,
    calculator: null,
    stoka: null,
  }
  for (const adapter of ACCOUNT_ERASURE_ADAPTERS) {
    Object.assign(artifacts, adapter.backup({
      options,
      paths,
      afterFapiaoMetadataSnapshot,
    }))
  }
  if (paths.stoka) {
    const dockerArgs = [
      'docker',
      'compose',
      '--env-file',
      options.stokaEnvFile,
      'exec',
      '-T',
      'postgres',
      'pg_dump',
      '-U',
      options.stokaDbUser,
      '-d',
      options.stokaDbName,
    ]
    const command = options.stokaSudo ? 'sudo' : dockerArgs.shift()
    const args = options.stokaSudo ? dockerArgs : dockerArgs
    const spawnCommand = options.spawnCommand ?? spawnSync
    const result = spawnCommand(command, args, {
      cwd: options.stokaComposeDir,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 200,
    })
    if (result.status !== 0) {
      throw externalCommandFailure('Stoka pg_dump', command, result)
    }
    artifacts.stoka = writeDeleteAuthStokaBackup(result.stdout, paths.stoka, {
      beforeStorageMutation: beforeBackupControlMutation,
    })
  }

  const manifest = writeDeleteAuthBackupIntegrityManifest({
    artifacts: Object.fromEntries(Object.entries(artifacts).filter(([, artifact]) => artifact !== null)),
    beforeStorageMutation: beforeBackupControlMutation,
    directory: options.backupDir,
    operation: 'delete-auth-user',
  })
  return { artifacts, manifestPath: manifest.manifestPath }
}

const ACCOUNT_ERASURE_ARTIFACT_IDENTITIES = Object.freeze({
  platform: ['passauth', 'sqlite3', 'shared_accounts', 'passauth-sqlite'],
  formdesk: ['formdesk', 'sqlite3', 'users', 'formdesk-sqlite'],
  seal: ['seal', 'sqlite3', 'seal_profiles', 'seal-sqlite'],
  fapiaorule: ['fapiaorule', 'sqlite3', 'fapiaorule_audit_logs', 'fapiaorule-sqlite'],
  fapiaoruleFiles: ['fapiaorule-files', 'sqlite3', 'fapiaorule_deleted_batch_files', 'fapiaorule-storage'],
  expenses: ['expenses', 'sqlite3', 'expenses_audit_logs', 'expenses-sqlite'],
  expensesFiles: ['expenses-files', 'sqlite3', 'expenses_deleted_batch_files', 'expenses-storage'],
  calculator: ['calculator', 'sqlite3', 'calculator_saved_calculations', 'calculator-sqlite'],
  stoka: ['stoka', 'postgresql-plain', 'stoka-critical-v1', 'stoka-postgres'],
})

function accountErasureCheckpointPath(backupDir) {
  return path.join(backupDir, ACCOUNT_ERASURE_CHECKPOINT_NAME)
}

function digestBuffer(contents) {
  return createHash('sha256').update(contents).digest('hex')
}

function exactObjectKeys(value, expectedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const actual = Object.keys(value).sort()
  const expected = [...expectedKeys].sort()
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label} has an incompatible shape`)
  }
}

function emptyPhaseMap(stokaEnabled) {
  return Object.fromEntries(ACCOUNT_ERASURE_PHASES.map((phase) => [
    phase,
    phase === 'stoka' && !stokaEnabled,
  ]))
}

function emptyResultMap(stokaEnabled) {
  return Object.fromEntries(ACCOUNT_ERASURE_PHASES.map((phase) => [
    phase,
    phase === 'stoka' && !stokaEnabled ? { skipped: true } : null,
  ]))
}

function finalEntryExpectationMatchesFile(expected, file) {
  const actual = finalEntryExpectation(file)
  return (
    actual.dev === expected.dev &&
    actual.ino === expected.ino &&
    actual.digest === expected.digest &&
    actual.nlink === expected.nlink
  )
}

function accountErasureCheckpointTemporaryPattern(checkpointName) {
  return new RegExp(
    `^\\.${checkpointName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.` +
    '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.tmp$',
  )
}

function validateCheckpointDisplacedGeneration(record, checkpointName) {
  if (record === null) return
  exactObjectKeys(
    record,
    ['temporaryName', 'dev', 'ino', 'mode', 'nlink', 'digest'],
    'Account erasure displaced checkpoint generation',
  )
  if (
    typeof record.temporaryName !== 'string' ||
    !accountErasureCheckpointTemporaryPattern(checkpointName).test(record.temporaryName) ||
    path.basename(record.temporaryName) !== record.temporaryName ||
    !/^\d+$/.test(record.dev ?? '') ||
    !/^\d+$/.test(record.ino ?? '') ||
    !/^\d+$/.test(record.mode ?? '') ||
    !/^[1-9]\d*$/.test(record.nlink ?? '') ||
    !/^[a-f0-9]{64}$/.test(record.digest ?? '')
  ) {
    throw new Error('Account erasure displaced checkpoint generation is invalid')
  }
}

function displacedCheckpointGenerationMatchesFile(record, file, { allowMarker = false } = {}) {
  return (
    record.dev === file.identity.dev.toString() &&
    record.ino === file.identity.ino.toString() &&
    record.mode === file.identity.mode.toString() &&
    record.nlink === file.identity.nlink.toString() &&
    (
      record.digest === file.sha256 ||
      (allowMarker && file.sha256 === expensesTerminalMarkerHash())
    )
  )
}

function recoverDisplacedCheckpointGeneration(backupRoot, checkpoint, beforeStorageMutation) {
  const record = checkpoint?.displacedGeneration
  if (!record) return
  const checkpointName = path.basename(accountErasureCheckpointPath(backupRoot))
  validateCheckpointDisplacedGeneration(record, checkpointName)
  const temporaryPath = path.join(backupRoot, record.temporaryName)
  if (!pathEntryExistsNoFollow(temporaryPath)) return
  const displaced = inspectExpensesRegularFileNoFollow(
    temporaryPath,
    'Displaced account erasure checkpoint generation',
  )
  if (
    !displacedCheckpointGenerationMatchesFile(record, displaced, { allowMarker: true }) ||
    displaced.identity.nlink !== 1n ||
    (displaced.identity.mode & 0o077n) !== 0n
  ) {
    throw new Error(
      'Displaced account erasure checkpoint generation does not match its authenticated current-checkpoint record; FOREIGN retained',
    )
  }
  beforeStorageMutation?.({
    checkpointPath: accountErasureCheckpointPath(backupRoot),
    phase: 'before-recovered-old-checkpoint-capture',
    temporaryPath,
  })
  terminallyEraseVerifiedFile({
    beforeStorageMutation,
    expectedFile: displaced,
    expectedHash: record.digest,
    filePath: temporaryPath,
    label: 'Displaced account erasure checkpoint generation',
    storageDir: backupRoot,
  })
}

function recoverSanitizedCheckpointGenerations(backupRoot, beforeStorageMutation) {
  const checkpointName = path.basename(accountErasureCheckpointPath(backupRoot))
  const temporaryPattern = accountErasureCheckpointTemporaryPattern(checkpointName)
  const candidates = readdirSync(backupRoot)
    .filter((name) => temporaryPattern.test(name))
    .sort()
  if (!candidates.length) return
  const terminalRoot = ensureGenericTerminalRoot(backupRoot, 'Account erasure checkpoint')
  const sourceChain = openBoundDirectoryChain(backupRoot, 'Account erasure backup directory')
  const terminalChain = openBoundDirectoryChain(
    terminalRoot,
    'Account erasure checkpoint terminal root',
  )
  try {
    for (const sourceName of candidates) {
      const sourcePath = path.join(backupRoot, sourceName)
      const marker = inspectExpensesRegularFileNoFollow(
        sourcePath,
        'Interrupted account erasure checkpoint marker',
      )
      if (
        marker.sha256 !== expensesTerminalMarkerHash() ||
        marker.identity.nlink !== 1n ||
        (marker.identity.mode & 0o077n) !== 0n
      ) {
        throw new Error(
          'Account erasure checkpoint temporary generation is not an authenticated terminal marker; ' +
          'offline recovery required',
        )
      }
      const terminalName = terminalEntryName()
      const terminalPath = path.join(terminalRoot, terminalName)
      beforeStorageMutation?.({
        checkpointPath: accountErasureCheckpointPath(backupRoot),
        phase: 'before-interrupted-checkpoint-marker-capture',
        temporaryPath: sourcePath,
        terminalPath,
      })
      runFinalEntryMutation({
        destinationChain: terminalChain,
        destinationName: terminalName,
        expected: finalEntryExpectation(marker),
        operation: 'rename-verified',
        sourceChain,
        sourceName,
      })
    }
  } finally {
    closeSync(terminalChain.target.fd)
    closeSync(sourceChain.target.fd)
  }
}

function recoverAccountErasureCheckpointGenerations(
  backupRoot,
  checkpoint,
  beforeStorageMutation,
) {
  recoverDisplacedCheckpointGeneration(backupRoot, checkpoint, beforeStorageMutation)
  recoverSanitizedCheckpointGenerations(backupRoot, beforeStorageMutation)
}

export function writeAccountErasureCheckpoint(
  backupDir,
  checkpoint,
  { beforeStorageMutation } = {},
) {
  const backupRoot = path.resolve(backupDir)
  securePrivateDirectory(backupRoot, {
    create: true,
    label: 'Account erasure backup directory',
  })
  recoverAccountErasureCheckpointGenerations(backupRoot, checkpoint, beforeStorageMutation)
  const checkpointPath = accountErasureCheckpointPath(backupRoot)
  const checkpointName = path.basename(checkpointPath)
  const temporaryName = `.${checkpointName}.${randomUUID()}.tmp`
  const temporaryPath = path.join(backupRoot, temporaryName)
  const pinnedCurrent = accountErasureCheckpointExpectations.get(checkpointPath) ?? null
  const currentExists = pathEntryExistsNoFollow(checkpointPath)
  if (pinnedCurrent && !currentExists) {
    throw new Error('Account erasure checkpoint disappeared after its identity was pinned')
  }
  if (!pinnedCurrent && currentExists) {
    throw new Error('Account erasure checkpoint exists without a validated pinned identity')
  }

  const backupChain = openBoundDirectoryChain(backupRoot, 'Account erasure backup directory')
  let publishedCheckpoint
  let temporaryExpected
  let publicationError = null
  try {
    let liveCurrent = null
    if (pinnedCurrent) {
      liveCurrent = inspectExpensesRegularFileNoFollow(
        checkpointPath,
        'Account erasure checkpoint',
      )
      if (
        liveCurrent.identity.nlink !== 1n ||
        (liveCurrent.identity.mode & 0o077n) !== 0n ||
        !finalEntryExpectationMatchesFile(pinnedCurrent, liveCurrent)
      ) {
        throw new Error('Account erasure checkpoint no longer matches its pinned identity')
      }
    }
    publishedCheckpoint = {
      ...checkpoint,
      ...(Object.hasOwn(checkpoint, 'schemaVersion')
        ? { schemaVersion: ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION }
        : {}),
      displacedGeneration: pinnedCurrent
        ? {
            temporaryName,
            dev: pinnedCurrent.dev,
            ino: pinnedCurrent.ino,
            mode: liveCurrent.identity.mode.toString(),
            nlink: pinnedCurrent.nlink,
            digest: pinnedCurrent.digest,
          }
        : null,
    }
    const contents = Buffer.from(`${JSON.stringify(publishedCheckpoint, null, 2)}\n`)
    temporaryExpected = createPrivateFileAt(backupChain, temporaryName, contents)
    beforeStorageMutation?.({
      checkpointPath,
      phase: pinnedCurrent ? 'before-checkpoint-exchange' : 'before-checkpoint-publish',
      temporaryPath,
    })
    if (!pinnedCurrent) {
      runFinalEntryMutation({
        destinationChain: backupChain,
        destinationName: checkpointName,
        expected: temporaryExpected,
        operation: 'rename-verified',
        sourceChain: backupChain,
        sourceName: temporaryName,
      })
    } else {
      runFinalEntryMutation({
        destinationChain: backupChain,
        destinationName: checkpointName,
        expected: temporaryExpected,
        expectedDestination: pinnedCurrent,
        operation: 'exchange-verified',
        sourceChain: backupChain,
        sourceName: temporaryName,
      })
    }
    accountErasureCheckpointExpectations.set(checkpointPath, temporaryExpected)
  } catch (error) {
    publicationError = error
  } finally {
    closeSync(backupChain.target.fd)
  }
  if (publicationError) {
    if (temporaryExpected && lstatIfExistsNoFollow(temporaryPath)) {
      const failedGeneration = inspectExpensesRegularFileNoFollow(
        temporaryPath,
        'Unpublished account erasure checkpoint generation',
      )
      if (!finalEntryExpectationMatchesFile(temporaryExpected, failedGeneration)) {
        throw new Error(
          'Unpublished account erasure checkpoint generation changed identity; FOREIGN retained',
          { cause: publicationError },
        )
      }
      terminallyEraseVerifiedFile({
        beforeStorageMutation,
        expectedFile: failedGeneration,
        expectedHash: failedGeneration.sha256,
        filePath: temporaryPath,
        label: 'Unpublished account erasure checkpoint generation',
        storageDir: backupRoot,
      })
    }
    throw publicationError
  }

  const published = inspectExpensesRegularFileNoFollow(
    checkpointPath,
    'Published account erasure checkpoint',
  )
  if (
    published.identity.nlink !== 1n ||
    (published.identity.mode & 0o077n) !== 0n ||
    !finalEntryExpectationMatchesFile(temporaryExpected, published)
  ) {
    throw new Error('Published account erasure checkpoint changed identity')
  }

  if (pinnedCurrent) {
    const terminalRoot = ensureGenericTerminalRoot(backupRoot, 'Account erasure checkpoint')
    const sourceChain = openBoundDirectoryChain(backupRoot, 'Account erasure backup directory')
    const terminalChain = openBoundDirectoryChain(
      terminalRoot,
      'Account erasure checkpoint terminal root',
    )
    const terminalName = terminalEntryName()
    const terminalPath = path.join(terminalRoot, terminalName)
    try {
      beforeStorageMutation?.({
        checkpointPath,
        phase: 'before-old-checkpoint-capture',
        temporaryPath,
        terminalPath,
      })
      sanitizeSourceThenCapture({
        beforeStorageMutation,
        destinationChain: terminalChain,
        destinationName: terminalName,
        expected: pinnedCurrent,
        label: 'Account erasure old checkpoint generation',
        sourceChain,
        sourceName: temporaryName,
        sourcePath: temporaryPath,
        terminalPath,
      })
    } finally {
      closeSync(terminalChain.target.fd)
      closeSync(sourceChain.target.fd)
    }
  }
  return publishedCheckpoint
}

function assertAccountErasureCheckpoint(checkpoint, options) {
  if (![
    ACCOUNT_ERASURE_CHECKPOINT_LEGACY_SCHEMA_VERSION,
    ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION,
  ].includes(checkpoint?.schemaVersion)) {
    throw new Error(
      'Account erasure checkpoint schemaVersion must be ' +
      `${ACCOUNT_ERASURE_CHECKPOINT_LEGACY_SCHEMA_VERSION} or ${ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION}`,
    )
  }
  const expectedKeys = [
    'schemaVersion',
    'authUserId',
    'state',
    'stokaEnabled',
    'freeze',
    'backupManifestDigest',
    'artifactKeys',
    'targetFingerprints',
    'stokaTargetSnapshot',
    'initialSummaries',
    'phases',
    'results',
  ]
  if (checkpoint.schemaVersion === ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION) {
    expectedKeys.push('displacedGeneration')
  }
  exactObjectKeys(checkpoint, expectedKeys, 'Account erasure checkpoint')
  if (checkpoint.schemaVersion === ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION) {
    validateCheckpointDisplacedGeneration(
      checkpoint.displacedGeneration,
      ACCOUNT_ERASURE_CHECKPOINT_NAME,
    )
  }
  if (checkpoint.authUserId !== options.authUserId) {
    throw new Error('Account erasure checkpoint belongs to a different auth user')
  }
  if (!['preparing', 'active'].includes(checkpoint.state)) {
    throw new Error('Account erasure checkpoint state is invalid')
  }
  if (checkpoint.stokaEnabled !== (options.stokaMode === 'docker')) {
    throw new Error('Account erasure checkpoint Stoka mode does not match this invocation')
  }
  exactObjectKeys(checkpoint.phases, ACCOUNT_ERASURE_PHASES, 'Account erasure checkpoint phases')
  exactObjectKeys(checkpoint.results, ACCOUNT_ERASURE_PHASES, 'Account erasure checkpoint results')
  for (const phase of ACCOUNT_ERASURE_PHASES) {
    if (typeof checkpoint.phases[phase] !== 'boolean') {
      throw new Error(`Account erasure checkpoint phase ${phase} must be boolean`)
    }
    if (checkpoint.phases[phase] && checkpoint.results[phase] === null) {
      throw new Error(`Account erasure checkpoint phase ${phase} is missing its durable result`)
    }
  }
  if (!checkpoint.stokaEnabled && !checkpoint.phases.stoka) {
    throw new Error('Account erasure checkpoint must mark disabled Stoka as skipped')
  }
  const orderedPhases = ACCOUNT_ERASURE_PHASES.filter((phase) => phase !== 'stoka' || checkpoint.stokaEnabled)
  let foundIncomplete = false
  for (const phase of orderedPhases) {
    if (!checkpoint.phases[phase]) foundIncomplete = true
    else if (foundIncomplete) {
      throw new Error('Account erasure checkpoint phases are out of order')
    }
  }
  if (checkpoint.state === 'active') {
    if (!/^[a-f0-9]{64}$/.test(checkpoint.backupManifestDigest ?? '')) {
      throw new Error('Account erasure checkpoint backup manifest digest is invalid')
    }
    if (!Array.isArray(checkpoint.artifactKeys) || checkpoint.artifactKeys.length < 4) {
      throw new Error('Account erasure checkpoint artifact keys are invalid')
    }
    exactObjectKeys(
      checkpoint.targetFingerprints,
      ['platform', 'formdesk', 'seal', 'fapiaorule', 'expenses', 'stoka'],
      'Account erasure target fingerprints',
    )
    exactObjectKeys(
      checkpoint.initialSummaries,
      ['platform', 'formdesk', 'seal', 'fapiaorule', 'expenses', 'stoka'],
      'Account erasure initial summaries',
    )
    const fapiaoRetired = inspectFapiaoRetirementState(options).retired
    for (const key of ['platform', 'formdesk', 'seal', 'fapiaorule', 'expenses']) {
      if (key === 'fapiaorule' && fapiaoRetired && checkpoint.targetFingerprints[key] === null) {
        continue
      }
      if (!/^[a-f0-9]{64}$/.test(checkpoint.targetFingerprints[key] ?? '')) {
        throw new Error(`Account erasure checkpoint target fingerprint is invalid for ${key}`)
      }
    }
  }
  if (checkpoint.stokaEnabled && typeof checkpoint.stokaTargetSnapshot !== 'string') {
    throw new Error('Account erasure checkpoint is missing the Stoka target snapshot')
  }
}

function readAccountErasureCheckpoint(options) {
  const checkpointPath = path.resolve(accountErasureCheckpointPath(options.backupDir))
  if (!pathEntryExistsNoFollow(checkpointPath)) {
    accountErasureCheckpointExpectations.delete(checkpointPath)
    return null
  }
  let checkpointContents
  let checkpoint
  try {
    checkpointContents = readPrivateRegularFileStable(
      checkpointPath,
      { label: 'Account erasure checkpoint' },
    )
    checkpoint = JSON.parse(checkpointContents.toString('utf8'))
  } catch (error) {
    throw new Error(
      `Account erasure checkpoint is invalid: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  assertAccountErasureCheckpoint(checkpoint, options)
  const inspected = inspectExpensesRegularFileNoFollow(
    checkpointPath,
    'Account erasure checkpoint',
  )
  if (
    inspected.identity.nlink !== 1n ||
    (inspected.identity.mode & 0o077n) !== 0n ||
    inspected.sha256 !== digestBuffer(checkpointContents)
  ) {
    throw new Error('Account erasure checkpoint changed after its validated read')
  }
  accountErasureCheckpointExpectations.set(
    checkpointPath,
    finalEntryExpectation(inspected),
  )
  return checkpoint
}

function validateAccountErasureBackupSet(options) {
  const manifestPath = path.join(options.backupDir, 'backup-manifest.json')
  const manifestContents = readPrivateRegularFileStable(
    manifestPath,
    { label: 'Account erasure backup manifest' },
  )
  let manifest
  try {
    manifest = JSON.parse(manifestContents.toString('utf8'))
  } catch (error) {
    throw new Error(`Account erasure backup manifest is invalid: ${error.message}`, { cause: error })
  }
  if (manifest?.schemaVersion !== 2 || manifest?.operation !== 'delete-auth-user') {
    throw new Error('Account erasure backup manifest identity is invalid')
  }
  const requiredKeys = ['platform', 'formdesk', 'seal', 'expenses']
  if (
    typeof options.calculatorSqlite === 'string'
    && options.calculatorSqlite.length > 0
    && pathEntryExistsNoFollow(options.calculatorSqlite)
  ) requiredKeys.push('calculator')
  if (!inspectFapiaoRetirementState(options).retired) requiredKeys.push('fapiaorule')
  if (options.stokaMode === 'docker') requiredKeys.push('stoka')
  for (const key of requiredKeys) {
    if (!manifest.artifacts?.[key]) throw new Error(`Account erasure backup manifest is missing ${key}`)
  }
  const allowedKeys = new Set([...requiredKeys, 'fapiaoruleFiles', 'expensesFiles', 'calculator'])
  for (const key of Object.keys(manifest.artifacts ?? {})) {
    if (!allowedKeys.has(key)) throw new Error(`Account erasure backup manifest has an unknown artifact: ${key}`)
  }

  const artifacts = {}
  for (const [key, entry] of Object.entries(manifest.artifacts)) {
    const expectedIdentity = ACCOUNT_ERASURE_ARTIFACT_IDENTITIES[key]
    if (!expectedIdentity) throw new Error(`Account erasure backup artifact identity is unknown: ${key}`)
    const [databaseIdentity, format, schemaIdentity, source] = expectedIdentity
    if (
      entry.databaseIdentity !== databaseIdentity || entry.format !== format ||
      entry.schemaIdentity !== schemaIdentity || entry.source !== source
    ) {
      throw new Error(`Account erasure backup artifact identity mismatch for ${key}`)
    }
    if (typeof entry.filename !== 'string' || path.basename(entry.filename) !== entry.filename) {
      throw new Error(`Account erasure backup artifact filename is unsafe for ${key}`)
    }
    const artifactPath = path.join(options.backupDir, entry.filename)
    const contents = readPrivateRegularFileStable(
      artifactPath,
      { label: `${key} account erasure backup` },
    )
    if (contents.length !== entry.sizeBytes || digestBuffer(contents) !== entry.sha256) {
      throw new Error(`Account erasure backup artifact size or SHA-256 mismatch for ${key}`)
    }
    if (key === 'stoka') {
      const verified = verifyStokaPostgresPlainDumpFile(artifactPath)
      if (verified.sha256 !== entry.sha256 || verified.sizeBytes !== entry.sizeBytes) {
        throw new Error('Stoka account erasure backup verification mismatch')
      }
    } else {
      const db = new DatabaseSync(artifactPath, { readOnly: true })
      try {
        const quickCheck = String(Object.values(db.prepare('pragma quick_check').get() ?? {})[0] ?? '')
        if (quickCheck !== 'ok' || !sqliteTableExists(db, schemaIdentity)) {
          throw new Error(`SQLite account erasure backup verification failed for ${key}`)
        }
      } finally {
        db.close()
      }
    }
    artifacts[key] = { ...entry, path: artifactPath }
  }
  for (const optionalKey of ['fapiaoruleFiles', 'expensesFiles', 'calculator', 'stoka']) {
    if (!Object.hasOwn(artifacts, optionalKey)) artifacts[optionalKey] = null
  }
  return {
    artifacts,
    artifactKeys: Object.keys(manifest.artifacts).sort(),
    manifestPath,
    manifestDigest: digestBuffer(manifestContents),
  }
}

function sqliteBackupTargetIdentity(backups, options) {
  const normalized = options.authUserId
  const readers = [
    ['platform', PLATFORM_ERASURE_SCHEMA, platformTargetSnapshot, 'passauth-target-v1', platformSummaryFromSnapshot],
    ['formdesk', FORMDESK_ERASURE_SCHEMA, formdeskTargetSnapshot, 'formdesk-target-v1', formdeskSummaryFromSnapshot],
    ['seal', SEAL_ERASURE_SCHEMA, sealTargetSnapshot, 'seal-target-v1', sealSummaryFromSnapshot],
  ]
  if (backups.artifacts.fapiaorule) {
    readers.push(['fapiaorule', FAPIAO_ERASURE_SCHEMA, fapiaoTargetSnapshot, 'fapiao-target-v1', (snapshot) => (
      fapiaoSummaryFromSnapshot(snapshot, options.fapiaoruleStorageDir)
    )])
  }
  const targetFingerprints = {}
  const initialSummaries = {}
  for (const [key, schema, snapshotReader, namespace, summaryReader] of readers) {
    const db = openSqlite(backups.artifacts[key].path, {
      databaseIdentity: `${key} initial backup`,
      readOnly: true,
      schema,
    })
    try {
      const snapshot = snapshotReader(db, normalized)
      targetFingerprints[key] = targetSnapshotFingerprint(namespace, snapshot)
      initialSummaries[key] = summaryReader(snapshot)
    } finally {
      db.close()
    }
  }
  if (!backups.artifacts.fapiaorule) {
    targetFingerprints.fapiaorule = null
    initialSummaries.fapiaorule = { retired: true, skipped: true }
  }
  const expenses = openExpensesSqlite(backups.artifacts.expenses.path, { readOnly: true })
  try {
    targetFingerprints.expenses = expensesTargetFingerprint(expenses, normalized)
    initialSummaries.expenses = inspectExpensesDeletion(
      expenses,
      options.expensesStorageDir,
      normalized,
    ).summary
  } finally {
    expenses.close()
  }
  return { initialSummaries, targetFingerprints }
}

function runStokaQuery(options, sql) {
  return runStokaPsql({
    sql,
    authUserId: options.authUserId,
    composeDir: options.stokaComposeDir,
    envFile: options.stokaEnvFile,
    dbUser: options.stokaDbUser,
    dbName: options.stokaDbName,
    useSudo: options.stokaSudo,
    spawnCommand: options.spawnCommand,
  })
}

function inspectAccountErasureTargets(options) {
  const result = {
    platform: purgePlatformSqlite({
      sqlitePath: options.platformSqlite, authUserId: options.authUserId, apply: false,
    }),
    formdesk: purgeFormdeskSqlite({
      sqlitePath: options.formdeskSqlite, authUserId: options.authUserId, apply: false,
    }),
    seal: purgeSealSqlite({
      sqlitePath: options.sealSqlite, authUserId: options.authUserId, apply: false,
    }),
    fapiaorule: purgeFapiaoErasureAdapter({ options, apply: false }),
    expenses: purgeExpensesSqlite({
      allowTestPathFallback: options.allowExpensesTestPathFallback ?? false,
      beforeStorageMutation: options.beforeExpensesStorageMutation,
      sqlitePath: options.expensesSqlite,
      storageDir: options.expensesStorageDir,
      authUserId: options.authUserId,
      apply: false,
    }),
    calculator: inspectCalculatorDeletion(options.calculatorSqlite, options.authUserId, {
      required: options.calculatorRequired,
    }),
    stoka: null,
    stokaTargetSnapshot: null,
  }
  if (options.stokaMode === 'docker') {
    const userReferenceContract = runStokaQuery(options, buildStokaUserReferenceContractSql())
      .users_fk_contract
    assertStokaUserReferenceContract(userReferenceContract)
    result.stoka = runStokaQuery(options, buildStokaSummarySql(options.authUserId))
    assertStokaErasureSummary(result.stoka)
    result.stokaTargetSnapshot = runStokaQuery(
      options,
      buildStokaTargetSnapshotSql(options.authUserId),
    ).target_snapshot
    if (typeof result.stokaTargetSnapshot !== 'string' || !result.stokaTargetSnapshot) {
      throw new Error('Stoka target snapshot preflight did not return a valid value')
    }
  }
  if (options.mode === 'apply') {
    if (!inspectFapiaoRetirementState(options).retired) {
      const fapiao = openSqlite(options.fapiaoruleSqlite, {
        databaseIdentity: 'Fapiao preflight',
        readOnly: true,
        schema: FAPIAO_ERASURE_SCHEMA,
      })
      try {
        const deletion = inspectFapiaoDeletion(fapiao, options.fapiaoruleStorageDir, options.authUserId)
        assertFapiaoStoragePathsSafe(
          options.fapiaoruleStorageDir,
          deletion.batchStoredPaths,
          deletion.fileStatuses,
        )
        const symlinkPaths = deletion.batchStoredPaths.filter(
          (_storedPath, index) => deletion.fileStatuses[index] === 'removable-symlink',
        )
        if (symlinkPaths.length) {
          throw new Error('Refusing Fapiao deletion: a referenced batch file is a symbolic link')
        }
      } finally {
        fapiao.close()
      }
    }
    if (result.expenses.pendingQuarantines === 0) {
      const expenses = openExpensesSqlite(options.expensesSqlite, { readOnly: true })
      try {
        const deletion = inspectExpensesDeletion(expenses, options.expensesStorageDir, options.authUserId)
        const statuses = deletion.batchStoredPaths.map((storedPath) => (
          expensesStorageFileStatus(options.expensesStorageDir, storedPath)
        ))
        assertExpensesStoragePathsSafe(
          options.expensesStorageDir,
          deletion.batchStoredPaths,
          statuses,
        )
      } finally {
        expenses.close()
      }
    }
  }
  return result
}

function activateAccountErasureCheckpoint({
  backups,
  checkpoint,
  options,
  stokaSummary,
}) {
  const identity = sqliteBackupTargetIdentity(backups, options)
  identity.targetFingerprints.stoka = checkpoint.stokaEnabled
    ? digestBuffer(Buffer.from(checkpoint.stokaTargetSnapshot, 'base64'))
    : null
  identity.initialSummaries.stoka = checkpoint.stokaEnabled ? stokaSummary : null
  return writeAccountErasureCheckpoint(options.backupDir, {
    ...checkpoint,
    state: 'active',
    backupManifestDigest: backups.manifestDigest,
    artifactKeys: backups.artifactKeys,
    targetFingerprints: identity.targetFingerprints,
    initialSummaries: identity.initialSummaries,
  }, { beforeStorageMutation: options.beforeCheckpointStorageMutation })
}

function assertActiveBackupBinding(checkpoint, backups, options) {
  if (checkpoint.backupManifestDigest !== backups.manifestDigest) {
    throw new Error('Account erasure checkpoint does not match the original backup manifest')
  }
  if (JSON.stringify(checkpoint.artifactKeys) !== JSON.stringify(backups.artifactKeys)) {
    throw new Error('Account erasure checkpoint artifact set does not match the original backup set')
  }
  const identity = sqliteBackupTargetIdentity(backups, options)
  for (const key of ['platform', 'formdesk', 'seal', 'fapiaorule', 'expenses']) {
    if (identity.targetFingerprints[key] !== checkpoint.targetFingerprints[key]) {
      throw new Error(`Account erasure initial target fingerprint mismatch for ${key}`)
    }
  }
  const stokaFingerprint = checkpoint.stokaEnabled
    ? digestBuffer(Buffer.from(checkpoint.stokaTargetSnapshot, 'base64'))
    : null
  if (stokaFingerprint !== checkpoint.targetFingerprints.stoka) {
    throw new Error('Account erasure initial target fingerprint mismatch for Stoka')
  }
}

function markAccountErasurePhase(options, checkpoint, phase, result) {
  return writeAccountErasureCheckpoint(options.backupDir, {
    ...checkpoint,
    phases: { ...checkpoint.phases, [phase]: true },
    results: { ...checkpoint.results, [phase]: result },
  }, { beforeStorageMutation: options.beforeCheckpointStorageMutation })
}

function runAccountErasurePhase(phase, { backups, checkpoint, options }) {
  if (phase === 'expenses') {
    return ACCOUNT_ERASURE_ADAPTERS.find((adapter) => adapter.key === phase).purge({
      options, apply: true, backups, checkpoint,
    })
  }
  if (phase === 'fapiaorule') {
    return ACCOUNT_ERASURE_ADAPTERS.find((adapter) => adapter.key === phase).purge({
      options, apply: true, backups,
    })
  }
  if (phase === 'seal') {
    return purgeSealSqlite({
      sqlitePath: options.sealSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.seal.path,
    })
  }
  if (phase === 'formdesk') {
    return purgeFormdeskSqlite({
      sqlitePath: options.formdeskSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.formdesk.path,
    })
  }
  if (phase === 'stoka') {
    const currentSummary = runStokaQuery(options, buildStokaSummarySql(options.authUserId))
    if (assertStokaErasureSummary(currentSummary).erased) return checkpoint.initialSummaries.stoka
    const result = runStokaQuery(
      options,
      buildStokaApplySql(options.authUserId, checkpoint.stokaTargetSnapshot),
    )
    const residualSummary = runStokaQuery(options, buildStokaSummarySql(options.authUserId))
    assertStokaErasureSummary(residualSummary, { requireErased: true })
    return result
  }
  if (phase === 'platform') {
    purgeCalculatorSqlite({
      sqlitePath: options.calculatorSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.calculator?.path ?? null,
    })
    return purgePlatformSqlite({
      sqlitePath: options.platformSqlite,
      authUserId: options.authUserId,
      apply: true,
      metadataBackupPath: backups.artifacts.platform.path,
    })
  }
  throw new Error(`Unknown account erasure phase: ${phase}`)
}

export function runCli(options) {
  const inspection = inspectAccountErasureTargets(options)
  if (options.mode === 'dry-run') {
    const { stokaTargetSnapshot: _stokaTargetSnapshot, ...results } = inspection
    return {
      authUserId: options.authUserId,
      mode: options.mode,
      freeze: null,
      backups: null,
      ...results,
    }
  }

  let checkpoint = readAccountErasureCheckpoint(options)
  let backups
  if (!checkpoint) {
    if (pathEntryExistsNoFollow(path.join(options.backupDir, 'backup-manifest.json'))) {
      throw new Error('Refusing account deletion: backup manifest exists without its durable checkpoint')
    }
    const freeze = freezePlatformAccountForDeletion({
      sqlitePath: options.platformSqlite,
      authUserId: options.authUserId,
    })
    let recoveredExpensesSummary = null
    try {
      recoveredExpensesSummary = recoverExpensesQuarantineBeforeBackup({
        allowTestPathFallback: options.allowExpensesTestPathFallback ?? false,
        beforeStorageMutation: options.beforeExpensesStorageMutation,
        sqlitePath: options.expensesSqlite,
        storageDir: options.expensesStorageDir,
        authUserId: options.authUserId,
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Expenses quarantine recovery failed after the target account was disabled; the account remains disabled. ${detail}`,
        { cause: error },
      )
    }
    const stokaTargetSnapshot = options.stokaMode === 'docker'
      ? runStokaQuery(options, buildStokaTargetSnapshotSql(options.authUserId)).target_snapshot
      : null
    const phases = emptyPhaseMap(options.stokaMode === 'docker')
    const results = emptyResultMap(options.stokaMode === 'docker')
    if (recoveredExpensesSummary) {
      phases.expenses = true
      results.expenses = { ...recoveredExpensesSummary, warnings: [] }
    }
    checkpoint = writeAccountErasureCheckpoint(options.backupDir, {
      schemaVersion: ACCOUNT_ERASURE_CHECKPOINT_SCHEMA_VERSION,
      authUserId: options.authUserId,
      state: 'preparing',
      stokaEnabled: options.stokaMode === 'docker',
      freeze,
      backupManifestDigest: null,
      artifactKeys: [],
      targetFingerprints: null,
      stokaTargetSnapshot,
      initialSummaries: null,
      phases,
      results,
    }, { beforeStorageMutation: options.beforeCheckpointStorageMutation })
    try {
      backupBeforeApply(options, {
        afterFapiaoMetadataSnapshot: options.afterFapiaoMetadataSnapshot,
        beforeBackupControlMutation: options.beforeBackupControlMutation,
      })
      backups = validateAccountErasureBackupSet(options)
      if (checkpoint.stokaEnabled) {
        const afterBackup = runStokaQuery(
          options,
          buildStokaTargetSnapshotSql(options.authUserId),
        ).target_snapshot
        if (afterBackup !== checkpoint.stokaTargetSnapshot) {
          throw new Error('Stoka target changed while the initial backup set was being captured')
        }
      }
      checkpoint = activateAccountErasureCheckpoint({
        backups,
        checkpoint,
        options,
        stokaSummary: inspection.stoka,
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Deletion backup failed after the target account was disabled; the account remains disabled. ${detail}`,
        { cause: error },
      )
    }
  } else {
    backups = validateAccountErasureBackupSet(options)
    if (checkpoint.state === 'preparing') {
      if (checkpoint.stokaEnabled) {
        const currentSnapshot = runStokaQuery(
          options,
          buildStokaTargetSnapshotSql(options.authUserId),
        ).target_snapshot
        if (currentSnapshot !== checkpoint.stokaTargetSnapshot) {
          throw new Error('Stoka target changed after the original backup attempt; refusing recovery')
        }
      }
      checkpoint = activateAccountErasureCheckpoint({
        backups,
        checkpoint,
        options,
        stokaSummary: inspection.stoka,
      })
    } else {
      assertActiveBackupBinding(checkpoint, backups, options)
      recoverAccountErasureCheckpointGenerations(
        path.resolve(options.backupDir),
        checkpoint,
        options.beforeCheckpointStorageMutation,
      )
    }
  }

  for (const phase of ACCOUNT_ERASURE_PHASES) {
    if (checkpoint.phases[phase]) continue
    options.beforeAccountErasurePhase?.({ phase, checkpoint, backups })
    const phaseResult = runAccountErasurePhase(phase, { backups, checkpoint, options })
    if (
      phase === 'expenses' &&
      (phaseResult?.recoveryRequired || (phaseResult?.warnings?.length ?? 0) > 0)
    ) {
      throw new ExpensesPostCommitCleanupRequiredError(phaseResult)
    }
    options.afterAccountErasurePhase?.({ phase, result: phaseResult, checkpoint, backups })
    checkpoint = markAccountErasurePhase(options, checkpoint, phase, phaseResult)
  }

  return {
    authUserId: options.authUserId,
    mode: options.mode,
    freeze: checkpoint.freeze,
    backups: { artifacts: backups.artifacts, manifestPath: backups.manifestPath },
    platform: checkpoint.results.platform,
    formdesk: checkpoint.results.formdesk,
    seal: checkpoint.results.seal,
    fapiaorule: checkpoint.results.fapiaorule,
    expenses: checkpoint.results.expenses,
    calculator: inspectCalculatorDeletion(options.calculatorSqlite, options.authUserId, {
      required: options.calculatorRequired,
    }),
    stoka: checkpoint.stokaEnabled ? checkpoint.results.stoka : null,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = runCli(options)
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
