#!/usr/bin/env python3
"""只读收集 Trada 真实运行与恢复引用，基于当前发布根、前后端/工具层状态与运行配置保护活跃版本。"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

SHA = re.compile(r'^[a-f0-9]{40}$')
RELEASE_NAME = re.compile(r'^[A-Za-z0-9._-]+$')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read_regular_json(path, label):
    require(path.is_file() and not path.is_symlink() and path.resolve() == path, f'{label}不安全')
    return json.loads(path.read_text())


def read_release_commit(release_root):
    meta_path = release_root / '.trada-release.json'
    if not meta_path.exists():
        return None
    meta = read_regular_json(meta_path, '发布身份')
    source = meta.get('source') if isinstance(meta, dict) else None
    commit = source.get('commit') if isinstance(source, dict) else None
    require(isinstance(commit, str) and SHA.fullmatch(commit), '发布身份提交号非法')
    return commit


def configuration_paths(systemd=Path('/etc/systemd/system'), nginx=Path('/etc/nginx')):
    # systemd 不加载 .trada-stage-* 等任意深层目录中的历史单元副本。
    return [nginx / 'nginx.conf', *(nginx / 'conf.d').glob('*'), *(nginx / 'sites-enabled').glob('*'),
            *systemd.glob('*.service'), *systemd.glob('*.service.d/*.conf')]


def references(deploy, journal=None, *, proc_root=Path('/proc'), config_paths=None,
               web_root=Path('/var/www'), inspect_containers=True):
    # journal 参数保留为可选兼容位，供宿主机旧版调用平滑过渡；活跃保护直接以当前发布根与状态文件为准。
    _ = journal
    deploy = deploy.resolve(strict=True)
    releases = deploy / 'releases'
    require(releases.is_dir() and not releases.is_symlink() and releases.resolve() == releases, '发布目录不安全')
    for name in ['app-pending', 'frontend-pending', 'stoka-retirement-pending.json', 'folio-v2-pending.json']:
        require(not (deploy / name).exists(), '仍有待恢复发布')

    current_path = (deploy / 'current').resolve(strict=True)
    require(current_path.parent == releases and RELEASE_NAME.fullmatch(current_path.name) and current_path.is_dir(), 'current 越界或失效')
    current = str(current_path)
    current_commit = read_release_commit(current_path)

    roots = {current}

    def retain(candidate, label, *, allow_missing=False):
        require(isinstance(candidate, str) and os.path.isabs(candidate) and os.path.normpath(candidate) == candidate, f'{label}路径非法')
        target = Path(candidate)
        if target.parent == releases:
            require(RELEASE_NAME.fullmatch(target.name), f'{label}越界或失效')
            if allow_missing and not target.exists() and not target.is_symlink():
                return
            require(target.is_dir() and not target.is_symlink() and target.resolve() == target, f'{label}越界或失效')
            roots.add(str(target))

    retained_file = current_path / '.trada-retained-backend-roots'
    if retained_file.exists():
        require(retained_file.is_file() and not retained_file.is_symlink() and retained_file.resolve() == retained_file, '后端依赖清单不安全')
        for line in retained_file.read_text().splitlines():
            if line:
                retain(line, '后端前驱根', allow_missing=True)

    state_file = deploy / 'state.json'
    if state_file.exists():
        state = read_regular_json(state_file, '发布状态')
        require(isinstance(state, dict) and state.get('schemaVersion') == 1, '发布状态格式非法')
        for field in ('currentRelease', 'previousRelease'):
            rel_id = state.get(field)
            if isinstance(rel_id, str) and rel_id:
                require(RELEASE_NAME.fullmatch(rel_id), f'发布状态 {field} 非法')
                candidate = releases / rel_id
                if candidate.exists():
                    retain(str(candidate), f'发布状态 {field}')
        apps = state.get('apps') or {}
        require(isinstance(apps, dict), '发布状态 apps 非法')
        for entry in apps.values():
            if isinstance(entry, dict):
                rel_id = entry.get('backendRelease')
                if isinstance(rel_id, str) and rel_id:
                    require(RELEASE_NAME.fullmatch(rel_id), '发布状态 backendRelease 非法')
                    candidate = releases / rel_id
                    if candidate.exists():
                        retain(str(candidate), '发布状态 backendRelease')

    overlay_file = deploy / 'frontend-source.json'
    if overlay_file.exists():
        overlay = read_regular_json(overlay_file, '前后端叠加状态')
        require(isinstance(overlay, dict) and overlay.get('schemaVersion') in (1, 2)
                and overlay.get('runtimeRelease') == current_path.name, '叠加状态锚点不一致')
        if current_commit is not None:
            require(overlay.get('runtimeCommit') == current_commit, '叠加状态提交号不一致')
        for key in ('backends', 'backendRollbacks'):
            entries = overlay.get(key) or {}
            require(isinstance(entries, dict), f'叠加状态 {key} 非法')
            for entry in entries.values():
                require(isinstance(entry, dict) and isinstance(entry.get('root'), str)
                        and Path(entry['root']).parent == releases, '叠加后端根越界')
                retain(entry['root'], '叠加后端或回滚根')
        frontends = overlay.get('frontends') or {}
        require(isinstance(frontends, dict), '叠加前端状态非法')
        frontend_commits = set()
        for entry in frontends.values():
            require(isinstance(entry, dict) and isinstance(entry.get('commit'), str)
                    and SHA.fullmatch(entry['commit']), '叠加前端提交号非法')
            frontend_commits.add(entry['commit'])
        if frontend_commits:
            for child in sorted(releases.iterdir()):
                if child.is_dir() and not child.is_symlink() and RELEASE_NAME.fullmatch(child.name):
                    if read_release_commit(child) in frontend_commits:
                        roots.add(str(child))

    for tooling_name in ('tooling-source.json', 'tooling-source.previous.json'):
        tooling_file = deploy / tooling_name
        if not tooling_file.exists():
            continue
        state = read_regular_json(tooling_file, '工具层状态')
        require(isinstance(state, dict) and state.get('schemaVersion') == 1, '工具层状态格式非法')
        if state.get('runtimeRelease') == current_path.name and (current_commit is None or state.get('runtimeCommit') == current_commit):
            retain(state.get('toolRoot'), '工具层发布根')

    pattern = re.escape(str(releases)) + r'/[A-Za-z0-9._-]+'
    # 运行进程包括 cwd、参数和已映射库，补足手工进程及实际运行的旧依赖。
    for proc in proc_root.glob('[0-9]*'):
        for name in ['cwd', 'cmdline', 'maps']:
            try:
                text = str((proc / name).resolve()) if name == 'cwd' else (proc / name).read_bytes().decode(errors='replace')
                roots.update(re.findall(pattern, text))
            except (FileNotFoundError, ProcessLookupError):
                pass
    if config_paths is None:
        config_paths = configuration_paths()
    for f in config_paths:
        if f.is_file():
            require(f.stat().st_size < 16 * 1024 * 1024, '配置文件过大，保留现场')
            roots.update(re.findall(pattern, f.read_text(errors='replace')))
    if web_root.exists():
        for directory, dirs, files in os.walk(web_root, followlinks=False):
            for name in dirs + files:
                f = Path(directory) / name
                if f.is_symlink():
                    roots.update(re.findall(pattern, str(f.resolve())))
    if inspect_containers:
        ids = subprocess.run(['docker', 'ps', '-aq'], check=True, capture_output=True, text=True).stdout.split()
        if ids:
            # 只取挂载和 Compose 路径，不读取或输出容器环境中的凭据。
            fmt = '{{json .Mounts}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}'
            raw = subprocess.run(['docker', 'inspect', '--format', fmt, *ids], check=True, capture_output=True, text=True).stdout
            roots.update(re.findall(pattern, raw))

    # 仅展开受保护根的后端库存与内部符号链接，不把每个历史目录的自引用当成运行引用。
    seen = set()
    while roots - seen:
        root = Path(next(iter(roots - seen)))
        seen.add(str(root))
        if not root.is_dir():
            continue
        for directory, dirs, files in os.walk(root, followlinks=False):
            for name in dirs + files:
                entry = Path(directory) / name
                if entry.is_symlink():
                    roots.update(re.findall(pattern, str(entry.resolve())))
        f = root / '.trada-backends.json'
        if not f.exists():
            continue
        require(f.is_file() and not f.is_symlink(), '后端库存不安全')
        value = json.loads(f.read_text())
        require(value.get('schemaVersion') == 1 and isinstance(value.get('backends'), dict), '后端库存格式非法')
        for backend in value['backends'].values():
            target = Path(backend['root'])
            require(target.parent == releases and target.resolve() == target and target.is_dir(), '后端引用越界或失效')
            roots.add(str(target))
    return roots


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--deploy-root', required=True, type=Path)
    p.add_argument('--journal', type=Path, default=None, help='已退役的兼容参数，保留供宿主机脚本平滑过渡')
    p.add_argument('--lines', action='store_true')
    args = p.parse_args()
    roots = sorted(references(args.deploy_root, args.journal))
    print('\n'.join(roots) if args.lines else json.dumps(roots))


if __name__ == '__main__':
    main()
