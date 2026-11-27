import datetime as dt
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('health', Path(__file__).with_name('backup-health.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class HealthTest(unittest.TestCase):
    def test_corrupt_repository_is_attention_not_legacy_success(self):
        def command(args, **kwargs):
            if args[0] == 'docker':
                return SimpleNamespace(returncode=0, stdout=json.dumps({'Type': 'json-file', 'Config': {'max-size': '10m', 'max-file': '3'}}))
            return SimpleNamespace(returncode=0, stdout='Result=success\nLoadState=loaded\nActiveState=inactive\nExecMainExitTimestamp=known\n')
        with tempfile.TemporaryDirectory() as tmp, patch.object(m, 'ROOTS', {'trada': Path(tmp)}), \
             patch.object(m, 'dedup_enabled', return_value=True), \
             patch.object(m, 'dedup_status', side_effect=ValueError('repository unreadable')), \
             patch.object(m.subprocess, 'run', side_effect=command), \
             patch.object(m.shutil, 'disk_usage', return_value=SimpleNamespace(total=100 * m.GIB, free=70 * m.GIB)):
            report = m.inspect(dt.datetime(2026, 11, 7, 12, tzinfo=m.BACKUP_TIMEZONE))
            self.assertEqual(report['status'], 'attention')
            self.assertIn('trada:inspection-failed:ValueError', report['issues'])

    def test_project_preflight_does_not_consult_other_projects_or_require_no_gaps(self):
        with patch.object(m, 'dedup_enabled', return_value=True), \
             patch.object(m, 'dedup_status', return_value={'latest_bytes': 1024, 'missing_dates': ['2026-11-01']}) as status, \
             patch.object(m.shutil, 'disk_usage', return_value=SimpleNamespace(free=70 * m.GIB)):
            report = m.project_preflight('trada')
            self.assertEqual(report['preflight'], 'pass')
            status.assert_called_once_with('trada')

    def test_daily_inventory_allows_same_day_v5_and_v6_cutover_and_prefers_v6(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'daily-20261127-v5').mkdir()
            (root / 'daily-20261127-v6').mkdir()
            inv = m.daily_inventory(root, project='trada')
            self.assertEqual(inv['date_count'], 1)
            self.assertEqual(inv['set_count'], 2)
            self.assertEqual(inv['revision_set_count'], 0)
            self.assertEqual(inv['dates'][dt.date(2026, 11, 27)].name, 'daily-20261127-v6')
            (root / 'daily-20261127-v6-r3').mkdir()
            with self.assertRaises(ValueError):
                m.daily_inventory(root, project='trada')

    def test_disk_headroom_warnings_and_builder_gc_unit_check(self):
        def command(args, **kwargs):
            if args[0] == 'docker':
                return SimpleNamespace(returncode=0, stdout=json.dumps({'Type': 'json-file', 'Config': {'max-size': '10m', 'max-file': '3'}}))
            if 'shared-builder-cache-gc.service' in args:
                return SimpleNamespace(returncode=0, stdout='Result=exit-code\nLoadState=loaded\nActiveState=failed\nExecMainExitTimestamp=known\n')
            return SimpleNamespace(returncode=0, stdout='Result=success\nLoadState=loaded\nActiveState=inactive\nExecMainExitTimestamp=known\n')

        with tempfile.TemporaryDirectory() as tmp, patch.object(m, 'ROOTS', {'trada': Path(tmp)}), \
             patch.object(m, 'dedup_enabled', return_value=True), \
             patch.object(m, 'dedup_status', return_value={
                 'project': 'trada', 'backend': 'restic', 'latest_bytes': 1024,
                 'missing_dates': [], 'retention_backlog': 0, 'pending_retention': False,
                 'abandoned_stages': [],
             }), \
             patch.object(m.subprocess, 'run', side_effect=command), \
             patch.object(m.shutil, 'disk_usage', return_value=SimpleNamespace(total=80 * m.GIB, used=65 * m.GIB, free=15 * m.GIB)), \
             patch.object(m.os, 'statvfs', return_value=SimpleNamespace(f_files=1000, f_favail=100)):
            report = m.inspect(dt.datetime(2026, 11, 27, 12, tzinfo=m.BACKUP_TIMEZONE))
            self.assertEqual(report['status'], 'attention')
            self.assertIn('disk:less-than-20-percent-free', report['issues'])
            self.assertIn('disk:less-than-20gib-free', report['issues'])
            self.assertIn('disk:low-inodes', report['issues'])
            self.assertIn('shared-builder-cache-gc.service:failed-or-unknown', report['issues'])
            self.assertEqual(report['disk']['free_percent'], 18.75)
            self.assertEqual(report['disk']['inode_free_percent'], 10.0)


if __name__ == '__main__': unittest.main()
