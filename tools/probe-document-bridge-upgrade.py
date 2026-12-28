"""Run owned historical Bridge listeners on a disposable loopback port."""
import argparse
import hashlib
import http.client
import json
from io import BytesIO
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
import zipfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path)
parser.add_argument('--from-revision', help='Test one pinned existing runtime instead of repeating the historical chain')
args = parser.parse_args()
if os.name != 'nt':
    parser.error('This opt-in native listener probe requires Windows.')
if not __debug__:
    parser.error('Run without Python optimization so ownership assertions remain active.')
ROOT = Path(__file__).resolve().parents[1]
(ROOT / '.work').mkdir(exist_ok=True)
output = args.output or ROOT / '.work/native-upgrade-evidence.json'
SOURCE = ROOT / 'netunim-orders/document-bridge'
PREFIX = 'netunim-orders/document-bridge/'
HISTORY = [('38', 'cbe8f80a0fecf7644ff35a4e08cdff0ddca037a5'),
           ('39', '530ea4832d094d84b5ffd3e9718e355fbf5f2cef'),
           ('40', 'b062c1cccbc77ade2b2dc2cca5cb053621bf66db')]
report = {'kind': 'isolated-native-listener-upgrade', 'stages': [],
          'installerExecuted': False, 'providersUsed': False}
children = []

def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)

def sha(data):
    return hashlib.sha256(data).hexdigest()

with tempfile.TemporaryDirectory(prefix='bridge-upgrade-', dir=ROOT / '.work') as folder:
    app = Path(folder).resolve()
    assert app.parent == (ROOT / '.work').resolve()
    with socket.socket() as reserved:
        reserved.bind(('127.0.0.1', 0))
        port = reserved.getsockname()[1]
    report['disposablePort'] = port
    executables = {}
    pointer = app / 'node-runtime.txt'

    def prepare_node(runtime, lib, revision):
        version = re.search(rb"BRIDGE_NODE_VERSION='([0-9.]+)'", lib).group(1).decode()
        expected = re.search(rb"BRIDGE_NODE_WIN_X64_SHA256='([a-f0-9]{64})'", lib).group(1).decode()
        archive_root = f'node-v{version}-win-x64'
        private = app / f'{archive_root}-20261022-000000-1-1234abcd'
        executable = private / 'node.exe'
        if not executable.exists():
            archive_name = archive_root + '.zip'
            data = git('show', revision + ':' + PREFIX + archive_name) if revision else (SOURCE / archive_name).read_bytes()
            with zipfile.ZipFile(BytesIO(data)) as archive:
                binary = archive.read(archive_root + '/node.exe')
            assert sha(binary) == expected
            private.mkdir()
            executable.write_bytes(binary)
        assert sha(executable.read_bytes()) == expected
        executables[runtime] = executable
        return version, expected

    def select_node(runtime):
        pointer.write_text(executables[runtime].parent.name, encoding='utf8')

    fake_es = app / 'not-everything.exe'
    env = {**os.environ, 'NETUNIM_DOCUMENT_BRIDGE_HOME': str(app),
           'NETUNIM_EVERYTHING_ES_PATH': str(fake_es), 'NETUNIM_EVERYTHING_EXE_PATH': str(fake_es)}
    report['portSubstitution'] = 'Only the disposable lib.mjs BRIDGE_PORT was changed.'
    report['currentSource'] = git('rev-parse', 'HEAD').decode().strip()
    report['dirty'] = bool(git('status', '--porcelain').strip())

    def request():
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        try:
            connection.request('GET', '/health', headers={'Connection': 'close'})
            response = connection.getresponse()
            assert response.status == 200
            return json.loads(response.read())
        finally:
            connection.close()

    def command(runtime, *args, success=True):
        result = subprocess.run([str(executables[runtime]), str(runtime / 'server.mjs'), *args],
                                env=env, cwd=app, capture_output=True, timeout=20,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        if success:
            log = app / 'bridge.log'
            fatal = re.findall(r'FATAL code=([A-Z_]+)', log.read_text(encoding='utf8'))[-1:] if log.exists() else []
            assert result.returncode == 0, (args, result.stderr.decode('utf8', errors='replace'), fatal)
        else:
            assert result.returncode != 0
            assert any(message in result.stderr for message in (
                b'HEALTHCHECK_FAILED', b'health check failed', b'did not respond on the local port',
                b'An older instance may still be running',
            )), result.stderr.decode('utf8', errors='replace')
        return result.returncode

    def start(runtime):
        child = subprocess.Popen([str(executables[runtime]), str(runtime / 'server.mjs')],
                                 env=env, cwd=app, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
        children.append(child)
        deadline = time.monotonic() + 10
        while True:
            try:
                health = request()
                break
            except OSError:
                if child.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError('owned Bridge did not become ready')
                time.sleep(.025)
        assert health['pid'] == child.pid
        assert health['service'] == 'netunim-orders-document-bridge'
        return child, health

    previous = None
    token_digest = None
    try:
        current_version = re.search(r'BRIDGE_VERSION=(\d+);', (SOURCE / 'lib.mjs').read_text(encoding='utf8')).group(1)
        history = HISTORY
        if args.from_revision:
            revision = git('rev-parse', '--verify', args.from_revision + '^{commit}').decode().strip()
            old_lib = git('show', revision + ':' + PREFIX + 'lib.mjs').decode('utf8')
            old_version = re.search(r'BRIDGE_VERSION=(\d+);', old_lib).group(1)
            assert int(old_version) <= int(current_version), 'baseline must not be newer than the candidate'
            history = [(old_version, revision)]
        for index, (version, revision) in enumerate([*history, (current_version, None)]):
            runtime = app / f'app-v{version}-{index}'
            runtime.mkdir()
            if revision:
                names = git('ls-tree', '--name-only', revision + ':' + PREFIX.rstrip('/')).decode().splitlines()
                sources = {name: git('show', revision + ':' + PREFIX + name)
                           for name in names if name.endswith('.mjs')}
            else:
                sources = {path.name: path.read_bytes() for path in SOURCE.glob('*.mjs')}
            original_lib = sources['lib.mjs']
            assert f'BRIDGE_VERSION={version};'.encode() in original_lib
            node_version, node_sha = prepare_node(runtime, original_lib, revision)
            select_node(runtime)
            if not fake_es.exists():
                shutil.copyfile(executables[runtime], fake_es)
            assert original_lib.count(b'BRIDGE_PORT=8766;') == 1
            sources['lib.mjs'] = original_lib.replace(b'BRIDGE_PORT=8766;', f'BRIDGE_PORT={port};'.encode())
            for name, data in sources.items():
                (runtime / name).write_bytes(data)
            if revision is None or b'installation-id.txt' in sources['server.mjs']:
                installation_id = secrets.token_hex(16)
                (runtime / 'installation-id.txt').write_text(installation_id, encoding='ascii')
            stage = {'version': int(version), 'revision': revision or report['currentSource'],
                     'nodeVersion': node_version, 'privateNodeSha256': node_sha,
                     'originalLibSha256': sha(original_lib), 'modules': len(sources),
                     'stagedModulesSha256': sha(b''.join(name.encode()+b'\0'+sources[name] for name in sorted(sources)))}
            command(runtime, '--init')
            current_digest = sha((app / 'bridge-token.txt').read_bytes())
            if token_digest is None:
                token_digest = current_digest
            assert current_digest == token_digest
            config_digest = sha((app / 'config.json').read_bytes())
            if previous:
                # Check the owned listener immediately before invoking the real
                # replacement CLI. No command ever targets the installed port.
                assert request()['pid'] == previous.pid
                stage['previousListenerRejected'] = command(runtime, '--check-running', success=False) != 0
                command(runtime, '--stop-existing')
                previous.communicate(timeout=10)
                assert previous.returncode == 0
                stage['oldOwnedProcessExitedCleanly'] = True
            child, health = start(runtime)
            assert health['version'] == int(version)
            if revision is None:
                assert health['pairingProtocol'] == 1
                assert health['installationId'] == installation_id
                command(runtime, '--check-running')
                stage['installationVerified'] = True
            else:
                rollback_runtime = runtime
                rollback_version = health['version']
            assert sha((app / 'bridge-token.txt').read_bytes()) == token_digest
            assert sha((app / 'config.json').read_bytes()) == config_digest
            stage.update({'listenerHealthy': True, 'tokenPreserved': True, 'configurationPreserved': True})
            report['stages'].append(stage)
            previous = child
        assert request()['pid'] == previous.pid
        command(runtime, '--stop-existing')
        previous.communicate(timeout=10)
        assert previous.returncode == 0

        # Reopen the previous runtime against the same disposable data root.
        registry_before = {file.name: sha(file.read_bytes()) for file in (app / 'pairing-v1').glob('*') if file.is_file()}
        select_node(rollback_runtime)
        restored, health = start(rollback_runtime)
        assert health['version'] == rollback_version
        assert sha((app / 'bridge-token.txt').read_bytes()) == token_digest
        assert sha((app / 'config.json').read_bytes()) == config_digest
        command(rollback_runtime, '--stop-existing')
        restored.communicate(timeout=10)
        assert restored.returncode == 0
        assert {file.name: sha(file.read_bytes()) for file in (app / 'pairing-v1').glob('*') if file.is_file()} == registry_before
        report['rollback'] = {'version': rollback_version, 'tokenPreserved': True,
                              'configurationPreserved': True, 'pairingRegistryPreserved': True}
        report['finalShutdownClean'] = True
    finally:
        for child in children:
            if child.poll() is None:
                child.kill()
                child.communicate(timeout=10)
        report['allOwnedProcessesExited'] = all(child.poll() is not None for child in children)
        output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')
print(json.dumps(report, indent=2))
