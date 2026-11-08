#!/usr/bin/env python3
"""冷归档无引用代码、依赖及编译产物；保留业务数据和备份原件。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile


def require(ok, message):
    if not ok:
        raise ValueError(message)


def inventory(root, link_scope='node_modules'):
    root_stat = root.lstat()
    result = {'.': ['directory', stat.S_IMODE(root_stat.st_mode), root_stat.st_uid, root_stat.st_gid]}
    for directory, dirs, files in os.walk(root, followlinks=False):
        for name in dirs + files:
            p = Path(directory) / name
            s = p.lstat()
            rel = str(p.relative_to(root))
            if stat.S_ISLNK(s.st_mode):
                target = os.readlink(p)
                resolved = os.path.normpath(os.path.join(link_scope, os.path.dirname(rel), target))
                require(not os.path.isabs(target) and not resolved.startswith('../'), '依赖链接超出发布根目录')
                result[rel] = ['link', target, s.st_uid, s.st_gid]
            elif stat.S_ISREG(s.st_mode):
                require(s.st_nlink == 1, '依赖有硬链接，保留现场')
                h = hashlib.sha256()
                with p.open('rb') as f:
                    for b in iter(lambda: f.read(1024 * 1024), b''):
                        h.update(b)
                result[rel] = ['file', stat.S_IMODE(s.st_mode), s.st_size, h.hexdigest(), s.st_uid, s.st_gid]
            else:
                require(stat.S_ISDIR(s.st_mode), '未知依赖文件类型')
                result[rel] = ['directory', stat.S_IMODE(s.st_mode), s.st_uid, s.st_gid]
    return result


# 与检查点保留复用同一引用来源，压缩工具退役不影响保留流程。
import importlib.util
_spec = importlib.util.spec_from_file_location('release_references', Path(__file__).with_name('trada-release-references.py'))
_refs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_refs)
references = _refs.references


def artifact_path(release, artifact):
    require(artifact == 'node_modules' or re.fullmatch(r'(?:frontend/apps/[^/]+/dist|backend/apps/[^/]+/dist-server|apps/[^/]+/(?:frontend/dist|backend/dist-server|dist))', artifact), '只处理依赖或已知编译目录')
    require('..' not in Path(artifact).parts and not Path(artifact).is_absolute(), '产物路径非法')
    return release / artifact


def compact(release, apply=False, artifact='node_modules'):
    source = artifact_path(release, artifact)
    require(source.is_dir() and not source.is_symlink() and source.resolve() == source, '产物目录不安全')
    require((release / 'package-lock.json').is_file(), '缺少依赖锁文件')
    if artifact != 'node_modules':
        suspicious = [p for p in source.rglob('*') if p.is_file() and
                      (re.search(r'\.(?:sqlite3?|db3?|dump|sql|log)(?:-wal|-shm)?$', p.name) or p.name == '.env' or p.name.startswith('.env.'))]
        require(not suspicious, '编译目录包含未分类数据或环境文件，保留现场')
    name = '.trada-retired-node-modules.tar.gz' if artifact == 'node_modules' else '.trada-retired-artifact-' + hashlib.sha256(artifact.encode()).hexdigest()[:16] + '.tar.gz'
    archive = release / name
    require(not archive.exists(), '归档已存在，先人工核对中断现场')
    before = inventory(source, artifact)
    # 清单中链接路径相对于 node_modules，链接可指向发布根的 workspace。
    with tempfile.TemporaryDirectory(prefix='.deps-stage-', dir=release) as tmp:
        stage = Path(tmp)
        pending = stage / 'dependencies.tar.gz'
        with tarfile.open(pending, 'w:gz', compresslevel=6, dereference=False) as tar:
            tar.add(source, arcname=artifact)
        with tarfile.open(pending, 'r:gz') as tar:
            tar.extractall(stage / 'restore', filter='fully_trusted')
        require(inventory(stage / 'restore' / artifact, artifact) == before, '解压后依赖字节、权限或链接不同')
        require(inventory(source, artifact) == before, '压缩期间原依赖发生变化')
        report = {'release': release.name, 'artifact': artifact, 'archive': name, 'logicalBytes': sum(x[2] for x in before.values() if x[0] == 'file'), 'archiveBytes': pending.stat().st_size, 'restoredVerified': True}
        if apply:
            with pending.open('rb') as f:
                os.fsync(f.fileno())
            os.link(pending, archive)
            pending.unlink()
            fd = os.open(release, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            shutil.rmtree(source)
        return report


def migrate_archives(deploy, journal, report_files, repository, reference_reader=references):
    """将本轮代码冷归档转为同项目分块去重，原业务备份不在输入范围。"""
    life_spec = importlib.util.spec_from_file_location('lifecycle', Path(__file__).with_name('project-backup-lifecycle.py'))
    life = importlib.util.module_from_spec(life_spec)
    life_spec.loader.exec_module(life)
    repository.init()
    require(repository.project == 'trada', '代码归档仅归 Trada 仓库')
    rows = []
    for f in report_files:
        value = json.loads(f.read_text())
        rows.extend(value.get('releases', []) + value.get('artifacts', []))
    require(rows, '没有本轮已验证的代码归档')
    references_before = reference_reader(deploy, journal)
    selected = []
    for row in rows:
        name = row['release']
        require(re.fullmatch(r'[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z-[0-9]+', name), '发布身份非法')
        root = deploy / 'releases' / name
        artifact = row.get('artifact', 'node_modules')
        source = artifact_path(root, artifact)
        require(root.resolve() == root and str(root) not in references_before, '归档仍有运行或恢复引用')
        require(not source.exists() and not source.is_symlink() and source.resolve() == source, '存在未完成物化，保留现场')
        archive_name = '.trada-retired-node-modules.tar.gz' if artifact == 'node_modules' else '.trada-retired-artifact-' + hashlib.sha256(artifact.encode()).hexdigest()[:16] + '.tar.gz'
        archive = root / archive_name
        require(archive.is_file() and not archive.is_symlink() and row.get('restoredVerified') is True, '归档未经验证')
        h = hashlib.sha256()
        with archive.open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''): h.update(block)
        require(h.hexdigest() == row['archiveSha256'], '归档内容改变')
        metadata = json.loads((root / '.trada-release.json').read_text())
        commit = metadata['source']['commit']
        require(metadata['source']['dirty'] is False and re.fullmatch('[0-9a-f]{40}', commit) and commit[:12] == name[:12], '源码身份不可核实')
        selected.append({'release': name, 'commit': commit, 'artifact': artifact, 'path': str(source),
                         'archive': str(archive), 'logicalBytes': row['logicalBytes']})
    logical = sum(r['logicalBytes'] for r in selected)
    require(shutil.disk_usage(deploy).free > logical * 3 + 6 * 1024 ** 3, '代码物化及仓库验证空间不足')
    # 恢复的只有依赖和编译目录，绝不提取到目录外或经过归档内的链接写入。
    for row in selected:
        root = deploy / 'releases' / row['release']
        with tarfile.open(row['archive'], 'r:gz') as tar:
            members = tar.getmembers()
            links = {m.name.rstrip('/') for m in members if m.issym()}
            require(sum(m.size for m in members if m.isfile()) == row['logicalBytes'], '归档大小与验证收据不同')
            for member in members:
                name = member.name.rstrip('/')
                require(name == row['artifact'] or name.startswith(row['artifact'] + '/'), '归档路径越界')
                require(not Path(name).is_absolute() and '..' not in Path(name).parts, '归档路径非法')
                require(member.isdir() or member.isfile() or member.issym(), '归档包含特殊文件')
                require(not any(str(parent) in links for parent in Path(name).parents if str(parent) != '.'), '禁止经符号链接写入')
                if member.issym():
                    resolved = os.path.normpath(os.path.join(os.path.dirname(name), member.linkname))
                    require(not os.path.isabs(member.linkname) and not resolved.startswith('../'), '归档链接越界')
            tar.extractall(root, members=members, filter='fully_trusted')
        row['files'] = inventory(Path(row['path']), row['artifact'])
    manifest = {'schemaVersion': 1, 'project': 'trada', 'kind': 'retired-artifacts', 'artifacts': selected}
    manifest_bytes = json.dumps(manifest, sort_keys=True).encode()
    manifest_sha = hashlib.sha256(manifest_bytes).hexdigest()
    tag = 'project:trada,retired-artifacts,tree:' + manifest_sha
    with tempfile.TemporaryDirectory(prefix='.code-archive-', dir=repository.state) as tmp:
        stage = Path(tmp)
        index = stage / 'code-manifest.json'
        index.write_bytes(manifest_bytes)
        matches = json.loads(repository.run('snapshots', '--json', '--tag', tag))
        require(len(matches) <= 1, '代码快照重复，保留现场')
        if not matches:
            repository.run('backup', '--json', '--host', 'trada', '--tag', tag, *[r['path'] for r in selected], str(index))
            matches = json.loads(repository.run('snapshots', '--json', '--tag', tag))
        require(len(matches) == 1, '代码快照没有完整发布')
        snapshot = matches[0]
        restored = stage / 'verify'
        repository.run('restore', snapshot['id'], '--target', str(restored))
        for row in selected:
            require(inventory(restored / row['path'].lstrip('/'), row['artifact']) == row['files'], '代码仓库还原字节、模式或归属不同')
            require(inventory(Path(row['path']), row['artifact']) == row['files'], '代码物化后发生变化')
        repository.run('check', '--read-data')
        protected_now = reference_reader(deploy, journal)
        require(all(str(deploy / 'releases' / r['release']) not in protected_now for r in selected), '代码归档期间产生新引用，保留全部现场')
        catalog = {'project': 'trada', 'snapshot': snapshot['id'], 'manifestSha256': manifest_sha,
                   'manifestPath': next(p for p in snapshot['paths'] if p.endswith('/code-manifest.json')),
                   'artifacts': [{k: v for k, v in row.items() if k != 'files'} for row in selected],
                   'restoredVerified': True, 'businessBackupsDeleted': False}
        life.write_json(repository.state / ('code-archive-' + manifest_sha[:16] + '.json'), catalog)
        by_release = {}
        for row in selected: by_release.setdefault(row['release'], []).append(row['artifact'])
        for name, artifacts in by_release.items():
            life.write_json(deploy / 'releases' / name / '.trada-cold-artifacts.json',
                            {'snapshot': snapshot['id'], 'manifestPath': catalog['manifestPath'], 'manifestSha256': manifest_sha, 'artifacts': artifacts})
        for row in selected:
            shutil.rmtree(row['path'])
            Path(row['archive']).unlink()
    return catalog


def source_signature(path):
    value = path.lstat()
    row = {'mode': stat.S_IMODE(value.st_mode), 'uid': value.st_uid, 'gid': value.st_gid}
    if stat.S_ISLNK(value.st_mode):
        target = os.readlink(path)
        row.update({'kind': 'link', 'target': target, 'gitBlob': hashlib.sha1(b'blob ' + str(len(target.encode())).encode() + b'\0' + target.encode()).hexdigest()})
    else:
        require(stat.S_ISREG(value.st_mode) and value.st_nlink == 1, '源码不是独立普通文件')
        git = hashlib.sha1(b'blob ' + str(value.st_size).encode() + b'\0'); full = hashlib.sha256()
        with path.open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''): git.update(block); full.update(block)
        row.update({'kind': 'file', 'size': value.st_size, 'sha256': full.hexdigest(), 'gitBlob': git.hexdigest()})
    return row


def archive_verified_sources(deploy, journal, repository, reference_reader=references):
    """只移动已核对 Git blob 的旧源码，私有、数据库及变更过的材料原地保留。"""
    life_spec = importlib.util.spec_from_file_location('lifecycle', Path(__file__).with_name('project-backup-lifecycle.py'))
    life = importlib.util.module_from_spec(life_spec); life_spec.loader.exec_module(life)
    repository.init()
    require(repository.project == 'trada', '源码仅归 Trada 仓库')
    protected = reference_reader(deploy, journal)
    selected = []; skipped = {}; identities = {}
    for root in sorted((deploy / 'releases').iterdir()):
        if str(root) in protected: continue
        meta = root / '.trada-source.json'
        if not meta.is_file() or meta.is_symlink():
            skipped[root.name] = '缺少源码库存'; continue
        value = json.loads(meta.read_text())
        require(value.get('schemaVersion') == 1 and re.fullmatch('[0-9a-f]{40}', value.get('commit', '')) and value['commit'][:12] == root.name[:12], '源码库存身份不匹配')
        identities[root.name] = value['commit']
        count = 0
        for relative, expected in value['files'].items():
            parts = relative.split('/')
            if relative.startswith('/') or '\\' in relative or any(p in ('', '.', '..') for p in parts) or any(ord(c) < 32 for c in relative):
                continue
            # 只处理代码库存；这些区域即便在旧库存里出现也保留原件。
            if any(p in ('node_modules','dist','dist-server','.private','.codex-local','.superpowers','coverage','tmp','output','outputs','data','backups','uploads','logs') or p == '.env' or p.startswith('.env.') for p in parts):
                continue
            if re.search(r'\.(?:sqlite3?|db3?|dump|sql|log|pem|key|p12|crt|cer)(?:-wal|-shm)?$', parts[-1]) or parts[-1] in ('.npmrc','id_rsa','authorized_keys') or relative == 'docs/ops/nginx-trada-dual-app.conf':
                continue
            path = root / relative
            if not path.exists() and not path.is_symlink(): continue
            if path.parent.resolve() != path.parent: continue
            require(re.fullmatch(r'(?:100644|100755|120000):[0-9a-f]{40}', expected), '源码库存条目非法')
            try: signature = source_signature(path)
            except ValueError: continue
            if (expected.startswith('120000:')) != (signature['kind'] == 'link'): continue
            if signature['kind'] == 'link':
                target = signature['target']
                resolved = os.path.normpath(os.path.join(os.path.dirname(relative), target))
                if os.path.isabs(target) or resolved.startswith('../'): continue
            if signature['gitBlob'] != expected.split(':')[1]: continue
            selected.append({'release': root.name, 'relative': relative, 'path': str(path), 'signature': signature})
            count += 1
        skipped[root.name] = {'verifiedSourceFiles': count}
    require(selected, '没有已核对且无引用的源码文件')
    logical = sum(r['signature'].get('size', 0) for r in selected)
    require(shutil.disk_usage(deploy).free > logical * 3 + 6 * 1024 ** 3, '源码归档及验证空间不足')
    body = json.dumps({'schemaVersion': 1, 'kind': 'retired-source', 'project': 'trada', 'commits': identities, 'files': selected}, sort_keys=True).encode()
    sha = hashlib.sha256(body).hexdigest(); tag = 'project:trada,retired-source,tree:' + sha
    with tempfile.TemporaryDirectory(prefix='.source-archive-', dir=repository.state) as tmp:
        stage = Path(tmp); manifest = stage / 'source-manifest.json'; manifest.write_bytes(body)
        filelist = stage / 'paths'; filelist.write_text(''.join(r['path'] + '\n' for r in selected))
        matches = json.loads(repository.run('snapshots', '--json', '--tag', tag))
        require(len(matches) <= 1, '源码快照重复，保留现场')
        if not matches:
            repository.run('backup', '--json', '--host', 'trada', '--tag', tag, '--files-from-verbatim', str(filelist), str(manifest))
            matches = json.loads(repository.run('snapshots', '--json', '--tag', tag))
        require(len(matches) == 1, '源码快照没有完整发布')
        snapshot = matches[0]; target = stage / 'verify'
        repository.run('restore', snapshot['id'], '--target', str(target))
        for row in selected:
            require(source_signature(target / row['path'].lstrip('/')) == row['signature'], '源码仓库还原不一致')
            require(source_signature(Path(row['path'])) == row['signature'], '源码归档期间发生变化')
        repository.run('check', '--read-data')
        protected_now = reference_reader(deploy, journal)
        require(all(str(deploy / 'releases' / r['release']) not in protected_now for r in selected), '源码产生新引用，保留全部原件')
        catalog = {'project': 'trada', 'snapshot': snapshot['id'], 'manifestSha256': sha,
                   'manifestPath': next(p for p in snapshot['paths'] if p.endswith('/source-manifest.json')),
                   'files': len(selected), 'logicalBytes': logical, 'commits': identities, 'preservedOtherMaterials': skipped,
                   'restoredVerified': True, 'businessBackupsDeleted': False}
        life.write_json(repository.state / ('source-archive-' + sha[:16] + '.json'), catalog)
        for name in {r['release'] for r in selected}:
            life.write_json(deploy / 'releases' / name / '.trada-cold-sources.json', {'project': 'trada', 'snapshot': snapshot['id'], 'manifestPath': catalog['manifestPath'], 'manifestSha256': sha, 'commit': identities[name], 'files': sum(r['release'] == name for r in selected)})
        for row in selected: Path(row['path']).unlink()
    return catalog


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--deploy-root', required=True, type=Path)
    p.add_argument('--journal', required=True, type=Path)
    p.add_argument('--release')
    p.add_argument('--migrate-report', action='append', type=Path)
    p.add_argument('--archive-sources', action='store_true')
    p.add_argument('--apply', action='store_true')
    p.add_argument('--artifact', default='node_modules')
    args = p.parse_args()
    require(sum([bool(args.release), bool(args.migrate_report), args.archive_sources]) == 1, '选择单个产物、代码归档迁移或源码归档')
    if args.release: require(re.fullmatch(r'[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z-[0-9]+', args.release), '发布身份非法')
    require(args.deploy_root.resolve() == args.deploy_root, '发布根有符号链接')
    # 调用期间持有现有备份/部署锁，不引入新的锁协议。
    import fcntl
    with open('/run/lock/shared-project-backup.lock', 'a') as backup_lock, open(args.deploy_root / 'deploy.lock', 'r+') as deploy_lock:
        for f in [backup_lock, deploy_lock]:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.migrate_report or args.archive_sources:
            require(args.apply, '仓库迁移需要显式 apply')
            spec = importlib.util.spec_from_file_location('dedup', Path(__file__).with_name('project-backup-dedup.py'))
            module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
            result = archive_verified_sources(args.deploy_root, args.journal, module.Repository('trada')) if args.archive_sources else migrate_archives(args.deploy_root, args.journal, args.migrate_report, module.Repository('trada'))
            print(json.dumps({'snapshot': result['snapshot'], 'manifestSha256': result['manifestSha256'],
                              'artifacts': len(result.get('artifacts', [])), 'sourceFiles': result.get('files', 0), 'restoredVerified': True, 'businessBackupsDeleted': False}))
            return
        release = args.deploy_root / 'releases' / args.release
        require(release.resolve() == release and release.is_dir(), '发布目录不安全')
        require(str(release) not in references(args.deploy_root, args.journal), '仍有运行或恢复引用，禁止压缩')
        print(json.dumps(compact(release, args.apply, args.artifact)))


if __name__ == '__main__':
    main()
