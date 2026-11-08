import importlib.util
import json
from pathlib import Path
import tempfile
import shutil
import sqlite3
import tarfile
import io
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('checkpoint', Path(__file__).with_name('project-checkpoint-dedup.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
IDENTITY = '57e441124541-20261107T022752Z-44662'


class CheckpointTest(unittest.TestCase):
    def receipt(self):
        files = {'/opt/trada/.trada-deploy/backups/' + IDENTITY: {'.': {'size': 0}}}
        return {'project': 'trada', 'checkpoint': IDENTITY, 'snapshot': 'a'*64,
                'files': files, 'treeDigest': m.fingerprint(files)}

    def repository(self, receipt):
        repo = m.Checkpoints()
        repo.run = lambda *args: json.dumps([{'id': receipt['snapshot'], 'paths': list(receipt['files']),
                                              'tags': ['tree:' + receipt['treeDigest']]}])
        return repo

    def test_project_paths_and_tree_cannot_be_substituted(self):
        r = self.receipt()
        repo = self.repository(r)
        repo.validate_receipt(r, IDENTITY)
        r['project'] = 'cogentia'
        with self.assertRaises(ValueError): repo.validate_receipt(r, IDENTITY)
        r['project'] = 'trada'
        r['files']['/var/lib/passauth'] = {}
        r['treeDigest'] = m.fingerprint(r['files'])
        with self.assertRaises(ValueError): repo.validate_receipt(r, IDENTITY)

    def test_missing_snapshot_and_existing_restore_target_rejected(self):
        r = self.receipt()
        repo = self.repository(r)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError): repo.restore(r, Path(tmp))
        repo.run = lambda *args: '[]'
        with self.assertRaises(ValueError): repo.validate_receipt(r, IDENTITY)

    def test_identity_path_traversal_rejected(self):
        with self.assertRaises(ValueError): m.sources('../trada')


@unittest.skipUnless(shutil.which('restic'), '需要真实 restic')
class RealLifecycleTest(unittest.TestCase):
    def test_capture_restore_and_policy_expiration_use_isolated_real_repository(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = m.Checkpoints()
            repo.repo, repo.key, repo.state = root / 'repository', root / 'keys/password', root / 'state/trada'
            source = root / IDENTITY
            source.mkdir(mode=0o700)
            db = sqlite3.connect(source / 'sample.sqlite')
            db.execute('create table sample(value text)')
            db.execute("insert into sample values ('isolated fixture')")
            db.commit(); db.close()
            repo.init()
            with patch.object(m, 'checkpoint_paths', return_value=[source]), patch.object(
                    m, 'retention_class', return_value='managed'), patch.object(m, 'checkpoint_ids', return_value={IDENTITY}):
                first = repo.capture(IDENTITY)
                self.assertEqual(repo.capture(IDENTITY)['snapshot'], first['snapshot'])
                r = json.loads((repo.state / 'checkpoints' / (IDENTITY + '.json')).read_text())
                target = root / 'restored'
                self.assertEqual(repo.restore(r, target)['sqliteChecked'], 1)
                self.assertEqual(repo.maintain([])['expired'], [])
                self.assertTrue(source.exists())
                shutil.rmtree(source)  # 只模拟本测试目录中原保留器已完成的到期退出。
                with patch.object(m, 'checkpoint_ids', return_value=set()):
                    self.assertEqual(repo.maintain([str(source)])['expired'], [IDENTITY])
                self.assertEqual(json.loads(repo.run('snapshots', '--json')), [])
                self.assertTrue((repo.state / 'checkpoints/expired' / (IDENTITY + '.json')).exists())


class AttachmentDrillTest(unittest.TestCase):
    def test_archive_extracts_privately_and_rejects_escape_without_source_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp).resolve()
            source = state / 'source'
            source.mkdir(mode=0o700)
            archive = source / 'seal-files.tar.gz'
            with tarfile.open(archive, 'w:gz') as tar:
                member = tarfile.TarInfo('nested/file.txt'); member.size = 4
                tar.addfile(member, io.BytesIO(b'data'))
            before = m.base.digest(archive)
            self.assertTrue(m.attachment_drill(source, state)[0]['extracted'])
            self.assertEqual(m.base.digest(archive), before)
            with tarfile.open(archive, 'w:gz') as tar:
                member = tarfile.TarInfo('../escape'); member.size = 4
                tar.addfile(member, io.BytesIO(b'data'))
            with self.assertRaises(tarfile.FilterError): m.attachment_drill(source, state)
            self.assertFalse((state / 'escape').exists())


class DatabaseDrillCacheTest(unittest.TestCase):
    def test_only_identical_bytes_database_and_image_reuse_real_drill(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp).resolve()
            source = state / 'input'
            source.mkdir(mode=0o700)
            dump = source / 'stoka.sql'
            dump.write_bytes(b'first database')
            with patch.object(m.subprocess, 'check_output', return_value='sha256:' + 'a'*64), patch.object(
                    m, '_database_drill', return_value=[{'restore': 'ok', 'tables': 51}]) as drill:
                self.assertFalse(m.sql_drill(source, state)[0]['reusedIdenticalDatabaseDrill'])
                self.assertTrue(m.sql_drill(source, state)[0]['reusedIdenticalDatabaseDrill'])
                self.assertEqual(drill.call_count, 1)
                dump.write_bytes(b'different database')
                self.assertFalse(m.sql_drill(source, state)[0]['reusedIdenticalDatabaseDrill'])
                self.assertEqual(drill.call_count, 2)
            with patch.object(m.subprocess, 'check_output', return_value='sha256:' + 'b'*64), patch.object(
                    m, '_database_drill', side_effect=ValueError('restore failure')):
                with self.assertRaises(ValueError): m.sql_drill(source, state)


class MaintenanceTest(unittest.TestCase):
    def test_history_is_pinned_and_failed_prune_resumes_without_new_deletion(self):
        class Repo(m.Checkpoints):
            def __init__(self, state):
                self.state, self.calls, self.fail_prune = state, [], True
                self.present = True
            def validate_receipt(self, receipt, identity):
                if not self.present: raise ValueError('missing snapshot')
            def run(self, *args, **kwargs):
                self.calls.append(args[0])
                if args[0] == 'snapshots': return json.dumps([{'id': 'a'*64}] if self.present else [])
                if args[0] == 'forget': self.present = False
                if args[0] == 'prune' and self.fail_prune: raise RuntimeError('injected prune failure')
                return ''
        with tempfile.TemporaryDirectory() as tmp, patch.object(m, 'checkpoint_ids', return_value=set()):
            repo = Repo(Path(tmp).resolve())
            directory = repo.state / 'checkpoints'
            directory.mkdir(mode=0o700)
            receipt = {'checkpoint': IDENTITY, 'project': 'trada', 'snapshot': 'a'*64,
                       'files': {str(repo.state / 'absent'): {}}, 'retentionClass': 'historical'}
            target = directory / (IDENTITY + '.json')
            target.write_text(json.dumps(receipt))
            repo.maintain(list(receipt['files']))
            self.assertNotIn('forget', repo.calls)
            self.assertTrue(target.exists())
            receipt['retentionClass'] = 'managed'
            target.write_text(json.dumps(receipt))
            # 部分计划不能淘汰成套快照。
            repo.maintain([])
            self.assertNotIn('forget', repo.calls)
            with self.assertRaises(RuntimeError): repo.maintain(list(receipt['files']))
            self.assertTrue(target.exists())
            self.assertTrue((directory / 'retention-pending.json').exists())
            repo.fail_prune = False
            result = repo.maintain([])
            self.assertEqual(result['expired'], [IDENTITY])
            self.assertEqual(repo.calls.count('forget'), 1)
            self.assertFalse(target.exists())
            self.assertTrue((directory / 'expired' / target.name).exists())

    def test_retired_legacy_pin_file_does_not_make_future_archives_permanent(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp).resolve()
            directory = state / 'checkpoints'
            directory.mkdir(mode=0o700)
            old = state / 'historical'
            new = state / 'future'
            (directory / 'historical-sources.json').write_text(json.dumps({'project': 'trada', 'paths': [str(old)]}))
            self.assertEqual(m.retention_class([old], state), 'historical')
            self.assertEqual(m.retention_class([new], state), 'managed')

    def test_source_still_present_prevents_forget(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(m, 'checkpoint_ids', return_value=set()):
            repo = m.Checkpoints()
            repo.state = Path(tmp).resolve()
            directory = repo.state / 'checkpoints'
            directory.mkdir(mode=0o700)
            receipt = {'checkpoint': IDENTITY, 'project': 'trada', 'snapshot': 'a'*64,
                       'files': {str(repo.state): {}}, 'retentionClass': 'managed'}
            (directory / (IDENTITY + '.json')).write_text(json.dumps(receipt))
            with self.assertRaises(ValueError): repo.maintain(list(receipt['files']))


if __name__ == '__main__': unittest.main()
