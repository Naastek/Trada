"""Build an immutable native amd64 bundle; only runtime images are exported."""
import argparse
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile

sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location('bundle', Path(__file__).with_name('prebuilt-container-bundle.py'))
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)


def run(command):
    subprocess.run([str(a) for a in command], check=True)


def layer_reader(archive, member):
    reader = archive.extractfile(member)
    magic = reader.read(4); reader.seek(0)
    bundle.require(magic != b'\x28\xb5\x2f\xfd', 'Zstandard export layers are not supported')
    if magic[:2] == b'\x1f\x8b':
        reader = gzip.GzipFile(fileobj=reader, mode='rb')
    return bundle.LimitedReader(reader, bundle.MAX_TAR)


def normalize(raw_path, destination, app, commit, lock_sha):
    # First obtain the compatibility Docker manifest; never extract to the host.
    bundle.require(raw_path.stat().st_size <= bundle.MAX_TAR, 'Raw export size limit')
    with tarfile.open(raw_path, 'r:') as archive:
        require = bundle.require
        members = archive.getmembers()
        require(len(members) <= 1024, 'Raw export member limit')
        names = [m.name for m in members]
        require(len(names) == len(set(names)), 'Duplicate raw export member')
        entry = archive.getmember('manifest.json')
        require(entry.isfile() and entry.size <= bundle.MAX_JSON, 'Raw manifest limit')
        manifests = json.load(archive.extractfile(entry))
        require(len(manifests) == 1, 'Native export must contain exactly one image')
        manifest = manifests[0]
        config_member = archive.getmember(manifest['Config'])
        require(config_member.isfile() and config_member.size <= bundle.MAX_JSON, 'Raw config limit')
        config_raw = archive.extractfile(config_member).read()
        config = json.loads(config_raw)
        config_hex = hashlib.sha256(config_raw).hexdigest()
        diffs = config['rootfs']['diff_ids']
        require(len(diffs) == len(manifest['Layers']) and len(diffs) <= 128, 'Raw layer count mismatch')
        tag = f'trada-prebuilt-{app}:{commit[:12]}-{config_hex[:16]}'
        layers = []
        for name, diff in zip(manifest['Layers'], diffs):
            m = archive.getmember(name)
            require(m.isfile() and m.size <= bundle.MAX_TAR, 'Unsafe raw layer')
            # Containerd exports may retain compressed OCI blobs. Validate the
            # blob digest, then hash the bounded uncompressed layer for diffID.
            if name.startswith('blobs/sha256/'):
                raw_hash = hashlib.sha256()
                raw_reader = archive.extractfile(m)
                for part in iter(lambda: raw_reader.read(1024 * 1024), b''):
                    raw_hash.update(part)
                require(name == 'blobs/sha256/' + raw_hash.hexdigest(), 'Raw blob digest mismatch')
            reader = layer_reader(archive, m)
            h = hashlib.sha256()
            for part in iter(lambda: reader.read(1024 * 1024), b''):
                h.update(part)
            require('sha256:' + h.hexdigest() == diff, 'Unsupported or corrupted raw layer encoding')
            layers.append((m, 'layers/' + h.hexdigest() + '.tar', reader.count))
        require(sum(size for _, _, size in layers) <= bundle.MAX_TAR - bundle.MAX_JSON * 2, 'Raw export payload limit')
        canonical_manifest = [{'Config': config_hex + '.json', 'RepoTags': [tag], 'Layers': [name for _, name, _ in layers]}]
        # Canonical outer tar has no arbitrary RepoTags, OCI indexes, links,
        # duplicate entries or engine-specific metadata. Layers stay intact.
        with gzip.GzipFile(filename=str(destination), mode='wb', mtime=0) as zipped:
            with tarfile.open(fileobj=zipped, mode='w|', format=tarfile.USTAR_FORMAT) as output:
                def put(name, data):
                    info = tarfile.TarInfo(name); info.size = len(data); info.mode = 0o644
                    output.addfile(info, io.BytesIO(data))
                put('manifest.json', json.dumps(canonical_manifest, separators=(',', ':')).encode())
                put(config_hex + '.json', config_raw)
                emitted = set()
                for member, name, size in layers:
                    if name in emitted:
                        continue
                    emitted.add(name)
                    info = tarfile.TarInfo(name); info.size = size; info.mode = 0o644
                    output.addfile(info, layer_reader(archive, member))
    image = {'app': app, 'sourceCommit': commit, 'lockSha256': lock_sha,
             'configDigest': 'sha256:' + config_hex, 'importTag': tag, 'archive': destination.name,
             'sha256': bundle.digest(destination), 'compressedBytes': destination.stat().st_size}
    image['archiveProof'] = bundle.inspect_archive(destination, image)
    return image


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root', required=True, type=Path)
    parser.add_argument('--apps', default='stoka,richer')
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    apps = args.apps.split(',')
    bundle.require(bool(apps) and len(set(apps)) == len(apps) and set(apps) <= {'stoka','richer'}, 'Invalid image scope')
    root = args.source_root.resolve()
    bundle.require(platform.system() == 'Linux' and platform.machine() == 'x86_64', 'Native Linux amd64 producer required')
    commit = subprocess.check_output(['git', '-C', str(root), 'rev-parse', 'HEAD'], text=True).strip()
    bundle.require(bundle.COMMIT.fullmatch(commit), 'Invalid HEAD')
    dirty = subprocess.check_output(['git', '-C', str(root), 'status', '--porcelain'], text=True).strip()
    bundle.require(not dirty, 'Producer checkout must be clean')
    info = json.loads(subprocess.check_output(['docker', 'info', '--format', '{{json .}}'], text=True))
    bundle.require(info['Architecture'] in ('amd64', 'x86_64') and info['OSType'] == 'linux', 'Native daemon required')
    args.output.mkdir(parents=True, exist_ok=False)
    source_inputs = {name: bundle.digest(root / name) for name in bundle.INPUTS}
    receipt = {'schemaVersion': 1, 'sourceCommit': commit, 'sourceInputs': source_inputs,
               'producer': {'repository': os.getenv('GITHUB_REPOSITORY'), 'runId': os.getenv('GITHUB_RUN_ID'),
                            'runAttempt': os.getenv('GITHUB_RUN_ATTEMPT'), 'workflowSha': os.getenv('GITHUB_WORKFLOW_SHA'),
                            'dockerVersion': info['ServerVersion'], 'architecture': info['Architecture']}, 'images': {}}
    receipt['resolvedBaseImages'] = {}
    for base in ('node:24-bookworm', 'node:24-slim'):
        run(['docker', 'pull', '--platform', 'linux/amd64', base])
        inspected = json.loads(subprocess.check_output(['docker', 'image', 'inspect', base], text=True))[0]
        receipt['resolvedBaseImages'][base] = {key: inspected.get(key) for key in ('Id', 'RepoDigests', 'Architecture', 'Os', 'RootFS')}
    for app in apps:
        tag = f'trada-bundle-build-{app}:{commit}'
        run(['node', root / 'trada/tooling/scripts/release/build-container-release.mjs', '--repo-root', root, '--app', app, '--tag', tag])
        # Temporary raw export is on this producer only, never production.
        with tempfile.TemporaryDirectory(prefix='trada-image-export-') as temporary:
            raw = Path(temporary) / 'raw.tar'
            run(['docker', 'image', 'save', '--platform', 'linux/amd64', '--output', raw, tag])
            receipt['images'][app] = normalize(raw, args.output / (app + '.image.tar.gz'), app, commit, source_inputs['package-lock.json'])
            base_layers = receipt['resolvedBaseImages']['node:24-slim']['RootFS']['Layers']
            bundle.require(receipt['images'][app]['archiveProof']['diffIds'][:len(base_layers)] == base_layers, 'Runtime base changed during build')
    manifest = args.output / 'manifest.json'
    manifest.write_text(json.dumps(receipt, sort_keys=True, indent=2) + '\n')
    manifest_sha = bundle.digest(manifest)
    bundle.validate_bundle(args.output, commit, manifest_sha, root, apps)
    print(json.dumps({'sourceCommit': commit, 'manifestSha256': manifest_sha, 'images': {a: {'configDigest': i['configDigest'], 'compressedBytes': i['compressedBytes']} for a, i in receipt['images'].items()}}))
    if os.getenv('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            output.write('manifest-sha256=' + manifest_sha + '\n')


if __name__ == '__main__':
    main()
