import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('retired', Path(__file__).with_name('retired-dependencies.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class CompactTest(unittest.TestCase):
    def test_lossless_and_no_source_or_backup_deletion(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / 'package-lock.json').write_text('{}')
            deps = root / 'node_modules'
            (deps / '@trada').mkdir(parents=True)
            (deps / 'package.js').write_bytes(b'a' * 100000)
            (deps / '@trada/shared').symlink_to('../../packages/shared')
            (root / 'business.sqlite').write_bytes(b'preserve')
            result = m.compact(root, True)
            self.assertTrue(result['restoredVerified'])
            self.assertLess(result['archiveBytes'], result['logicalBytes'])
            self.assertFalse(deps.exists())
            self.assertEqual((root / 'business.sqlite').read_bytes(), b'preserve')
            self.assertTrue((root / '.trada-retired-node-modules.tar.gz').exists())
    def test_unsafe_links_and_existing_archive_preserve_original(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / 'package-lock.json').write_text('{}')
            (root / 'node_modules').mkdir()
            (root / 'node_modules/escape').symlink_to('/etc/passwd')
            with self.assertRaises(ValueError): m.compact(root, True)
            self.assertTrue((root / 'node_modules').exists())
    def test_read_only_plan_preserves_dependencies(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / 'package-lock.json').write_text('{}')
            (root / 'node_modules').mkdir()
            (root / 'node_modules/test').write_text('value')
            m.compact(root, False)
            self.assertTrue((root / 'node_modules/test').exists())
            self.assertFalse((root / '.trada-retired-node-modules.tar.gz').exists())


# 原有压缩回归之外，验证历史自引用不会覆盖真实运行/恢复保护。
class ReferenceTest(unittest.TestCase):
    def test_planner_protection_and_live_backend_closure_ignore_historical_self_reference(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        import json
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp).resolve()
            releases = deploy / 'releases'
            releases.mkdir()
            current, previous, unused, live = [releases / name for name in ['current-code', 'previous-code', 'unused-code', 'live-code']]
            for root in [current, previous, unused, live]: root.mkdir()
            (deploy / 'current').symlink_to(current)
            journal = deploy / 'journal.json'
            journal.write_text(json.dumps({'phase': 'active', 'commit': 'a' * 40, 'history': [str(unused)]}))
            (unused / '.trada-backends.json').write_text(json.dumps({'schemaVersion': 1, 'backends': {'old': {'root': str(unused)}}}))
            (current / '.trada-backends.json').write_text(json.dumps({'schemaVersion': 1, 'backends': {'app': {'root': str(live)}}}))
            planner = deploy / 'planner.mjs'; planner.write_text('test entry')
            plan = {'commit': 'a' * 40, 'current': str(current), 'protected': [{'root': str(current)}, {'root': str(previous)}], 'review': [{'root': str(unused)}]}
            with patch.object(m.subprocess, 'run', return_value=SimpleNamespace(stdout=json.dumps(plan))):
                roots = m.references(deploy, journal, planner=planner, proc_root=deploy / 'proc', config_paths=[], web_root=deploy / 'web', inspect_containers=False)
            self.assertIn(str(current), roots)
            self.assertIn(str(previous), roots)
            self.assertIn(str(live), roots)
            self.assertNotIn(str(unused), roots)



class ArtifactTest(unittest.TestCase):
    def test_compiled_artifact_restored_exactly_and_unknown_data_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / 'package-lock.json').write_text('{}')
            dist = root / 'frontend/apps/formdesk/dist'
            dist.mkdir(parents=True)
            (dist / 'app.js').write_bytes(b'compiled code' * 10000)
            report = m.compact(root, True, 'frontend/apps/formdesk/dist')
            self.assertTrue(report['restoredVerified'])
            self.assertFalse(dist.exists())
            self.assertTrue((root / report['archive']).exists())
            dist.mkdir()
            (dist / 'unexpected.sqlite').write_bytes(b'not classified')
            with self.assertRaises(ValueError): m.compact(root, True, 'frontend/apps/formdesk/dist')
            self.assertTrue((dist / 'unexpected.sqlite').exists())
        with self.assertRaises(ValueError): m.compact(Path('/tmp'), True, '../business')



class OperationalReferenceTest(unittest.TestCase):
    def test_process_http_symlink_and_container_references_remain_protected(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        import json
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp).resolve()
            releases = deploy / 'releases'; releases.mkdir()
            roots = {name: releases / name for name in ['current', 'process', 'http', 'symlink', 'container', 'process-backend']}
            for p in roots.values(): p.mkdir()
            (deploy / 'current').symlink_to(roots['current'])
            journal = deploy / 'journal.json'; journal.write_text(json.dumps({'phase': 'active', 'commit': 'b' * 40}))
            planner = deploy / 'planner.mjs'; planner.write_text('fixture')
            proc = deploy / 'proc/1'; proc.mkdir(parents=True)
            (proc / 'cmdline').write_text('node ' + str(roots['process'] / 'server.js'))
            (proc / 'maps').write_text('')
            (roots['process'] / '.trada-backends.json').write_text(json.dumps({'schemaVersion': 1, 'backends': {'app': {'root': str(roots['process-backend'])}}}))
            config = deploy / 'site.conf'; config.write_text('root ' + str(roots['http'] / 'dist'))
            web = deploy / 'web'; web.mkdir(); (web / 'site').symlink_to(roots['symlink'])
            plan = {'current': str(roots['current']), 'commit': 'b' * 40, 'protected': [{'root': str(roots['current'])}]}
            def command(args, **kwargs):
                if args[0] == 'node': return SimpleNamespace(stdout=json.dumps(plan))
                if args[1] == 'ps': return SimpleNamespace(stdout='fixture-container')
                return SimpleNamespace(stdout=str(roots['container']))
            with patch.object(m.subprocess, 'run', side_effect=command):
                protected = m.references(deploy, journal, planner=planner, proc_root=deploy / 'proc', config_paths=[config], web_root=web)
            self.assertTrue({str(p) for p in roots.values()} <= protected)

    def test_core_pg_without_folio_fence_anchors_to_current_release_and_handles_frontend_overlay(self):
        import json
        import subprocess
        real_planner = Path(__file__).resolve().parents[1] / 'scripts/ops/folio-release-retention.mjs'
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp).resolve()
            releases = deploy / 'releases'
            releases.mkdir()
            prev = releases / '111111111111-20261127T010000Z-1'
            curr = releases / '222222222222-20261127T020000Z-2'
            for root, commit in [(prev, '1' * 40), (curr, '2' * 40)]:
                root.mkdir()
                (root / '.trada-release.json').write_text(json.dumps({'source': {'commit': commit, 'dirty': False}}))
                (root / '.trada-backends.json').write_text(json.dumps({'schemaVersion': 1, 'backends': {'folio': {'root': str(root)}}}))
            (prev / '.trada-retained-backend-roots').write_text('')
            (curr / '.trada-retained-backend-roots').write_text(f'{prev}\n')
            (deploy / 'current').symlink_to(curr)
            # Historical active journal pointing at already-retired releases.
            journal = deploy / 'pending.json'
            journal.write_text(json.dumps({
                'schemaVersion': 1,
                'phase': 'active',
                'commit': '9' * 40,
                'sourceIdentity': 'a' * 64,
                'backupDigest': 'b' * 64,
                'releasePath': str(releases / '999999999999-20261126T010000Z-9'),
                'previousRelease': str(releases / '888888888888-20261125T010000Z-8'),
                'sqlitePath': str(deploy / 'folio.sqlite'),
                'history': [{'phase': 'prepared', 'at': '2026-11-25T00:00:00Z'}, {'phase': 'initializing', 'at': '2026-11-25T00:00:01Z'}, {'phase': 'validating', 'at': '2026-11-25T00:00:02Z'}, {'phase': 'active', 'at': '2026-11-25T00:00:03Z'}],
            }))
            # Frontend-only hot-deploy overlay whose transient release directory was already deleted.
            (deploy / 'frontend-source.json').write_text(json.dumps({
                'schemaVersion': 2,
                'runtimeCommit': '2' * 40,
                'runtimeRelease': curr.name,
                'inventory': {'schemaVersion': 1, 'commit': '3' * 40, 'files': {'package.json': '100644:' + 'c' * 40}, 'nginxHash': 'sha256:' + 'd' * 64},
                'frontends': {'formdesk': {'commit': '3' * 40}},
                'backends': {},
                'backendRollbacks': {},
            }))
            absent_fence = deploy / 'no-fence.conf'
            protected = m.references(
                deploy, journal,
                planner=real_planner,
                proc_root=deploy / 'proc',
                config_paths=[],
                web_root=deploy / 'web',
                inspect_containers=False,
                folio_fence=absent_fence,
            )
            self.assertEqual(protected, {str(curr), str(prev)})
            # When the legacy fence drop-in IS present, drift must still fail.
            present_fence = deploy / '90-read-model-fence.conf'
            present_fence.write_text('[Service]\n')
            with self.assertRaises(subprocess.CalledProcessError):
                m.references(
                    deploy, journal,
                    planner=real_planner,
                    proc_root=deploy / 'proc',
                    config_paths=[],
                    web_root=deploy / 'web',
                    inspect_containers=False,
                    folio_fence=present_fence,
                )



class WarehouseMigrationTest(unittest.TestCase):
    @unittest.skipUnless(__import__('shutil').which('restic'), '需要真实 restic')
    def test_code_archive_moves_to_project_repository_after_full_restore(self):
        import json
        import hashlib
        import importlib.util
        spec = importlib.util.spec_from_file_location('dedup_repo', Path(__file__).with_name('project-backup-dedup.py'))
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve()
            deploy = base / 'deploy'; (deploy / 'releases').mkdir(parents=True)
            release = deploy / 'releases' / ('a' * 12 + '-20261107T010101Z-1'); release.mkdir()
            (release / 'package-lock.json').write_text('{}')
            (release / '.trada-release.json').write_text(json.dumps({'source': {'commit': 'a' * 40, 'dirty': False}}))
            deps = release / 'node_modules'; deps.mkdir()
            (deps / 'module.js').write_bytes(b'code bytes' * 10000)
            before = m.inventory(deps)
            row = m.compact(release, True)
            row['archiveSha256'] = hashlib.sha256((release / row['archive']).read_bytes()).hexdigest()
            report = base / 'operation.json'; report.write_text(json.dumps({'releases': [row]}))
            repo = module.Repository('trada')
            repo.repo = base / 'repository'; repo.key = base / 'keys/password'; repo.state = base / 'state/trada'
            value = m.migrate_archives(deploy, base / 'journal', [report], repo, reference_reader=lambda *args: set())
            self.assertFalse(deps.exists())
            self.assertFalse((release / row['archive']).exists())
            self.assertTrue((release / '.trada-cold-artifacts.json').exists())
            target = base / 'restored'
            repo.run('restore', value['snapshot'], '--target', str(target))
            self.assertEqual(m.inventory(target / str(deps).lstrip('/')), before)



class ConfigurationScopeTest(unittest.TestCase):
    def test_inactive_stage_copies_do_not_pin_history(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'formdesk.service').write_text('active unit')
            (root / 'formdesk.service.d').mkdir()
            (root / 'formdesk.service.d/override.conf').write_text('active override')
            (root / '.trada-stage-old').mkdir()
            (root / '.trada-stage-old/formdesk.service').write_text('historical copy')
            paths = m._refs.configuration_paths(root, root / 'nginx')
            self.assertIn(root / 'formdesk.service', paths)
            self.assertIn(root / 'formdesk.service.d/override.conf', paths)
            self.assertNotIn(root / '.trada-stage-old/formdesk.service', paths)



class VerifiedSourceTest(unittest.TestCase):
    @unittest.skipUnless(__import__('shutil').which('restic'), '需要真实 restic')
    def test_only_unchanged_known_git_files_move_and_other_materials_remain(self):
        import hashlib,json,importlib.util
        spec = importlib.util.spec_from_file_location('dedup_source_repo', Path(__file__).with_name('project-backup-dedup.py'))
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp).resolve(); deploy = base / 'deploy'; (deploy / 'releases').mkdir(parents=True)
            release = deploy / 'releases' / ('c' * 12 + '-20261107T010101Z-2'); release.mkdir()
            (release / 'code.js').write_bytes(b'known source code')
            (release / 'changed.js').write_bytes(b'locally maintained value')
            (release / '.codex-local').mkdir(); (release / '.codex-local/private.json').write_text('preserve')
            def blob(value): return hashlib.sha1(b'blob ' + str(len(value)).encode() + b'\0' + value).hexdigest()
            files = {'code.js': '100644:' + blob(b'known source code'),
                     'changed.js': '100644:' + blob(b'original source'),
                     '.codex-local/private.json': '100644:' + blob(b'preserve')}
            (release / '.trada-source.json').write_text(json.dumps({'schemaVersion': 1, 'commit': 'c' * 40, 'files': files}))
            repo = module.Repository('trada'); repo.repo = base / 'repository'; repo.key = base / 'keys/password'; repo.state = base / 'state/trada'
            result = m.archive_verified_sources(deploy, base / 'journal', repo, reference_reader=lambda *args: set())
            self.assertEqual(result['files'], 1)
            self.assertFalse((release / 'code.js').exists())
            self.assertTrue((release / 'changed.js').exists())
            self.assertTrue((release / '.codex-local/private.json').exists())
            target = base / 'restore'
            repo.run('restore', result['snapshot'], '--target', str(target))
            self.assertEqual((target / str(release).lstrip('/') / 'code.js').read_bytes(), b'known source code')



class WorkspaceLinkTest(unittest.TestCase):
    def test_link_from_retained_code_protects_dependency_source(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        import json
        with tempfile.TemporaryDirectory() as tmp:
            deploy = Path(tmp).resolve(); releases = deploy / 'releases'; releases.mkdir()
            current = releases / 'current'; current.mkdir()
            dependency = releases / 'dependency'; dependency.mkdir()
            (current / 'linked-package').symlink_to(dependency)
            (deploy / 'current').symlink_to(current)
            journal = deploy / 'journal.json'; journal.write_text(json.dumps({'phase': 'active', 'commit': 'd' * 40}))
            planner = deploy / 'planner.mjs'; planner.write_text('fixture')
            plan = {'current': str(current), 'commit': 'd' * 40, 'protected': [{'root': str(current)}]}
            with patch.object(m.subprocess, 'run', return_value=SimpleNamespace(stdout=json.dumps(plan))):
                roots = m.references(deploy, journal, planner=planner, proc_root=deploy / 'proc', config_paths=[], web_root=deploy / 'web', inspect_containers=False)
            self.assertIn(str(dependency), roots)

if __name__ == '__main__': unittest.main()
