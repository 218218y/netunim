"""Exercise automatic live release verification without touching Production."""
import copy
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import supabase_capture_query as capture_sql
import supabase_deploy_gate as gate


class SupabaseDeployGateContracts(unittest.TestCase):
    def setUp(self):
        # The contract suite must never read a developer's real DPAPI secret.
        path_mock = patch.object(gate, 'saved_pooler_path', return_value=None)
        path_mock.start()
        self.addCleanup(path_mock.stop)
        self.target = json.loads((gate.ROOT/'supabase/postflight-target.json').read_text(encoding='utf8'))
        self.expected = json.loads((gate.ROOT/'supabase'/self.target['schema_snapshot']).read_text(encoding='utf8'))
        self.history = json.loads((gate.ROOT/'supabase'/self.target['migration_snapshot']).read_text(encoding='utf8'))['migrations']
        self.manifest = gate.local_manifest()

    def verify_with(self, *, actual=None, history=None, manifest=None, fingerprint='stable'):
        actual = self.expected if actual is None else actual
        history = self.history if history is None else history
        manifest = self.manifest if manifest is None else manifest
        with patch.object(gate, 'live_source', return_value='cli'), \
             patch.object(gate, 'capture_live', return_value=Path('synthetic-capture')), \
             patch.object(gate, 'connector_capture', return_value=(actual, history, manifest)), \
             patch.object(gate, 'expected_upgrade', return_value=self.expected) as candidate, \
             patch.object(gate, 'build_fingerprint', side_effect=['stable', fingerprint]), \
             patch.object(gate, 'release_gate') as offline:
            gate.verify()
            self.assertEqual(candidate.call_count, 1)
            offline.assert_not_called()

    def test_matching_live_database_passes_even_with_old_committed_receipt(self):
        tracked = [gate.ROOT/'supabase'/self.target[k] for k in ('schema_snapshot', 'deployment_receipt')]
        before = [p.read_bytes() for p in tracked]
        self.verify_with()
        self.assertEqual([p.read_bytes() for p in tracked], before, 'Fast verification must keep the CI-verified checkout clean')

    def test_all_bank_authority_migrations_are_explicit_release_prerequisites(self):
        required = self.target['required_migrations']
        self.assertEqual(required, [
            {'version': '20261016120000', 'name': 'bank_transaction_status_authority'},
            {'version': '20261016130000', 'name': 'bank_business_evidence_authority'},
            {'version': '20261016140000', 'name': 'bank_snapshot_temporal_authority'},
            {'version': '20261018120000', 'name': 'check_bank_refresh'},
            {'version': '20261018121000', 'name': 'morning_check_registration'},
            {'version': '20261019041407', 'name': 'tax_calculator'},
            {'version': '20261019064633', 'name': 'tax_arnona_assessment_income'},
            {'version': '20261019110000', 'name': 'tax_insurance_advances'},
        ])
        for row in required:
            for ledger in (self.history, self.manifest):
                gate.require_release_migrations(self.target, ledger)
                missing = [item for item in ledger if item['version'] != row['version']]
                renamed = [dict(item, name='wrong_guard') if item['version'] == row['version'] else item for item in ledger]
                for bad in (missing, renamed, ledger+[row]):
                    with self.subTest(row=row, ledger=bad[-1]), self.assertRaisesRegex(SystemExit, row['version']+'_'+row['name']):
                        gate.require_release_migrations(self.target, bad)

    def test_missing_authority_guard_is_named_before_schema_replay(self):
        for row in self.target['required_migrations']:
            history = [item for item in self.history if item['version'] != row['version']]
            with patch.object(gate, 'live_source', return_value='cli'), \
                 patch.object(gate, 'capture_live', return_value=Path('synthetic-capture')), \
                 patch.object(gate, 'connector_capture', return_value=(self.expected, history, self.manifest)), \
                 patch.object(gate, 'expected_upgrade') as candidate:
                with self.assertRaisesRegex(SystemExit, row['version']+'_'+row['name']):
                    gate.verify()
                candidate.assert_not_called()

    def test_recorded_bank_observation_matches_reviewed_sql_without_claiming_full_postflight(self):
        observation = json.loads((gate.ROOT/'tests/fixtures/bank-authority-production-20261016.json').read_text(encoding='utf8'))
        self.assertEqual(observation['project_id'], self.target['project_id'])
        self.assertIn('not a replacement', observation['limitations'][0])
        # This historical read-only observation covers the two earlier migrations.
        wanted = [row for row in self.manifest if row['version'] in {item['version'] for item in observation['migrations']}]
        self.assertEqual(len(gate.verify_server_manifest(observation['migrations'], wanted)), 2)
        bodies = {}
        for row in wanted:
            path = gate.ROOT/'supabase/migrations'/(row['version']+'_'+row['name']+'.sql')
            for match in re.finditer(r'create (?:or replace )?function ([a-z_]+)\.([a-z_0-9]+)\([\s\S]*?as \$function\$([\s\S]*?)\$function\$', path.read_text(encoding='utf8')):
                bodies[match[1]+'.'+match[2]] = hashlib.sha256(match[3].encode()).hexdigest()
        self.assertEqual({row['schema']+'.'+row['name']: row['body_sha256'] for row in observation['functions']}, bodies)
        self.assertEqual(len(bodies), 8)

    def test_real_live_differences_never_fall_back_to_an_old_receipt(self):
        actual = copy.deepcopy(self.expected)
        actual['functions'][0]['definition'] += '\n-- unexpected live change'
        changed_manifest = copy.deepcopy(self.manifest)
        changed_manifest[-1]['sha256'] = '0'*64
        bad_jobs = copy.deepcopy(self.expected)
        bad_jobs['operations']['jobs'] = []
        for kw in ({'actual': actual}, {'actual': bad_jobs}, {'history': self.history[:-1]},
                   {'manifest': changed_manifest}, {'fingerprint': 'edited during verification'}):
            with self.subTest(kw=list(kw)), self.assertRaises(SystemExit):
                self.verify_with(**kw)

    def test_no_live_access_only_allows_an_already_authenticated_current_receipt(self):
        with patch.object(gate, 'live_source', return_value=None), patch.object(gate, 'release_gate') as offline:
            gate.verify();offline.assert_called_once_with(self.target)
            offline.side_effect = SystemExit('old receipt')
            with self.assertRaisesRegex(SystemExit, 'supabase login once'):
                gate.verify()

    def test_explicit_capture_and_pg_take_precedence_over_cli(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(gate.shutil, 'which', return_value='/supabase'):
            self.assertEqual(gate.live_source(), 'cli')
            os.environ['PGSERVICE'] = 'production'
            self.assertEqual(gate.live_source(), 'postgres')
            os.environ['NETUNIM_SUPABASE_CAPTURE'] = '/capture.json'
            self.assertEqual(gate.live_source(), 'capture')

    def test_cli_v3_uses_pinned_remote_and_enforced_read_only_query(self):
        row = dict(inventory={}, migrations=[], manifest=[], project_id=self.target['project_id'], captured_at='now', build_fingerprint='fp')
        with tempfile.TemporaryDirectory() as directory, patch.object(gate.subprocess, 'run') as run:
            run.return_value = subprocess.CompletedProcess([], 0, json.dumps({'rows':[row]}), '')
            path = gate.capture_live(self.target, Path(directory), 'cli')
            self.assertEqual(json.loads(path.read_text(encoding='utf8')), row)
            command = run.call_args.args[0]
            self.assertIn('--remote=' + self.target['project_id'], command)
            self.assertIn('--read-only', command)
            self.assertIn('--agent=no', command)
            self.assertNotIn('--yes', command, 'A read-only query must not grant remote mutation consent')
            self.assertNotIn('--linked', command)
            self.assertNotIn('--project-ref', command)
            sql = Path(command[command.index('--file')+1]).read_text(encoding='utf8')
            self.assertRegex(sql, r'(?m)^with ns as \(')
            self.assertEqual(sql, capture_sql.query_statement())
            self.assertNotIn('BEGIN READ ONLY', sql)
            self.assertNotIn('ROLLBACK;', sql)
            self.assertEqual(run.call_args.kwargs['stdin'], subprocess.DEVNULL)
            run.return_value = subprocess.CompletedProcess([], 1, '', 'SECRET_MUST_NOT_APPEAR')
            with self.assertRaises(SystemExit) as failure:
                gate.capture_live(self.target, Path(directory), 'cli')
            self.assertNotIn('SECRET_MUST_NOT_APPEAR', str(failure.exception))

    def test_saved_pooler_is_pinned_to_production_and_read_only(self):
        url = f"postgresql://postgres.{self.target['project_id']}:synthetic%40password@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres"
        row = dict(inventory={}, migrations=[], manifest=[], project_id=self.target['project_id'], captured_at='now', build_fingerprint='fp')
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(gate, 'saved_pooler_path', return_value=Path('synthetic.dburl')), \
             patch.object(gate.shutil, 'which', side_effect=lambda name: name), \
             patch.object(gate.subprocess, 'run') as run:
            run.side_effect = [subprocess.CompletedProcess([], 0, url, ''),
                               subprocess.CompletedProcess([], 0, json.dumps({'rows': [row]}), '')]
            path = gate.capture_live(self.target, Path(directory), 'cli')
            self.assertEqual(json.loads(path.read_text(encoding='utf8')), row)
            decrypt, query = run.call_args_list
            self.assertIn('ConvertTo-SecureString', decrypt.args[0][-1])
            self.assertIn('--remote=' + url, query.args[0])
            self.assertNotIn('--remote=' + self.target['project_id'], query.args[0])
            self.assertIn('--read-only', query.args[0])
            self.assertNotIn('--yes', query.args[0])
            self.assertNotIn(url, path.read_text(encoding='utf8'))

    def test_wrong_or_unsafe_pooler_is_rejected_without_connecting(self):
        url = f"postgresql://postgres.{self.target['project_id']}:synthetic-secret@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres"
        invalid = [url.replace(self.target['project_id'], 'wrongproject'),
                   url.replace(':5432', ':6543'), url.replace('.pooler.supabase.com', '.example.org'),
                   url.replace('/postgres', '/other'), url+'?host=example.org',
                   url+'?user=wrong', url+'?sslmode=disable', url+'#fragment']
        for bad in invalid:
            with self.subTest(case=invalid.index(bad)), tempfile.TemporaryDirectory() as directory, \
                 patch.object(gate, 'saved_pooler_path', return_value=Path('synthetic.dburl')), \
                 patch.object(gate.shutil, 'which', return_value='powershell.exe'), \
                 patch.object(gate.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, bad, '')) as run:
                with self.assertRaisesRegex(SystemExit, 'does not match') as failure:
                    gate.capture_live(self.target, Path(directory), 'cli')
                self.assertEqual(run.call_count, 1)
                self.assertNotIn('synthetic-secret', str(failure.exception))
        self.assertEqual(gate.validate_pooler_url(url+'?sslmode=require', self.target['project_id']), url+'?sslmode=require')

    def test_unreadable_saved_connection_never_falls_back_to_other_account(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(gate, 'saved_pooler_path', return_value=Path('synthetic.dburl')), \
             patch.object(gate.shutil, 'which', return_value='powershell.exe'), \
             patch.object(gate.subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, '', 'SECRET_MUST_NOT_APPEAR')) as run:
            with self.assertRaisesRegex(SystemExit, 'unable to read') as failure:
                gate.capture_live(self.target, Path(directory), 'cli')
            self.assertEqual(run.call_count, 1)
            self.assertNotIn('SECRET_MUST_NOT_APPEAR', str(failure.exception))

    def test_cli_rejects_partial_multiple_or_malformed_catalog_rows(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(gate.subprocess, 'run') as run:
            for value in ({'rows':[]}, {'rows':[{},{}]}, {'rows':[{}]}, 'not-json'):
                run.return_value = subprocess.CompletedProcess([], 0, json.dumps(value), '')
                with self.subTest(value=value), self.assertRaises(SystemExit):
                    gate.capture_live(self.target, Path(directory), 'cli')

    def test_operator_capture_still_uses_explicit_read_only_transaction(self):
        wrapped = capture_sql.query()
        self.assertEqual(wrapped, 'BEGIN READ ONLY;\n' + capture_sql.query_statement() + '\nROLLBACK;')

    def test_cli_v3_never_accepts_agent_envelope_as_a_capture(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(gate.subprocess, 'run') as run:
            run.return_value = subprocess.CompletedProcess([], 0, json.dumps({'untrusted_data': {'rows': []}}), '')
            with self.assertRaisesRegex(SystemExit, 'incomplete/unrecognized'):
                gate.capture_live(self.target, Path(directory), 'cli')

    def test_postgres_wraps_the_capture_as_one_json_row(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(gate.subprocess, 'run') as run:
            run.return_value = subprocess.CompletedProcess([], 1, '', '')
            with self.assertRaises(SystemExit): gate.capture_live(self.target, Path(directory), 'postgres')
            sql = run.call_args.kwargs['input']
            self.assertTrue(sql.startswith('BEGIN READ ONLY;'))
            self.assertIn('select row_to_json(capture_row)', sql)
            self.assertEqual(sql.count('BEGIN READ ONLY;'), 1)
            self.assertTrue(sql.endswith('ROLLBACK;'))
