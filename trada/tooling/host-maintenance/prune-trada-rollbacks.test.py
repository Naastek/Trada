import fcntl
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('prune_rollbacks', Path(__file__).with_name('prune-trada-rollbacks.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def make_release_name(index: int) -> str:
    return f'{index:012x}-20261127T10{index:04d}Z-{1000 + index}'


class PruneTradaRollbacksTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.deploy = Path(self.tmp.name) / '.trada-deploy'
        self.releases = self.deploy / 'releases'
        self.rollbacks = self.deploy / 'rollbacks'
        self.releases.mkdir(parents=True)
        self.rollbacks.mkdir(parents=True)
        (self.deploy / 'deploy.lock').write_text('', encoding='utf-8')
        self.folio_pending = Path(self.tmp.name) / 'folio-pending.json'

    def tearDown(self):
        self.tmp.cleanup()

    def _create_rollback(self, name: str, mtime: int, files: list[str] | None = None) -> Path:
        path = self.rollbacks / name
        path.mkdir()
        for fname in (files or ['frontend-plan.json']):
            (path / fname).write_text('ok', encoding='utf-8')
        os.utime(path, (mtime, mtime))
        return path

    def test_prunes_old_standard_rollbacks_while_preserving_baselines_evidence_and_manual_dirs(self):
        active_rel = make_release_name(1)
        prev_rel = make_release_name(2)
        referenced_rel = make_release_name(3)
        evidence_rel = make_release_name(4)

        (self.releases / active_rel).mkdir()
        (self.releases / prev_rel).mkdir()
        (self.deploy / 'current').symlink_to(self.releases / active_rel)
        (self.deploy / 'frontend-source.json').write_text(json.dumps({
            'backendRollbacks': {
                'expenses': {'rollbackRoot': str(self.rollbacks / referenced_rel)},
            },
        }), encoding='utf-8')

        self._create_rollback(active_rel, 100)
        self._create_rollback(prev_rel, 101)
        self._create_rollback(referenced_rel, 102)
        self._create_rollback(evidence_rel, 103, files=['folio-recovery-topology.txt'])
        self._create_rollback('web-before-af657303-20261125T105949Z', 104, files=['index.html'])

        # 5 ordinary standard rollbacks; with keep=2, oldest 3 should be deleted
        ordinary = [make_release_name(10 + i) for i in range(5)]
        for i, name in enumerate(ordinary):
            self._create_rollback(name, 200 + i)

        result = m.prune_rollbacks(self.deploy, keep=2, folio_pending=self.folio_pending)
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(result['kept'], 2)
        self.assertEqual(result['protected'], 5)
        self.assertEqual(set(result['deleted']), set(ordinary[:3]))

        for name in (active_rel, prev_rel, referenced_rel, evidence_rel, 'web-before-af657303-20261125T105949Z', *ordinary[3:]):
            self.assertTrue((self.rollbacks / name).exists(), f'expected {name} to remain')
        for name in ordinary[:3]:
            self.assertFalse((self.rollbacks / name).exists(), f'expected {name} to be deleted')

    def test_skips_when_deploy_lock_held(self):
        for i in range(5):
            self._create_rollback(make_release_name(20 + i), 200 + i)
        with (self.deploy / 'deploy.lock').open('r+') as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = m.prune_rollbacks(self.deploy, keep=1, folio_pending=self.folio_pending)
            self.assertEqual(result['status'], 'skipped')
            self.assertEqual(result['deleted'], [])
        self.assertEqual(len(list(self.rollbacks.iterdir())), 5)

    def test_protects_releases_referenced_by_state_json(self):
        current_rel = make_release_name(40)
        prev_rel = make_release_name(41)
        app_rel = make_release_name(42)
        (self.deploy / 'state.json').write_text(json.dumps({
            'schemaVersion': 1,
            'currentRelease': current_rel,
            'previousRelease': prev_rel,
            'apps': {
                'pacta': {'backendRelease': app_rel},
            },
        }), encoding='utf-8')
        for idx, name in enumerate((current_rel, prev_rel, app_rel)):
            self._create_rollback(name, 100 + idx)
        ordinary = [make_release_name(50 + i) for i in range(4)]
        for i, name in enumerate(ordinary):
            self._create_rollback(name, 200 + i)
        result = m.prune_rollbacks(self.deploy, keep=1, folio_pending=self.folio_pending)
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(result['protected'], 3)
        self.assertEqual(set(result['deleted']), set(ordinary[:3]))
        for name in (current_rel, prev_rel, app_rel, ordinary[3]):
            self.assertTrue((self.rollbacks / name).exists())

    def test_skips_when_pending_marker_exists(self):
        for i in range(5):
            self._create_rollback(make_release_name(30 + i), 200 + i)
        (self.deploy / 'app-pending').write_text('{}', encoding='utf-8')
        result = m.prune_rollbacks(self.deploy, keep=1, folio_pending=self.folio_pending)
        self.assertEqual(result['status'], 'skipped')
        self.assertIn('app-pending', result['reason'])
        self.assertEqual(len(list(self.rollbacks.iterdir())), 5)


if __name__ == '__main__':
    unittest.main()
