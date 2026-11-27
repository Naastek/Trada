import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('lifecycle', Path(__file__).with_name('project-backup-lifecycle.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
spec = importlib.util.spec_from_file_location('fixtures', Path(__file__).with_name('project-backup-dedup.test.py'))
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)


def point(name, policy='4'):
    return {'project': 'trada', 'set': name, 'snapshot': ('a' if name.endswith('01-v4') else 'b') * 64,
            'metadata': {'policy_version': policy}, 'treeDigest': 'c' * 64}


class RetentionTest(unittest.TestCase):
    def test_distinct_business_dates_keep_all_identity_revisions_and_legacy(self):
        records = [point('daily-20261001-v4'), point('daily-20261004-v4'),
                   point('daily-20261004-v4-r2'), point('daily-20261007'), point('daily-20260901', '3')]
        self.assertEqual([r['set'] for r in m.retain_plan(records, 2, 'trada')], ['daily-20261001-v4'])
        self.assertEqual(m.retain_plan(records, 7, 'trada'), [])

    def test_policy_v5_sets_and_revisions_are_eligible_and_not_legacy(self):
        records = [point('daily-20261120-v5', '5'), point('daily-20261124-v5', '5'),
                   point('daily-20261124-v5-r2', '5'), point('daily-20261125-v5', '5')]
        self.assertEqual([r['set'] for r in m.retain_plan(records, 2, 'trada')], ['daily-20261120-v5'])
        class Repo(m.ManagedRepository):
            def records(self):
                return [{**r, 'bytes': 1} for r in records]
        with tempfile.TemporaryDirectory() as tmp:
            repo = Repo('trada')
            repo.state = Path(tmp).resolve()
            status = repo.status(7)
            self.assertEqual(status['legacy_set_count'], 0)
            self.assertEqual(status['date_count'], 3)
            self.assertEqual(status['revision_set_count'], 1)

    def test_policy_v6_coexists_with_same_day_v5_and_is_eligible_for_retention(self):
        records = [point('daily-20261125-v5', '5'), point('daily-20261126-v5', '5'),
                   point('daily-20261127-v5', '5'), point('daily-20261127-v6', '6')]
        self.assertEqual([r['set'] for r in m.retain_plan(records, 2, 'trada')], ['daily-20261125-v5'])
        class Repo(m.ManagedRepository):
            def records(self):
                return [{**r, 'bytes': 200 if r['set'].endswith('-v6') else 100} for r in records]
        with tempfile.TemporaryDirectory() as tmp:
            repo = Repo('trada')
            repo.state = Path(tmp).resolve()
            status = repo.status(7)
            self.assertEqual(status['legacy_set_count'], 0)
            self.assertEqual(status['date_count'], 3)
            self.assertEqual(status['revision_set_count'], 0)
            self.assertEqual(status['latest'], '2026-11-27')
            self.assertEqual(status['latest_bytes'], 200)

    def test_legacy_same_date_is_not_an_identity_revision(self):
        class Repo(m.ManagedRepository):
            def records(self):
                return [{**point(name, policy), 'bytes': 1} for name, policy in [
                    ('daily-20261025', '3'), ('daily-20261025-v4', '4'), ('daily-20261025-v4-r2', '4')]]
        with tempfile.TemporaryDirectory() as tmp:
            repo = Repo('trada')
            repo.state = Path(tmp).resolve()
            status = repo.status(7)
            self.assertEqual(status['legacy_set_count'], 1)
            self.assertEqual(status['date_count'], 1)
            self.assertEqual(status['revision_set_count'], 1)

    def test_failed_repository_check_never_forgets_and_failed_prune_resumes(self):
        class Repo(m.ManagedRepository):
            def __init__(self, state):
                self.state, self.project, self.calls = state, 'trada', []
                self.fail_check, self.fail_prune = True, False
                self.present = {r['snapshot']: {'tags': ['set:' + r['set'], 'tree:' + r['treeDigest']]} for r in self.records()}
                self.present['d' * 64] = dict(self.present['a' * 64])
            def records(self):
                return [point('daily-20261001-v4'), point('daily-20261002-v4')]
            def snapshots(self):
                return self.present
            def run(self, *args, **kwargs):
                self.calls.append(args[0])
                if args[0] == 'check' and self.fail_check: raise RuntimeError('corrupt repository')
                if args[0] == 'forget':
                    for identity in args[1:]: self.present.pop(identity, None)
                if args[0] == 'prune' and self.fail_prune: raise RuntimeError('prune interrupted')
                return ''
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            repo = Repo(state)
            for r in repo.records(): m.write_json(state / (r['set'] + '.json'), r)
            with self.assertRaises(RuntimeError): repo.retention(1, apply=True)
            self.assertNotIn('forget', repo.calls)
            repo.fail_check, repo.fail_prune = False, True
            with self.assertRaises(RuntimeError): repo.retention(1, apply=True)
            self.assertTrue((state / 'retention-pending.json').exists())
            self.assertTrue((state / 'daily-20261002-v4.json').exists())
            repo.fail_prune = False
            repo.retention(1, apply=True)
            self.assertFalse((state / 'retention-pending.json').exists())
            self.assertEqual(set(repo.present), {'b' * 64})
            self.assertTrue((state / 'expired/daily-20261001-v4.json').exists())
            self.assertTrue((state / 'daily-20261002-v4.json').exists())

    def test_failed_capture_keeps_generated_stage_and_previous_recovery_point(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = m.ManagedRepository('hwsc')
            repo.state, repo.daily = root / 'state', root / 'originals'
            repo.state.mkdir(mode=0o700)
            repo.daily.mkdir(mode=0o700)
            previous = repo.state / 'daily-20261001.json'
            previous.write_text('preserve previous receipt')
            stage = repo.state / 'staging'
            stage.mkdir(mode=0o700)
            source = f.fixture(stage, 'daily-20261002', 'hwsc')
            with patch.object(repo, 'records', return_value=[]), patch.object(m.subprocess, 'run'), \
                 patch.object(repo, 'capture', side_effect=RuntimeError('archive failed')):
                with self.assertRaises(RuntimeError): repo.run_daily(14)
            self.assertTrue(source.exists())
            self.assertEqual(previous.read_text(), 'preserve previous receipt')
            self.assertFalse((repo.state / 'last-run.json').exists())

    @unittest.skipUnless(shutil.which('restic'), '需要真实 restic')
    def test_restore_after_original_removed_and_refuse_existing_destination(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo = m.ManagedRepository('hwsc')
            repo.daily = root / 'daily'
            repo.daily.mkdir(mode=0o700)
            repo.repo, repo.key, repo.state = root / 'repo', root / 'keys/password', root / 'state/hwsc'
            source = f.fixture(repo.daily, 'daily-20261007', 'hwsc')
            before = m.base.inventory(source)
            repo.init()
            repo.capture(source.name)
            shutil.rmtree(source)
            result = repo.restore('daily-20261007', 'independent')
            self.assertEqual(m.base.inventory(Path(result['payload'])), before)
            with self.assertRaises(ValueError): repo.restore('daily-20261007', 'independent')
            with self.assertRaises(ValueError): repo.restore('daily-20261007', '../../production')
            second = f.fixture(repo.daily, 'daily-20261008', 'hwsc')
            repo.capture(second.name)
            repo.retention(1, apply=True)
            self.assertEqual(len(repo.snapshots()), 1)
            self.assertTrue(second.exists())
            self.assertTrue((repo.state / 'expired/daily-20261007.json').exists())


if __name__ == '__main__': unittest.main()
