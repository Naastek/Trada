"""Completed-backup closure adapters; no shell sourcing, DB reads, or source writes."""
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import re
import stat

spec = importlib.util.spec_from_file_location('trada_backup_cas', Path(__file__).with_name('backup-content-store.py'))
cas = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cas)
require = cas.require
SQLITE_TABLES = {'passauth': 'shared_accounts', 'formdesk': 'users', 'seal': 'seal_cases', 'expenses': 'custom_rule_categories', 'calculator': 'calculator_saved_calculations', 'folio': 'folio_records', 'label': 'label_user_templates'}
SQLITE = set(SQLITE_TABLES)
RICHER_FILES = {'database': 'database.dump', 'attachmentsArchive': 'attachments.tar', 'attachmentsManifest': 'attachments-manifest.json'}


class ArchivedBackup:
    def __init__(self, store, rows, prefix):
        self.store, self.rows, self.prefix = Path(store), rows, prefix
        self.name = prefix.split('/')[-1]

    def lookup(self, relative):
        cas.safe_path(relative)
        name = self.prefix + '/' + relative
        require(name in self.rows, 'Archived backup closure is missing a required artifact')
        return self.rows[name]


def root_name(root):
    return root.name if isinstance(root, ArchivedBackup) else Path(root).name


def child_root(root, component):
    return ArchivedBackup(root.store, root.rows, root.prefix + '/' + component) if isinstance(root, ArchivedBackup) else Path(root) / component


def contents(root, relative):
    out = io.BytesIO()
    if isinstance(root, ArchivedBackup):
        item = root.lookup(relative)
        require(item['sizeBytes'] <= cas.JSON_LIMIT, 'Metadata exceeds JSON budget')
        cas.transfer(root.store / 'objects', item['sha256'], out, item['sizeBytes'])
    else:
        cas.transfer(root, relative, out, cas.JSON_LIMIT)
    return out.getvalue()


def json_file(root, relative):
    raw = contents(root, relative)
    return cas.parse_json(raw), {'sha256': hashlib.sha256(raw).hexdigest(), 'sizeBytes': len(raw)}


def entry(root, relative, prefix, expected=None):
    if expected is not None:
        require(type(expected.get('sizeBytes')) is int and 0 <= expected['sizeBytes'] <= cas.MAX_BYTES, 'Invalid artifact size')
        require(isinstance(expected.get('sha256'), str) and re.fullmatch('[a-f0-9]{64}', expected['sha256']), 'Invalid artifact digest')
    if isinstance(root, ArchivedBackup):
        row = root.lookup(relative)
        actual = {key: row[key] for key in ('sha256', 'sizeBytes')}
    else:
        actual = cas.transfer(root, relative, limit=expected['sizeBytes'] if expected else cas.MAX_BYTES)
    if expected is not None:
        require(actual == {'sizeBytes': expected['sizeBytes'], 'sha256': expected['sha256']}, 'Artifact differs from completed manifest')
    return {'root': str(root) if isinstance(root, ArchivedBackup) else str(Path(root).absolute()), 'relative': relative, 'path': prefix + '/' + relative, **actual}


def exact_tree(root, files):
    expected = set(files)
    for name in files:
        cas.safe_path(name)
        expected.update(str(parent) for parent in Path(name).parents if str(parent) != '.')
    if isinstance(root, ArchivedBackup):
        actual_files = {name[len(root.prefix) + 1:] for name in root.rows if name.startswith(root.prefix + '/')}
        require(actual_files == set(files), 'Archived backup has missing or unclassified entries')
        return
    actual = set()
    # Traversal is bounded and never follows links. Each file read additionally
    # uses openat/O_NOFOLLOW, including every descendant directory component.
    pending = [(Path(root), '')]
    while pending:
        current, prefix = pending.pop()
        with cas.directory_fd(current, source=True):
            for child in current.iterdir():
                name = prefix + child.name
                identity = child.lstat()
                require(not stat.S_ISLNK(identity.st_mode), 'Backup tree contains symlink')
                actual.add(name)
                require(len(actual) <= cas.MAX_FILES * 2, 'Backup tree too large')
                if stat.S_ISDIR(identity.st_mode):
                    pending.append((child, name + '/'))
                else:
                    cas.private(identity, owners={0, Path(root).stat().st_uid} if os.geteuid() == 0 else None)
    require(actual == expected, 'Backup tree has missing or unclassified entries; preserve and classify them before archival')


def richer(root, prefix=None):
    manifest, manifest_identity = json_file(root, 'backup-manifest.json')
    require(manifest.get('schemaVersion') == 1 and manifest.get('application') == 'richer' and manifest.get('databaseIdentity') == 'richer' and manifest.get('databaseFormat') == 'postgresql-custom' and manifest.get('databaseSnapshot') == 'pg-dump-consistent-snapshot', 'Invalid Richer identity')
    require(isinstance(manifest.get('backupId'), str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{2,127}', manifest['backupId']), 'Invalid Richer backup ID')
    require(root_name(root) == manifest['backupId'], 'Richer directory is not the completed backup identity')
    prefix = prefix or manifest['backupId']
    require(isinstance(manifest.get('artifacts'), dict) and set(manifest['artifacts']) == set(RICHER_FILES), 'Incomplete Richer artifact set')
    rows = [entry(root, 'backup-manifest.json', prefix, manifest_identity)]
    for key, filename in RICHER_FILES.items():
        expected = manifest['artifacts'][key]
        require(expected.get('filename') == filename, 'Invalid Richer filename')
        rows.append(entry(root, filename, prefix, expected))
    inventory, inventory_identity = json_file(root, 'attachments-manifest.json')
    require(inventory_identity == {key: manifest['artifacts']['attachmentsManifest'][key] for key in ('sha256', 'sizeBytes')}, 'Attachment inventory changed after validation')
    require(inventory.get('schemaVersion') == 1 and inventory.get('algorithm') == 'sha256', 'Invalid attachment inventory schema')
    require(isinstance(inventory.get('entries'), list) and manifest.get('attachments', {}).get('entryCount') == len(inventory['entries']), 'Richer attachment count mismatch')
    previous = ''
    for item in inventory['entries']:
        cas.safe_path(item.get('path'))
        require(item['path'] > previous and type(item.get('sizeBytes')) is int and item['sizeBytes'] >= 0 and isinstance(item.get('sha256'), str) and re.fullmatch('[a-f0-9]{64}', item['sha256']), 'Invalid attachment entry')
        previous = item['path']
    exact_tree(root, ['backup-manifest.json', *RICHER_FILES.values()])
    return rows


def checkpoint(root, richer_source=None):
    manifest, manifest_identity = json_file(root, 'backup-manifest.json')
    require(set(manifest) == {'schemaVersion', 'operation', 'artifacts'} and manifest['schemaVersion'] == 2, 'Unsupported deployment manifest')
    require(isinstance(manifest['operation'], str) and re.fullmatch(r'(?:production-deploy|app-deploy|production-deploy-quiesced):[A-Za-z0-9._-]+', manifest['operation']), 'Invalid deployment operation')
    operation_kind, release_id = manifest['operation'].split(':', 1)
    require(re.fullmatch('[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z-[0-9]+', release_id), 'Unsupported release identity')
    expected_directory = release_id + ('-quiesced' if operation_kind == 'production-deploy-quiesced' else '')
    require(root_name(root) == expected_directory, 'Checkpoint directory is not the completed release identity')
    artifacts = manifest['artifacts']
    require(isinstance(artifacts, dict) and set(artifacts) <= SQLITE | {'stoka', 'richer'}, 'Unknown deployment artifact')
    if operation_kind == 'app-deploy':
        require('passauth' not in artifacts, 'App checkpoint cannot include PassAuth')
    if manifest['operation'].startswith('production-deploy:'):
        require(set(artifacts) <= SQLITE | {'stoka'}, 'Full checkpoint has unexpected app')
        require({'passauth', 'formdesk', 'seal', 'stoka'} <= set(artifacts), 'Incomplete full deployment checkpoint')
    if manifest['operation'].startswith('production-deploy-quiesced:'):
        require(set(artifacts) <= {'formdesk', 'stoka', 'folio', 'richer'}, 'Unexpected quiesced artifact')
        require({'formdesk', 'stoka'} <= set(artifacts), 'Incomplete quiesced checkpoint')
    prefix = root_name(root)
    rows = [entry(root, 'backup-manifest.json', prefix, manifest_identity)]
    for app, artifact in artifacts.items():
        expected_filename = app + '.sqlite' if app in SQLITE else 'stoka.sql' if app == 'stoka' else 'richer-backup-manifest.json'
        require(isinstance(artifact, dict) and artifact.get('databaseIdentity') == app and artifact.get('filename') == expected_filename, 'Invalid deployment artifact identity')
        expected_format = 'sqlite3' if app in SQLITE else 'postgresql-plain' if app == 'stoka' else 'richer-backup-manifest'
        require(artifact.get('format') == expected_format and isinstance(artifact.get('schemaIdentity'), str) and isinstance(artifact.get('source'), str), 'Invalid artifact format or source')
        schema = SQLITE_TABLES[app] if app in SQLITE else 'stoka-critical-v1' if app == 'stoka' else 'richer-backup-manifest-v1'
        source = app + '-sqlite' if app in SQLITE else 'stoka-postgres' if app == 'stoka' else 'richer-backup-production'
        require(artifact['schemaIdentity'] == schema and artifact['source'] == source, 'Invalid schema or producer identity')
        if app in SQLITE:
            require(artifact.get('quickCheck') == 'ok', 'SQLite checkpoint lacks successful producer verification')
        rows.append(entry(root, expected_filename, prefix, artifact))
    exact_tree(root, [row['relative'] for row in rows])
    if 'richer' in artifacts:
        require(richer_source is not None, 'Richer closure requires explicit --richer-source; never follow stored absolute paths')
        rich_rows = richer(richer_source)
        anchor = next(row for row in rich_rows if row['relative'] == 'backup-manifest.json')
        require(anchor['sha256'] == artifacts['richer'].get('verifiedBackupManifestSha256') == artifacts['richer']['sha256'] and anchor['sizeBytes'] == artifacts['richer']['sizeBytes'], 'Richer closure is not the checkpoint-linked backup')
        rows.extend(rich_rows)
    else:
        require(richer_source is None, 'Unexpected unrelated Richer source')
    return {'kind': 'deployment-checkpoint', 'sourceIdentity': {'operation': manifest['operation'], 'components': sorted(artifacts), 'manifestSha256': rows[0]['sha256']}, 'files': rows}


def daily(root):
    name = root_name(root)
    require(re.fullmatch(r'daily-[0-9]{8}', name), 'Only completed daily directories are accepted')
    metadata_raw = contents(root, 'metadata.env')
    metadata = {}
    for line in metadata_raw.decode('utf8').splitlines():
        key, separator, value = line.partition('=')
        require(separator and key not in metadata, 'Invalid daily metadata')
        metadata[key] = value
    require(metadata.get('policy_version') == '3' and metadata.get('project') == 'trada' and metadata.get('kind') == 'daily' and metadata.get('retention_key') == 'trada:daily:' + name[6:], 'Unsupported daily identity')
    require(metadata.get('components') == 'passauth,formdesk,seal,expenses,calculator,folio,label,stoka-postgresql,richer-postgresql,richer-attachments', 'Incomplete daily coverage')
    component = 'trada-richer-daily-' + name[6:]
    expected = {app + '.sqlite' for app in SQLITE} | {'stoka.dump', 'seal-files.tar.gz', 'expenses-uploads.tar.gz', 'metadata.env'} | {component + '/' + filename for filename in ['backup-manifest.json', *RICHER_FILES.values()]}
    text_only = metadata.get('expenses_attachments') == 'excluded'
    if not isinstance(root, ArchivedBackup):
        require(text_only, 'Expenses attachment copies are retired; project the mixed daily backup before capture')
    if text_only:
        expected.remove('expenses-uploads.tar.gz')
    checksums_raw = contents(root, 'SHA256SUMS')
    checksums = {}
    for line in checksums_raw.decode('ascii').splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  (.+)', line)
        require(match is not None and match[2] not in checksums, 'Invalid or duplicate checksum line')
        cas.safe_path(match[2])
        checksums[match[2]] = match[1]
    require(set(checksums) == expected, 'Daily checksum closure is incomplete')
    require(hashlib.sha256(metadata_raw).hexdigest() == checksums['metadata.env'], 'Daily metadata changed after validation')
    rows = [entry(root, 'SHA256SUMS', name, {'sha256': hashlib.sha256(checksums_raw).hexdigest(), 'sizeBytes': len(checksums_raw)})]
    for filename in sorted(expected):
        row = entry(root, filename, name)
        require(row['sha256'] == checksums[filename], 'Daily checksum mismatch')
        rows.append(row)
    richer(child_root(root, component))
    exact_tree(root, expected | {'SHA256SUMS'})
    return {'kind': 'daily-v3', 'sourceIdentity': {'retentionKey': metadata['retention_key'], 'checksumsSha256': rows[0]['sha256']}, 'files': rows}


def source_budget(roots):
    total, files = 0, 0
    pending = [Path(root) for root in roots if root is not None]
    while pending:
        current = pending.pop()
        with cas.directory_fd(current, source=True):
            for item in current.iterdir():
                value = item.lstat()
                require(not stat.S_ISLNK(value.st_mode), 'Source budget walk refuses links')
                if stat.S_ISDIR(value.st_mode):
                    pending.append(item)
                else:
                    cas.private(value, owners={0, current.stat().st_uid} if os.geteuid() == 0 else None)
                    total += value.st_size
                    files += 1
                    require(total <= cas.MAX_BYTES and files <= cas.MAX_FILES, 'Completed source exceeds archival budget')
                require(len(pending) + files <= cas.MAX_FILES * 2, 'Source tree exceeds entry budget')


def plan(command, root, richer_source=None):
    source_budget([root, richer_source])
    if command == 'capture-checkpoint':
        return checkpoint(root, richer_source)
    require(richer_source is None, '--richer-source only applies to a checkpoint')
    if command == 'capture-daily':
        return daily(root)
    require(command == 'capture-richer', 'Unknown adapter')
    rows = richer(root)
    return {'kind': 'richer', 'sourceIdentity': {'manifestSha256': rows[0]['sha256']}, 'files': rows}


def verify_archived_closure(store, manifest):
    rows = {row['path']: row for row in manifest['files']}
    prefixes = {name.split('/')[0] for name in rows}
    identity = manifest['sourceIdentity']
    if manifest['kind'] == 'deployment-checkpoint':
        operation = identity.get('operation', '')
        require(isinstance(operation, str) and ':' in operation, 'Missing checkpoint source identity')
        kind, release = operation.split(':', 1)
        primary = release + ('-quiesced' if kind == 'production-deploy-quiesced' else '')
        require(primary in prefixes and 1 <= len(prefixes) <= 2, 'Invalid checkpoint component roots')
        others = prefixes - {primary}
        rich = ArchivedBackup(store, rows, next(iter(others))) if others else None
        rebuilt = checkpoint(ArchivedBackup(store, rows, primary), rich)
    elif manifest['kind'] == 'daily-v3':
        require(len(prefixes) == 1, 'Invalid daily roots')
        rebuilt = daily(ArchivedBackup(store, rows, next(iter(prefixes))))
    else:
        require(len(prefixes) == 1, 'Invalid Richer roots')
        backup = ArchivedBackup(store, rows, next(iter(prefixes)))
        files = richer(backup)
        rebuilt = {'kind': 'richer', 'sourceIdentity': {'manifestSha256': files[0]['sha256']}, 'files': files}
    expected = sorted([{'path': row['path'], 'sha256': row['sha256'], 'sizeBytes': row['sizeBytes']} for row in rebuilt['files']], key=lambda row: row['path'])
    require(rebuilt['sourceIdentity'] == identity and expected == manifest['files'], 'Point is not the complete source-manifest closure')
