import hashlib
import io
from contextlib import closing
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent

def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

cas = load('cas', 'backup-content-store.py')
adapters = load('adapters', 'backup-content-adapters.py')
RELEASE = '0123456789ab-20261015T060000Z-1'


class ContentStore(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='trada-cas-synthetic-')
        self.root = Path(self.temporary.name)
        self.old_umask = os.umask(0o077)
        self.store = self.root / 'cas'
        self.source = self.root / RELEASE
        self.source.mkdir(mode=0o700)
        self.checkpoint()

    def tearDown(self):
        os.umask(self.old_umask)
        self.temporary.cleanup()

    def write(self, path, value):
        if not isinstance(value, bytes):
            value = json.dumps(value).encode()
        path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        path.write_bytes(value)
        path.chmod(0o600)
        return {'sha256': hashlib.sha256(value).hexdigest(), 'sizeBytes': len(value)}

    def checkpoint(self, changed=False):
        database = self.source / 'formdesk.sqlite'
        if not database.exists():
            with closing(sqlite3.connect(database)) as db, db:
                db.execute('create table users(id text primary key)')
                db.execute("insert into users values ('synthetic-user')")
        if changed:
            with closing(sqlite3.connect(database)) as db, db:
                db.execute('create table changed(value text)')
                db.execute("insert into changed values ('synthetic change')")
        database.chmod(0o400)
        manifest = {'schemaVersion': 2, 'operation': 'app-deploy:' + RELEASE, 'artifacts': {'formdesk': {'databaseIdentity': 'formdesk', 'filename': 'formdesk.sqlite', 'format': 'sqlite3', 'schemaIdentity': 'users', 'source': 'formdesk-sqlite', 'quickCheck': 'ok', **cas.transfer(self.source, 'formdesk.sqlite')}}}
        self.write(self.source / 'backup-manifest.json', manifest)
        return manifest

    def capture(self, point='point-1'):
        return cas.capture(adapters.checkpoint(self.source), self.store, point)

    def richer(self, name='richer-synthetic-001'):
        root = self.root / name
        root.mkdir(mode=0o700)
        inventory = {'schemaVersion': 1, 'algorithm': 'sha256', 'entries': []}
        artifacts = {}
        for key, filename in adapters.RICHER_FILES.items():
            data = inventory if key == 'attachmentsManifest' else ('synthetic ' + key).encode()
            artifacts[key] = {'filename': filename, **self.write(root / filename, data)}
        formal = HERE.parents[3] / 'backend/apps/richer/scripts/backup-manifest.mjs'
        result = subprocess.run(['node', str(formal), 'finalize', '--directory', str(root), '--backup-id', name], capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads(result.stdout)
        return root, manifest

    def daily(self):
        root = self.root / 'daily-20261015'
        root.mkdir(mode=0o700)
        richer, _ = self.richer('trada-richer-daily-20261015')
        shutil.move(richer, root / richer.name)
        for app in adapters.SQLITE:
            self.write(root / (app + '.sqlite'), b'synthetic opaque daily fixture')
        for name in ('stoka.dump', 'seal-files.tar.gz'):
            self.write(root / name, b'synthetic opaque daily fixture')
        self.write(root / 'metadata.env', b'policy_version=3\nproject=trada\nkind=daily\nretention_key=trada:daily:20261015\ncomponents=passauth,formdesk,seal,expenses,calculator,folio,label,stoka-postgresql,richer-postgresql,richer-attachments\nexpenses_attachments=excluded\n')
        lines = []
        for file in sorted(root.rglob('*')):
            if file.is_file():
                lines.append(hashlib.sha256(file.read_bytes()).hexdigest() + '  ' + file.relative_to(root).as_posix())
        self.write(root / 'SHA256SUMS', ('\n'.join(lines) + '\n').encode())
        return root

    def test_six_same_one_changed_points_restore_independently(self):
        baseline = {p.name: (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns, p.stat().st_ino) for p in self.source.iterdir()}
        for i in range(6):
            self.capture('point-' + str(i))
        self.assertEqual(len(list((self.store / 'objects').iterdir())), 2)
        self.assertEqual(baseline, {p.name: (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns, p.stat().st_ino) for p in self.source.iterdir()})
        (self.source / 'formdesk.sqlite').chmod(0o600)
        self.checkpoint(changed=True)
        self.capture('point-6')
        self.assertEqual(len(list((self.store / 'objects').iterdir())), 4)
        independent = self.root / 'transferred-cas'
        shutil.copytree(self.store, independent)
        shutil.rmtree(self.store)
        for i in range(7):
            destination = self.root / ('restore-' + str(i))
            result = cas.materialize(independent, 'point-' + str(i), destination)
            backup = Path(result['payload']) / RELEASE
            with closing(sqlite3.connect(backup.joinpath('formdesk.sqlite').as_uri() + '?mode=ro&immutable=1', uri=True)) as db, db:
                self.assertEqual(db.execute('pragma integrity_check').fetchone()[0], 'ok')
                self.assertEqual(db.execute('pragma foreign_key_check').fetchall(), [])
                self.assertEqual(db.execute('select count(*) from users').fetchone()[0], 1)
                has_changed = db.execute("select count(*) from sqlite_master where name='changed'").fetchone()[0]
                self.assertEqual(has_changed, int(i == 6))
            adapters.checkpoint(backup)
            for file in backup.iterdir():
                self.assertEqual(file.stat().st_nlink, 1)
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            self.assertFalse(result['databaseRestorePerformed'])

    def test_idempotence_and_conflicting_point(self):
        self.assertEqual(self.capture(), self.capture())
        (self.source / 'formdesk.sqlite').chmod(0o600)
        self.checkpoint(changed=True)
        with self.assertRaisesRegex(ValueError, 'different contents'):
            self.capture()
        cas.verify(self.store, 'point-1')

    def test_sources_and_store_must_be_disjoint_before_mutation(self):
        target = self.source / 'forbidden-cas'
        with self.assertRaisesRegex(ValueError, 'disjoint'):
            cas.capture(adapters.checkpoint(self.source), target, 'point-1')
        self.assertFalse(target.exists())

    def test_failure_before_point_publish_preserves_originals(self):
        original = cas.publish
        def fail(directory, name, contents):
            if Path(directory).name == 'points':
                raise OSError('synthetic publication failure')
            return original(directory, name, contents)
        with patch.object(cas, 'publish', side_effect=fail):
            with self.assertRaisesRegex(OSError, 'synthetic'):
                self.capture()
        self.assertEqual(list((self.store / 'points').iterdir()), [])
        self.assertFalse((self.store / '.writer-lock').exists())
        self.assertTrue((self.source / 'formdesk.sqlite').exists())
        self.capture()

    def test_existing_corrupt_object_is_not_overwritten(self):
        manifest = self.capture()
        object_path = self.store / 'objects' / manifest['files'][0]['sha256']
        object_path.chmod(0o600)
        object_path.write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'corrupt'):
            self.capture('new-point')
        self.assertEqual(object_path.read_bytes(), b'corrupt')
        self.assertFalse((self.store / 'points/new-point.json').exists())

    def test_missing_object_and_unknown_schema_fail_closed(self):
        manifest = self.capture()
        (self.store / 'objects' / manifest['files'][0]['sha256']).unlink()
        with self.assertRaises(FileNotFoundError):
            cas.materialize(self.store, 'point-1', self.root / 'not-created')
        self.assertFalse((self.root / 'not-created').exists())
        manifest['schema'] = 'future-schema'
        self.write(self.store / 'points/point-1.json', manifest)
        with self.assertRaisesRegex(ValueError, 'schema'):
            cas.verify(self.store, 'point-1')

    def test_bad_paths_duplicates_and_budget(self):
        manifest = self.capture()
        for unsafe in ('../escape', '/absolute', 'a//b', 'a/./b', 'a\\b', 'a/../b', 'a\x00b'):
            with self.subTest(unsafe=unsafe):
                altered = json.loads(json.dumps(manifest))
                altered['files'][0]['path'] = unsafe
                with self.assertRaises(ValueError):
                    cas.validate_manifest(altered)
        manifest['files'].append(dict(manifest['files'][0]))
        with self.assertRaises(ValueError):
            cas.validate_manifest(manifest)
        manifest['files'] = [{'path': 'safe', 'sha256': 'a' * 64, 'sizeBytes': cas.MAX_BYTES + 1}]
        with self.assertRaises(ValueError):
            cas.validate_manifest(manifest)
        with self.assertRaisesRegex(ValueError, 'Duplicate JSON'):
            cas.parse_json(b'{"a":1,"a":2}')

    def test_source_links_and_public_permissions_rejected(self):
        file = self.source / 'formdesk.sqlite'
        original = file.read_bytes()
        other = self.root / 'elsewhere'
        self.write(other, original)
        file.unlink()
        file.symlink_to(other)
        with self.assertRaises(ValueError):
            adapters.checkpoint(self.source)
        file.unlink()
        os.link(other, file)
        with self.assertRaisesRegex(ValueError, 'one link'):
            adapters.checkpoint(self.source)
        file.unlink()
        self.write(file, original)
        file.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'private'):
            adapters.checkpoint(self.source)

    def test_descendant_symlink_never_followed(self):
        private = self.root / 'nested'
        private.mkdir(mode=0o700)
        self.write(private / 'secret', b'fixture')
        (self.source / 'alias').symlink_to(private, target_is_directory=True)
        with self.assertRaises(OSError):
            cas.transfer(self.source, 'alias/secret')

    def test_source_mutation_during_stream_rejected(self):
        file = self.source / 'formdesk.sqlite'
        file.chmod(0o600)
        original_read = os.read
        mutated = False
        def changing(fd, count):
            nonlocal mutated
            result = original_read(fd, count)
            if result and not mutated:
                mutated = True
                with file.open('ab') as output:
                    output.write(b'mutation')
            return result
        with patch.object(cas.os, 'read', side_effect=changing):
            with self.assertRaises(ValueError):
                cas.transfer(self.source, file.name)

    def test_existing_destination_not_overwritten(self):
        self.capture()
        destination = self.root / 'existing'
        destination.mkdir(mode=0o700)
        self.write(destination / 'keep', b'original')
        with self.assertRaises(FileExistsError):
            cas.materialize(self.store, 'point-1', destination)
        self.assertEqual((destination / 'keep').read_bytes(), b'original')

    def test_materialization_write_failure_removes_only_owned_output(self):
        self.capture()
        destination = self.root / 'failed-restore'
        original = cas.transfer
        def failure(root, relative, output=None, limit=cas.MAX_BYTES):
            if output is not None and not isinstance(output, io.BytesIO):
                raise OSError('synthetic write failure')
            return original(root, relative, output, limit)
        with patch.object(cas, 'transfer', side_effect=failure):
            with self.assertRaisesRegex(OSError, 'synthetic'):
                cas.materialize(self.store, 'point-1', destination)
        self.assertFalse(destination.exists())
        cas.verify(self.store, 'point-1')

    def test_process_lock_rejects_parallel_writer_and_allows_retry(self):
        cas.initialize(self.store)
        holder = "import importlib.util,sys;from pathlib import Path;s=importlib.util.spec_from_file_location('cas',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nwith m.writer(Path(sys.argv[2])):\n print('held',flush=True)\n sys.stdin.read()\n"
        child = subprocess.Popen([sys.executable, '-B', '-c', holder, str(HERE / 'backup-content-store.py'), str(self.store)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), 'held')
            args = [sys.executable, '-B', str(HERE / 'backup-content-store.py'), 'capture-checkpoint', '--source', str(self.source), '--store', str(self.store), '--point', 'parallel']
            result = subprocess.run(args, capture_output=True, text=True, timeout=20)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('writer busy', result.stderr)
            child.communicate('', timeout=10)
            self.assertEqual(child.returncode, 0)
            result = subprocess.run(args, capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
        finally:
            if child.poll() is None:
                child.kill()
                child.communicate(timeout=10)

    def test_crashed_writer_leaves_lock_and_no_false_complete_point(self):
        code = "import importlib.util,sys,os;from pathlib import Path;s=importlib.util.spec_from_file_location('cas',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);store=m.initialize(sys.argv[2])\nwith m.writer(store):\n os._exit(77)\n"
        result = subprocess.run([sys.executable, '-B', '-c', code, str(HERE / 'backup-content-store.py'), str(self.store)], timeout=20)
        self.assertEqual(result.returncode, 77)
        self.assertTrue((self.store / '.writer-lock').is_dir())
        self.assertEqual(list((self.store / 'points').iterdir()), [])
        with self.assertRaisesRegex(RuntimeError, 'interrupted'):
            self.capture()

    def test_richer_checkpoint_requires_complete_explicit_closure(self):
        rich_root, _ = self.richer()
        manifest = self.checkpoint()
        evidence = self.write(self.source / 'richer-backup-manifest.json', (rich_root / 'backup-manifest.json').read_bytes())
        manifest['artifacts']['richer'] = {'databaseIdentity': 'richer', 'filename': 'richer-backup-manifest.json', 'format': 'richer-backup-manifest', 'schemaIdentity': 'richer-backup-manifest-v1', 'source': 'richer-backup-production', 'verifiedBackupManifestPath': '/must/not/be/followed', 'verifiedBackupManifestSha256': evidence['sha256'], **evidence}
        self.write(self.source / 'backup-manifest.json', manifest)
        with self.assertRaisesRegex(ValueError, 'explicit'):
            adapters.checkpoint(self.source)
        plan = adapters.checkpoint(self.source, rich_root)
        self.assertEqual(len(plan['files']), 7)
        cas.capture(plan, self.store, 'richer-closure')
        result = cas.materialize(self.store, 'richer-closure', self.root / 'restored-rich')
        payload = Path(result['payload'])
        adapters.checkpoint(payload / RELEASE, payload / rich_root.name)
        (rich_root / 'attachments.tar').unlink()
        with self.assertRaises(FileNotFoundError):
            adapters.checkpoint(self.source, rich_root)

    def test_daily_v3_exact_closure_and_rejects_incomplete_history(self):
        root = self.daily()
        plan = adapters.daily(root)
        self.assertEqual(len(plan['files']), 15)
        cas.capture(plan, self.store, 'daily')
        result = cas.materialize(self.store, 'daily', self.root / 'restored-daily')
        adapters.daily(Path(result['payload']) / root.name)
        self.write(root / 'unclassified', b'preserve me')
        with self.assertRaisesRegex(ValueError, 'unclassified'):
            adapters.daily(root)
        (root / 'unclassified').unlink()
        (root / 'folio.sqlite').unlink()
        with self.assertRaises(FileNotFoundError):
            adapters.daily(root)

    def test_daily_capture_rejects_retired_attachment_policy(self):
        root = self.daily()
        metadata = root / 'metadata.env'
        self.write(metadata, metadata.read_bytes().replace(b'expenses_attachments=excluded\n', b''))
        with self.assertRaisesRegex(ValueError, 'attachment copies are retired'):
            adapters.daily(root)

    def test_point_cannot_drop_files_or_change_source_identity(self):
        manifest = self.capture()
        path = self.store / 'points/point-1.json'
        modified = json.loads(json.dumps(manifest))
        modified['files'] = [row for row in modified['files'] if row['path'].endswith('backup-manifest.json')]
        self.write(path, modified)
        with self.assertRaisesRegex(ValueError, 'missing'):
            cas.verify(self.store, 'point-1')
        modified = json.loads(json.dumps(manifest))
        modified['sourceIdentity']['manifestSha256'] = '0' * 64
        self.write(path, modified)
        with self.assertRaisesRegex(ValueError, 'source-manifest closure'):
            cas.verify(self.store, 'point-1')

    def test_declared_budget_rejects_before_reading(self):
        with patch.object(cas.os, 'read', side_effect=AssertionError('must not read oversized input')) as reader:
            with self.assertRaisesRegex(ValueError, 'budget'):
                cas.transfer(self.source, 'formdesk.sqlite', limit=1)
            reader.assert_not_called()

    def test_regular_to_fifo_race_does_not_block(self):
        original = os.open
        file = self.source / 'formdesk.sqlite'
        replaced = False
        def opening(name, flags, *args, **kwargs):
            nonlocal replaced
            if name == 'formdesk.sqlite' and not replaced:
                replaced = True
                file.unlink()
                os.mkfifo(file, 0o600)
                self.assertTrue(flags & os.O_NONBLOCK)
            return original(name, flags, *args, **kwargs)
        with patch.object(cas.os, 'open', side_effect=opening):
            with self.assertRaisesRegex(ValueError, 'file type'):
                cas.transfer(self.source, file.name)

    def test_replaced_restore_container_is_not_deleted(self):
        self.capture()
        destination = self.root / 'restore-replaced'
        moved = self.root / 'original-owned-container'
        original = cas.transfer
        replaced = False
        def replacement(root, relative, output=None, limit=cas.MAX_BYTES):
            nonlocal replaced
            if output is not None and not isinstance(output, io.BytesIO) and not replaced:
                replaced = True
                destination.rename(moved)
                destination.mkdir(mode=0o700)
                self.write(destination / 'unrelated', b'preserve replacement')
                raise OSError('injected replacement')
            return original(root, relative, output, limit)
        with patch.object(cas, 'transfer', side_effect=replacement):
            with self.assertRaisesRegex(ValueError, 'container replaced'):
                cas.materialize(self.store, 'point-1', destination)
        self.assertEqual((destination / 'unrelated').read_bytes(), b'preserve replacement')
        self.assertTrue(moved.exists())

    def test_replaced_restore_parent_cannot_redirect_cleanup(self):
        self.capture()
        parent = self.root / 'restore-parent'
        parent.mkdir(mode=0o700)
        destination = parent / 'restore'
        moved = self.root / 'moved-original-parent'
        original = cas.transfer
        replaced = False
        def replacement(root, relative, output=None, limit=cas.MAX_BYTES):
            nonlocal replaced
            if output is not None and not isinstance(output, io.BytesIO) and not replaced:
                replaced = True
                parent.rename(moved)
                (parent / 'restore').mkdir(parents=True, mode=0o700)
                self.write(parent / 'restore/unrelated', b'preserve new parent')
                raise OSError('injected parent replacement')
            return original(root, relative, output, limit)
        with patch.object(cas, 'transfer', side_effect=replacement):
            with self.assertRaises((OSError, ValueError)):
                cas.materialize(self.store, 'point-1', destination)
        self.assertEqual((parent / 'restore/unrelated').read_bytes(), b'preserve new parent')
        self.assertFalse((moved / 'restore').exists())

    def test_checkpoint_extra_evidence_is_preserved_and_rejected(self):
        self.write(self.source / 'extra-evidence', b'keep me')
        with self.assertRaisesRegex(ValueError, 'unclassified'):
            adapters.checkpoint(self.source)
        self.assertEqual((self.source / 'extra-evidence').read_bytes(), b'keep me')
        self.assertFalse(self.store.exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
