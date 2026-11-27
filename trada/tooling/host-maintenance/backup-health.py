#!/usr/bin/env python3
"""Local-only backup telemetry. Never deletes backups or sends notifications."""
import argparse
import datetime as dt
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
from zoneinfo import ZoneInfo

GIB = 1024 ** 3
ROOTS = {name: Path('/var/backups') / name / 'daily' for name in ('cogentia', 'trada', 'hwsc')}
FLOOR = 6 * GIB
DISK_WARN_FREE_RATIO = 0.20
DISK_WARN_FREE_BYTES = 20 * GIB
INODE_WARN_FREE_RATIO = 0.15
STATE = Path('/var/lib/shared-maintenance')
BACKUP_TIMEZONE = ZoneInfo('Asia/Shanghai')


def tree_bytes(root):
    total = 0
    for parent, dirs, files in os.walk(root, followlinks=False):
        if any((Path(parent) / name).is_symlink() for name in dirs + files):
            raise ValueError('symlink in backup tree')
        total += sum((Path(parent) / name).stat().st_size for name in files)
    return total


def daily_inventory(root, *, project=None):
    if not root.is_dir() or root.is_symlink():
        raise ValueError('missing or unsafe daily root')
    result, best_rank, max_revisions, revision_counts = {}, {}, {}, {}
    set_count, legacy_set_count = 0, 0
    for path in root.glob('daily-*'):
        # v3 is historical evidence; v4/v5/v6 can have multiple same-day identity
        # states. Match the writer's grammar and select revisions numerically.
        match = re.fullmatch(r'daily-([0-9]{8})(-v([456])(?:-r([2-9]|[1-9][0-9]+))?)?', path.name)
        if match is None or (match[2] and project != 'trada'):
            raise ValueError('unknown daily entry')
        date = dt.datetime.strptime(match[1], '%Y%m%d').date()
        policy_ver = int(match[3]) if match[3] else 0
        revision = int(match[4] or (1 if match[2] else 0))
        if revision > 1000000:
            raise ValueError('daily revision exceeds safe range')
        if not path.is_dir() or path.is_symlink():
            raise ValueError('unsafe daily entry')
        set_count += 1
        if revision:
            key = (date, policy_ver)
            revision_counts[key] = revision_counts.get(key, 0) + 1
            if key not in max_revisions or revision > max_revisions[key]:
                max_revisions[key] = revision
        elif project == 'trada':
            legacy_set_count += 1
        rank = (policy_ver, revision)
        if date not in best_rank or rank > best_rank[date]:
            result[date], best_rank[date] = path, rank
    # The writer and retention require the entire r1..rN chain per policy version.
    # A later directory cannot conceal a missing prior identity-state recovery set.
    if any(count != max_revisions[key] for key, count in revision_counts.items()):
        raise ValueError('daily revision history has a gap')
    return {'dates': result, 'set_count': set_count, 'date_count': len(result),
            'legacy_set_count': legacy_set_count,
            'revision_set_count': sum(count - 1 for count in revision_counts.values())}


def daily_dates(root, *, project=None):
    return daily_inventory(root, project=project)['dates']


def required_dates(now, keep=7, *, today_published=False):
    now = now.astimezone(BACKUP_TIMEZONE)
    # Backup starts at 03:30 + jitter and has a two-hour timeout. Allow until 06:00.
    # Once today's verified stage is published, retention keeps today + six days.
    # Requiring yesterday + six days then would falsely flag normal expiration.
    end = now.date() - dt.timedelta(days=now.hour < 6 and not today_published)
    return [end - dt.timedelta(days=offset) for offset in range(keep)]


def published_today(name, dates, today):
    root = dates.get(today)
    if root is None:
        return False
    checksums = root / 'SHA256SUMS'
    if checksums.is_symlink() or not checksums.is_file() or checksums.stat().st_size == 0:
        return False
    # The daily writer verifies the stage before its atomic rename. This is a
    # publication-marker check, not a substitute for full checksum validation.
    if name != 'trada':
        return True
    metadata = root / 'metadata.env'
    match = re.fullmatch(r'daily-[0-9]{8}-v([456])(?:-r([2-9]|[1-9][0-9]+))?', root.name)
    return (match is not None
            and not metadata.is_symlink() and metadata.is_file()
            and f'policy_version={match[1]}' in metadata.read_text().splitlines())


def capacity(free, latest_bytes):
    # Existing full sets remain intact while the new staged set is being built.
    estimate = max(3 * GIB, 2 * latest_bytes)
    return {'available_bytes': free, 'reserve_bytes': FLOOR,
            'estimated_stage_bytes': estimate, 'required_bytes': FLOOR + estimate,
            'safe_to_start': free >= FLOOR + estimate}


def dedup_enabled(project):
    return Path('/etc/project-backup-dedup', project + '.enabled').is_file()


def dedup_status(project):
    try:
        result = subprocess.run(['python3', '-B', '/usr/local/libexec/shared-maintenance/project-backup-dedup.py',
                                 'status', '--project', project], capture_output=True, text=True, timeout=120)
    except subprocess.TimeoutExpired as error:
        raise ValueError('repository status timed out') from error
    if result.returncode:
        raise ValueError('repository status failed')
    report = json.loads(result.stdout)
    if report.get('project') != project or report.get('backend') != 'restic':
        raise ValueError('repository status identity mismatch')
    return report


def inspect(now):
    now = now.astimezone(BACKUP_TIMEZONE)
    issues, daily, latest_bytes = [], {}, 0
    for name, root in ROOTS.items():
        try:
            if dedup_enabled(name):
                report = dedup_status(name)
                original = daily_inventory(root, project=name)
                latest_bytes += report.pop('latest_bytes')
                report['original_copies_pending_retirement'] = original['set_count']
                report['legacy_original_set_count'] = original['legacy_set_count']
                report.pop('points', None)
                daily[name] = report
                if report['missing_dates']:
                    issues.append(name + ':missing-dates')
                if report['retention_backlog']:
                    issues.append(name + ':retention-backlog')
                if original['legacy_set_count']:
                    issues.append(name + ':legacy-review-required')
                if report.get('checkpoint_pending_retention'):
                    issues.append(name + ':checkpoint-pending-retention')
                if report['pending_retention']:
                    issues.append(name + ':retention-recovery-required')
                if report['abandoned_stages']:
                    issues.append(name + ':abandoned-stage-review-required')
                continue
            inventory = daily_inventory(root, project=name)
            dates = inventory['dates']
            latest = max(dates) if dates else None
            if latest:
                latest_bytes += tree_bytes(dates[latest])
            expected = required_dates(now, today_published=published_today(name, dates, now.date()))
            missing = [d.isoformat() for d in expected if not published_today(name, dates, d)]
            if missing:
                issues.append(name + ':missing-dates')
            if latest and latest > now.date():
                issues.append(name + ':future-date')
            if latest and not (dates[latest] / 'SHA256SUMS').is_file():
                issues.append(name + ':missing-checksums')
            if name == 'trada' and latest:
                if not published_today(name, dates, latest):
                    issues.append('trada:incomplete-coverage')
            daily[name] = {'latest': latest.isoformat() if latest else None, 'missing_dates': missing,
                           **{key: value for key, value in inventory.items() if key != 'dates'}}
            # Multiple identity revisions on a retained business date are
            # required recovery sets, not expired backups. Legacy Trada sets
            # need separate review and must not silently become GC candidates.
            cutoff = required_dates(now, keep=14 if name == 'hwsc' else 7,
                                    today_published=published_today(name, dates, now.date()))[-1]
            policy_dates = [date for date, entry in dates.items()
                            if name != 'trada' or any(v in entry.name for v in ('-v4', '-v5', '-v6'))]
            if any(date < cutoff for date in policy_dates):
                issues.append(name + ':retention-backlog')
            if inventory['legacy_set_count']:
                issues.append(name + ':legacy-review-required')
        except (OSError, ValueError) as exc:
            issues.append(name + ':inspection-failed:' + type(exc).__name__)
    usage = shutil.disk_usage('/var/backups')
    disk = capacity(usage.free, latest_bytes)
    if not disk['safe_to_start']:
        issues.append('disk:insufficient-backup-headroom')
    free_ratio = (usage.free / usage.total) if usage.total else 0.0
    if free_ratio < DISK_WARN_FREE_RATIO:
        issues.append('disk:less-than-20-percent-free')
    if usage.free < DISK_WARN_FREE_BYTES:
        issues.append('disk:less-than-20gib-free')
    vfs = os.statvfs('/var/backups')
    inode_total = int(vfs.f_files)
    inode_free = int(vfs.f_favail)
    inode_free_ratio = (inode_free / inode_total) if inode_total > 0 else 1.0
    if inode_total > 0 and inode_free_ratio < INODE_WARN_FREE_RATIO:
        issues.append('disk:low-inodes')
    disk_telemetry = {
        'total_bytes': usage.total,
        'used_bytes': getattr(usage, 'used', max(0, usage.total - usage.free)),
        'available_bytes': usage.free,
        'free_percent': round(free_ratio * 100, 2),
        'used_percent': round((1.0 - free_ratio) * 100, 2),
        'warn_free_percent': round(DISK_WARN_FREE_RATIO * 100, 2),
        'warn_free_bytes': DISK_WARN_FREE_BYTES,
        'inode_total': inode_total,
        'inode_free': inode_free,
        'inode_free_percent': round(inode_free_ratio * 100, 2),
        'warn_inode_free_percent': round(INODE_WARN_FREE_RATIO * 100, 2),
    }
    units = {}
    for unit in (*(f'shared-project-daily-backup@{name}.service' for name in ROOTS),
                 'shared-builder-cache-gc.service',
                 'shared-storage-gc.service'):
        result = subprocess.run(['systemctl', 'show', unit, '-p', 'Result', '-p', 'ActiveState',
                                 '-p', 'LoadState', '-p', 'ExecMainExitTimestamp'],
                                capture_output=True, text=True, timeout=10)
        fields = dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line)
        units[unit] = fields
        if (result.returncode or fields.get('LoadState') != 'loaded'
                or fields.get('Result') != 'success'
                or not fields.get('ExecMainExitTimestamp')):
            issues.append(unit + ':failed-or-unknown')
    logging = {}
    for container in ('cogentia-staging-postgres-1', 'richer-postgres-1'):
        checked = subprocess.run(['docker', 'inspect', '--format', '{{json .HostConfig.LogConfig}}', container],
                                 capture_output=True, text=True, timeout=10)
        try:
            config = json.loads(checked.stdout)
        except ValueError:
            config = None
        logging[container] = config
        if checked.returncode or config != {'Type': 'json-file', 'Config': {'max-size': '10m', 'max-file': '3'}}:
            issues.append(container + ':logging-limit-drift')
    lock = Path('/tmp/cogentia-release-cogentia-staging.lock')
    if lock.exists() and now.timestamp() - lock.stat().st_mtime > 2 * 3600:
        issues.append('release:lock-older-than-two-hours')
    for name, root in ROOTS.items():
        for stage in root.glob('.stage-*'):
            if now.timestamp() - stage.stat().st_mtime > 2 * 3600:
                issues.append(name + ':abandoned-stage-review-required')
    return {'checked_at': now.isoformat(), 'status': 'attention' if issues else 'ok',
            'issues': issues, 'capacity': disk, 'disk': disk_telemetry, 'daily': daily, 'units': units, 'logging': logging,
            'notification_delivery': 'local-only; no external destination configured',
            'integrity_scope': 'repository snapshot bindings and legacy metadata; full restore verification in daily writer, full repository reads before expiration'}


def project_preflight(project):
    # The shared flock is already held by the caller. Only one project stages
    # data at a time, so estimate this project's next stage plus the same floor.
    # Never inspect another project's roots or service result as an admission gate.
    try:
        if dedup_enabled(project):
            latest_bytes = dedup_status(project)['latest_bytes']
        else:
            dates = daily_dates(ROOTS[project], project=project)
            latest_bytes = tree_bytes(dates[max(dates)]) if dates else 0
        disk = capacity(shutil.disk_usage('/var/backups').free, latest_bytes)
        return {'project': project, 'preflight': 'pass' if disk['safe_to_start'] else 'blocked',
                'capacity': disk}
    except (OSError, ValueError) as exc:
        return {'project': project, 'preflight': 'blocked',
                'reason': 'inspection-failed:' + type(exc).__name__}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--preflight', action='store_true')
    parser.add_argument('--project', choices=tuple(ROOTS))
    args = parser.parse_args()
    if args.project and not args.preflight:
        parser.error('--project requires --preflight')
    os.umask(0o077)
    if args.project:
        report = project_preflight(args.project)
        print(json.dumps(report))
        return 0 if report['preflight'] == 'pass' else 1
    report = inspect(dt.datetime.now(ZoneInfo('Asia/Shanghai')))
    if args.preflight:
        # Missing today's backup is expected before creation; capacity/root failures are not.
        safe = report['capacity']['safe_to_start'] and not any('inspection-failed' in x for x in report['issues'])
        print(json.dumps({'preflight': 'pass' if safe else 'blocked', 'capacity': report['capacity']}))
        return 0 if safe else 1
    STATE.mkdir(mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=STATE, prefix='.health-', delete=False) as file:
        json.dump(report, file, indent=2)
        file.write('\n')
        file.flush()
        os.fsync(file.fileno())
        temporary = file.name
    os.replace(temporary, STATE / 'backup-health.json')
    print(json.dumps(report))
    return 0 if report['status'] == 'ok' else 1


if __name__ == '__main__':
    raise SystemExit(main())
