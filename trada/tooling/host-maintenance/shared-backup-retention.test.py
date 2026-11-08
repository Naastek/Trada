"""执行正式保留器中的规划与删除函数，测试目录全部隔离。"""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


@unittest.skipUnless(sys.platform == 'linux', '需要正式主机的 GNU stat/sync/find')
class LegacyPinTest(unittest.TestCase):
    def test_pinned_checkpoint_preserved_and_future_checkpoint_retired(self):
        script = Path(__file__).with_name('shared-backup-retention').read_text()
        functions = script[script.index('log() {'):script.index('verify_cogentia_daily() {')]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'old').mkdir()
            (root / 'old/backup').mkdir()
            (root / 'old/backup/data.dump').write_bytes(b'old evidence')
            (root / 'old-new').mkdir()
            (root / 'old-new/data').write_bytes(b'new expired checkpoint')
            pins = root / 'pins'
            pins.write_text(str(root / 'old') + '\n')
            command = '''set -Eeuo pipefail
planned_kind=(); planned_root=(); planned_target=(); planned_label=(); planned_identity=()
apply=1; deleted_count=0
''' + functions + '''
legacy_checkpoint_pins="$1/pins"
delete_file "$1/old/backup" "$1/old/backup/data.dump" checkpoint
delete_tree "$1" "$1/old-new" checkpoint
execute_plan
test -f "$1/old/backup/data.dump"
test ! -d "$1/old-new"
test "$deleted_count" = 1
'''
            subprocess.run(['bash', '-c', command, 'fixture', str(root)], check=True, capture_output=True)


    def test_archive_hook_uses_only_original_plan_and_never_runs_for_daily_or_other_project(self):
        script = Path(__file__).with_name('shared-backup-retention').read_text()
        tail = script[script.rindex('\nexecute_plan\n'):]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'enabled').touch()
            tail = tail.replace('/etc/project-backup-dedup/trada.enabled', str(root / 'enabled'))
            fixture = '''set -Eeuo pipefail
apply="$1"; category="$2"; project="$3"
planned_target=("/fixture/base" "/fixture/quiesced")
dedup_projects=(); deleted_count=0; daily_keep=14; cogentia_daily_keep=7
trada_daily_keep=7; checkpoint_keep=4; pre_restore_keep=2
execute_plan() { :; }
log() { :; }
fail() { exit 1; }
python3() { printf '%s\\n' "$@"; }
''' + tail
            active = subprocess.check_output(['bash', '-c', fixture, 'fixture', '1', 'checkpoint', 'trada'], text=True)
            self.assertIn('--lock-held', active)
            self.assertIn('/fixture/base', active)
            self.assertIn('/fixture/quiesced', active)
            for apply, category, project in [('0', 'checkpoint', 'trada'), ('1', 'daily', 'trada'), ('1', 'checkpoint', 'cogentia')]:
                self.assertEqual(subprocess.check_output(['bash', '-c', fixture, 'fixture', apply, category, project], text=True), '')


if __name__ == '__main__': unittest.main()
