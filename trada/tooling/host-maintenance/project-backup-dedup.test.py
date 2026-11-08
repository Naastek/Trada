import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('dedup', Path(__file__).with_name('project-backup-dedup.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def fixture(parent, name='daily-20261107', project='trada'):
    root = parent / name
    root.mkdir(mode=0o700)
    c = sqlite3.connect(root / 'sample.sqlite')
    c.execute('create table sample(value text)')
    c.execute('insert into sample values (?)', ('验证真实 SQLite 还原',))
    c.commit()
    c.close()
    (root / 'metadata.env').write_text('project=' + project + '\nkind=daily\n' + ('expenses_attachments=excluded\n' if project == 'trada' else ''))
    (root / 'SHA256SUMS').write_text(''.join(m.digest(p) + '  ' + p.name + '\n' for p in sorted(root.iterdir())))
    return root


class CaptureTest(unittest.TestCase):
    def test_project_identity_corruption_and_incomplete_checksums_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = fixture(Path(tmp).resolve())
            with self.assertRaises(ValueError): m.validate_source(root, 'hwsc')
            (root / 'sample.sqlite').write_bytes(b'corrupt')
            with self.assertRaises(ValueError): m.validate_source(root, 'trada')
            (root / 'SHA256SUMS').write_text('')
            with self.assertRaises(ValueError): m.validate_source(root, 'trada')

    def test_source_links_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = fixture(Path(tmp).resolve())
            (root / 'link').symlink_to('sample.sqlite')
            with self.assertRaises(ValueError): m.inventory(root)

    def test_cogentia_sidecars_are_verified_without_discarding_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = fixture(Path(tmp).resolve(), project='cogentia')
            (root / 'database.dump').write_bytes(b'archived postgres bytes')
            files = [p for p in root.iterdir() if p.name != 'SHA256SUMS']
            (root / 'SHA256SUMS').write_text(''.join(m.digest(p) + '  ' + p.name + '\n' for p in files))
            name = 'cogentia-20261107-035025.dump'
            checksum = m.digest(root / 'database.dump')
            manifest = {'format': 1, 'file': name, 'sha256': checksum, 'bytes': (root / 'database.dump').stat().st_size}
            (root / (name + '.manifest.json')).write_text(json.dumps(manifest))
            (root / (name + '.sha256')).write_text(checksum + '  ' + name + '\n')
            self.assertIn(name + '.manifest.json', m.validate_source(root, 'cogentia'))
            manifest['sha256'] = '0' * 64
            (root / (name + '.manifest.json')).write_text(json.dumps(manifest))
            with self.assertRaises(ValueError): m.validate_source(root, 'cogentia')

    @unittest.skipUnless(shutil.which('restic'), '需要真实 restic')
    def test_real_repository_restore_dedup_idempotence_and_corruption(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            repo = m.Repository('trada')
            repo.daily = base / 'daily'
            repo.daily.mkdir(mode=0o700)
            repo.repo = base / 'repo'
            repo.key = base / 'keys' / 'password'
            repo.state = base / 'state' / 'trada'
            first = fixture(repo.daily)
            second = repo.daily / 'daily-20261108'
            shutil.copytree(first, second)
            before = m.inventory(first)
            repo.init()
            one = repo.capture(first.name)
            again = repo.capture(first.name)
            two = repo.capture(second.name)
            self.assertEqual(one['snapshot'], again['snapshot'])
            self.assertEqual(one['sqliteChecked'], 1)
            self.assertEqual(m.inventory(first), before)
            self.assertEqual(len(json.loads(repo.run('snapshots', '--json'))), 2)
            self.assertLess(two['summary']['data_added'], two['bytes'])
            repo.run('check', '--read-data')
            pack = next((repo.repo / 'data').glob('*/*'))
            pack.chmod(0o600)  # restic 的只读 pack 仅在隔离测试仓库中解除只读以注入损坏。
            pack.write_bytes(b'corruption')
            with self.assertRaises(Exception): repo.run('check', '--read-data')


if __name__ == '__main__': unittest.main()
