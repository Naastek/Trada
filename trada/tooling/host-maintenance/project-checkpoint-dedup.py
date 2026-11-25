#!/usr/bin/env python3
"""按完整部署组保存 Trada 检查点；只增加恢复副本，不删除或补造历史身份。"""
import argparse
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import secrets
import time
import tempfile
import tarfile

spec = importlib.util.spec_from_file_location('lifecycle', Path(__file__).with_name('project-backup-lifecycle.py'))
life = importlib.util.module_from_spec(spec)
spec.loader.exec_module(life)
base = life.base
EVIDENCE = {'system-upgrade-20260815-132317', 'folio-quiesced-manifest-proof-20260920'}
ID = re.compile(r'[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z-[0-9]+')


def checkpoint_paths(identity):
    base.require(ID.fullmatch(identity) or identity in EVIDENCE, '检查点身份非法')
    root = Path('/opt/trada/.trada-deploy/backups')
    if identity in EVIDENCE:
        return [root / identity]
    return [root / identity, root / (identity + '-quiesced'),
            Path('/var/backups/trada/richer') / ('deploy-' + identity)]


def sources(identity):
    present = [p for p in checkpoint_paths(identity) if p.exists() or p.is_symlink()]
    base.require(present, '检查点组为空')
    return present


def retention_class(paths, state=None):
    registry = state / 'checkpoints' / 'historical-sources.json' if state else None
    if registry and registry.exists():
        inventory = json.loads(registry.read_text())
        base.require(inventory['project'] == 'trada', '历史来源登记项目错误')
        return 'historical' if any(str(p) in inventory['paths'] for p in paths) else 'managed'
    pins = Path('/etc/project-backup-dedup/legacy-checkpoints.list')
    # 名单不存在时不能据此解除历史保护；仅显式接管后的新材料参与自动退出。
    if not pins.is_file():
        return 'historical'
    protected = [Path(line) for line in pins.read_text().splitlines() if line]
    return 'historical' if any(p == pin or pin in p.parents for p in paths for pin in protected) else 'managed'


def fingerprint(rows):
    return hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()


def _database_drill(root, state):
    results = base.postgres_check(root, 'trada', state)
    for source in sorted(root.rglob('*.sql')):
        base.require(source.name == 'stoka.sql', '未知 SQL 归属，保留现场')
        image = subprocess.check_output(['docker', 'inspect', '--format', '{{.Image}}', 'richer-postgres-1'], text=True).strip()
        base.require(re.fullmatch('sha256:[0-9a-f]{64}', image), '数据库镜像身份非法')
        name = 'trada-checkpoint-drill-' + secrets.token_hex(6)
        try:
            subprocess.run(['docker', 'run', '-d', '--pull=never', '--name', name, '--network', 'none',
                            '--memory', '1g', '--cpus', '1', '--tmpfs', '/var/lib/postgresql/data:rw,size=2g',
                            '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=restore', image],
                           check=True, capture_output=True)
            for attempt in range(60):
                ready = subprocess.run(['docker', 'exec', name, 'pg_isready', '-U', 'postgres', '-d', 'restore'], capture_output=True)
                process = subprocess.run(['docker', 'exec', name, 'cat', '/proc/1/comm'], capture_output=True)
                if ready.returncode == 0 and process.stdout.strip() == b'postgres':
                    break
                time.sleep(1)
            else:
                raise ValueError('隔离数据库启动失败')
            with source.open('rb') as stream:
                result = subprocess.run(['docker', 'exec', '-i', name, 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
                                         '-U', 'postgres', '-d', 'restore'], stdin=stream, capture_output=True)
            if result.returncode:
                (state / 'checkpoint-sql-error.private').write_bytes(result.stderr)
                raise ValueError('SQL 恢复失败，详情保存在项目私有目录')
            count = subprocess.check_output(['docker', 'exec', name, 'psql', '-U', 'postgres', '-d', 'restore', '-Atc',
                "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')"], text=True).strip()
            base.require(count.isdigit() and int(count) > 0, '恢复后没有业务表')
            results.append({'dump': str(source.relative_to(root)), 'tables': int(count), 'restore': 'ok'})
        finally:
            subprocess.run(['docker', 'rm', '-f', name], check=True, capture_output=True)
    return results


def sql_drill(root, state):
    """同一镜像、格式和完整数据库字节只演练一次；缓存不存业务数据。"""
    cache = state / 'database-drills'
    cache.mkdir(mode=0o700, exist_ok=True)
    base.private(cache)
    results = []
    for source in sorted([*root.rglob('*.dump'), *root.rglob('*.sql')]):
        base.require(source.name in ('stoka.sql', 'stoka.dump', 'database.dump', 'richer.dump'), '未知数据库文件归属')
        container = 'richer-postgres-1'
        image = subprocess.check_output(['docker', 'inspect', '--format', '{{.Image}}', container], text=True).strip()
        base.require(re.fullmatch('sha256:[0-9a-f]{64}', image), '数据库镜像身份非法')
        identity = {'sha256': base.digest(source), 'image': image, 'format': source.suffix, 'database': container}
        key = fingerprint(identity)
        saved = cache / (key + '.json')
        reused = saved.exists()
        if reused:
            result = json.loads(saved.read_text())
            base.require(result['identity'] == identity and result['restore'] == 'ok' and
                         type(result['tables']) is int and result['tables'] > 0, '演练缓存身份不同')
        else:
            with tempfile.TemporaryDirectory(prefix='.database-input-', dir=state) as temp:
                path = Path(temp) / source.name
                shutil.copyfile(source, path)
                rows = _database_drill(Path(temp), state)
                base.require(len(rows) == 1 and base.digest(source) == identity['sha256'], '数据库演练输入变化')
            base.require(subprocess.check_output(['docker', 'inspect', '--format', '{{.Image}}', container], text=True).strip() == image, '演练期间数据库镜像身份改变')
            result = {'identity': identity, 'restore': rows[0]['restore'], 'tables': rows[0]['tables']}
            life.write_json(saved, result)
        results.append({'dump': str(source.relative_to(root)), **result, 'reusedIdenticalDatabaseDrill': reused})
    return results


def attachment_drill(root, state):
    helper = Path('/opt/trada/.trada-deploy/current/backend/apps/richer/scripts/backup-manifest.mjs')
    results = []
    for source in sorted([*root.rglob('attachments.tar'), *root.rglob('seal-files.tar.gz'), *root.rglob('expenses-uploads.tar.gz')]):
        with tarfile.open(source) as archive:
            members = archive.getmembers()
            base.require(len(members) <= 100000 and sum(m.size for m in members) + 2 * 1024**3 < shutil.disk_usage(state).free, '附件还原空间不足或成员过多')
            with tempfile.TemporaryDirectory(prefix='.attachments-drill-', dir=state) as temp:
                archive.extractall(temp, members=members, filter='data')
                if source.name == 'attachments.tar':
                    subprocess.run(['node', str(helper), 'verify', '--directory', str(source.parent)], check=True, capture_output=True)
                    subprocess.run(['node', str(helper), 'verify-storage', '--storage', temp,
                                    '--manifest', str(source.parent / 'attachments-manifest.json')], check=True, capture_output=True)
                results.append({'archive': str(source.relative_to(root)), 'sha256': base.digest(source),
                                'members': len(members), 'extracted': True,
                                'richerInventoryEqual': source.name == 'attachments.tar'})
    return results


class Checkpoints(base.Repository):
    def __init__(self):
        super().__init__('trada')

    def validate_receipt(self, receipt, identity):
        base.require((ID.fullmatch(identity) or identity in EVIDENCE) and receipt['project'] == 'trada' and
                     receipt['checkpoint'] == identity, '检查点收据身份不匹配')
        expected = set(map(str, checkpoint_paths(identity)))
        base.require(bool(receipt['files']) and set(receipt['files']) <= expected, '收据路径越界')
        base.require(fingerprint(receipt['files']) == receipt['treeDigest'], '收据摘要不同')
        snapshots = json.loads(self.run('snapshots', '--json', '--tag', 'project:trada,checkpoint,set:' + identity))
        matches = [s for s in snapshots if s['id'] == receipt['snapshot']]
        base.require(len(matches) == 1 and set(matches[0]['paths']) == set(receipt['files']) and
                     'tree:' + receipt['treeDigest'] in matches[0].get('tags', []), '快照绑定不同')

    def restore(self, receipt, destination):
        self.validate_receipt(receipt, receipt['checkpoint'])
        base.require(destination.parent.resolve() == destination.parent and not destination.exists() and
                     not destination.is_symlink(), '恢复目标必须是新目录且父路径无链接')
        base.private(destination.parent)
        size = sum(row['size'] for rows in receipt['files'].values() for row in rows.values())
        base.require(shutil.disk_usage(destination.parent).free > size + 2 * 1024**3, '恢复空间不足')
        destination.mkdir(mode=0o700)
        # 失败保留私有还原现场；绝不向原路径或生产数据库写入。
        self.run('restore', receipt['snapshot'], '--target', str(destination))
        count = 0
        for source, rows in receipt['files'].items():
            restored = destination / source.lstrip('/')
            base.require(base.inventory(restored) == rows, '检查点还原字节或权限不同')
            count += base.sqlite_check(restored)
        return {'bytesAndMetadataEqual': True, 'sqliteChecked': count}

    def capture(self, identity):
        paths = sources(identity)
        rows = {str(p): base.inventory(p) for p in paths}
        tree = fingerprint(rows)
        previous = self.state / 'checkpoints' / (identity + '.json')
        if previous.exists():
            base.require(json.loads(previous.read_text())['treeDigest'] == tree, '同名检查点内容改变，保留原收据')
        tags = 'project:trada,checkpoint,set:' + identity + ',tree:' + tree
        snapshots = json.loads(self.run('snapshots', '--json', '--tag', tags))
        base.require(len(snapshots) <= 1, '重复快照，保留现场')
        summary = json.loads(previous.read_text()).get('summary') if previous.exists() else None
        if not snapshots:
            size = sum(r['size'] for files in rows.values() for r in files.values())
            base.require(shutil.disk_usage(self.state).free > size * 2 + 2 * 1024**3, '归档空间不足')
            output = self.run('backup', '--json', '--host', 'trada', '--tag', tags, *map(str, paths))
            summaries = [json.loads(line) for line in output.splitlines() if json.loads(line).get('message_type') == 'summary']
            base.require(len(summaries) == 1, '没有完整快照结果')
            summary = summaries[0]
            snapshots = json.loads(self.run('snapshots', '--json', '--tag', tags))
        base.require(len(snapshots) == 1, '快照未唯一发布')
        receipt = {'project': 'trada', 'checkpoint': identity, 'snapshot': snapshots[0]['id'],
                   'files': rows, 'treeDigest': tree, 'summary': summary,
                   'originalPreserved': True, 'recoveryIdentityUpgraded': False,
                   'retentionClass': 'historical' if identity in EVIDENCE else retention_class(paths, self.state)}
        with tempfile.TemporaryDirectory(prefix='.checkpoint-drill-', dir=self.state) as temp:
            result = self.restore(receipt, Path(temp) / 'restored')
        base.require(paths == sources(identity) and rows == {str(p): base.inventory(p) for p in paths}, '验证期间源检查点变化')
        receipt['verification'] = result
        directory = self.state / 'checkpoints'
        directory.mkdir(mode=0o700, exist_ok=True)
        base.private(directory)
        life.write_json(directory / (identity + '.json'), receipt)
        return {k: v for k, v in receipt.items() if k != 'files'}


    def maintain(self, deleted_paths):
        """只为热保留点增加去重副本；冷副本退出仅跟随原保留器已删除的完整组。"""
        directory = self.state / 'checkpoints'
        directory.mkdir(mode=0o700, exist_ok=True)
        base.private(directory)
        registry = directory / 'historical-sources.json'
        if not registry.exists():
            # 固定接管时的历史集合，替代对一次性名单永久存在的依赖。
            life.write_json(registry, {'project': 'trada', 'paths': sorted(
                str(path) for identity in checkpoint_ids() for path in sources(identity))})
        pending = directory / 'retention-pending.json'
        if not pending.exists():
            expired = []
            for path in directory.glob('*.json'):
                if not ID.fullmatch(path.stem):
                    continue
                r = json.loads(path.read_text())
                if r.get('retentionClass', 'historical') != 'managed':
                    continue
                if set(r['files']) <= set(deleted_paths):
                    base.require(not any(Path(p).exists() or Path(p).is_symlink() for p in r['files']), '原保留器尚未完成整组退出')
                    self.validate_receipt(r, path.stem)
                    expired.append(r)
            if expired:
                self.run('check', '--read-data')
                life.write_json(pending, {'project': 'trada', 'expired': expired})
        expired_ids = []
        if pending.exists():
            transaction = json.loads(pending.read_text())
            base.require(transaction['project'] == 'trada', '冷副本退出事务项目错误')
            present = {s['id']: s for s in json.loads(self.run('snapshots', '--json', '--tag', 'project:trada,checkpoint'))}
            forget = []
            for r in transaction['expired']:
                base.require(r.get('retentionClass') == 'managed', '拒绝自动淘汰历史冷副本')
                base.require(not any(Path(p).exists() or Path(p).is_symlink() for p in r['files']), '退出中源材料重新出现')
                if r['snapshot'] in present:
                    self.validate_receipt(r, r['checkpoint'])
                    forget.append(r['snapshot'])
                expired_ids.append(r['checkpoint'])
            if forget:
                self.run('forget', *forget)
            self.run('prune')
            self.run('check', '--read-data')
            archive = directory / 'expired'
            archive.mkdir(mode=0o700, exist_ok=True)
            for identity in expired_ids:
                for suffix in ('.json', '.drill.json'):
                    receipt = directory / (identity + suffix)
                    if receipt.exists():
                        os.replace(receipt, archive / receipt.name)
            # write_json 提供目录 fsync；先持久化归档位置，再删除事务。
            life.write_json(archive / 'last-retention.json', transaction)
            pending.unlink()
            fd = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        captured = []
        for identity in sorted(checkpoint_ids()):
            receipt = directory / (identity + '.json')
            if receipt.exists():
                record = json.loads(receipt.read_text())
                self.validate_receipt(record, identity)
                if record.get('retentionClass') == 'managed':
                    live_files = {str(p): base.inventory(p) for p in sources(identity)}
                    base.require(all(record['files'].get(k) == v for k, v in live_files.items()), '新检查点归档后源内容变化')
            else:
                captured.append(self.capture(identity)['snapshot'])
        return {'captured': captured, 'expired': expired_ids, 'historicalOriginalsDeleted': False}


def checkpoint_ids():
    identities = set()
    for root, prefix in ((Path('/opt/trada/.trada-deploy/backups'), ''),
                         (Path('/var/backups/trada/richer'), 'deploy-')):
        for path in root.iterdir():
            identity = path.name[len(prefix):].removesuffix('-quiesced') if path.name.startswith(prefix) else ''
            if ID.fullmatch(identity):
                identities.add(identity)
    return identities


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('capture', 'restore', 'drill', 'maintain'))
    parser.add_argument('--checkpoint')
    parser.add_argument('--lock-held', action='store_true')
    parser.add_argument('--deleted-path', action='append', default=[])
    parser.add_argument('--destination', type=Path)
    args = parser.parse_args()
    base.require(args.command == 'maintain' or args.checkpoint and (ID.fullmatch(args.checkpoint) or args.checkpoint in EVIDENCE), '检查点身份非法')
    base.require(os.geteuid() == 0, '需要主机维护身份')
    os.umask(0o077)
    def execute():
        repo = Checkpoints()
        repo.init()
        if args.command == 'maintain':
            base.require(args.lock_held and not args.checkpoint and not args.destination, '自动维护只能由原保留器持锁调用')
            print(json.dumps(repo.maintain(args.deleted_path)))
        elif args.command == 'capture':
            base.require(args.destination is None, '归档不接受恢复目标')
            print(json.dumps(repo.capture(args.checkpoint)))
        elif args.command == 'drill':
            receipt = json.loads((repo.state / 'checkpoints' / (args.checkpoint + '.json')).read_text())
            repo.validate_receipt(receipt, args.checkpoint)
            with tempfile.TemporaryDirectory(prefix='.checkpoint-database-', dir=repo.state) as temp:
                root = Path(temp) / 'restored'
                result = repo.restore(receipt, root)
                result['postgres'] = sql_drill(root, repo.state)
                result['attachments'] = attachment_drill(root, repo.state)
            result.update({'checkpoint': args.checkpoint, 'snapshot': receipt['snapshot']})
            life.write_json(repo.state / 'checkpoints' / (args.checkpoint + '.drill.json'), result)
            print(json.dumps(result))
        else:
            base.require(args.destination is not None and args.destination.is_absolute(), '必须指定绝对恢复目标')
            receipt = json.loads((repo.state / 'checkpoints' / (args.checkpoint + '.json')).read_text())
            repo.validate_receipt(receipt, args.checkpoint)
            print(json.dumps(repo.restore(receipt, args.destination)))

    if args.lock_held:
        base.require(Path('/proc/self/fd/9').resolve() == Path('/run/lock/shared-project-backup.lock'), '未继承共享锁')
        fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
        execute()
    else:
        base.require(args.command != 'maintain' and not args.deleted_path, '维护参数需要继承锁')
        with open('/run/lock/shared-project-backup.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            execute()


if __name__ == '__main__':
    main()
