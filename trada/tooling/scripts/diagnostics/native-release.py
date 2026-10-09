"""Opt-in native CI diagnosis; no production configuration, deployment, or database."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid

TARGET = 'f586ea9527d55e9e64970502eaa99d46c43520a1'
IMAGE = 'node:24-bookworm@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0'
STAGES = ['install', 'manifest-provenance', 'build', 'seal-layout', 'native-smoke', 'static-stage', 'stoka-image', 'richer-image']
HERE = Path(__file__).resolve().parent


def run(args, timeout=120, check=True):
    p = subprocess.run([str(a) for a in args], text=True, capture_output=True, timeout=timeout)
    if check and p.returncode:
        raise RuntimeError(f'{args[0]} exited {p.returncode}: {p.stderr[-2000:]}')
    return p


def run_logged(command, log, timeout):
    child = subprocess.Popen([str(a) for a in command], stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        return child.wait(timeout=timeout)
    except BaseException:
        try:
            os.killpg(child.pid, signal.SIGTERM)
            child.wait(timeout=5)
        finally:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()
        raise


def clean_resources(items, receipt):
    for kind, command in items:
        try:
            receipt[kind] = run(command, check=False).returncode == 0
        except BaseException as exc:
            receipt[kind] = False
            receipt[kind + 'Error'] = str(exc)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-sha', required=True)
    parser.add_argument('--diagnostic-sha', required=True)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--plan', action='store_true')
    args = parser.parse_args()
    if args.base_sha != TARGET or len(args.diagnostic_sha) != 40 or any(c not in '0123456789abcdef' for c in args.diagnostic_sha):
        parser.error('immutable target/base or diagnostic SHA mismatch')
    plan = {'targetSha': TARGET, 'diagnosticHeadSha': args.diagnostic_sha, 'image': IMAGE, 'stages': STAGES}
    if args.plan:
        print(json.dumps(plan)); return 0
    if platform.system() != 'Linux' or platform.machine() != 'x86_64':
        parser.error('requires native Linux x86_64 host')
    repo = Path.cwd()
    if run(['git', 'rev-parse', 'HEAD']).stdout.strip() != args.diagnostic_sha:
        parser.error('checkout is not diagnostic HEAD')
    if run(['git', 'status', '--porcelain']).stdout.strip():
        parser.error('diagnostic checkout must be clean')
    info = json.loads(run(['docker', 'info', '--format', '{{json .}}']).stdout)
    if info['Architecture'] not in ('x86_64', 'amd64') or info['OSType'] != 'linux':
        parser.error('Docker daemon is not Linux amd64')
    args.output.mkdir(parents=True, exist_ok=False)
    out = args.output.resolve()
    name = 'trada-native-' + uuid.uuid4().hex[:12]
    record = {**plan, 'owner': name, 'passed': False, 'phases': [], 'cleanup': {},
              'startedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'host': {'machine': platform.machine(), 'kernel': platform.release(),
                       'imageOS': os.getenv('ImageOS'), 'imageVersion': os.getenv('ImageVersion'),
                       'dockerVersion': info['ServerVersion'], 'dockerRoot': info['DockerRootDir'],
                       'dockerCPUs': info['NCPU'], 'containerCPUs': min(3, info['NCPU'])},
              'limitations': ['Sampled observation, not a continuous peak upper bound.',
                              'No production backups, attachments, WAL or Folio collection measured.',
                              'Official Dockerfiles resolve their existing mutable base tags; inspect recorded IDs.']}
    temporary = Path(tempfile.mkdtemp(prefix=name + '-'))
    measure = temporary / 'measure'; measure.mkdir()
    checkout = temporary / 'target'
    created = []
    stop = threading.Event()
    def save():
        (out / 'result.json').write_text(json.dumps(record, indent=2) + '\n')
    def snapshot(label):
        roots = {'temporary': temporary, 'docker': Path(info['DockerRootDir'])}
        disks = {}
        for key, root in roots.items():
            try:
                usage = shutil.disk_usage(root)
                disks[key] = {'device': os.stat(root).st_dev, 'total': usage.total, 'free': usage.free, 'used': usage.used}
            except PermissionError:
                code = 'import os,shutil,json,sys; p=sys.argv[1]; u=shutil.disk_usage(p); print(json.dumps(dict(device=os.stat(p).st_dev,total=u.total,free=u.free,used=u.used)))'
                disks[key] = json.loads(run(['sudo', 'python3', '-c', code, root]).stdout)
        return {'at': time.time(), 'label': label, 'disks': disks}
    def samples():
        with (out / 'disk-samples.jsonl').open('w') as f:
            while not stop.is_set():
                try:
                    f.write(json.dumps(snapshot('periodic')) + '\n'); f.flush()
                except Exception as exc:
                    f.write(json.dumps({'sampleError': str(exc)}) + '\n'); f.flush()
                stop.wait(2)
    def phase(label, command, timeout=1800):
        started = time.monotonic()
        result = {'name': label, 'before': snapshot(label)}
        record['phases'].append(result); save()
        print(f'PHASE {label} started', flush=True)
        try:
            with (out / (label + '.log')).open('w') as log:
                exit_code = run_logged(command, log, timeout)
            result['exitCode'] = exit_code
            if exit_code:
                print((out / (label + '.log')).read_text()[-24000:], flush=True)
                raise RuntimeError(f'{label} failed with exit {exit_code}')
        finally:
            result['seconds'] = round(time.monotonic() - started, 2)
            result['after'] = snapshot(label); save()
            print(json.dumps(result), flush=True)
    def inside(*command):
        return ['docker', 'exec', name, *command]
    def scan(label):
        result = json.loads(run(inside('python3', '/diagnostics/release-size-scan.py')).stdout)
        record.setdefault('ownedSizes', {})[label] = result; save()
        print('OWNED_SIZE ' + label + ' ' + json.dumps(result), flush=True)
    def interrupted(number, _frame):
        raise RuntimeError(f'interrupted by signal {number}')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    sampler = threading.Thread(target=samples, daemon=True)
    try:
        record['baseline'] = snapshot('before-source-and-base-pull'); save(); sampler.start()
        record['initialDockerUsage'] = run(['docker', 'system', 'df']).stdout
        print('BASELINE ' + json.dumps(record['baseline']), flush=True)
        run(['git', 'worktree', 'add', '--detach', str(checkout), TARGET]); created.append('worktree')
        release = measure / 'release'; release.mkdir()
        archive = temporary / 'source.tar'
        run(['git', '-C', str(checkout), 'archive', '--format=tar', '--output=' + str(archive), TARGET])
        run(['tar', '-xf', str(archive), '-C', str(release)])
        metadata = release / 'trada/tooling/scripts/release/resolve-release-metadata.mjs'
        run(['node', metadata, '--repo-root', checkout, '--revision', TARGET, '--expected-revision', TARGET, '--write', release / '.trada-release.json'])
        run(['node', metadata, '--repo-root', release, '--expected-revision', TARGET, '--check', release / '.trada-release.json'])
        record['sourceHashes'] = {f: hashlib.sha256((release / f).read_bytes()).hexdigest() for f in ('package-lock.json', '.trada-release.json')}
        archive.unlink()
        phase('base-pull', ['docker', 'pull', '--platform', 'linux/amd64', IMAGE], 600)
        image = json.loads(run(['docker', 'image', 'inspect', IMAGE]).stdout)[0]
        if image['Architecture'] != 'amd64' or image['Os'] != 'linux':
            raise RuntimeError('pulled image is not linux/amd64')
        record['imageId'] = image['Id']
        run(['docker', 'network', 'create', '--label', 'trada.diagnostic.owner=' + name, name]); created.append('network')
        run(['docker', 'run', '-d', '--pull=never', '--platform', 'linux/amd64', '--name', name,
             '--network', name, '--cpus', str(min(3, info['NCPU'])), '--memory', '3g', '--memory-swap', '3g',
             '--mount', f'type=bind,src={measure},dst=/measure',
             '--mount', f'type=bind,src={HERE},dst=/diagnostics,readonly',
             '--env', 'TRADA_RELEASE_COMMIT=' + TARGET, '--env', 'NPM_CONFIG_CACHE=/measure/npm-cache',
             '--env', 'TMPDIR=/measure/tmp', '--workdir', '/measure/release', IMAGE, 'sleep', 'infinity'])
        created.append('container')
        run(inside('mkdir', '-p', '/measure/tmp', '/measure/npm-cache'))
        record['containerEnvironment'] = run(inside('bash', '-lc', "node -p 'JSON.stringify({node:process.version,arch:process.arch})'; npm --version; python3 --version; ldd --version | head -n 1")).stdout
        phase('install', inside('npm', 'ci')); scan('installed')
        run(['docker', 'network', 'disconnect', name, name])
        phase('manifest-provenance', inside('node', '/diagnostics/manifest-provenance.mjs', '/measure/release'))
        phase('build', inside('npm', 'run', 'build')); scan('built')
        phase('seal-layout', inside('npm', 'run', 'verify:seal-production-layout'))
        smoke = "import {createRequire} from 'node:module';const b=createRequire('/measure/release/backend/apps/platform/package.json')('bcrypt');const h=await b.hash('synthetic-native-check',4);if(!await b.compare('synthetic-native-check',h))throw Error('bcrypt');for(const a of ['seal','expenses']){const s=createRequire('/measure/release/backend/apps/'+a+'/package.json')('sharp');await s({create:{width:1,height:1,channels:3,background:'#ffffff'}}).png().toBuffer();}await import('node:sqlite');console.log('native smoke passed; no DB opened')"
        phase('native-smoke', inside('node', '--input-type=module', '-e', smoke))
        stage = "from pathlib import Path; import shutil; roots=sorted(p for p in Path('/measure/release/frontend/apps').glob('*/dist*') if p.is_dir() and p.name in ('dist','dist-selector')); assert len(roots)==11,len(roots); [shutil.copytree(p,Path('/measure/static-stage')/p.parent.name/p.name) for p in roots]; print('staged',len(roots))"
        phase('static-stage', inside('python3', '-c', stage)); scan('staged')
        # Resolve official Dockerfile tags explicitly: BuildKit alone need not
        # materialize FROM tags in Docker's image store. Pull cost is measured.
        for base in ('node:24-bookworm', 'node:24-slim'):
            phase('official-base-' + base.split(':')[1], ['docker', 'pull', '--platform', 'linux/amd64', base], 600)
        for app in ('stoka', 'richer'):
            tag = f'{name}-{app}:{TARGET[:12]}'
            phase(app + '-image', ['node', checkout / 'trada/tooling/scripts/release/build-container-release.mjs', '--repo-root', checkout, '--app', app, '--tag', tag])
            inspect = json.loads(run(['docker', 'image', 'inspect', tag]).stdout)[0]
            if inspect['Architecture'] != 'amd64' or inspect['Os'] != 'linux':
                raise RuntimeError(app + ' image is not linux/amd64')
            record.setdefault('builtImages', {})[app] = {k: inspect[k] for k in ('Id', 'Architecture', 'Os', 'Size')}
            scan(app + '-image-retained')
        record['finalDockerUsage'] = run(['docker', 'system', 'df', '-v']).stdout
        record['resolvedBaseImages'] = run(['docker', 'image', 'inspect', 'node:24-bookworm', 'node:24-slim']).stdout
        record['passed'] = True
    except BaseException as exc:
        record['error'] = {'type': type(exc).__name__, 'message': str(exc)}
    finally:
        stop.set()
        if sampler.is_alive(): sampler.join(timeout=5)
        try:
            record['beforeCleanup'] = snapshot('before-cleanup')
            sample_path = out / 'disk-samples.jsonl'
            if sample_path.exists():
                rows = [json.loads(line) for line in sample_path.read_text().splitlines()]
                record['sampledPeakIncrementBytesByFilesystem'] = {
                    key: max([0] + [row['disks'][key]['used'] - baseline['used'] for row in rows if 'disks' in row])
                    for key, baseline in record['baseline']['disks'].items()}
                # Same device appears twice for clarity; never sum these figures.
                record['sampleCount'] = len(rows)
        except BaseException as exc:
            record['measurementIncomplete'] = str(exc)
            record['passed'] = False
        cleanup_items = [(kind, command) for kind, command in [
            ('container', ['docker', 'rm', '-f', name]),
            ('network', ['docker', 'network', 'rm', name]),
            ('worktree', ['git', 'worktree', 'remove', '--force', str(checkout)])] if kind in created]
        # Root-owned dependency trees belong only to this disposable runner task.
        cleanup_items.append(('temporary', ['sudo', 'rm', '-rf', '--', str(temporary)]))
        clean_resources(cleanup_items, record['cleanup'])
        record['finishedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        save()
        print('NATIVE_RELEASE_RESULT\n' + json.dumps(record, indent=2), flush=True)
        summary = os.getenv('GITHUB_STEP_SUMMARY')
        if summary:
            with open(summary, 'a') as f:
                f.write('```json\n' + json.dumps(record, indent=2) + '\n```\n')
    return 0 if record['passed'] and all(record['cleanup'].values()) else 1


if __name__ == '__main__':
    sys.exit(main())
