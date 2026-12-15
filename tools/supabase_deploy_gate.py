"""Verify deployed SQL and live catalogs before static publication.

A stale committed receipt is a baseline for deriving the reviewed upgrade, not
proof that Production still lacks it. The Supabase CLI owns authentication.
No migration is applied and no tracked receipt/schema is rewritten here.
"""
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.parse import parse_qsl, urlsplit

from supabase_postflight import (ROOT, build_fingerprint, canonical, connector_capture,
                                release_gate, verify_evidence, require_release_migrations)
from supabase_capture_query import query_statement
from supabase_migration_manifest import manifest as local_manifest, verify_server_manifest


def saved_pooler_path():
    """Reuse the operator's existing DPAPI-protected, machine-local Netunim URL."""
    if os.name != 'nt' or not os.environ.get('LOCALAPPDATA'):
        return None
    path = Path(os.environ['LOCALAPPDATA'])/'SupabaseCredentials'/'netunim.dburl'
    return path if path.is_file() else None


def validate_pooler_url(value, project_id):
    # The capture SQL embeds the expected project ID. Therefore the transport
    # must also be pinned to that project, not merely any PostgreSQL database.
    # Disallow query parameters that could override host/user/database/port.
    try:
        uri = urlsplit(value)
        options = parse_qsl(uri.query, keep_blank_values=True, strict_parsing=True)
        valid = (not any(c.isspace() or ord(c) < 32 for c in value)
                 and uri.scheme in ('postgres', 'postgresql')
                 and uri.username == 'postgres.' + project_id
                 and bool(uri.password) and uri.password not in ('[YOUR-PASSWORD]', '[YOUR-DATABASE-PASSWORD]')
                 and uri.port == 5432 and uri.path == '/postgres' and not uri.fragment
                 and re.fullmatch(r'aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com', uri.hostname or '')
                 and len(options) <= 1
                 and all(k == 'sslmode' and v in ('require', 'verify-ca', 'verify-full') for k, v in options))
    except ValueError:
        valid = False
    if not valid:
        raise SystemExit('FAIL: saved Session Pooler URL does not match the configured Production project. No site uploaded.')
    return value


def saved_pooler_url(target):
    path = saved_pooler_path()
    if path is None:
        return None
    # ConvertFrom-SecureString without an explicit key uses Windows DPAPI.
    # Decrypt via the same OS mechanism, without writing plaintext to disk,
    # shell history, the repository or terminal output. The CLI receives the
    # URL only as a process argument, exactly as the operator's migration wrapper.
    powershell = shutil.which('powershell.exe')
    if not powershell:
        raise SystemExit('FAIL: Windows PowerShell is required to read the saved Netunim connection. No site uploaded.')
    script = ("$ErrorActionPreference = 'Stop'; "
              "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); "
              "$p = Join-Path $env:LOCALAPPDATA 'SupabaseCredentials\\netunim.dburl'; "
              "$s = (Get-Content -LiteralPath $p -Raw).Trim() | ConvertTo-SecureString; "
              "[Console]::Write([System.Net.NetworkCredential]::new('', $s).Password)")
    try:
        result = subprocess.run([powershell, '-NoProfile', '-NonInteractive', '-Command', script],
                                cwd=ROOT, stdin=subprocess.DEVNULL, capture_output=True,
                                encoding='utf8', timeout=20)
    except (OSError, UnicodeError, subprocess.TimeoutExpired):
        raise SystemExit('FAIL: unable to read the saved encrypted Netunim connection. No site uploaded.') from None
    if result.returncode:
        raise SystemExit('FAIL: unable to read the saved encrypted Netunim connection. No site uploaded.')
    return validate_pooler_url(result.stdout, target['project_id'])


def live_source():
    if os.environ.get('NETUNIM_SUPABASE_CAPTURE'):
        return 'capture'
    if os.environ.get('PGSERVICE') or all(os.environ.get(k) for k in ('PGHOST', 'PGDATABASE', 'PGUSER')):
        return 'postgres'
    if saved_pooler_path() is not None or shutil.which('supabase'):
        return 'cli'
    return None


def capture_live(target, directory, source):
    if source == 'capture':
        return Path(os.environ['NETUNIM_SUPABASE_CAPTURE'])
    sql = query_statement()
    pooler_url = None
    if source == 'postgres':
        command = ['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1']
        select_sql = sql.strip().removesuffix(';')
        input_sql = 'BEGIN READ ONLY;\nselect row_to_json(capture_row) from ('+select_sql+') capture_row;\nROLLBACK;'
    else:
        path = directory/'catalog.sql'
        path.write_text(sql, encoding='utf8')
        # v3 defaults to the local stack and requires consent for remote SQL
        # unless --read-only enforces a read-only query. Pin Production explicitly.
        # --agent=no avoids an agent-specific JSON warning envelope.
        pooler_url = saved_pooler_url(target)
        if pooler_url:
            print('Using saved Netunim Session Pooler (IPv4) for read-only verification.', flush=True)
        remote = pooler_url or target['project_id']
        command = [shutil.which('supabase') or 'supabase', 'db', 'query',
                   '--file', str(path), '--output', 'json', '--read-only',
                   '--agent=no', '--remote=' + remote]
        input_sql = None
    try:
        result = subprocess.run(command, cwd=ROOT, input=input_sql, stdin=subprocess.DEVNULL if input_sql is None else None,
                                env={**os.environ, 'PGCLIENTENCODING': 'UTF8', 'PGCONNECT_TIMEOUT': '10'},
                                encoding='utf8', capture_output=True, timeout=120)
    except (OSError, UnicodeError, subprocess.TimeoutExpired):
        raise SystemExit('FAIL: live Supabase catalog read unavailable/timed out. No site uploaded.') from None
    if result.returncode:
        # CLI diagnostics may include connection details; never echo them or tokens.
        if pooler_url:
            raise SystemExit('FAIL: read-only catalog query through the saved Netunim Session Pooler failed. '
                             'No site uploaded. CLI diagnostics withheld to protect credentials.')
        raise SystemExit('FAIL: live Supabase catalog read failed. Check connectivity and supabase login; '
                         'Supabase CLI v3 must support db query --read-only --remote=<project> '
                         '--file --output json. No site uploaded.')
    try:
        payload = json.loads(result.stdout)
        rows = payload.get('rows') if isinstance(payload, dict) and 'inventory' not in payload else payload
        if isinstance(rows, list):
            if len(rows) != 1:
                raise ValueError('expected one catalog row')
            rows = rows[0]
        if not isinstance(rows, dict) or not all(k in rows for k in ('inventory', 'manifest', 'migrations', 'captured_at', 'project_id', 'build_fingerprint')):
            raise ValueError('incomplete capture')
    except (ValueError, TypeError) as error:
        raise SystemExit('FAIL: Supabase returned an incomplete/unrecognized catalog response. No site uploaded.') from error
    path = directory/'capture.json'
    path.write_text(json.dumps(rows, ensure_ascii=False), encoding='utf8')
    return path


def expected_upgrade(target, reviewed_manifest):
    # Imported only for pending releases: ordinary static deployments need no
    # local PostgreSQL installation and never run the repository test suite.
    from supabase_candidate_schema import (validate_authenticated_receipt,
                                          migration_files_for_deployed_prefix,
                                          replay_upgrade_candidate)
    receipt = json.loads((ROOT/'supabase'/target['deployment_receipt']).read_text(encoding='utf8'))
    pending = validate_authenticated_receipt(target, receipt, reviewed_manifest)
    expected = json.loads((ROOT/'supabase'/target['schema_snapshot']).read_text(encoding='utf8'))
    if pending:
        print('Verifying the reviewed database upgrade against the authenticated baseline...', flush=True)
        prefix, suffix, _ = migration_files_for_deployed_prefix(receipt['migration_manifest'], reviewed_manifest)
        expected = replay_upgrade_candidate(prefix, suffix, expected)
    return expected


def verify():
    target = json.loads((ROOT/'supabase/postflight-target.json').read_text(encoding='utf8'))
    reviewed = json.loads((ROOT/'supabase'/target['manifest_snapshot']).read_text(encoding='utf8'))
    if local_manifest() != reviewed:
        raise SystemExit('FAIL: local migration files differ from reviewed SQL hashes; no deploy allowed.')
    require_release_migrations(target, reviewed)
    source = live_source()
    if source is None:
        try:
            release_gate(target)
        except SystemExit as error:
            raise SystemExit('FAIL: database release needs live verification. Install the Supabase CLI and run supabase login once, '
                             'or configure PostgreSQL access/a fresh connector capture. Then rerun deployment; '
                             'do not reapply a migration just because the saved receipt is old.\n'+str(error)) from error
        return
    fingerprint = build_fingerprint()
    print('Checking live Supabase migration SQL and application schema...', flush=True)
    with tempfile.TemporaryDirectory(prefix='netunim-supabase-deploy-') as directory:
        capture = capture_live(target, Path(directory), source)
        actual, history, server_manifest = connector_capture(capture, target)
        # Check the live ledger FIRST. A missing/edited migration is diagnosed
        # before spending time replaying an expected schema locally.
        wanted_history = json.loads((ROOT/'supabase'/target['migration_snapshot']).read_text(encoding='utf8'))['migrations']
        require_release_migrations(target, history)
        if canonical(history) != canonical(wanted_history):
            raise SystemExit('FAIL: live migration history differs from the reviewed code. Apply the missing reviewed migrations; no site uploaded.')
        try:
            verify_server_manifest(server_manifest, reviewed)
        except (ValueError, OSError) as error:
            raise SystemExit('FAIL: live migration SQL differs from the reviewed code. '+str(error)) from error
        expected = expected_upgrade(target, reviewed)
        verify_evidence(target, expected, actual, history, server_manifest)
        if connector_capture(capture, target) != (actual, history, server_manifest) or build_fingerprint() != fingerprint:
            raise SystemExit('FAIL: release/capture changed during verification; retry. No site uploaded.')
    print('PASS: live Production matches this code, including reviewed migrations. Static deployment is allowed.')


if __name__ == '__main__':
    verify()
