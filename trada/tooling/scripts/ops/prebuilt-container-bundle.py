"""Verify bounded canonical Docker-save bundles before any daemon mutation."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import subprocess
import tarfile

GIB = 1024 ** 3
MAX_ARCHIVE = 512 * 1024 ** 2
MAX_TAR = 2 * GIB
MAX_JSON = 4 * 1024 ** 2
INPUTS = ['package-lock.json', 'backend/apps/stoka/Dockerfile', 'backend/apps/richer/Dockerfile']
SHA = re.compile(r'^[0-9a-f]{64}$')
COMMIT = re.compile(r'^[0-9a-f]{40}$')


def require(value, message):
    if not value:
        raise ValueError(message)


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for part in iter(lambda: f.read(1024 * 1024), b''):
            h.update(part)
    return h.hexdigest()


def regular(path):
    require(path.is_file() and not path.is_symlink(), 'Expected regular non-symlink file: ' + str(path))
    return path


def small_json(path):
    regular(path)
    require(path.stat().st_size <= MAX_JSON, 'JSON too large')
    return json.loads(path.read_text())


class LimitedReader:
    def __init__(self, stream, limit):
        self.stream, self.limit, self.count = stream, limit, 0

    def read(self, size=-1):
        # Consumers must stream; never permit an unbounded read.
        require(size >= 0, 'Unbounded archive read')
        data = self.stream.read(min(size, self.limit - self.count + 1))
        self.count += len(data)
        require(self.count <= self.limit, 'Uncompressed tar exceeds limit')
        return data


def inspect_archive(path, image):
    """Canonical legacy Docker-save only; no extracting image layers on host."""
    regular(path)
    require(path.stat().st_size <= MAX_ARCHIVE, 'Compressed archive exceeds limit')
    expected_config = image['configDigest'].removeprefix('sha256:')
    require(SHA.fullmatch(expected_config), 'Invalid image config ID')
    config_name = expected_config + '.json'
    names, hashes, sizes, metadata = set(), {}, {}, {}
    with gzip.open(path, 'rb') as zipped:
        stream = LimitedReader(zipped, MAX_TAR)
        # Parse fixed USTAR headers before any payload read. tarfile's iterator
        # buffers PAX/GNU extension records internally, before member validation.
        # Such records are unnecessary in this canonical transport and rejected.
        while True:
            header = stream.read(512)
            require(len(header) == 512, 'Truncated tar header')
            if header == bytes(512):
                require(stream.read(512) == bytes(512), 'Missing tar end marker')
                while True:
                    padding = stream.read(1024 * 1024)
                    if not padding:
                        break
                    require(not any(padding), 'Unexpected trailing archive payload')
                break
            require(header[257:265] == b'ustar\x0000', 'Canonical USTAR required')
            require(header[156:157] == b'0', 'Only regular outer archive members are allowed')
            member = tarfile.TarInfo.frombuf(header, 'utf-8', 'strict')
            name = member.name
            require(name not in names, 'Duplicate tar member')
            require(not PurePosixPath(name).is_absolute() and '..' not in PurePosixPath(name).parts and '\\' not in name, 'Unsafe tar member path')
            require(name in ('manifest.json', config_name) or re.fullmatch(r'layers/[0-9a-f]{64}\.tar', name), 'Unexpected tar member')
            require(len(names) < 256 and 0 <= member.size <= MAX_TAR, 'Archive member limit')
            names.add(name)
            h = hashlib.sha256()
            content = bytearray()
            keep = name in ('manifest.json', config_name)
            require(not keep or member.size <= MAX_JSON, 'Archive JSON too large')
            remaining = member.size
            while remaining:
                chunk = stream.read(min(remaining, 1024 * 1024))
                require(chunk, 'Truncated archive member')
                remaining -= len(chunk)
                h.update(chunk)
                if keep:
                    content.extend(chunk)
            padding_size = -member.size % 512
            require(stream.read(padding_size) == bytes(padding_size), 'Invalid member padding')
            hashes[name], sizes[name] = h.hexdigest(), member.size
            if keep:
                metadata[name] = json.loads(content)
        total = stream.count
    manifest = metadata.get('manifest.json')
    require(isinstance(manifest, list) and len(manifest) == 1, 'Exactly one Docker image required')
    entry = manifest[0]
    require(set(entry) == {'Config', 'RepoTags', 'Layers'}, 'Unexpected Docker manifest keys')
    require(entry['Config'] == config_name, 'Config path mismatch')
    require(entry['RepoTags'] == [image['importTag']], 'Archive must not overwrite stable or foreign tags')
    require(re.fullmatch(r'trada-prebuilt-(stoka|richer):[0-9a-f]{12}-[0-9a-f]{16}', image['importTag']), 'Unsafe import tag')
    config = metadata.get(config_name, {})
    require(hashes.get(config_name) == expected_config, 'Config digest mismatch')
    require(config.get('os') == 'linux' and config.get('architecture') == 'amd64', 'Image platform mismatch')
    labels = config.get('config', {}).get('Labels', {}) or {}
    require(labels.get('org.opencontainers.image.revision') == image['sourceCommit'], 'Image source revision mismatch')
    require(labels.get('io.trada.app') == image['app'], 'Image app mismatch')
    require(labels.get('io.trada.lock.sha256') == image['lockSha256'], 'Image dependency identity mismatch')
    require(config.get('rootfs', {}).get('type') == 'layers', 'Invalid root filesystem type')
    require(config.get('variant', '') == '' and config.get('os.version', '') == '', 'Unexpected image platform variant')
    diffs = config.get('rootfs', {}).get('diff_ids')
    require(isinstance(diffs, list) and 0 < len(diffs) <= 128, 'Invalid layer identities')
    expected_layers = ['layers/' + d.removeprefix('sha256:') + '.tar' for d in diffs]
    require(entry['Layers'] == expected_layers, 'Layer order or identity mismatch')
    require(names == {'manifest.json', config_name, *expected_layers}, 'Unreferenced archive payload')
    for name, diff in zip(expected_layers, diffs):
        require(diff == 'sha256:' + hashes[name], 'Layer digest mismatch')
    return {'uncompressedTarBytes': total, 'layerBytes': sum(sizes[n] for n in expected_layers), 'diffIds': diffs, 'entries': len(names), 'runtimeConfig': config.get('config', {})}


def validate_manifest(bundle, commit, manifest_sha, source, apps=('stoka', 'richer')):
    require(COMMIT.fullmatch(commit), 'Invalid source commit')
    manifest_path = regular(bundle / 'manifest.json')
    require(SHA.fullmatch(manifest_sha) and digest(manifest_path) == manifest_sha, 'Bundle manifest digest mismatch')
    manifest = small_json(manifest_path)
    require(manifest.get('schemaVersion') == 1 and manifest.get('sourceCommit') == commit, 'Bundle source identity mismatch')
    require(set(manifest.get('sourceInputs', {})) == set(INPUTS), 'Source input inventory mismatch')
    for name in INPUTS:
        require(digest(regular(source / name)) == manifest['sourceInputs'][name], 'Source input digest mismatch: ' + name)
    release = small_json(source / '.trada-release.json')
    require(release.get('source', {}).get('commit') == commit and release['source'].get('dirty') is False, 'Release metadata identity mismatch')
    require(set(manifest.get('images', {})) == set(apps), 'Expected runtime image scope mismatch')
    for app, image in manifest['images'].items():
        require(image['app'] == app and image['sourceCommit'] == commit, 'App source mismatch')
        require(image['lockSha256'] == manifest['sourceInputs']['package-lock.json'], 'Lockfile digest mismatch')
        require(image['archive'] == app + '.image.tar.gz', 'Unexpected archive filename')
        require(image['importTag'].startswith('trada-prebuilt-' + app + ':' + commit[:12] + '-'), 'Import tag identity mismatch')
    return manifest


def validate_bundle(bundle, commit, manifest_sha, source, apps=('stoka', 'richer')):
    manifest = validate_manifest(bundle, commit, manifest_sha, source, apps)
    results = {}
    for app, image in manifest['images'].items():
        archive = regular(bundle / image['archive'])
        require(archive.stat().st_size == image['compressedBytes'] and digest(archive) == image['sha256'], 'Archive size or digest mismatch')
        proof = inspect_archive(archive, image)
        require(proof == image['archiveProof'], 'Archive structure proof mismatch')
        results[app] = proof
    return manifest, results


def docker(*args, check=True):
    p = subprocess.run(['docker', *args], capture_output=True, text=True, timeout=600)
    if check:
        require(p.returncode == 0, 'Docker command failed: ' + args[0] + ': ' + p.stderr[-2000:])
    return p


def image_info(tag):
    p = docker('image', 'inspect', tag, check=False)
    if p.returncode == 0:
        return json.loads(p.stdout)[0]
    require('No such image' in p.stderr or 'No such object' in p.stderr, 'Docker image inspection failed: ' + p.stderr[-2000:])
    return None


def verify_loaded(actual, image):
    require(actual is not None, 'Loaded image missing')
    require(actual.get('Architecture') == 'amd64' and actual.get('Os') == 'linux', 'Loaded platform mismatch')
    require(actual.get('Variant', '') == '' and actual.get('OsVersion', '') == '', 'Loaded platform variant mismatch')
    require(actual.get('RootFS', {}).get('Type') == 'layers', 'Loaded root filesystem type mismatch')
    require(actual.get('RootFS', {}).get('Layers') == image['archiveProof']['diffIds'], 'Loaded layer identity mismatch')
    # Containerd returns a manifest/index ID; classic returns a config ID.
    # Verify payload/config before load and all runtime configuration after load.
    expected = image['archiveProof']['runtimeConfig']
    actual_config = actual.get('Config', {})
    defaults = {**dict.fromkeys(['Env', 'Entrypoint', 'Cmd', 'OnBuild', 'Shell'], []),
                **dict.fromkeys(['Labels', 'Volumes', 'ExposedPorts'], {}),
                **dict.fromkeys(['User', 'WorkingDir', 'StopSignal', 'Hostname', 'Domainname'], ''),
                **dict.fromkeys(['AttachStdin', 'AttachStdout', 'AttachStderr', 'OpenStdin', 'StdinOnce', 'Tty', 'ArgsEscaped'], False)}
    for key in set(expected) | set(actual_config):
        left, right = expected.get(key), actual_config.get(key)
        if key in defaults:
            left = defaults[key] if left is None else left
            right = defaults[key] if right is None else right
        require(left == right, 'Loaded runtime config mismatch: ' + key)
    require(re.fullmatch(r'sha256:[0-9a-f]{64}', actual['Id']), 'Invalid daemon-local image ID')
    return actual['Id']


def load_image(bundle, image, candidate, journal=None):
    require(re.fullmatch(r'trada-' + image['app'] + r'-candidate:[a-zA-Z0-9_.-]+', candidate), 'Unsafe candidate tag')
    require(image['sourceCommit'][:12] in candidate, 'Candidate tag source mismatch')
    require(image_info(candidate) is None, 'Candidate tag already exists')
    old = image_info(image['importTag'])
    if old is not None:
        verify_loaded(old, image)
    state = {'app': image['app'], 'sourceCommit': image['sourceCommit'], 'configDigest': image['configDigest'],
             'archiveSha256': image['sha256'],
             'candidate': candidate, 'importTag': image['importTag'], 'importTagPreexisting': old is not None,
             'daemonImageId': None, 'phase': 'validated-before-load'}
    if journal:
        require(not journal.exists() and not journal.is_symlink(), 'Import journal already exists')
    def save(phase):
        state['phase'] = phase
        if journal:
            temporary = journal.with_name(journal.name + '.tmp')
            with temporary.open('x') as out:
                json.dump(state, out); out.flush(); os.fsync(out.fileno())
            os.replace(temporary, journal)
            directory = os.open(journal.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    save('validated-before-load')
    try:
        # The entire bundle and outer archive were validated before mutation.
        docker('load', '--input', str(bundle / image['archive']))
        save('loaded-awaiting-verification')
        local_id = verify_loaded(image_info(image['importTag']), image)
        state['daemonImageId'] = local_id
        save('verified-before-candidate-binding')
        docker('image', 'tag', local_id, candidate)
        require(image_info(candidate)['Id'] == local_id, 'Candidate binding mismatch')
        save('candidate-bound')
        if old is None:
            docker('image', 'rm', image['importTag'])
        save('complete')
        return state
    except BaseException:
        # Remove only this attempt's tags still bound to its verified ID.
        # A kill -9 may leave tags; the durable journal identifies those for
        # recovery. Never delete an image by ID or prune shared content.
        local_id = state['daemonImageId']
        if local_id:
            for tag in [candidate] + ([] if old is not None else [image['importTag']]):
                try:
                    current = image_info(tag)
                    if current and current['Id'] == local_id:
                        docker('image', 'rm', tag)
                except (ValueError, OSError, subprocess.SubprocessError):
                    state.setdefault('cleanupPending', []).append(tag)
        save('failed')
        raise


def verify_candidate(manifest, app, candidate, receipt, commit, manifest_sha):
    require(receipt.get('verified') is True and receipt.get('sourceCommit') == commit
            and receipt.get('manifestSha256') == manifest_sha, 'Import receipt identity mismatch')
    loaded = receipt['loaded']
    image = manifest['images'][app]
    require(loaded['app'] == app and loaded['candidate'] == candidate
            and loaded['configDigest'] == image['configDigest'] and loaded['importTag'] == image['importTag'], 'Candidate receipt mismatch')
    local_id = verify_loaded(image_info(candidate), image)
    require(local_id == loaded['daemonImageId'], 'Candidate changed after import')
    return local_id


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--bundle', type=Path, required=True)
    p.add_argument('--source-root', type=Path, required=True)
    p.add_argument('--commit', required=True)
    p.add_argument('--manifest-sha256', required=True)
    p.add_argument('--apps', default='stoka,richer')
    p.add_argument('--load-app', choices=['stoka', 'richer'])
    p.add_argument('--verify-app', choices=['stoka', 'richer'])
    p.add_argument('--candidate-tag')
    p.add_argument('--receipt', type=Path)
    p.add_argument('--journal', type=Path)
    args = p.parse_args()
    apps = args.apps.split(',')
    require(bool(apps) and len(set(apps)) == len(apps) and set(apps) <= {'stoka', 'richer'}, 'Invalid runtime image scope')
    require(not (args.load_app or args.verify_app) or (args.load_app or args.verify_app) in apps, 'App outside requested image scope')
    require(args.bundle.is_dir() and not args.bundle.is_symlink(), 'Unsafe bundle directory')
    require(not (args.load_app and args.verify_app), 'Choose load or verify')
    require(bool(args.load_app or args.verify_app) == bool(args.candidate_tag), 'App requires candidate tag')
    require(bool(args.verify_app) == bool(args.receipt), 'Verify requires import receipt')
    require(bool(args.load_app) == bool(args.journal), 'Load requires an exclusive attempt journal')
    if args.verify_app:
        manifest = validate_manifest(args.bundle, args.commit, args.manifest_sha256, args.source_root, apps)
        local_id = verify_candidate(manifest, args.verify_app, args.candidate_tag, small_json(args.receipt), args.commit, args.manifest_sha256)
        print(json.dumps({'verified': True, 'daemonImageId': local_id}))
        return
    manifest, proof = validate_bundle(args.bundle, args.commit, args.manifest_sha256, args.source_root, apps)
    result = {'verified': True, 'sourceCommit': args.commit, 'manifestSha256': args.manifest_sha256, 'proof': proof}
    if args.load_app:
        result['loaded'] = load_image(args.bundle, manifest['images'][args.load_app], args.candidate_tag, args.journal)
    print(json.dumps(result))


if __name__ == '__main__':
    def interrupted(signum, frame):
        raise RuntimeError('Import interrupted by signal ' + str(signum))
    signal.signal(signal.SIGTERM, interrupted)
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, EOFError, tarfile.TarError, subprocess.SubprocessError) as exc:
        raise SystemExit('Prebuilt bundle refused: ' + str(exc))
