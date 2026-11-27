#!/usr/bin/env python3
"""只读收集 Trada 真实运行与恢复引用，替代历史目录存在即永久保护。"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess


def require(ok, message):
    if not ok:
        raise ValueError(message)


def configuration_paths(systemd=Path('/etc/systemd/system'), nginx=Path('/etc/nginx')):
    # systemd 不加载 .trada-stage-* 等任意深层目录中的历史单元副本。
    return [nginx / 'nginx.conf', *(nginx / 'conf.d').glob('*'), *(nginx / 'sites-enabled').glob('*'),
            *systemd.glob('*.service'), *systemd.glob('*.service.d/*.conf')]


def references(deploy, journal, *, planner=Path('/usr/local/libexec/shared-maintenance/trada-release-retention/folio-release-retention.mjs'),
               proc_root=Path('/proc'), config_paths=None, web_root=Path('/var/www'), inspect_containers=True,
               folio_fence=Path('/etc/systemd/system/trada-folio.service.d/90-read-model-fence.conf')):
    releases = deploy / 'releases'
    current = str((deploy / 'current').resolve(strict=True))
    state = json.loads(journal.read_text())
    require(state.get('phase') == 'active', 'Folio 仍待恢复')
    for name in ['app-pending', 'frontend-pending', 'stoka-retirement-pending.json', 'folio-v2-pending.json']:
        require(not (deploy / name).exists(), '仍有待恢复发布')
    require(planner.is_file() and not planner.is_symlink(), '缺少正式引用规划器')
    release_meta_path = Path(current) / '.trada-release.json'
    current_commit = None
    if release_meta_path.is_file():
        release_meta = json.loads(release_meta_path.read_text())
        if isinstance(release_meta, dict) and isinstance(release_meta.get('source'), dict):
            current_commit = release_meta['source'].get('commit')
    fence_active = folio_fence is not None and folio_fence.exists()
    if fence_active or not current_commit:
        commit = state['commit']
        command = ['node', str(planner), 'plan', str(deploy), str(journal), commit]
    else:
        commit = current_commit
        command = ['node', str(planner), 'plan', str(deploy), str(journal), commit, '--allow-historical-journal']
    output = subprocess.run(command, check=True, capture_output=True, text=True)
    plan = json.loads(output.stdout)
    require(plan.get('current') == current and plan.get('commit') == commit, '引用规划锚点改变')
    roots = {current}
    for row in plan['protected']:
        root = Path(row['root'])
        require(root.parent == releases and root.resolve() == root and root.is_dir(), '保护根越界或失效')
        roots.add(str(root))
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
    # 仅展开受保护根的后端库存，不把每个历史目录的自引用当成运行引用。
    # 历史成功/失败闭包由原规划器判定，不递归 ordinary predecessor 的整条历史。
    pattern = re.escape(str(releases)) + r'/[A-Za-z0-9._-]+'
    seen = set()
    while roots - seen:
        root = Path(next(iter(roots - seen)))
        seen.add(str(root))
        # 已保留代码内的真实链接也是依赖边；不跟随目录链接扫描业务数据。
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
    p.add_argument('--journal', required=True, type=Path)
    p.add_argument('--lines', action='store_true')
    args = p.parse_args()
    roots = sorted(references(args.deploy_root, args.journal))
    print('\n'.join(roots) if args.lines else json.dumps(roots))


if __name__ == '__main__':
    main()
