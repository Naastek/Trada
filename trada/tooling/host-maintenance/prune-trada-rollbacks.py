#!/usr/bin/env python3
"""Bound /opt/trada/.trada-deploy/rollbacks while preserving active baselines and failure evidence."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil

STANDARD_RELEASE_RE = re.compile(r'^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z-[0-9]+$')
EVIDENCE_NAME_RE = re.compile(r'(recovery|failed|pending|interrupted|evidence)', re.IGNORECASE)
PENDING_MARKERS = (
    'app-pending',
    'frontend-pending',
    'stoka-retirement-pending.json',
    'folio-v2-pending.json',
)


def has_evidence(directory: Path) -> bool:
    for root, dirs, files in os.walk(directory, followlinks=False):
        for name in dirs + files:
            entry = Path(root) / name
            if entry.is_symlink() or EVIDENCE_NAME_RE.search(name):
                return True
    return False


def active_protected_names(deploy_root: Path) -> set[str]:
    protected: set[str] = set()
    releases_root = deploy_root / 'releases'
    if releases_root.is_dir() and not releases_root.is_symlink():
        for entry in releases_root.iterdir():
            protected.add(entry.name)
    current = deploy_root / 'current'
    if current.exists():
        try:
            protected.add(current.resolve(strict=True).name)
        except OSError:
            pass
    state_file = deploy_root / 'state.json'
    if state_file.is_file() and not state_file.is_symlink():
        try:
            state = json.loads(state_file.read_text(encoding='utf-8'))
            for field in ('currentRelease', 'previousRelease'):
                rel_id = state.get(field)
                if isinstance(rel_id, str) and rel_id:
                    protected.add(rel_id)
            for entry in (state.get('apps') or {}).values():
                if isinstance(entry, dict) and isinstance(entry.get('backendRelease'), str) and entry['backendRelease']:
                    protected.add(entry['backendRelease'])
        except (OSError, ValueError):
            raise ValueError('unreadable state.json')
    frontend_source = deploy_root / 'frontend-source.json'
    if frontend_source.is_file() and not frontend_source.is_symlink():
        try:
            data = json.loads(frontend_source.read_text(encoding='utf-8'))
            for entry in (data.get('backendRollbacks') or {}).values():
                if isinstance(entry, dict) and isinstance(entry.get('rollbackRoot'), str):
                    protected.add(Path(entry['rollbackRoot']).name)
        except (OSError, ValueError):
            raise ValueError('unreadable frontend-source.json')
    return protected


def pending_deployment_present(deploy_root: Path, folio_pending: Path) -> str | None:
    for marker in PENDING_MARKERS:
        if (deploy_root / marker).exists():
            return f'pending marker present: {marker}'
    if folio_pending.exists():
        if folio_pending.is_symlink() or not folio_pending.is_file():
            return 'unsafe folio pending.json'
        try:
            state = json.loads(folio_pending.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return 'unreadable folio pending.json'
        if state.get('phase') != 'active':
            return f"folio pending phase is {state.get('phase')!r}"
    return None


def prune_rollbacks(
    deploy_root: Path,
    *,
    keep: int = 10,
    folio_pending: Path = Path('/var/lib/folio/pending.json'),
    dry_run: bool = False,
) -> dict:
    if keep < 1:
        raise ValueError('keep must be >= 1')
    rollbacks_root = deploy_root / 'rollbacks'
    if not rollbacks_root.is_dir() or rollbacks_root.is_symlink():
        return {'status': 'skipped', 'reason': 'rollbacks directory missing or unsafe', 'deleted': []}

    lock_path = deploy_root / 'deploy.lock'
    if not lock_path.is_file() or lock_path.is_symlink():
        return {'status': 'skipped', 'reason': 'deploy.lock missing or unsafe', 'deleted': []}

    with lock_path.open('r+') as lock_file:
        try:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'status': 'skipped', 'reason': 'Trada deployment active', 'deleted': []}

        pending_reason = pending_deployment_present(deploy_root, folio_pending)
        if pending_reason:
            return {'status': 'skipped', 'reason': pending_reason, 'deleted': []}

        protected_names = active_protected_names(deploy_root)
        protected_count = 0
        candidates: list[tuple[float, Path]] = []

        for entry in rollbacks_root.iterdir():
            if entry.is_symlink() or not entry.is_dir():
                protected_count += 1
                continue
            if not STANDARD_RELEASE_RE.fullmatch(entry.name):
                protected_count += 1
                continue
            if entry.name in protected_names or has_evidence(entry):
                protected_count += 1
                continue
            candidates.append((entry.stat().st_mtime, entry))

        candidates.sort(key=lambda item: (item[0], item[1].name), reverse=True)
        kept = [path.name for _, path in candidates[:keep]]
        to_delete = [path for _, path in candidates[keep:]]

        deleted: list[str] = []
        rollbacks_real = rollbacks_root.resolve(strict=True)
        for path in to_delete:
            if path.is_symlink() or path.parent.resolve(strict=True) != rollbacks_real:
                continue
            if not dry_run:
                shutil.rmtree(path)
            deleted.append(path.name)

        return {
            'status': 'complete',
            'keep_limit': keep,
            'protected': protected_count,
            'kept': len(kept),
            'deleted': deleted,
            'dry_run': dry_run,
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--deploy-root', type=Path, default=Path('/opt/trada/.trada-deploy'))
    parser.add_argument('--folio-pending', type=Path, default=Path('/var/lib/folio/pending.json'))
    parser.add_argument('--keep', type=int, default=10)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()

    result = prune_rollbacks(
        args.deploy_root,
        keep=args.keep,
        folio_pending=args.folio_pending,
        dry_run=args.dry_run,
    )
    if result['status'] == 'skipped':
        print(f"storage-gc|trada-rollbacks|skipped|{result['reason']}")
        return 0
    mode = 'dry-run' if result['dry_run'] else 'complete'
    print(
        f"storage-gc|trada-rollbacks|{mode}|kept={result['kept']}"
        f"|protected={result['protected']}|deleted={len(result['deleted'])}"
        f"|keep_limit={result['keep_limit']}"
    )
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
