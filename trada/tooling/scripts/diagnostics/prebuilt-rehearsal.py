"""CI-only cold containerd consumer: sample transfer, build, import and late reserves."""
import argparse
import datetime
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import time

GIB = 1024 ** 3
HERE = Path(__file__).resolve()


def run(command, **kwargs):
    return subprocess.run([str(x) for x in command], check=True, **kwargs)


def output(command):
    return subprocess.check_output([str(x) for x in command], text=True).strip()


def allocated(path):
    return int(output(['du', '-s', '-B1', path]).split()[0])


def save(path, data):
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(data, indent=2) + '\n')
    os.replace(temporary, path)


def sample(root, out, phase):
    s = os.statvfs(root)
    baseline = json.loads((out / 'baseline.json').read_text())
    row = {'at': time.time(), 'phase': phase, 'availableBytes': s.f_bavail * s.f_frsize}
    row['incrementBytes'] = baseline['availableBytes'] - row['availableBytes'] + baseline['sourceAllocatedBytes']
    with (out / 'disk-samples.jsonl').open('a') as f:
        f.write(json.dumps(row) + '\n')
    return row


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('mode', choices=['start', 'sample', 'execute', 'finish'])
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--bundle', type=Path)
    p.add_argument('--manifest-sha256')
    args = p.parse_args()
    if os.getenv('GITHUB_ACTIONS') != 'true' or platform.system() != 'Linux' or platform.machine() != 'x86_64':
        p.error('Only a disposable native Linux amd64 GitHub runner may run this rehearsal')
    root = Path.cwd(); out = args.output.resolve()
    if args.mode == 'sample':
        try:
            while not (out / 'stop').exists():
                sample(root, out, (out / 'phase').read_text().strip())
                time.sleep(0.1)
        except BaseException as exc:
            (out / 'sampler-error').write_text(type(exc).__name__ + ': ' + str(exc))
        finally:
            (out / 'sampler-done').touch()
        return
    if args.mode == 'start':
        out.mkdir(parents=True, exist_ok=False)
        info = json.loads(output(['docker', 'info', '--format', '{{json .}}']))
        assert info['ServerVersion'] == '29.1.3', info['ServerVersion']
        assert ['driver-type', 'io.containerd.snapshotter.v1'] in info['DriverStatus'], info['DriverStatus']
        assert output(['docker', 'image', 'ls', '-aq']) == '', 'Consumer daemon must start with no images'
        assert output(['node', '--version']) == 'v24.19.0'
        assert not output(['git', 'status', '--porcelain']), 'Consumer source checkout must be clean'
        assert os.stat(root).st_dev == os.stat(out).st_dev == os.stat(info['DockerRootDir']).st_dev, 'Measure every participating filesystem'
        s = os.statvfs(root)
        source_bytes = allocated(root) - allocated(root / '.git')
        save(out / 'baseline.json', {'at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'sourceCommit': output(['git', 'rev-parse', 'HEAD']), 'availableBytes': s.f_bavail * s.f_frsize,
            'sourceAllocatedBytes': source_bytes, 'node': output(['node', '--version']),
            'dockerVersion': info['ServerVersion'], 'driver': info['Driver'], 'driverStatus': info['DriverStatus'],
            'dockerRoot': info['DockerRootDir'], 'kernel': platform.release(), 'cpus': os.cpu_count(),
            'initialImages': [], 'sampleIntervalSeconds': 0.1})
        (out / 'phase').write_text('artifact-transfer')
        child = subprocess.Popen([sys.executable, '-B', HERE, 'sample', '--output', out], start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        (out / 'sampler.pid').write_text(str(child.pid))
        sample(root, out, 'before-artifact-transfer')
        # Mixed tool/business releases first retain a same-SHA tools-only source
        # directory. The later full release has a second source directory.
        (out / 'phase').write_text('tools-only-retained-source')
        tools_source = out.parent / 'prebuilt-tooling-source'
        shutil.copytree(root, tools_source, ignore=shutil.ignore_patterns('.git', 'node_modules'))
        with (tools_source / '.synthetic-tooling-receipt-budget').open('xb') as f:
            os.posix_fallocate(f.fileno(), 0, 1024 ** 2)
        baseline = json.loads((out / 'baseline.json').read_text())
        baseline['toolsOnlySourceAllocatedBytes'] = allocated(tools_source)
        save(out / 'baseline.json', baseline)
        sample(root, out, 'tools-only-retained-source')
        (out / 'phase').write_text('artifact-transfer')
        return
    if args.mode == 'finish':
        (out / 'stop').touch()
        deadline = time.monotonic() + 5
        while not (out / 'sampler-done').exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        final_sample = sample(root, out, 'finish')
        rows = sorted([json.loads(line) for line in (out / 'disk-samples.jsonl').read_text().splitlines()], key=lambda row: row['at'])
        result_path = out / 'result.json'
        result = json.loads(result_path.read_text()) if result_path.exists() else {'passed': False}
        result['baseline'] = json.loads((out / 'baseline.json').read_text())
        result['sampledPeak'] = max(rows, key=lambda r: r['incrementBytes'])
        result['retained'] = final_sample
        max_gap = max((right['at'] - left['at'] for left, right in zip(rows, rows[1:])), default=0)
        coverage_ok = (out / 'sampler-done').exists() and not (out / 'sampler-error').exists() and len(rows) > 2 and max_gap <= 5
        result['samplingCoverage'] = {'passed': coverage_ok, 'samples': len(rows), 'maximumGapSeconds': max_gap,
            'samplerStopped': (out / 'sampler-done').exists(), 'error': (out / 'sampler-error').read_text() if (out / 'sampler-error').exists() else None}
        result['passed'] = result['passed'] and coverage_ok
        result['phasePeaks'] = {phase: max(r['incrementBytes'] for r in rows if r['phase'] == phase) for phase in {r['phase'] for r in rows}}
        result['limitations'] = ['100ms sampled observation is not a mathematical transient upper bound.',
            'CI full build uses host resource limits; runtime/ABI are tested separately.',
            'Late backup and growth files are allocated synthetic reserves, not production data.',
            'Fresh production free space, backup size, ordinary schema mode and rollback guards remain mandatory.',
            'Daemon starts cold; no producer cache or production layer credit is taken.']
        save(result_path, result)
        print(json.dumps({'passed': result['passed'], 'sampledPeak': result['sampledPeak'], 'phasePeaks': result['phasePeaks']}))
        if not result['passed']:
            raise SystemExit('Rehearsal or measurement coverage failed; no capacity admission')
        return
    assert args.bundle and args.manifest_sha256
    baseline = json.loads((out / 'baseline.json').read_text()); commit = baseline['sourceCommit']
    result = {'sourceCommit': commit, 'manifestSha256': args.manifest_sha256, 'passed': False, 'phases': [], 'imports': {}}
    env = {**os.environ, 'npm_config_cache': str(out.parent / 'prebuilt-npm-cache'), 'TRADA_RELEASE_COMMIT': commit}
    def phase(name, command):
        (out / 'phase').write_text(name); sample(root, out, name)
        started = time.monotonic()
        with (out / (name + '.log')).open('w') as log:
            run(command, cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=1800)
        result['phases'].append({'name': name, 'seconds': time.monotonic() - started, **sample(root, out, name)})
        save(out / 'result.json', result)
    try:
        run(['node', 'trada/tooling/scripts/release/resolve-release-metadata.mjs', '--repo-root', root, '--revision', commit, '--write', root / '.trada-release.json'])
        helper = root / 'trada/tooling/scripts/ops/prebuilt-container-bundle.py'
        common = ['--bundle', args.bundle, '--source-root', root, '--commit', commit, '--manifest-sha256', args.manifest_sha256]
        phase('bundle-verify', [sys.executable, '-B', helper, *common])
        result['bundleCompressedBytes'] = sum(p.stat().st_size for p in args.bundle.glob('*.gz'))
        phase('install', ['npm', 'ci'])
        phase('build', ['npm', 'run', 'build'])
        phase('seal-layout', ['npm', 'run', 'verify:seal-production-layout'])
        smoke = "import {createRequire} from 'node:module';const b=createRequire(process.cwd()+'/backend/apps/platform/package.json')('bcrypt');const h=await b.hash('synthetic-native-check',4);if(!await b.compare('synthetic-native-check',h))throw Error('bcrypt');for(const a of ['seal','expenses']){const s=createRequire(process.cwd()+'/backend/apps/'+a+'/package.json')('sharp');await s({create:{width:1,height:1,channels:3,background:'#ffffff'}}).png().toBuffer();}await import('node:sqlite');console.log('native smoke passed; no DB opened')"
        phase('native-smoke', ['node', '--input-type=module', '-e', smoke])
        (out / 'phase').write_text('static-stage')
        static = out.parent / 'prebuilt-static-stage'
        roots = sorted(p for p in (root / 'frontend/apps').glob('*/dist*') if p.is_dir() and p.name in ('dist', 'dist-selector'))
        assert len(roots) == 11, len(roots)
        for path in roots:
            shutil.copytree(path, static / path.parent.name / path.name)
        result['staticAllocatedBytes'] = allocated(static); sample(root, out, 'static-stage')
        for app in ('stoka', 'richer'):
            candidate = f'trada-{app}-candidate:{commit[:12]}-ci-{os.environ["GITHUB_RUN_ID"]}'
            phase(app + '-import', [sys.executable, '-B', helper, *common, '--load-app', app, '--candidate-tag', candidate, '--journal', out / (app + '-attempt.json')])
            imported = json.loads((out / (app + '-import.log')).read_text())
            save(out / (app + '-receipt.json'), imported)
            result['imports'][app] = imported['loaded']
            # A successful load/inspect alone does not prove containerd finished
            # unpacking. Execute each imported image while capacity sampling and
            # both transport archives are still retained; open no database.
            smoke = ('require("bcrypt").hashSync("fixture-only",4);' if app == 'stoka' else
                'await require("sharp")({create:{width:1,height:1,channels:3,background:"#fff"}}).png().toBuffer();')
            smoke = '(async()=>{' + smoke + 'console.log(JSON.stringify({node:process.version,arch:process.arch,abi:process.versions.modules}));})().catch(e=>{console.error(e);process.exitCode=1;});'
            phase(app + '-unpacked-runtime', ['docker', 'run', '--rm', '--pull', 'never', '--network', 'none',
                '--entrypoint', 'node', imported['loaded']['daemonImageId'], '-e', smoke])
        for app in ('stoka', 'richer'):
            (args.bundle / (app + '.image.tar.gz')).unlink() # Only this run's transport copies.
        for app in ('stoka', 'richer'):
            phase(app + '-recheck', [sys.executable, '-B', helper, *common, '--verify-app', app,
                '--candidate-tag', result['imports'][app]['candidate'], '--receipt', out / (app + '-receipt.json')])
        result['beforeLateReserves'] = sample(root, out, 'retained-before-backup')
        (out / 'phase').write_text('late-backup-and-growth')
        reserve = out.parent / 'prebuilt-late-reserves'; reserve.mkdir()
        result['syntheticAllocatedReserves'] = {'backupBytes': int(0.9 * GIB), 'growthBytes': int(0.75 * GIB)}
        for name, size in result['syntheticAllocatedReserves'].items():
            with (reserve / name).open('xb') as f:
                os.posix_fallocate(f.fileno(), 0, size)
        result['lateReserveAllocatedBytes'] = allocated(reserve)
        result['afterLateReserves'] = sample(root, out, 'late-backup-and-growth')
        result['passed'] = True
    finally:
        save(out / 'result.json', result)


if __name__ == '__main__':
    main()
