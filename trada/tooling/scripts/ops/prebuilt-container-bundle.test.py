import copy
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import subprocess
import sys
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('bundle', Path(__file__).with_name('prebuilt-container-bundle.py'))
b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)
SHA = 'f' * 40


def tar_bytes(entries):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w', format=tarfile.USTAR_FORMAT) as tf:
        for name, value in entries:
            info = tarfile.TarInfo(name)
            if isinstance(value, tarfile.TarInfo):
                tf.addfile(value); continue
            info.size = len(value); tf.addfile(info, io.BytesIO(value))
    return data.getvalue()


class BundleTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='trada-bundle-fixture-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.source = self.root / 'source'; self.source.mkdir()
        self.dir = self.root / 'bundle'; self.dir.mkdir()
        for name in b.INPUTS:
            p = self.source / name; p.parent.mkdir(parents=True, exist_ok=True); p.write_text('synthetic ' + name)
        (self.source / '.trada-release.json').write_text(json.dumps({'source': {'commit': SHA, 'dirty': False}}))
        self.inputs = {name: b.digest(self.source / name) for name in b.INPUTS}
        self.layers = [tar_bytes([('synthetic', b'hello')]), tar_bytes([('second', b'world')])]
        self.diffs = ['sha256:' + hashlib.sha256(layer).hexdigest() for layer in self.layers]
        self.images = {}
        self.entries = {}
        for app in ('stoka', 'richer'):
            config = {'architecture': 'amd64', 'os': 'linux', 'rootfs': {'type': 'layers', 'diff_ids': self.diffs},
                      'config': {'Env': ['A=1', 'A=2'], 'Cmd': ['node', 'server.js'], 'Labels': {
                          'org.opencontainers.image.revision': SHA, 'io.trada.app': app,
                          'io.trada.lock.sha256': self.inputs['package-lock.json']}}}
            raw = json.dumps(config).encode(); config_hex = hashlib.sha256(raw).hexdigest()
            tag = f'trada-prebuilt-{app}:{SHA[:12]}-{config_hex[:16]}'
            names = ['layers/' + d.split(':')[1] + '.tar' for d in self.diffs]
            manifest = [{'Config': config_hex + '.json', 'RepoTags': [tag], 'Layers': names}]
            entries = [('manifest.json', json.dumps(manifest).encode()), (config_hex + '.json', raw), *zip(names, self.layers)]
            self.entries[app] = entries
            self.write_archive(app, entries)
            path = self.dir / (app + '.image.tar.gz')
            image = {'app': app, 'sourceCommit': SHA, 'lockSha256': self.inputs['package-lock.json'],
                     'configDigest': 'sha256:' + config_hex, 'importTag': tag, 'archive': path.name,
                     'compressedBytes': path.stat().st_size, 'sha256': b.digest(path)}
            image['archiveProof'] = b.inspect_archive(path, image)
            self.images[app] = image
        self.manifest = {'schemaVersion': 1, 'sourceCommit': SHA, 'sourceInputs': self.inputs, 'images': self.images}
        self.write_manifest()

    def write_archive(self, app, entries):
        (self.dir / (app + '.image.tar.gz')).write_bytes(gzip.compress(tar_bytes(entries)))

    def write_manifest(self):
        p = self.dir / 'manifest.json'; p.write_text(json.dumps(self.manifest)); self.manifest_sha = b.digest(p)

    def verify(self):
        return b.validate_bundle(self.dir, SHA, self.manifest_sha, self.source)

    def actual(self):
        return {'Id': 'sha256:' + 'e' * 64, 'Architecture': 'amd64', 'Os': 'linux',
                'RootFS': {'Type': 'layers', 'Layers': self.diffs}, 'Config': copy.deepcopy(self.images['stoka']['archiveProof']['runtimeConfig'])}

    def test_explicit_single_app_scope_preserves_default_dual_image_gate(self):
        self.manifest['images'] = {'stoka': self.images['stoka']}
        (self.dir / 'richer.image.tar.gz').unlink()
        self.write_manifest()
        b.validate_bundle(self.dir, SHA, self.manifest_sha, self.source, ['stoka'])
        for apps in (None, ['richer'], ['stoka', 'richer']):
            with self.assertRaises(ValueError):
                if apps is None: self.verify()
                else: b.validate_bundle(self.dir, SHA, self.manifest_sha, self.source, apps)
        result = subprocess.run([sys.executable, str(Path(__file__).with_name('prebuilt-container-bundle.py')), '--bundle', str(self.dir), '--source-root', str(self.source), '--commit', SHA, '--manifest-sha256', self.manifest_sha, '--apps', 'stoka', '--load-app', 'richer'], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('outside requested image scope', result.stderr)

    def test_valid_bundle_and_cross_driver_id(self):
        self.verify()
        actual = self.actual()
        self.assertNotEqual(actual['Id'], self.images['stoka']['configDigest'])
        self.assertEqual(b.verify_loaded(actual, self.images['stoka']), actual['Id'])

    def test_manifest_source_and_dependency_tampering(self):
        original_manifest = copy.deepcopy(self.manifest)
        original_lock = (self.source / 'package-lock.json').read_bytes()
        original_release = (self.source / '.trada-release.json').read_bytes()
        for kind in ('digest', 'source', 'input', 'metadata'):
            with self.subTest(kind=kind):
                self.manifest = copy.deepcopy(original_manifest); self.write_manifest()
                (self.source / 'package-lock.json').write_bytes(original_lock)
                (self.source / '.trada-release.json').write_bytes(original_release)
                self.verify()
                old = (self.dir / 'manifest.json').read_bytes()
                if kind == 'digest':
                    (self.dir / 'manifest.json').write_bytes(old + b' ')
                elif kind == 'source':
                    self.manifest['sourceCommit'] = 'a' * 40; self.write_manifest()
                elif kind == 'input':
                    (self.source / 'package-lock.json').write_text('changed')
                else:
                    (self.source / '.trada-release.json').write_text('{"source":{"commit":"wrong"}}')
                with self.assertRaises(ValueError): self.verify()

    def test_extensions_refused_before_payload_reads(self):
        for kind in (tarfile.XHDTYPE, tarfile.GNUTYPE_LONGNAME, tarfile.GNUTYPE_SPARSE):
            info = tarfile.TarInfo('extension'); info.type = kind; info.size = b.MAX_TAR - 512
            # No extension payload exists: rejection must happen at the header,
            # not after attempting its attacker-controlled declared allocation.
            payload = info.tobuf(format=tarfile.USTAR_FORMAT)
            (self.dir / 'stoka.image.tar.gz').write_bytes(gzip.compress(payload))
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, 'Only regular'):
                b.inspect_archive(self.dir / 'stoka.image.tar.gz', self.images['stoka'])

    def test_trailing_payload_refused(self):
        (self.dir / 'stoka.image.tar.gz').write_bytes(gzip.compress(tar_bytes(self.entries['stoka']) + b'foreign'))
        with self.assertRaisesRegex(ValueError, 'trailing'):
            b.inspect_archive(self.dir / 'stoka.image.tar.gz', self.images['stoka'])

    def test_load_success_and_candidate_recheck_after_transport_removed(self):
        candidate = 'trada-stoka-candidate:' + SHA[:12] + '-fixture'
        state, calls = {}, []
        actual = self.actual()
        def fake_docker(*args):
            calls.append(args)
            if args[0] == 'load': state[self.images['stoka']['importTag']] = actual
            if args[:2] == ('image', 'tag'): state[args[3]] = actual
        with patch.object(b, 'image_info', side_effect=lambda tag: state.get(tag)), patch.object(b, 'docker', side_effect=fake_docker):
            loaded = b.load_image(self.dir, self.images['stoka'], candidate)
            self.assertEqual([c[0] for c in calls], ['load', 'image', 'image'])
            receipt = {'verified': True, 'sourceCommit': SHA, 'manifestSha256': self.manifest_sha, 'loaded': loaded}
            for p in self.dir.glob('*.gz'): p.unlink()
            manifest = b.validate_manifest(self.dir, SHA, self.manifest_sha, self.source)
            self.assertEqual(b.verify_candidate(manifest, 'stoka', candidate, receipt, SHA, self.manifest_sha), actual['Id'])
            state[candidate] = {**actual, 'Id': 'sha256:' + 'd' * 64}
            with self.assertRaisesRegex(ValueError, 'changed after import'):
                b.verify_candidate(manifest, 'stoka', candidate, receipt, SHA, self.manifest_sha)

    def test_wrong_loaded_config_never_binds_candidate(self):
        calls = []
        wrong = self.actual(); wrong['Config']['Cmd'] = ['wrong']
        with patch.object(b, 'image_info', side_effect=[None, None, wrong]), patch.object(b, 'docker', side_effect=lambda *a: calls.append(a)):
            with self.assertRaisesRegex(ValueError, 'runtime config'):
                b.load_image(self.dir, self.images['stoka'], 'trada-stoka-candidate:' + SHA[:12])
        self.assertEqual([c[0] for c in calls], ['load'])

    def test_producer_normalizes_classic_and_containerd_gzip_layers(self):
        spec = importlib.util.spec_from_file_location('producer', Path(__file__).with_name('build-prebuilt-container-bundle.py'))
        producer = importlib.util.module_from_spec(spec); spec.loader.exec_module(producer)
        for compressed in (False, True):
            with self.subTest(compressed=compressed):
                entries = copy.deepcopy(self.entries['stoka'])
                manifest = json.loads(entries[0][1])
                layers = []
                for name, raw in entries[2:]:
                    data = gzip.compress(raw) if compressed else raw
                    target = 'blobs/sha256/' + hashlib.sha256(data).hexdigest() if compressed else name
                    layers.append((target, data))
                manifest[0]['Layers'] = [name for name, _ in layers]
                raw_path = self.root / 'raw.tar'
                raw_path.write_bytes(tar_bytes([('manifest.json', json.dumps(manifest).encode()), entries[1], *layers]))
                image = producer.normalize(raw_path, self.root / 'stoka.image.tar.gz', 'stoka', SHA, self.inputs['package-lock.json'])
                self.assertEqual(image['configDigest'], self.images['stoka']['configDigest'])
                self.assertEqual(image['archiveProof']['diffIds'], self.diffs)

    def test_failure_after_binding_records_and_cleans_only_owned_tags(self):
        candidate = 'trada-stoka-candidate:' + SHA[:12]
        actual = self.actual(); calls = []; state = {}; journal = self.root / 'attempt.json'
        def fake_docker(*args):
            calls.append(args)
            if args[0] == 'load': state[self.images['stoka']['importTag']] = actual
            if args[:2] == ('image', 'tag'):
                state[candidate] = actual
                raise OSError('injected disconnect after binding')
            if args[:2] == ('image', 'rm'): state.pop(args[2], None)
        with patch.object(b, 'image_info', side_effect=lambda tag: state.get(tag)), patch.object(b, 'docker', side_effect=fake_docker):
            with self.assertRaisesRegex(OSError, 'disconnect'):
                b.load_image(self.dir, self.images['stoka'], candidate, journal)
        self.assertEqual(state, {})
        self.assertEqual(json.loads(journal.read_text())['phase'], 'failed')
        self.assertEqual({c[2] for c in calls if c[:2] == ('image', 'rm')}, {candidate, self.images['stoka']['importTag']})

    def test_archive_bytes_and_size_tampering(self):
        path = self.dir / self.images['stoka']['archive']
        path.write_bytes(path.read_bytes() + b'x')
        with self.assertRaisesRegex(ValueError, 'size or digest'): self.verify()

    def test_outer_archive_rejects_links_paths_duplicates_unknown_payload(self):
        baseline = self.entries['stoka']
        link = tarfile.TarInfo('escape'); link.type = tarfile.SYMTYPE; link.linkname = '/tmp/outside'
        hard = tarfile.TarInfo('hard'); hard.type = tarfile.LNKTYPE; hard.linkname = 'manifest.json'
        for extra in [('escape', link), ('hard', hard), ('../evil', b'x'), ('/absolute', b'x'), ('manifest.json', b'[]'), ('index.json', b'{}')]:
            with self.subTest(extra=extra[0]):
                self.write_archive('stoka', baseline + [extra])
                with self.assertRaises(ValueError): b.inspect_archive(self.dir / 'stoka.image.tar.gz', self.images['stoka'])

    def test_archive_rejects_stable_tag_multimage_config_and_layer_changes(self):
        baseline = self.entries['stoka']
        for kind in ('tag', 'multi', 'config', 'layer', 'order'):
            entries = copy.deepcopy(baseline)
            manifest = json.loads(entries[0][1])
            if kind == 'tag': manifest[0]['RepoTags'] = ['stoka-app:latest']
            if kind == 'multi': manifest.append(copy.deepcopy(manifest[0]))
            if kind == 'order': manifest[0]['Layers'].reverse()
            entries[0] = ('manifest.json', json.dumps(manifest).encode())
            if kind == 'config': entries[1] = (entries[1][0], entries[1][1] + b' ')
            if kind == 'layer': entries[2] = (entries[2][0], b'corrupted')
            self.write_archive('stoka', entries)
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                b.inspect_archive(self.dir / 'stoka.image.tar.gz', self.images['stoka'])

    def test_runtime_changes_rejected_without_sorting_or_ignoring_unknowns(self):
        for kind in ('env', 'cmd', 'unknown', 'layers', 'type', 'arch', 'variant'):
            actual = self.actual()
            if kind == 'env': actual['Config']['Env'].reverse()
            if kind == 'cmd': actual['Config']['Cmd'].reverse()
            if kind == 'unknown': actual['Config']['FutureRuntimeField'] = 'must-not-ignore'
            if kind == 'layers': actual['RootFS']['Layers'] = list(reversed(self.diffs))
            if kind == 'type': actual['RootFS']['Type'] = 'other'
            if kind == 'arch': actual['Architecture'] = 'arm64'
            if kind == 'variant': actual['Variant'] = 'unexpected'
            with self.subTest(kind=kind), self.assertRaises(ValueError): b.verify_loaded(actual, self.images['stoka'])

    def test_limits_and_truncated_gzip(self):
        reader = b.LimitedReader(io.BytesIO(b'12345'), 3)
        with self.assertRaises(ValueError): reader.read(100)
        path = self.dir / 'stoka.image.tar.gz'; path.write_bytes(path.read_bytes()[:-10])
        with self.assertRaises((EOFError, OSError, tarfile.TarError)): b.inspect_archive(path, self.images['stoka'])

    def test_loader_refuses_candidate_or_import_collision_before_load(self):
        calls = []
        previous_info = b.image_info; previous_docker = b.docker
        self.addCleanup(setattr, b, 'image_info', previous_info); self.addCleanup(setattr, b, 'docker', previous_docker)
        b.docker = lambda *args, **kwargs: calls.append(args)
        b.image_info = lambda _: self.actual()
        with self.assertRaisesRegex(ValueError, 'already exists'):
            b.load_image(self.dir, self.images['stoka'], 'trada-stoka-candidate:' + SHA[:12] + '-fixture')
        self.assertEqual(calls, [])
        wrong = self.actual(); wrong['Config']['Cmd'] = ['wrong']
        b.image_info = lambda name: None if 'candidate:' in name else wrong
        with self.assertRaisesRegex(ValueError, 'runtime config'):
            b.load_image(self.dir, self.images['stoka'], 'trada-stoka-candidate:' + SHA[:12] + '-fixture')
        self.assertEqual(calls, [])


if __name__ == '__main__':
    unittest.main()
