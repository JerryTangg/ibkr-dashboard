"""Export reviewed source to an isolated GitHub clone. Never deploy or push local history."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = 'JerryTangg/ibkr-dashboard'
SAFE_ROOT = '486a6e629ff65a5626fa51041fc361b0bade60f6'
CI = '''name: core-checks
on: [push, pull_request]
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm test
      - run: python3 -m unittest discover -s scripts/tests -p 'test_*.py'
      - run: npm run build
'''
APPROVED_IMAGES = {'frontend/public/brand/fomo.png': '2bdc368177090ff8a6855079e494f7ff1a4587ff309b2374a68a87ef9df0126c'}
SOURCE_DIRS = {'backend', 'build', 'collector', 'components', 'db', 'docs', 'drizzle', 'examples', 'frontend', 'hooks', 'lib', 'public', 'scripts', 'tests', 'vendor'}
EXTENSIONS = {'.ts', '.tsx', '.js', '.mjs', '.mts', '.css', '.html', '.py', '.sh', '.json', '.jsonc', '.md', '.sql', '.svg', '.txt', '.LICENSE'}
PRIVATE_DIRS = {'private', '.git', '.wrangler', '.sites-runtime', '.agents', '.codex', '.aws', '.ssh', 'node_modules', 'dist', 'coverage', 'outputs', 'work', 'exports', 'reports', 'screenshots', '__pycache__'}
PRIVATE_EXTENSIONS = {'.xml', '.csv', '.tsv', '.xls', '.xlsx', '.pdf', '.db', '.sqlite', '.sqlite3', '.pem', '.key', '.p12', '.pfx', '.log', '.zip', '.tar', '.gz', '.pyc', '.tsbuildinfo'}
PATTERNS = [r'\b[UDF][0-9]{5,12}\b', r'appgprj_[A-Za-z0-9]+', '/' + r'Users/[^\s/]+/', r'-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----']
CHECK_SCRIPTS = {'typecheck': 'tsc --noEmit', 'test': 'node --import tsx --test --test-concurrency=2 tests/*.test.ts', 'build': 'node scripts/build-apps.mjs'}
FINANCIAL_CORE = {'backend/src/accounting.ts', 'lib/accounting.ts'}
JSON_CONFIGS = {'package.json', 'package-lock.json', 'tsconfig.json', 'components.json', '.openai/hosting.example.json'}
APPROVED_PUBLIC_JSON = {
    'backend/src/watchlist/directory.json': 'af02c9e7ccef2330ec2aa0635bf9d388c1b841e4d422b5685be7adc8eba05dca',
    'backend/src/research/sec-issuers.json': '923f13877d9c44794707a62044e813ae44fe3b243dfefc92a2cb1d793629a3e4',
}


class Stop(RuntimeError):
    pass


def command(args, cwd, *, input=None, log=None, env=None):
    result = subprocess.run(args, cwd=cwd, input=input, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    if log:
        with open(log, 'ab') as out:
            out.write(result.stdout + result.stderr)
    if result.returncode:
        # Child output can contain private test values or credential URLs. Keep it local.
        raise Stop(f'{args[0]} 执行失败（退出码 {result.returncode}）；查看本次私有日志。')
    return result.stdout


def digest(data):
    return hashlib.sha256(data).hexdigest()


def executable_modes(root, files):
    return {name: bool((root / name).stat().st_mode & 0o111) for name in files}


def denied_path(name):
    p = Path(name)
    report_source = (p.parts[:4] == ('frontend', 'src', 'modules', 'reports')
                     and len(p.parts) > 4 and p.suffix in {'.ts', '.tsx', '.css'})
    return (p.is_absolute() or '..' in p.parts
            or any(x in PRIVATE_DIRS and (x != 'reports' or not report_source) for x in p.parts)
            or p.suffix.lower() in PRIVATE_EXTENSIONS or p.name.startswith(('.env', '.dev.vars'))
            or p.name in {'.netrc', '.DS_Store'} or name == '.openai/hosting.json'
            or (len(p.parts) == 1 and re.match(r'(snapshot|golden|quotes).*\.json$', p.name)))


def source_files(root):
    raw = command(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], root)
    names = sorted(set(filter(None, raw.decode().split('\0'))))
    ignored = subprocess.run(['git', 'check-ignore', '--no-index', '-z', '--stdin'], cwd=root,
                             input=('\0'.join(names) + '\0').encode(), capture_output=True)
    if ignored.returncode not in (0, 1):
        raise Stop('无法读取 Git 忽略规则。')
    excluded = set(ignored.stdout.decode().split('\0'))
    files = {}
    for name in names:
        if denied_path(name) or name in excluded:
            continue
        p = root / name
        if any((root / Path(*p.relative_to(root).parts[:i])).is_symlink()
               for i in range(1, len(p.relative_to(root).parts) + 1)):
            raise Stop('候选源码包含符号链接；停止导出。')
        if not p.exists():  # Deleted tracked files must also disappear from the export.
            continue
        parts = Path(name).parts
        if Path(name).suffix == '.json' and name not in JSON_CONFIGS and name not in APPROVED_PUBLIC_JSON and not re.fullmatch(r'drizzle/meta/(?:\d+_snapshot|_journal)\.json', name):
            raise Stop(f'未审查的 JSON 文件，可能包含账户快照：{name}')
        if name not in APPROVED_IMAGES and name not in {'.gitignore', '.npmrc', '.github/workflows/ci.yml', '.openai/hosting.example.json'}:
            if (len(parts) > 1 and parts[0] not in SOURCE_DIRS) or Path(name).suffix not in EXTENSIONS:
                raise Stop(f'未审查的文件类型或路径：{name}')
        if p.stat().st_size > 5_000_000:
            raise Stop(f'源码文件过大，需要检查：{name}')
        data = p.read_bytes()
        if name in APPROVED_PUBLIC_JSON and digest(data) != APPROVED_PUBLIC_JSON[name]:
            raise Stop(f'公共证券参考文件变化，须重新核验来源与哈希：{name}')
        files[name] = data
    return files


def private_literals(root):
    values = set()
    extra = root / 'private/github-sync/denylist.json'
    if extra.exists():
        values.update(json.loads(extra.read_text()))
    for p in (root / 'private').glob('*.xml'):
        xml = p.read_text()
        values.update(re.findall(r'(?:accountId|accountName|accountAlias|customerName|fullName|taxID)="([^"]+)"', xml))
        for tag in re.findall(r'<[^>]+>', xml):
            if re.search(r'assetCategory="(?:STK|OPT)"', tag):
                values.update(re.findall(r'(?:symbol|underlyingSymbol)="([^"]+)"', tag))
    for p in (root / '.dev.vars', root / 'backend/.dev.vars'):
        if p.exists():
            for line in p.read_text().splitlines():
                if '=' in line and not line.lstrip().startswith('#'):
                    key, value = line.split('=', 1)
                    if re.search(r'TOKEN|SECRET|KEY|PASSWORD|QUERY', key, re.I):
                        values.add(value.strip().strip('\"\''))
    p = root / '.openai/hosting.json'
    if p.exists():
        values.add(str(json.loads(p.read_text()).get('project_id', '')))
    return {v for v in values if isinstance(v, str) and len(v) >= 3}


def inspect_text(text, values):
    if any(re.search(p, text) for p in PATTERNS):
        return '账户标识、部署标识、本机路径或私钥'
    if any(re.search(r'(?<![\w.])' + re.escape(v) + r'(?![\w.])', text) for v in values):
        return '已知私有数据'
    return None


def inspect_files(files, values):
    for name, data in files.items():
        if name in APPROVED_PUBLIC_JSON and digest(data) != APPROVED_PUBLIC_JSON[name]:
            raise Stop(f'公共证券参考文件变化，须重新核验来源与哈希：{name}')
        if inspect_text(name, values):
            raise Stop('候选文件名含私有标识。')
        if name in APPROVED_IMAGES:
            if digest(data) != APPROVED_IMAGES[name]:
                raise Stop(f'图像内容已变化，需要先检查图像和元数据：{name}')
            continue
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            raise Stop(f'未审查的二进制文件：{name}') from None
        if '\0' in text or re.search(r'data:image/[^;]+;base64,', text):
            raise Stop(f'文件包含二进制或内嵌图像：{name}')
        reason = inspect_text(text, values)
        if reason:
            raise Stop(f'{name} 含{reason}；已停止，具体值不输出。')
    if files.get('.github/workflows/ci.yml', b'').decode() != CI:
        raise Stop('GitHub 工作流与已审查的仅测试/构建版本不同；禁止自动上传。')
    for name in files:
        if name.startswith('.github/') and name != '.github/workflows/ci.yml':
            raise Stop('新增 GitHub 配置需要审查，避免触发部署。')
    scripts = json.loads(files['package.json'])['scripts']
    for name, expected in CHECK_SCRIPTS.items():
        if scripts.get(name) != expected:
            raise Stop(f'{name} 命令变化，需要先检查是否引入外部写入或部署。')
    if any(k in scripts for k in ('preinstall', 'install', 'postinstall', 'prepare', 'pretypecheck', 'posttypecheck', 'pretest', 'posttest', 'prebuild', 'postbuild')):
        raise Stop('新增自动执行的 npm 生命周期脚本需要审查。')


def mirror(repo, files, modes=None):
    tracked = command(['git', 'ls-files', '-z'], repo).decode().split('\0')
    for name in filter(None, tracked):
        p = repo / name
        if name not in files:
            p.unlink()
    for name, data in files.items():
        p = repo / name
        if any((repo / Path(*Path(name).parts[:i])).is_symlink() for i in range(1, len(Path(name).parts) + 1)):
            raise Stop('隔离仓库存在符号链接，停止写入。')
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        if modes is not None:
            p.chmod(0o755 if modes[name] else 0o644)


def stage_exact(repo, files, modes=None):
    # Build output and dependency links can never be picked up by git add --all.
    command(['git', 'add', '-u'], repo)
    command(['git', '--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'], repo,
            input=('\0'.join(files) + '\0').encode())
    staged = set(filter(None, command(['git', 'ls-files', '-z'], repo).decode().split('\0')))
    if staged != set(files):
        raise Stop('索引文件清单与审查清单不一致。')
    for name, data in files.items():
        if command(['git', 'show', ':' + name], repo) != data:
            raise Stop(f'检查期间源码被修改：{name}')
    if modes is not None:
        index_modes = {}
        for entry in command(['git', 'ls-files', '--stage', '-z'], repo).decode().split('\0'):
            if entry:
                metadata, name = entry.split('\t', 1)
                index_modes[name] = metadata.split()[0] == '100755'
        if index_modes != modes:
            raise Stop('暂存的执行权限与源码不一致。')


def verify_repository(root, log):
    owner = REPOSITORY.split('/')[0]
    info = json.loads(command(['gh', 'repo', 'view', REPOSITORY, '--json', 'isPrivate,nameWithOwner'], root, log=log))
    if info != {'isPrivate': False, 'nameWithOwner': REPOSITORY}:
        raise Stop('目标必须是已授权的公开 GitHub 源码仓库。')
    login = command(['gh', 'api', 'user', '--jq', '.login'], root, log=log).decode().strip()
    if login != owner:
        raise Stop('仅允许仓库所有者账号执行同步。')

    def pages(endpoint):
        return [item for page in json.loads(command(['gh', 'api', '--paginate', '--slurp', f'repos/{REPOSITORY}/{endpoint}?per_page=100'], root, log=log)) for item in page]

    collaborators = pages('collaborators')
    if any(c['login'] != owner and any(c['permissions'].get(p) for p in ('push', 'maintain', 'admin')) for c in collaborators):
        raise Stop('存在其他可写协作者；先核对访问权限。')
    if any(not key.get('read_only', False) for key in pages('keys')):
        raise Stop('存在可写部署密钥；先核对访问权限。')
    if any(invite.get('permissions') not in ('read', 'pull', 'triage') for invite in pages('invitations')):
        raise Stop('存在待接受的可写邀请；先核对访问权限。')
    workflow = json.loads(command(['gh', 'api', f'repos/{REPOSITORY}/actions/permissions/workflow'], root, log=log))
    if workflow.get('default_workflow_permissions') != 'read' or workflow.get('can_approve_pull_request_reviews'):
        raise Stop('GitHub Actions 必须保持只读且不能批准 PR。')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--push', action='store_true', help='检查通过后推送 GitHub main；默认只检查')
    parser.add_argument('--message', default='Sync reviewed source', help='不含账户信息的提交说明')
    args = parser.parse_args(argv)
    state_dir = ROOT / 'private/github-sync'
    state_dir.mkdir(parents=True, exist_ok=True)
    state_dir.chmod(0o700)
    scanner = shutil.which('gitleaks') or str(ROOT / 'private/tools/gitleaks')
    if not Path(scanner).is_file():
        raise Stop('缺少 Gitleaks；安装后再运行，不能跳过密钥扫描。')
    files = source_files(ROOT)
    modes = executable_modes(ROOT, files)
    values = private_literals(ROOT)
    inspect_files(files, values)
    if inspect_text(args.message, values):
        raise Stop('提交说明含私有数据。')
    run = Path(tempfile.mkdtemp(prefix='review-', dir=state_dir))
    log = run / 'checks.log'
    print(f'私有检查记录：{run}', flush=True)
    verify_repository(ROOT, log)
    repo = run / 'repository'
    command(['gh', 'repo', 'clone', REPOSITORY, str(repo), '--', '--branch', 'main', '--single-branch', '--no-tags', '--config', 'core.hooksPath=/dev/null'], ROOT, log=log)
    base = command(['git', 'rev-parse', 'HEAD'], repo).decode().strip()
    roots = command(['git', 'rev-list', '--max-parents=0', 'HEAD'], repo).decode().splitlines()
    if roots != [SAFE_ROOT]:
        raise Stop('远端历史不符合已审查的干净根提交。')
    state_file = state_dir / 'state.json'
    expected = json.loads(state_file.read_text())['commit'] if state_file.exists() else SAFE_ROOT
    if base != expected:
        raise Stop('远端有其他更新或上次推送未记录；先核对差异，禁止覆盖。')
    for name in FINANCIAL_CORE:
        if command(['git', 'show', 'HEAD:' + name], repo) != files.get(name):
            raise Stop('财务核心发生变化：先完成私有真实样本与独立 Python 核验，再单独处理本次同步。')
    mirror(repo, files, modes)
    (run / 'gitleaks.toml').write_text('[extend]\nuseDefault = true\n')
    (run / 'no-ignores').write_text('')
    scanner_flags = ['--redact=100', '--no-banner', '--ignore-gitleaks-allow', '--config', str(run / 'gitleaks.toml'), '--gitleaks-ignore-path', str(run / 'no-ignores')]
    scanner_env = {k: v for k, v in os.environ.items() if k in {'PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT'}}
    command([scanner, 'dir', str(repo), *scanner_flags], ROOT, log=log, env=scanner_env)
    command([scanner, 'stdin', *scanner_flags], ROOT, input=args.message.encode(), log=log, env=scanner_env)
    # Tests run without private fixtures, hosting identity, or inherited broker/cloud credentials.
    env = {k: v for k, v in os.environ.items() if k in {'PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT'}}
    env.update({'WRANGLER_SEND_METRICS': 'false', 'CLOUDFLARE_CF_FETCH_ENABLED': 'false'})
    if not (ROOT / 'node_modules').is_dir():
        raise Stop('请先在开发目录安装项目依赖。')
    (repo / 'node_modules').symlink_to(ROOT / 'node_modules', target_is_directory=True)
    for args_check in (['npm', 'run', 'typecheck'], ['npm', 'test'], ['python3', '-m', 'unittest', 'discover', '-s', 'collector', '-p', 'test_*.py'], ['python3', '-m', 'unittest', 'discover', '-s', 'scripts/tests', '-p', 'test_*.py'], ['npm', 'run', 'build']):
        print('检查：' + ' '.join(args_check), flush=True)
        command(args_check, repo, log=log, env=env)
    stage_exact(repo, files, modes)
    if source_files(ROOT) != files or executable_modes(ROOT, files) != modes:
        raise Stop('检查期间本地源码发生变化；重新执行以核对最新版本。')
    diff = command(['git', 'diff', '--cached', '--binary'], repo)
    (run / 'review.diff').write_bytes(diff)
    summary = command(['git', 'diff', '--cached', '--stat'], repo).decode()
    print(summary or '没有源码差异。', flush=True)
    receipt = {'repository': REPOSITORY, 'base': base, 'files': {n: digest(b) for n, b in files.items()}, 'executable': modes, 'checked': True, 'pushed': False}
    (run / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    if not diff or not args.push:
        print('检查通过，未推送。查看 review.diff；需要上传时加 --push。')
        return
    # Recheck visibility and owner-only access; non-fast-forward push still fails.
    verify_repository(ROOT, log)
    command(['git', 'config', 'user.name', 'JerryTangg'], repo)
    command(['git', 'config', 'user.email', '163793013+JerryTangg@users.noreply.github.com'], repo)
    command(['git', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', args.message], repo, log=log)
    command([scanner, 'git', str(repo), '--log-opts=--all', *scanner_flags], ROOT, log=log, env=scanner_env)
    command(['git', '-c', 'core.hooksPath=/dev/null', 'push', 'origin', 'HEAD:refs/heads/main'], repo, log=log)
    commit = command(['git', 'rev-parse', 'HEAD'], repo).decode().strip()
    remote = command(['git', 'ls-remote', 'origin', 'refs/heads/main'], repo, log=log).decode().split()[0]
    if remote != commit:
        raise Stop('推送后远端发生变化，需人工核对；不要重试覆盖。')
    receipt.update({'pushed': True, 'commit': commit})
    (run / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    pending = state_file.with_suffix('.tmp')
    pending.write_text(json.dumps({'commit': commit, 'receipt': str(run / 'receipt.json')}, indent=2) + '\n')
    pending.replace(state_file)
    print(f'已同步 https://github.com/{REPOSITORY}；未执行部署。')


if __name__ == '__main__':
    try:
        main()
    except (Stop, OSError, ValueError, KeyError) as error:
        print(f'停止：{error}', file=sys.stderr)
        sys.exit(1)
