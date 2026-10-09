"""CI-only actual imported CMD/ABI and isolated PostgreSQL runtime acceptance."""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import time


def run(args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True, timeout=90).strip()


def main():
    p = argparse.ArgumentParser(description=__doc__); p.add_argument('--evidence', required=True, type=Path)
    args = p.parse_args(); out = args.evidence
    if os.getenv('GITHUB_ACTIONS') != 'true': p.error('Disposable GitHub CI only')
    receipt = json.loads((out / 'result.json').read_text()); assert receipt['passed']
    imports = receipt['imports']
    for app in ('stoka', 'richer'):
        actual = json.loads(docker('image', 'inspect', imports[app]['candidate']))[0]
        assert actual['Id'] == imports[app]['daemonImageId']
        assert actual['Config']['Labels']['org.opencontainers.image.revision'] == receipt['sourceCommit']
        # This uses the consumer daemon's identity, never a producer image ID.
        smoke = 'require("bcrypt").hashSync("fixture-only",4);' if app == 'stoka' else 'require("sharp")({create:{width:1,height:1,channels:3,background:"#fff"}}).png().toBuffer();'
        docker('run', '--rm', '--network', 'none', '--entrypoint', 'node', actual['Id'], '-e',
               smoke + 'console.log(process.version,process.arch,process.versions.modules)')
    env = {**os.environ, 'TRADA_RUN_FULL_CONTAINER_TEST': '1',
           'TRADA_RICHER_TEST_IMAGE': imports['richer']['daemonImageId'],
           'TRADA_CONTAINER_PROOF_OUTPUT': str(out / 'richer-runtime.json')}
    with (out / 'richer-runtime.log').open('w') as log:
        run(['node', '--test', 'trada/tooling/scripts/ops/full-release-containers.test.mjs'], env=env, stdout=log, stderr=subprocess.STDOUT, timeout=600)
    token = secrets.token_hex(6); prefix = 'trada-prebuilt-test-' + token
    network, db, app = prefix + '-net', prefix + '-pg', prefix + '-stoka'
    owner = 'com.trada.test.owner=' + token
    made = []; record = {'sourceCommit': receipt['sourceCommit'], 'image': imports['stoka']['daemonImageId'], 'checks': [], 'cleaned': False}
    password = secrets.token_hex(24)
    def wait(check):
        for _ in range(120):
            try:
                if check(): return
            except subprocess.SubprocessError:
                pass
            time.sleep(0.5)
        raise RuntimeError('Isolated runtime readiness timed out')
    try:
        docker('network', 'create', '--internal', '--label', owner, network); made.append(('network', network))
        docker('run', '-d', '--name', db, '--network', network, '--label', owner, '--tmpfs', '/var/lib/postgresql/data',
               '-e', 'POSTGRES_DB=fixture', '-e', 'POSTGRES_USER=fixture', '-e', 'POSTGRES_PASSWORD=' + password, 'postgres:16')
        made.append(('container', db))
        wait(lambda: docker('exec', db, 'pg_isready', '-U', 'fixture', '-d', 'fixture').endswith('accepting connections'))
        environment = {'NODE_ENV': 'production', 'HOST': '0.0.0.0', 'PORT': '3000',
            'DATABASE_URL': f'postgresql://fixture:{password}@{db}:5432/fixture',
            'SESSION_SECRET': secrets.token_hex(32), 'AUTH_BRIDGE_SECRET': secrets.token_hex(32),
            'TRADA_INTERNAL_TOKEN': secrets.token_hex(32), 'INITIAL_ADMIN_PASSWORD': secrets.token_hex(24),
            'SESSION_COOKIE_SECURE': 'true', 'TRUST_PROXY': 'true',
            'PLATFORM_AUTH_MODE': 'required', 'PLATFORM_AUTH_VERIFY_URL': 'http://127.0.0.1:5176'}
        command = ['run', '-d', '--name', app, '--network', network, '--label', owner]
        for key, value in environment.items(): command.extend(['-e', key + '=' + value])
        docker(*command, imports['stoka']['daemonImageId']); made.append(('container', app))
        def status(route):
            return docker('exec', app, 'node', '-e', f'fetch("http://127.0.0.1:3000{route}").then(r=>console.log(r.status))')
        wait(lambda: status('/api/health') == '200')
        assert status('/api/bootstrap') == '401'
        record['checks'].extend(['actual-imported-CMD-migration-seed-startup', 'anonymous-bootstrap-401'])
        original_db = json.loads(docker('inspect', db))[0]['Id']
        docker('restart', app)
        wait(lambda: status('/api/health') == '200')
        assert json.loads(docker('inspect', db))[0]['Id'] == original_db
        record['checks'].append('app-restart-reruns-migration-seed-without-replacing-postgres')
        record['passed'] = True
    except BaseException:
        if any(name == app for _, name in made):
            (out / 'stoka-failure.log').write_text(docker('logs', '--tail', '150', app))
        raise
    finally:
        for kind, name in reversed(made):
            if kind == 'container': docker('rm', '-f', name)
            else: docker('network', 'rm', name)
        record['cleaned'] = True
        (out / 'stoka-runtime.json').write_text(json.dumps(record, indent=2) + '\n')


if __name__ == '__main__':
    main()
