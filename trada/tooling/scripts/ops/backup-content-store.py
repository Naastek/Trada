#!/usr/bin/env python3
"""Append-only, explicit Trada backup archival; never snapshots or restores live DBs."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import uuid

SCHEMA = 'trada-backup-cas/v1'
MAX_FILES = 10000
MAX_BYTES = 1024 ** 4
JSON_LIMIT = 4 * 1024 ** 2
CHUNK = 1024 ** 2


def require(condition, message):
    if not condition:
        raise ValueError(message)


def safe_path(value):
    require(isinstance(value, str) and 0 < len(value) <= 1024, 'Invalid archive path')
    require(not value.startswith('/') and '\\' not in value and '\x00' not in value, 'Unsafe archive path')
    parts = value.split('/')
    require(all(p not in ('', '.', '..') and not any(ord(c) < 32 for c in p) for p in parts), 'Unsafe archive path')
    return parts


def point_id(value):
    require(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', value), 'Invalid point ID')
    return value


def private(identity, directory=False, owners=None):
    require(stat.S_ISDIR(identity.st_mode) if directory else stat.S_ISREG(identity.st_mode), 'Unexpected file type')
    require(identity.st_uid in (owners if owners is not None else {os.geteuid()}) and identity.st_mode & 0o077 == 0, 'Backup entry must be private and owned by current user')
    if not directory:
        require(identity.st_nlink == 1, 'Backup file must have one link')


def identity(value):
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns, value.st_nlink)


@contextlib.contextmanager
def directory_fd(root, source=False):
    root = Path(root)
    before = root.lstat()
    allowed = {0, before.st_uid} if source and os.geteuid() == 0 else {os.geteuid()}
    private(before, directory=True, owners=allowed)
    # Canonicalize parent aliases such as macOS /tmp; reject the selected root
    # itself if it is a symlink, and pin all descendant traversal with openat.
    canonical = root.resolve(strict=True)
    fd = os.open(canonical, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        require((before.st_dev, before.st_ino) == (os.fstat(fd).st_dev, os.fstat(fd).st_ino), 'Directory changed while opening')
        yield fd
        after = root.lstat()
        require((before.st_dev, before.st_ino) == (after.st_dev, after.st_ino), 'Directory replaced during read')
    finally:
        os.close(fd)


@contextlib.contextmanager
def source_fd(root, relative):
    parts = safe_path(relative)
    with directory_fd(root, source=True) as root_fd:
        owners = {0, os.fstat(root_fd).st_uid} if os.geteuid() == 0 else {os.geteuid()}
        parent = os.dup(root_fd)
        directories = []
        try:
            for part in parts[:-1]:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                try:
                    private(os.fstat(child), directory=True, owners=owners)
                except BaseException:
                    os.close(child)
                    raise
                directories.append((parent, part, os.fstat(child)))
                parent = child
            before = os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)
            private(before, owners=owners)
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            try:
                private(os.fstat(fd), owners=owners)
                require(identity(before) == identity(os.fstat(fd)), 'File changed while opening')
                yield fd, before
                require(identity(before) == identity(os.fstat(fd)), 'File changed during read')
                require(identity(before) == identity(os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)), 'File replaced during read')
                for owner, name, expected in directories:
                    current = os.stat(name, dir_fd=owner, follow_symlinks=False)
                    require(stat.S_ISDIR(current.st_mode) and (current.st_dev, current.st_ino) == (expected.st_dev, expected.st_ino), 'Parent directory replaced')
            finally:
                os.close(fd)
        finally:
            os.close(parent)
            for owner, _, _ in directories:
                os.close(owner)


def transfer(root, relative, destination=None, limit=MAX_BYTES):
    digest = hashlib.sha256()
    size = 0
    with source_fd(root, relative) as (fd, before):
        require(before.st_size <= limit, 'File exceeds byte budget')
        while True:
            chunk = os.read(fd, CHUNK)
            if not chunk:
                break
            size += len(chunk)
            require(size <= limit, 'File exceeds byte budget')
            digest.update(chunk)
            if destination is not None:
                destination.write(chunk)
        require(size == before.st_size, 'File size changed')
    return {'sha256': digest.hexdigest(), 'sizeBytes': size}


def read_json(root, relative):
    import io
    content = io.BytesIO()
    transfer(root, relative, content, JSON_LIMIT)
    return parse_json(content.getvalue())


def parse_json(contents):
    def pairs(entries):
        result = {}
        for key, value in entries:
            require(key not in result, 'Duplicate JSON key')
            result[key] = value
        return result
    return json.loads(contents, object_pairs_hook=pairs)


def canonical(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True) + '\n').encode()


def sync_directory(directory):
    with directory_fd(directory) as fd:
        os.fsync(fd)


def publish(directory, name, contents):
    temporary = Path(directory) / ('.pending-' + uuid.uuid4().hex)
    try:
        with temporary.open('xb') as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temporary, Path(directory) / name, follow_symlinks=False)
        temporary.unlink()
        sync_directory(directory)
    finally:
        temporary.unlink(missing_ok=True)


def initialize(store):
    store = Path(store).absolute()
    with directory_fd(store.parent):
        store.mkdir(mode=0o700, exist_ok=True)
        sync_directory(store.parent)
    with directory_fd(store):
        for name in ('objects', 'points'):
            (store / name).mkdir(mode=0o700, exist_ok=True)
            with directory_fd(store / name):
                pass
        marker = {'schema': SCHEMA, 'scope': 'trada', 'hash': 'sha256', 'deletion': 'unsupported'}
        try:
            publish(store, 'store.json', canonical(marker))
        except FileExistsError:
            require(read_json(store, 'store.json') == marker, 'Unsupported store identity')
    return store


@contextlib.contextmanager
def writer(store):
    lock = store / '.writer-lock'
    try:
        lock.mkdir(mode=0o700)
    except FileExistsError as error:
        raise RuntimeError('CAS writer busy or interrupted; do not automatically remove its lock') from error
    try:
        yield
    finally:
        lock.rmdir()


def validate_manifest(manifest):
    require(isinstance(manifest, dict) and set(manifest) == {'schema', 'pointId', 'kind', 'sourceIdentity', 'files'}, 'Invalid point manifest')
    require(manifest['schema'] == SCHEMA, 'Unsupported point schema')
    point_id(manifest['pointId'])
    require(manifest['kind'] in ('deployment-checkpoint', 'daily-v3', 'richer'), 'Unsupported backup kind')
    require(isinstance(manifest['sourceIdentity'], dict), 'Missing source identity')
    rows = manifest['files']
    require(isinstance(rows, list) and 0 < len(rows) <= MAX_FILES, 'Invalid file count')
    paths = []
    total = 0
    for row in rows:
        require(isinstance(row, dict) and set(row) == {'path', 'sha256', 'sizeBytes'}, 'Invalid file entry')
        safe_path(row['path'])
        require(isinstance(row['sha256'], str) and re.fullmatch('[a-f0-9]{64}', row['sha256']), 'Invalid digest')
        require(type(row['sizeBytes']) is int and 0 <= row['sizeBytes'] <= MAX_BYTES, 'Invalid size')
        total += row['sizeBytes']
        paths.append(row['path'])
    require(total <= MAX_BYTES, 'Point exceeds byte budget')
    require(paths == sorted(set(paths)), 'Duplicate or unsorted paths')
    for name in paths:
        require(not any(str(parent) in paths for parent in PurePosixPath(name).parents if str(parent) != '.'), 'File/directory path collision')
    return manifest


def capture(plan, store, point):
    """plan is built by the completed-backup adapters, never from live databases."""
    manifest = validate_manifest({'schema': SCHEMA, 'pointId': point_id(point), 'kind': plan['kind'], 'sourceIdentity': plan['sourceIdentity'], 'files': sorted([{'path': item['path'], 'sha256': item['sha256'], 'sizeBytes': item['sizeBytes']} for item in plan['files']], key=lambda item: item['path'])})
    store = Path(store).absolute()
    roots = {Path(item['root']).resolve() for item in plan['files']}
    require(all(store.resolve() != root and store.resolve() not in root.parents and root not in store.resolve().parents for root in roots), 'CAS store must be disjoint from source backups')
    require(len(canonical(manifest)) <= JSON_LIMIT, 'Point manifest exceeds JSON budget')
    store = initialize(store)
    with writer(store):
        for item in plan['files']:
            expected = {'sha256': item['sha256'], 'sizeBytes': item['sizeBytes']}
            temporary = store / 'objects' / ('.pending-' + uuid.uuid4().hex)
            try:
                with temporary.open('xb') as stream:
                    os.fchmod(stream.fileno(), 0o600)
                    actual = transfer(item['root'], item['relative'], stream, item['sizeBytes'])
                    require(actual == expected, 'Completed backup no longer matches its manifest')
                    stream.flush()
                    os.fsync(stream.fileno())
                    os.fchmod(stream.fileno(), 0o400)
                    os.fsync(stream.fileno())
                destination = store / 'objects' / item['sha256']
                try:
                    os.link(temporary, destination, follow_symlinks=False)
                except FileExistsError:
                    require(transfer(store / 'objects', item['sha256'], limit=item['sizeBytes']) == expected, 'Existing object is corrupt')
                temporary.unlink()
                sync_directory(store / 'objects')
            finally:
                temporary.unlink(missing_ok=True)
        load_adapters().verify_archived_closure(store, manifest)
        # A point appears only after every complete object is durable. A crash
        # before publication leaves unreferenced objects, never a partial point.
        try:
            publish(store / 'points', point + '.json', canonical(manifest))
        except FileExistsError:
            require(read_json(store / 'points', point + '.json') == manifest, 'Point identity already has different contents')
    return manifest


def verify(store, point):
    store = Path(store)
    for directory in (store, store / 'objects', store / 'points'):
        with directory_fd(directory):
            pass
    require(read_json(store, 'store.json') == {'schema': SCHEMA, 'scope': 'trada', 'hash': 'sha256', 'deletion': 'unsupported'}, 'Unsupported store identity')
    manifest = validate_manifest(read_json(store / 'points', point_id(point) + '.json'))
    require(manifest['pointId'] == point, 'Point identity mismatch')
    checked = {}
    for row in manifest['files']:
        actual = checked.setdefault(row['sha256'], None)
        if actual is None:
            actual = transfer(store / 'objects', row['sha256'], limit=row['sizeBytes'])
            checked[row['sha256']] = actual
        require(actual == {'sha256': row['sha256'], 'sizeBytes': row['sizeBytes']}, 'Missing or corrupt object')
    load_adapters().verify_archived_closure(store, manifest)
    return manifest


@contextlib.contextmanager
def output_stream(stage_fd, relative):
    parts = safe_path(relative)
    parent = os.dup(stage_fd)
    try:
        for part in parts[:-1]:
            try:
                os.mkdir(part, mode=0o700, dir_fd=parent)
            except FileExistsError:
                pass
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            private(os.fstat(child), directory=True)
            os.fsync(parent)
            os.close(parent)
            parent = child
        fd = os.open(parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        with os.fdopen(fd, 'wb') as stream:
            os.fchmod(stream.fileno(), 0o600)
            yield stream
            stream.flush()
            os.fsync(stream.fileno())
        os.fsync(parent)
    finally:
        os.close(parent)


def remove_owned_directory(parent_fd, name, expected):
    current = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    require(stat.S_ISDIR(current.st_mode) and (current.st_dev, current.st_ino) == (expected.st_dev, expected.st_ino), 'Cleanup directory identity changed; preserve it')
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
    try:
        require((os.fstat(fd).st_dev, os.fstat(fd).st_ino) == (expected.st_dev, expected.st_ino), 'Cleanup directory replaced while opening')
        for child in os.listdir(fd):
            value = os.stat(child, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISDIR(value.st_mode):
                remove_owned_directory(fd, child, value)
            else:
                os.unlink(child, dir_fd=fd)
        current = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        require((current.st_dev, current.st_ino) == (expected.st_dev, expected.st_ino), 'Cleanup directory replaced before removal')
        os.rmdir(name, dir_fd=parent_fd)
    finally:
        os.close(fd)


def materialize(store, point, destination):
    manifest = verify(store, point)
    destination = Path(destination).absolute()
    store_path = Path(store).resolve()
    require(store_path != destination.resolve() and store_path not in destination.resolve().parents and destination.resolve() not in store_path.parents, 'Restore destination must be disjoint from CAS')
    # Pin writes to the new private container's FDs. A replaced pathname must
    # neither redirect output nor authorize deleting the replacement on error.
    with directory_fd(destination.parent) as parent_fd:
        os.mkdir(destination.name, mode=0o700, dir_fd=parent_fd)
        created = os.stat(destination.name, dir_fd=parent_fd, follow_symlinks=False)
        os.fsync(parent_fd)
        container_fd = os.open(destination.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
        stage_fd = None
        def assert_owned_container():
            current = os.stat(destination.name, dir_fd=parent_fd, follow_symlinks=False)
            require(stat.S_ISDIR(current.st_mode) and (current.st_dev, current.st_ino) == (created.st_dev, created.st_ino), 'Restore container replaced; preserve all paths for inspection')
        try:
            require((os.fstat(container_fd).st_dev, os.fstat(container_fd).st_ino) == (created.st_dev, created.st_ino), 'Restore container changed while opening')
            os.mkdir('.stage', mode=0o700, dir_fd=container_fd)
            stage_fd = os.open('.stage', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=container_fd)
            stage_identity = os.fstat(stage_fd)
            for row in manifest['files']:
                assert_owned_container()
                with output_stream(stage_fd, row['path']) as stream:
                    actual = transfer(Path(store) / 'objects', row['sha256'], stream, row['sizeBytes'])
                    require(actual == {'sha256': row['sha256'], 'sizeBytes': row['sizeBytes']}, 'Object changed during materialization')
            os.fsync(stage_fd)
            assert_owned_container()
            staged = os.stat('.stage', dir_fd=container_fd, follow_symlinks=False)
            require(stat.S_ISDIR(staged.st_mode) and (staged.st_dev, staged.st_ino) == (stage_identity.st_dev, stage_identity.st_ino), 'Restore staging directory replaced')
            try:
                os.stat('payload', dir_fd=container_fd, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise FileExistsError('Refusing to replace an existing payload')
            os.rename('.stage', 'payload', src_dir_fd=container_fd, dst_dir_fd=container_fd)
            os.fsync(container_fd)
            os.fsync(parent_fd)
            return {'pointId': point, 'payload': str(destination / 'payload'), 'kind': manifest['kind'], 'files': len(manifest['files']), 'databaseRestorePerformed': False}
        except BaseException:
            assert_owned_container()
            # Keep cleanup relative to the pinned parent even if its absolute
            # pathname has been replaced. Never traverse a replacement parent.
            remove_owned_directory(parent_fd, destination.name, created)
            os.fsync(parent_fd)
            raise
        finally:
            if stage_fd is not None:
                os.close(stage_fd)
            os.close(container_fd)


def load_adapters():
    import importlib.util
    spec = importlib.util.spec_from_file_location('backup_content_adapters', Path(__file__).with_name('backup-content-adapters.py'))
    adapter = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(adapter)
    return adapter


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('capture-checkpoint', 'capture-daily', 'capture-richer', 'verify', 'materialize'))
    parser.add_argument('--store', required=True)
    parser.add_argument('--point', required=True)
    parser.add_argument('--source')
    parser.add_argument('--richer-source')
    parser.add_argument('--destination')
    args = parser.parse_args()
    if args.command == 'verify':
        result = verify(args.store, args.point)
    elif args.command == 'materialize':
        require(args.destination is not None, '--destination is required')
        result = materialize(args.store, args.point, args.destination)
    else:
        require(args.source is not None, '--source must be a completed backup directory')
        plan = load_adapters().plan(args.command, args.source, args.richer_source)
        result = capture(plan, args.store, args.point)
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
