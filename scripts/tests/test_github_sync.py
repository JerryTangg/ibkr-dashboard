import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('github_sync', Path(__file__).parents[1] / 'github-sync.py')
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


def git(root, *args):
    return subprocess.check_output(['git', *args], cwd=root, stderr=subprocess.DEVNULL)


def init(root):
    root.mkdir(parents=True, exist_ok=True)
    git(root, 'init', '--initial-branch=main')
    git(root, 'config', 'user.name', 'Test')
    git(root, 'config', 'user.email', 'test@example.invalid')


def write(root, name, data):
    p = root / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data if isinstance(data, bytes) else data.encode())


def fixture():
    return {'.github/workflows/ci.yml': sync.CI.encode(),
            'package.json': json.dumps({'scripts': sync.CHECK_SCRIPTS}).encode(),
            'backend/src/accounting.ts': b'export {};\n', 'lib/accounting.ts': b'export {};\n',
            'README.md': b'Synthetic project\n', '.gitignore': b'private/\nnode_modules/\ndist/\n'}


class PrivacyTests(unittest.TestCase):
    def test_currency_codes_are_not_treated_as_private_holdings(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write(root, 'private/report.xml', '<Row symbol="USD" assetCategory="CASH"/><Row assetCategory="STK" symbol="FAKEHOLD"/>')
            values = sync.private_literals(root)
            self.assertIn('FAKEHOLD', values)
            self.assertNotIn('USD', values)

    def test_forced_tracking_cannot_export_runtime_data(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); init(root)
            for name in ('private/report.json', 'backend/.dev.vars', '.openai/hosting.json', '.env.production', 'frontend/dist/bundle.js', 'accounts.csv', 'README.md'):
                write(root, name, 'private or source')
            git(root, 'add', '-f', '.')
            self.assertEqual(set(sync.source_files(root)), {'README.md'})

    def test_deleted_sources_and_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); init(root); write(root, 'README.md', 'before')
            git(root, 'add', '.'); (root / 'README.md').unlink()
            self.assertEqual(sync.source_files(root), {})
            (root / 'README.md').symlink_to('/etc/hosts')
            with self.assertRaises(sync.Stop): sync.source_files(root)

    def test_report_ui_sources_are_exported_while_report_data_remains_private(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); init(root)
            sources = {'frontend/src/modules/reports/page-view.tsx': 'export {};',
                       'frontend/src/modules/reports/report.css': 'section {}'}
            for name, data in sources.items(): write(root, name, data)
            for name in ('reports/export.ts', 'reports/statement.xml',
                         'frontend/src/modules/reports/private/generated.ts',
                         'frontend/src/modules/reports/statement.xml',
                         'frontend/src/modules/reports/account.json',
                         'frontend/src/modules/reports/.dev.vars'):
                write(root, name, 'not source')
            git(root, 'add', '-f', '.')
            self.assertEqual(set(sync.source_files(root)), set(sources))

    def test_json_disguised_as_source_is_not_exported(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); init(root)
            write(root, 'frontend/src/account-data.json', '{}')
            with self.assertRaises(sync.Stop): sync.source_files(root)

    def test_public_reference_json_requires_the_exact_reviewed_content(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); init(root)
            name = 'backend/src/watchlist/directory.json'
            data = b'[["NASDAQ","SYNTH","Synthetic issuer","USD",""]]'
            write(root, name, data)
            with patch.object(sync, 'APPROVED_PUBLIC_JSON', {name: sync.digest(data)}):
                self.assertEqual(sync.source_files(root), {name: data})
                write(root, name, b'{"account":"private data"}')
                with self.assertRaises(sync.Stop): sync.source_files(root)
                with self.assertRaises(sync.Stop): sync.inspect_files({name: b'changed'}, set())

    def test_new_executable_script_preserves_its_mode(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); init(root)
            files = {'scripts/check.sh': b'#!/bin/sh\nexit 0\n'}
            modes = {'scripts/check.sh': True}
            sync.mirror(root, files, modes)
            sync.stage_exact(root, files, modes)
            self.assertTrue(git(root, 'ls-files', '--stage').startswith(b'100755'))

    def test_account_values_in_docs_fail_without_echoing_value(self):
        files = fixture(); account = 'U' + '1234567'
        files['README.md'] = ('account: ' + account).encode()
        with self.assertRaises(sync.Stop) as error: sync.inspect_files(files, set())
        self.assertNotIn(account, str(error.exception))
        files['README.md'] = b'Profit: 98765.4321'
        with self.assertRaises(sync.Stop): sync.inspect_files(files, {'98765.4321'})

    def test_workflow_and_npm_deployment_hooks_stop_export(self):
        for name, data in [('.github/workflows/deploy.yml', b'on: push'),
                           ('.github/workflows/ci.yml', sync.CI.replace('npm run build', 'npm run deploy').encode()),
                           ('package.json', json.dumps({'scripts': {**sync.CHECK_SCRIPTS, 'postbuild': 'wrangler deploy'}}).encode())]:
            files = fixture(); files[name] = data
            with self.subTest(name=name), self.assertRaises(sync.Stop): sync.inspect_files(files, set())

    def test_changed_images_and_embedded_screenshots_stop_export(self):
        for name, data in [('frontend/public/brand/fomo.png', b'new image'),
                           ('public/image.svg', b'<image href="data:' + b'image/png;base64,AAAA"/>')]:
            files = fixture(); files[name] = data
            with self.subTest(name=name), self.assertRaises(sync.Stop): sync.inspect_files(files, set())

    def test_exact_staging_handles_deletions_without_generated_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); init(root)
            write(root, 'README.md', 'old'); write(root, 'old.ts', 'old')
            git(root, 'add', '.'); git(root, 'commit', '-m', 'base')
            files = {'README.md': b'new'}
            sync.mirror(root, files); write(root, 'generated.json', 'must not upload')
            sync.stage_exact(root, files)
            self.assertEqual(git(root, 'ls-files').decode().splitlines(), ['README.md'])
            write(root, 'README.md', 'changed during build')
            with self.assertRaises(sync.Stop): sync.stage_exact(root, files)


class SyncIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.source = self.base / 'source'; self.remote = self.base / 'remote'
        for root in (self.source, self.remote):
            init(root)
            for name, data in fixture().items(): write(root, name, data)
            git(root, 'add', '.'); git(root, 'commit', '-m', 'base')
        git(self.remote, 'config', 'receive.denyCurrentBranch', 'updateInstead')
        self.safe = git(self.remote, 'rev-parse', 'HEAD').decode().strip()
        self.local_head = git(self.source, 'rev-parse', 'HEAD')
        write(self.source, 'README.md', 'updated source\n')
        write(self.source, 'private/tools/gitleaks', 'mock scanner')
        (self.source / 'node_modules').mkdir()
        self.real_command = sync.command
        self.fail = None; self.mutate = False; self.private = False; self.calls = []
        self.login = sync.REPOSITORY.split('/')[0]
        self.collaborators = []; self.keys = []; self.invitations = []
        self.workflow = {'default_workflow_permissions': 'read', 'can_approve_pull_request_reviews': False}
        self.change_access_before_push = False

    def tearDown(self):
        self.temp.cleanup()

    def command(self, args, cwd, **kwargs):
        self.calls.append(args)
        if args[:3] == ['gh', 'repo', 'view']:
            return json.dumps({'isPrivate': self.private, 'nameWithOwner': sync.REPOSITORY}).encode()
        if args[:2] == ['gh', 'api']:
            if args[2] == 'user': return self.login.encode()
            if args[-1].endswith('/actions/permissions/workflow'): return json.dumps(self.workflow).encode()
            endpoint = args[-1].split('?')[0].rsplit('/', 1)[-1]
            return json.dumps([getattr(self, endpoint)]).encode()
        if args[:3] == ['gh', 'repo', 'clone']:
            return self.real_command(['git', 'clone', str(self.remote), args[4]], cwd, **kwargs)
        if 'gitleaks' in args[0]:
            if self.fail == 'scan': raise sync.Stop('scanner failed')
            return b''
        if args[0] in ('npm', 'python3'):
            if self.fail == 'tests': raise sync.Stop('tests failed')
            if self.mutate and args == ['npm', 'run', 'build']: write(self.source, 'README.md', 'concurrent change')
            if self.change_access_before_push and args == ['npm', 'run', 'build']: self.keys = [{'read_only': False}]
            return b''
        return self.real_command(args, cwd, **kwargs)

    def run_sync(self, *args):
        with patch.object(sync, 'ROOT', self.source), patch.object(sync, 'SAFE_ROOT', self.safe), patch.object(sync, 'command', self.command), patch.object(sync.shutil, 'which', return_value=None), contextlib.redirect_stdout(io.StringIO()):
            sync.main(list(args))

    def test_default_checks_never_push(self):
        self.run_sync()
        self.assertEqual(git(self.remote, 'rev-parse', 'HEAD').decode().strip(), self.safe)
        self.assertFalse(any('push' in call for call in self.calls))

    def test_push_uses_remote_history_and_leaves_source_git_untouched(self):
        self.run_sync('--push')
        self.assertEqual(git(self.remote, 'rev-parse', 'HEAD^').decode().strip(), self.safe)
        self.assertEqual(git(self.source, 'rev-parse', 'HEAD'), self.local_head)
        self.assertEqual(git(self.source, 'remote'), b'')
        self.assertEqual(git(self.remote, 'show', 'HEAD:README.md'), b'updated source\n')
        self.assertEqual(git(self.remote, 'ls-tree', '-r', '--name-only', 'HEAD', 'private'), b'')
        self.run_sync()  # The saved receipt permits the next sync without resetting history.

    def test_scan_test_and_concurrent_edit_failures_never_push(self):
        for failure in ('scan', 'tests', 'concurrent'):
            self.fail = failure; self.mutate = failure == 'concurrent'; self.calls = []
            with self.subTest(failure=failure), self.assertRaises(sync.Stop): self.run_sync('--push')
            self.assertFalse(any('push' in call for call in self.calls))

    def test_unexpected_visibility_and_remote_updates_stop(self):
        self.private = True
        with self.assertRaises(sync.Stop): self.run_sync('--push')
        self.private = False
        write(self.remote, 'README.md', 'remote work'); git(self.remote, 'add', '.'); git(self.remote, 'commit', '-m', 'remote update')
        with self.assertRaises(sync.Stop): self.run_sync('--push')
        self.assertFalse(any('push' in call for call in self.calls))

    def test_non_owner_and_additional_writers_stop(self):
        cases = [('login', 'someone-else'),
                 ('collaborators', [{'login': 'someone-else', 'permissions': {'push': True}}]),
                 ('keys', [{'read_only': False}]),
                 ('invitations', [{'permissions': 'write'}]),
                 ('workflow', {'default_workflow_permissions': 'write', 'can_approve_pull_request_reviews': False})]
        for field, value in cases:
            previous = getattr(self, field); setattr(self, field, value)
            with self.subTest(field=field), self.assertRaises(sync.Stop): self.run_sync('--push')
            setattr(self, field, previous)
        self.assertFalse(any('push' in call for call in self.calls))

    def test_access_is_rechecked_before_push(self):
        self.change_access_before_push = True
        with self.assertRaises(sync.Stop): self.run_sync('--push')
        self.assertFalse(any('push' in call for call in self.calls))


if __name__ == '__main__':
    unittest.main()
