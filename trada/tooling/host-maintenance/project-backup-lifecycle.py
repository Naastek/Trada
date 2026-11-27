"""项目独立仓库的每日生成、保留、监控及文件恢复；不删除历史原件。"""
import argparse
import datetime as dt
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zoneinfo import ZoneInfo

spec = importlib.util.spec_from_file_location('dedup', Path(__file__).with_name('project-backup-dedup.py'))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
require = base.require
TZ = ZoneInfo('Asia/Shanghai')


def write_json(path, value):
    fd, pending = tempfile.mkstemp(prefix='.publish-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(value, f, sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
        os.replace(pending, path)
        fd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        if Path(pending).exists():
            Path(pending).unlink()


def policy(project):
    values = {}
    for line in Path('/etc/shared-project-backup-policy.conf').read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip()
    value = values.get(project + '_daily_keep', values.get('daily_keep'))
    require(value and value.isdigit() and 0 < int(value) <= 90, '日期保留策略非法')
    return int(value)


def policy_version_of(name):
    match = re.search(r'-v([456])(?:-r\d+)?$', name)
    return int(match.group(1)) if match else 0


def date_revision(name):
    require(base.SET_NAME.fullmatch(name), '集合身份非法')
    date = dt.datetime.strptime(name[6:14], '%Y%m%d').date()
    revision = int(name.split('-r')[-1]) if '-r' in name else 1 if policy_version_of(name) else 0
    require(revision <= 1000000, '同日版本过大')
    return date, revision


def retain_plan(records, keep, project):
    # 与旧保留器一致：按实际可恢复业务日期计数，保留同日整个 r1..rN。
    eligible = [r for r in records if project != 'trada' or r['metadata'].get('policy_version') in ('4', '5', '6')]
    dates = sorted({date_revision(r['set'])[0] for r in eligible}, reverse=True)
    retained = set(dates[:keep])
    return [r for r in eligible if date_revision(r['set'])[0] not in retained]


class ManagedRepository(base.Repository):
    def snapshots(self):
        return {s['id']: s for s in json.loads(self.run('snapshots', '--json', '--tag', 'project:' + self.project + ',daily'))}

    def records(self):
        snapshots = self.snapshots()
        records = []
        for path in sorted(self.state.glob('daily-*.json')):
            name = path.name[:-5]
            if not base.SET_NAME.fullmatch(name):
                continue
            r = json.loads(path.read_text())
            require(r['project'] == self.project and r['set'] == name, '收据项目身份不匹配')
            require(r['source'] in (str(self.daily / name), str(self.state / 'staging' / name)), '收据来源越界')
            snapshot = snapshots.get(r['snapshot'])
            require(snapshot and snapshot.get('paths') == [r['source']] and
                    'set:' + name in snapshot.get('tags', []) and
                    'tree:' + r['treeDigest'] in snapshot.get('tags', []), '收据对应快照缺失或绑定不同')
            fingerprint = base.hashlib.sha256(json.dumps(r['files'], sort_keys=True).encode()).hexdigest()
            require(fingerprint == r['treeDigest'], '恢复收据内容改变')
            if 'metadataText' not in r:
                r['metadataText'] = self.run('dump', r['snapshot'], r['source'] + '/metadata.env')
            require(base.hashlib.sha256(r['metadataText'].encode()).hexdigest() == r['files']['metadata.env']['sha256'], '恢复元数据与快照摘要不同')
            r['metadata'] = dict(line.split('=', 1) for line in r['metadataText'].splitlines() if '=' in line)
            require(r['metadata'].get('project') == self.project and r['metadata'].get('kind') == 'daily', '快照元数据项目错误')
            records.append(r)
        revisions = {}
        for r in records:
            date, revision = date_revision(r['set'])
            require(date <= dt.datetime.now(TZ).date(), '恢复点业务日期在未来')
            if self.project == 'trada' and revision:
                revisions.setdefault((date, policy_version_of(r['set'])), []).append(revision)
        for versions in revisions.values():
            require(sorted(versions) == list(range(1, max(versions) + 1)), '同日身份版本链不完整')
        return records

    def status(self, keep):
        records = self.records()
        selected = {}
        for r in records:
            date, revision = date_revision(r['set'])
            rank = (policy_version_of(r['set']), revision)
            if date not in selected or (policy_version_of(selected[date]['set']), date_revision(selected[date]['set'])[1]) < rank:
                selected[date] = r
        today = dt.datetime.now(TZ)
        end = today.date() - dt.timedelta(days=today.hour < 6 and today.date() not in selected)
        missing = [(end - dt.timedelta(days=i)).isoformat() for i in range(keep)
                   if end - dt.timedelta(days=i) not in selected]
        legacy = sum(self.project == 'trada' and r['metadata'].get('policy_version') not in ('4', '5', '6') for r in records)
        return {'backend': 'restic', 'project': self.project, 'latest': max(selected).isoformat() if selected else None,
                'missing_dates': missing, 'set_count': len(records), 'date_count': len(selected),
                'legacy_set_count': legacy, 'revision_set_count': (
                    sum(1 for r in records if date_revision(r['set'])[1] > 1)
                    if self.project == 'trada' else len(records) - len(selected)),
                'latest_bytes': selected[max(selected)]['bytes'] if selected else 0,
                'retention_backlog': len(retain_plan(records, keep, self.project)),
                'pending_retention': (self.state / 'retention-pending.json').exists(),
                'checkpoint_pending_retention': (self.state / 'checkpoints' / 'retention-pending.json').exists(),
                'pending_stages': [p.name for p in (self.state / 'staging').glob('*')],
                'abandoned_stages': [p.name for p in (self.state / 'staging').glob('*')
                                     if today.timestamp() - p.stat().st_mtime > 7200],
                'points': [{'set': r['set'], 'snapshot': r['snapshot']} for r in records]}

    def materialize(self, receipt, target):
        require(not target.exists() and not target.is_symlink(), '禁止覆盖恢复目标')
        base.private(target.parent)
        target.mkdir(mode=0o700)
        self.run('restore', receipt['snapshot'], '--target', str(target))
        restored = target / receipt['source'].lstrip('/')
        require(base.inventory(restored) == receipt['files'], '恢复内容与已验证收据不同')
        base.validate_source(restored, self.project)
        base.sqlite_check(restored)
        return restored

    def restore(self, name, destination):
        require(re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,100}', destination), '恢复目标名称非法')
        records = {r['set']: r for r in self.records()}
        require(name in records, '未找到已验证恢复点')
        parent = self.state / 'restores'
        parent.mkdir(mode=0o700, exist_ok=True)
        restored = self.materialize(records[name], parent / destination)
        return {'project': self.project, 'set': name, 'payload': str(restored), 'productionDatabaseRestored': False}

    def retention(self, keep, apply=False):
        pending = self.state / 'retention-pending.json'
        if pending.exists():
            transaction = json.loads(pending.read_text())
            if not apply:
                return {'project': self.project, 'pending': True, 'expire_sets': [r['set'] for r in transaction['expired']]}
            require(transaction['project'] == self.project, '保留事务归属错误')
        else:
            expired = retain_plan(self.records(), keep, self.project)
            snapshots = self.snapshots()
            for row in expired:
                row['snapshotIds'] = [identity for identity, snapshot in snapshots.items()
                    if 'set:' + row['set'] in snapshot.get('tags', []) and
                    'tree:' + row['treeDigest'] in snapshot.get('tags', [])]
            transaction = {'project': self.project, 'expired': expired}
            if not apply or not expired:
                return {'project': self.project, 'keep_dates': keep, 'expire_sets': [r['set'] for r in expired], 'apply': apply}
            self.run('check', '--read-data')
            write_json(pending, transaction)
        present = self.snapshots()
        ids = []
        for row in transaction['expired']:
            for identity in row.get('snapshotIds', [row['snapshot']]):
                if identity not in present:
                    continue
                snapshot = present[identity]
                require('set:' + row['set'] in snapshot.get('tags', []) and
                        'tree:' + row['treeDigest'] in snapshot.get('tags', []), '保留事务与快照不匹配')
                ids.append(identity)
        if ids:
            self.run('forget', *ids)
        self.run('prune')
        self.run('check', '--read-data')
        archive = self.state / 'expired'
        archive.mkdir(mode=0o700, exist_ok=True)
        for r in transaction['expired']:
            receipt = self.state / (r['set'] + '.json')
            if receipt.exists():
                os.replace(receipt, archive / receipt.name)
        for directory in (archive, self.state):
            fd = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        pending.unlink()
        fd = os.open(self.state, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return {'project': self.project, 'keep_dates': keep, 'expired': [r['set'] for r in transaction['expired']], 'apply': True}

    def run_daily(self, keep, backup_only=False):
        # 旧原件从未被此入口删除；此目录只接收本控制器新生成的临时集合。
        staging = self.state / 'staging'
        staging.mkdir(mode=0o700, exist_ok=True)
        base.private(staging)
        if (self.state / 'retention-pending.json').exists():
            self.retention(keep, apply=True)
        records = self.records()
        today = dt.datetime.now(TZ).strftime('%Y%m%d')
        for r in records:
            if r['set'][6:14] != today or (staging / r['set']).exists():
                continue
            with tempfile.TemporaryDirectory(prefix='.seed-', dir=self.state) as tmp:
                target = Path(tmp) / 'restore'
                restored = self.materialize(r, target)
                os.rename(restored, staging / r['set'])
        subprocess.run(['/usr/local/libexec/shared-maintenance/shared-project-backup-producer',
                        '--project=' + self.project, '--backup-only', '--dedup-stage', '--lock-held'], check=True, pass_fds=(9,))
        published = []
        for source in sorted(staging.iterdir()):
            require(base.SET_NAME.fullmatch(source.name), '生成器有未完成现场，保留待核对')
            receipt = self.capture(source.name, source=source)
            stored = json.loads((self.state / (source.name + '.json')).read_text())
            require(base.inventory(source) == stored['files'], '清除临时集合前内容改变')
            shutil.rmtree(source)
            stored['originalPreserved'] = (self.daily / source.name).exists()
            stored['ephemeralStageRemoved'] = True
            write_json(self.state / (source.name + '.json'), stored)
            published.append({'set': source.name, 'snapshot': receipt['snapshot']})
        result = None
        if not backup_only:
            result = self.retention(keep, apply=True)
            if self.project != 'hwsc':
                subprocess.run(['/usr/local/sbin/shared-backup-retention', '--project=' + self.project,
                                '--category=checkpoint', '--apply', '--lock-held'], check=True, pass_fds=(9,))
                result['checkpointMaintenance'] = 'existing planner and checkpoint archive lifecycle; historical originals protected'
        write_json(self.state / 'last-run.json', {'project': self.project, 'completed_at': dt.datetime.now(TZ).isoformat(),
                                               'published': published, 'retention': result, 'success': True})
        return {'project': self.project, 'published': published, 'retention': result, 'backend': 'restic'}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('command', choices=('run', 'status', 'restore', 'retention', 'candidates'))
    p.add_argument('--project', choices=base.PROJECTS, required=True)
    p.add_argument('--set')
    p.add_argument('--destination')
    p.add_argument('--lock-held', action='store_true')
    p.add_argument('--apply', action='store_true')
    p.add_argument('--backup-only', action='store_true')
    args = p.parse_args()
    require(os.geteuid() == 0, '需要主机维护身份')
    os.umask(0o077)
    repo = ManagedRepository(args.project)
    keep = policy(args.project)
    if args.command == 'status':
        print(json.dumps(repo.status(keep)))
        return
    def execute():
        repo.init()
        if args.command == 'run':
            require(Path('/etc/project-backup-dedup', args.project + '.enabled').is_file(), '项目尚未启用接管')
            return repo.run_daily(keep, args.backup_only)
        if args.command == 'restore':
            require(args.set and args.destination, '恢复需要集合及新目标名称')
            return repo.restore(args.set, args.destination)
        if args.command == 'retention':
            return repo.retention(keep, args.apply)
        candidates = []
        for r in repo.records():
            original = repo.daily / r['set']
            if not original.exists():
                continue
            require(base.validate_source(original, repo.project) == r['files'], '历史原件与仓库证据不同')
            candidates.append({'path': str(original), 'snapshot': r['snapshot'], 'logicalBytes': r['bytes'],
                               'treeDigest': r['treeDigest'], 'reconstructable': True})
        return {'project': args.project, 'candidates': candidates, 'deleted': False}
    if args.lock_held:
        require(Path('/proc/self/fd/9').resolve() == Path('/run/lock/shared-project-backup.lock'), '未继承共享备份锁')
        fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
        result = execute()
    else:
        with open('/run/lock/shared-project-backup.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            os.dup2(lock.fileno(), 9)
            try:
                result = execute()
            finally:
                os.close(9)
    print(json.dumps(result))
