"""执行正式保留器中的规划与删除函数，测试目录全部隔离。"""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class RetentionPolicyTest(unittest.TestCase):
    def test_checkpoint_dedup_retired_and_unified_complete_exempt_from_legacy_pair(self):
        script = Path(__file__).with_name('shared-backup-retention').read_text()
        self.assertNotIn('project-checkpoint-dedup.py', script)
        self.assertIn('"${backup_coverage[$id]:-}" != unified-complete', script)

    @unittest.skipUnless(sys.platform == 'linux', '需要正式主机的 GNU stat/sync/find')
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


if __name__ == '__main__': unittest.main()
