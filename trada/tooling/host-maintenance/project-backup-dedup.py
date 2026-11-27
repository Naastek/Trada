#!/usr/bin/env python3
"""把已完成的每日备份导入项目独立的 restic 仓库；不删除原件或恢复生产。"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import time

PROJECTS = ('trada', 'cogentia', 'hwsc')
SET_NAME = re.compile(r'daily-\d{8}(?:-v[456](?:-r(?:[2-9]|[1-9][0-9]+))?)?')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def private(path):
    s = path.lstat()
    require(stat.S_ISDIR(s.st_mode) and path.resolve() == path and
            s.st_uid == os.geteuid() and s.st_mode & 0o077 == 0, '目录必须私有、归当前用户所有且无符号链接')


def inventory(root):
    require(root.is_dir() and root.resolve() == root, '备份根目录不安全')
    rows = {}
    for p in [root, *sorted(root.rglob('*'))]:
        s = p.lstat()
        rel = str(p.relative_to(root))
        require(stat.S_ISREG(s.st_mode) or stat.S_ISDIR(s.st_mode), '备份包含链接或特殊文件')
        require(not stat.S_ISREG(s.st_mode) or s.st_nlink == 1, '备份包含硬链接')
        rows[rel] = {'mode': stat.S_IMODE(s.st_mode), 'uid': s.st_uid, 'gid': s.st_gid,
                     'size': s.st_size if p.is_file() else 0,
                     'sha256': digest(p) if p.is_file() else None}
    return rows


def validate_source(root, project):
    require(SET_NAME.fullmatch(root.name), '未知每日备份名称')
    meta = dict(line.split('=', 1) for line in (root / 'metadata.env').read_text().splitlines() if '=' in line)
    require(meta.get('project') == project and meta.get('kind') == 'daily', '备份项目身份不匹配')
    rows = inventory(root)
    listed = set()
    for line in (root / 'SHA256SUMS').read_text().splitlines():
        require(len(line) > 66 and re.fullmatch('[0-9a-f]{64}', line[:64]) and line[64:66] in ('  ', ' *'), '校验清单格式非法')
        name = line[66:]
        require(name in rows and rows[name]['sha256'] == line[:64] and name not in listed, '原备份校验失败')
        listed.add(name)
    files = {name for name, row in rows.items() if row['sha256'] is not None}
    extras = files - listed - {'SHA256SUMS'}
    if project == 'cogentia' and extras:
        manifests = [name for name in extras if re.fullmatch(r'cogentia-\d{8}-\d{6}\.dump\.manifest\.json', name)]
        require(len(manifests) == 1, '未知 Cogentia 附加证据')
        manifest_name = manifests[0]
        dump_name = manifest_name.removesuffix('.manifest.json')
        require(extras == {manifest_name, dump_name + '.sha256'}, '未知 Cogentia 附加文件')
        manifest = json.loads((root / manifest_name).read_text())
        require(manifest.get('format') == 1 and manifest.get('file') == dump_name and
                manifest.get('sha256') == rows['database.dump']['sha256'] and
                manifest.get('bytes') == rows['database.dump']['size'], 'Cogentia 原始清单不匹配')
        require((root / (dump_name + '.sha256')).read_text().split() ==
                [rows['database.dump']['sha256'], dump_name], 'Cogentia 原始摘要不匹配')
    else:
        require(not extras, '校验清单未覆盖全部文件')
    return rows


def sqlite_check(root):
    count = 0
    for p in root.rglob('*.sqlite'):
        c = sqlite3.connect(p.as_uri() + '?mode=ro&immutable=1', uri=True)
        try:
            require(c.execute('pragma quick_check').fetchall() == [('ok',)], '还原 SQLite 完整性失败')
        finally:
            c.close()
        count += 1
    return count


def postgres_check(root, project, state):
    # 只从运行容器读取镜像身份；恢复发生在无网络、无端口、独立数据目录的新容器。
    live = {'trada': 'richer-postgres-1', 'cogentia': 'cogentia-staging-postgres-1'}
    results = []
    for dump in sorted(root.rglob('*.dump')):
        source_container = 'richer-postgres-1' if project == 'trada' and dump.name != 'stoka.dump' else live[project]
        image = subprocess.check_output(['docker', 'inspect', '--format', '{{.Image}}', source_container], text=True).strip()
        require(re.fullmatch('sha256:[0-9a-f]{64}', image), '数据库镜像身份非法')
        name = project + '-dedup-drill-' + secrets.token_hex(6)
        with tempfile.TemporaryDirectory(prefix='.postgres-', dir=state) as temp:
            created = subprocess.run(['docker', 'create', '--pull=never', '--name', name, '--network', 'none',
                            '--memory', '1g', '--cpus', '1', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
                            '-e', 'POSTGRES_DB=restore', '--mount', 'type=bind,source=' + temp + ',target=/var/lib/postgresql/data',
                            image], check=True, capture_output=True)
            container = created.stdout.decode().strip()
            require(re.fullmatch('[0-9a-f]{64}', container), '演练容器身份非法')
            try:
                subprocess.run(['docker', 'start', container], check=True, capture_output=True)
                for attempt in range(60):
                    ready = subprocess.run(['docker', 'exec', name, 'pg_isready', '-U', 'postgres', '-d', 'restore'], capture_output=True)
                    process = subprocess.run(['docker', 'exec', name, 'cat', '/proc/1/comm'], capture_output=True)
                    # entrypoint 初始化时会启动临时数据库；只有最终主进程接管后才可恢复。
                    if ready.returncode == 0 and process.stdout.strip() == b'postgres':
                        break
                    time.sleep(1)
                else:
                    raise ValueError('隔离 PostgreSQL 启动失败')
                with dump.open('rb') as f:
                    result = subprocess.run(['docker', 'exec', '-i', name, 'pg_restore', '--exit-on-error', '--no-owner',
                                    '--no-privileges', '-U', 'postgres', '-d', 'restore'], stdin=f, capture_output=True)
                    if result.returncode:
                        (state / 'postgres-restore-error.private').write_bytes(result.stderr)
                        raise ValueError('隔离 PostgreSQL 恢复失败，诊断保存在项目私有目录')
                count = subprocess.check_output(['docker', 'exec', name, 'psql', '-U', 'postgres', '-d', 'restore', '-Atc',
                    "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')"], text=True).strip()
                require(count.isdigit() and int(count) > 0, '隔离恢复后没有业务表')
                results.append({'dump': str(dump.relative_to(root)), 'tables': int(count), 'restore': 'ok'})
            finally:
                subprocess.run(['docker', 'rm', '-f', container], check=True, capture_output=True)
    return results


class Repository:
    def __init__(self, project):
        require(project in PROJECTS, '未知项目')
        self.project = project
        self.daily = Path('/var/backups') / project / 'daily'
        self.repo = Path('/var/backups') / (project + '-dedup') / 'repository'
        self.key = Path('/etc/project-backup-dedup') / (project + '.password')
        self.state = Path('/var/lib/project-backup-dedup') / project

    def run(self, *args, cwd=None):
        # 不继承调用环境中的其他仓库、密码或远程后端配置。
        env = {k: v for k, v in os.environ.items() if not k.startswith('RESTIC_')}
        env['GOMAXPROCS'] = '2'
        command = ['restic', '--repo', str(self.repo), '--password-file', str(self.key), '--no-cache', *args]
        result = subprocess.run(command, cwd=cwd, env=env, check=True, capture_output=True, text=True)
        return result.stdout

    def init(self):
        for p in (self.key.parent, self.state.parent, self.state):
            p.mkdir(mode=0o700, parents=True, exist_ok=True)
            private(p)
        self.repo.parent.mkdir(mode=0o700, exist_ok=True)
        private(self.repo.parent)
        if not self.key.exists():
            require(not self.repo.exists(), '仓库已存在但密钥缺失，禁止重新生成')
            fd = os.open(self.key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'w') as f:
                f.write(secrets.token_hex(32) + '\n')
                f.flush()
                os.fsync(f.fileno())
        s = self.key.lstat()
        require(stat.S_ISREG(s.st_mode) and s.st_uid == os.geteuid() and s.st_mode & 0o077 == 0 and s.st_nlink == 1, '密钥文件不安全')
        if not self.repo.exists():
            self.run('init', '--repository-version', '2')
        private(self.repo)

    def verify(self, snapshot, source, rows, drill=False):
        require(re.fullmatch('[0-9a-f]{64}', snapshot), '快照身份非法')
        size = sum(row['size'] for row in rows.values())
        require(shutil.disk_usage(self.state).free > size + 2 * 1024 ** 3, '空间不足，保留原备份')
        with tempfile.TemporaryDirectory(prefix='.restore-', dir=self.state) as tmp:
            self.run('restore', snapshot, '--target', tmp)
            restored = Path(tmp) / str(source).lstrip('/')
            require(inventory(restored) == rows, '还原文件字节、权限或归属不同')
            count = sqlite_check(restored)
            if drill:
                if self.project == 'trada':
                    subprocess.run(['node', '/usr/local/libexec/shared-maintenance/verify-backup-manifest.mjs',
                                    'daily-trada', str(restored)], check=True, capture_output=True)
                if self.project == 'hwsc':
                    for name in ('catalog-snapshot.json', 'admin-config.json'):
                        if (restored / name).exists():
                            json.loads((restored / name).read_text())
                pg = postgres_check(restored, self.project, self.state) if self.project != 'hwsc' else []
                return {'sqliteChecked': count, 'postgres': pg, 'bytesAndMetadataEqual': True}
            return count

    def capture(self, name, source=None):
        require(SET_NAME.fullmatch(name), '备份名称非法')
        source = source or self.daily / name
        require(source in (self.daily / name, self.state / 'staging' / name), '来源不属于本项目')
        private(source.parent)
        rows = validate_source(source, self.project)
        if self.project == 'trada':
            metadata = dict(line.split('=', 1) for line in (source / 'metadata.env').read_text().splitlines() if '=' in line)
            require(metadata.get('expenses_attachments') == 'excluded' and
                    not (source / 'expenses-uploads.tar.gz').exists(),
                    'Expenses 仅归档文字数据；旧混合点必须先完成保全投影，不能重新复制附件')
        fingerprint = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()
        tags = ['project:' + self.project, 'daily', 'set:' + name, 'tree:' + fingerprint]
        matches = json.loads(self.run('snapshots', '--json', '--tag', ','.join(tags), '--path', str(source)))
        require(len(matches) <= 1, '同一备份有多个快照，保留现场')
        summary = None
        if matches:
            snapshot = matches[0]['id']
        else:
            size = sum(row['size'] for row in rows.values())
            require(shutil.disk_usage(self.state).free > size * 2 + 2 * 1024 ** 3, '空间不足，保留原备份')
            output = self.run('backup', '--json', '--host', self.project, '--tag', ','.join(tags), str(source))
            summaries = [json.loads(line) for line in output.splitlines() if json.loads(line).get('message_type') == 'summary']
            require(len(summaries) == 1, '备份未返回完整快照')
            summary = summaries[0]
            matches = json.loads(self.run('snapshots', '--json', '--tag', ','.join(tags), '--path', str(source)))
            require(len(matches) == 1, '快照未唯一发布')
            snapshot = matches[0]['id']
        require(inventory(source) == rows, '归档期间原备份改变')
        count = self.verify(snapshot, source, rows)
        require(inventory(source) == rows, '验证期间原备份改变')
        receipt = {'project': self.project, 'set': name, 'snapshot': snapshot, 'source': str(source),
                   'treeDigest': fingerprint, 'files': rows, 'sqliteChecked': count,
                   'bytes': sum(row['size'] for row in rows.values()), 'summary': summary,
                   'originalPreserved': True, 'productionDatabaseRestored': False,
                   'metadata': dict(line.split('=', 1) for line in (source / 'metadata.env').read_text().splitlines() if '=' in line),
                   'metadataText': (source / 'metadata.env').read_text()}
        target = self.state / (name + '.json')
        fd, pending = tempfile.mkstemp(prefix='.receipt-', dir=self.state)
        with os.fdopen(fd, 'w') as f:
            json.dump(receipt, f, sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
        os.replace(pending, target)
        parent_fd = os.open(self.state, os.O_RDONLY)
        try:
            os.fsync(parent_fd)
        finally:
            os.close(parent_fd)
        return {k: v for k, v in receipt.items() if k not in ('files', 'metadata', 'metadataText')}


def main():
    if len(__import__('sys').argv) > 1 and __import__('sys').argv[1] in ('run', 'status', 'restore', 'retention', 'candidates'):
        import importlib.util
        spec = importlib.util.spec_from_file_location('lifecycle', Path(__file__).with_name('project-backup-lifecycle.py'))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.main()
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('command', choices=('capture', 'check', 'drill'))
    p.add_argument('--project', required=True, choices=PROJECTS)
    p.add_argument('--set', action='append', default=[])
    args = p.parse_args()
    require(os.geteuid() == 0, '需要主机维护身份')
    os.umask(0o077)
    with open('/run/lock/shared-project-backup.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        repo = Repository(args.project)
        repo.init()
        if args.command == 'check':
            require(not args.set, 'check 不接受 set')
            repo.run('check', '--read-data')
            print(json.dumps({'project': args.project, 'repositoryReadDataCheck': 'ok'}))
        elif args.command == 'drill':
            require(args.set, '必须明确指定演练集合')
            for name in args.set:
                require(SET_NAME.fullmatch(name), '备份名称非法')
                receipt = json.loads((repo.state / (name + '.json')).read_text())
                require(receipt['project'] == args.project and receipt['source'] in (str(repo.daily / name), str(repo.state / 'staging' / name)), '恢复收据身份不匹配')
                result = repo.verify(receipt['snapshot'], Path(receipt['source']), receipt['files'], drill=True)
                report = {'project': args.project, 'set': name, 'snapshot': receipt['snapshot'], **result}
                (repo.state / (name + '.drill.json')).write_text(json.dumps(report))
                print(json.dumps(report), flush=True)
        else:
            require(args.set, '必须明确指定备份集合，不自动扫描历史材料')
            for name in args.set:
                print(json.dumps(repo.capture(name)), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # 不打印 restic 原始输出或环境，避免凭据和业务路径进入普通日志。
        print('项目备份去重失败：' + str(error), file=__import__('sys').stderr)
        raise SystemExit(1)
