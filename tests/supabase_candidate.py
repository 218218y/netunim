"""Build final migration-chain evidence locally before applying any Production DDL."""
import json
import sys
from isolated_sync_postgres import IsolatedPostgres, ROOT
from supabase_authorization import run as authorization
from morning_schema_contract import assert_morning_schema_contract
from check_bank_reconciliation import run as check_bank_reconciliation
from check_bank_items import run as check_bank_items
from bank_aggregate_cheque_transition import run as bank_aggregate_cheque_transition
from bank_atm_cash_deposit import run as bank_atm_cash_deposit
from bank_instant_credit_name_prefix import run as bank_instant_credit_name_prefix
from check_notification_retention import run as check_notification_retention
from notes_workbook_delete import run as notes_workbook_delete
from checks_upgrade import run as checks_upgrade
from morning_multiple_bank_sources_server import run as morning_multiple_bank_sources

sys.path.insert(0, str(ROOT / 'tools'))
from supabase_candidate_schema import (
    migration_files_for_deployed_prefix,
    replay_upgrade_candidate,
)
from supabase_postflight import drift
from supabase_migration_manifest import manifest as local_manifest


def one_function(inventory, key):
    rows = [row for row in (inventory.get('functions') or [])
            if (row.get('schema'), row.get('name'), row.get('identity')) == key]
    assert len(rows) == 1, f'expected exactly one function {key}, got {len(rows)}'
    return rows[0]


def normalized_sql_text(value):
    # Production may preserve CRLF inside pg_proc.prosrc while pg_get_functiondef()
    # generates its wrapper with LF. Disposable replay reads migration files through
    # Python, which normalizes the same SQL body to LF. Newline style is not SQL
    # semantics and is already normalized by the repository-wide schema drift check.
    return value.replace('\r\n', '\n').replace('\r', '\n')


target = json.loads((ROOT / 'supabase/postflight-target.json').read_text(encoding='utf8'))
reviewed = json.loads((ROOT / 'supabase' / target['schema_snapshot']).read_text(encoding='utf8'))
receipt = json.loads((ROOT / 'supabase' / target['deployment_receipt']).read_text(encoding='utf8'))
reviewed_manifest = local_manifest()
all_files = sorted((ROOT / 'supabase/migrations').glob('*.sql'))

# The planner must remain release-agnostic. Model a receipt ending immediately before
# the newest migration and verify that the exact newest file is selected as the suffix.
if reviewed_manifest:
    synthetic_receipt_manifest = reviewed_manifest[:-1]
    prefix_files, pending_files, pending = migration_files_for_deployed_prefix(
        synthetic_receipt_manifest, reviewed_manifest
    )
    assert [p.name for p in prefix_files] == [
        f"{row['version']}_{row['name']}.sql" for row in reviewed_manifest[:-1]
    ]
    assert [p.name for p in pending_files] == [
        f"{reviewed_manifest[-1]['version']}_{reviewed_manifest[-1]['name']}.sql"
    ]
    assert pending == reviewed_manifest[-1:]

# The authenticated receipt is the authority for where Production currently ends.
# Replaying the exact receipt prefix plus the explicit Production-only historical
# relation must first reproduce the authenticated schema. Only then may the reviewed
# suffix be applied in the same disposable database.
receipt_prefix_files, receipt_pending_files, receipt_pending = migration_files_for_deployed_prefix(
    receipt.get('migration_manifest', []), reviewed_manifest
)
assert len(receipt_prefix_files) + len(receipt_pending_files) == len(all_files)

deployed = replay_upgrade_candidate(receipt_prefix_files, [], reviewed)
prefix_differences = drift(reviewed, deployed)
assert not prefix_differences, prefix_differences
assert_morning_schema_contract(deployed)

candidate = replay_upgrade_candidate(receipt_prefix_files, receipt_pending_files, reviewed)
assert_morning_schema_contract(candidate)
if not receipt_pending:
    differences = drift(reviewed, candidate)
    assert not differences, differences

bank_merge_key = (
    'netunim_internal',
    'merge_bank_transactions',
    'p_account_key text, p_account_role text, p_transactions jsonb',
)
bank_merge = one_function(candidate, bank_merge_key)
reviewed_bank_merge = one_function(reviewed, bank_merge_key)
reviewed_contract = {key: value for key, value in reviewed_bank_merge.items() if key != 'definition'}
candidate_contract = {key: value for key, value in bank_merge.items() if key != 'definition'}
assert candidate_contract == reviewed_contract, \
    'instant-credit migration changed merge function ACL/signature/security metadata'

bank_migration_pending = any(row['name'] == 'bank_instant_credit_reconciliation' for row in receipt_pending)
credit_identity_migration_pending = any(row['name'] == 'bank_credit_settlement_identity' for row in receipt_pending)
cheque_pending_transition_pending = any(row['name'] == 'bank_cheque_deposit_pending_transition' for row in receipt_pending)
pending_date_rollover_pending = any(row['name'] == 'bank_pending_direct_deposit_date_rollover' for row in receipt_pending)
pending_batch_completion_pending = any(row['name'] == 'bank_pending_cheque_batch_completion' for row in receipt_pending)
pending_insert_identity_pending = any(row['name'] == 'bank_merge_inserted_identity' for row in receipt_pending)
name_prefix_pending = any(row['name'] == 'bank_instant_credit_name_prefix' for row in receipt_pending)
sender_account_pending = any(row['name'] == 'bank_transfer_sender_account' for row in receipt_pending)
candidate_definition = normalized_sql_text(bank_merge['definition'])
reviewed_definition = normalized_sql_text(reviewed_bank_merge['definition'])
name_prefix_clause = """              or (
                v_balance is not null and b.balance_after=v_balance
                and v_activity is not null and b.activity_type_code=v_activity
                and b.bank_serial in ('','0')
                and (b.transaction_date at time zone 'Asia/Jerusalem')::date
                  =(v_date at time zone 'Asia/Jerusalem')::date
                and netunim_internal.bank_instant_credit_name_prefix_variant(
                  hints.pending_party_norm,v_party_norm)
              )
"""
atm_sql = (ROOT/'supabase/migrations/20261231010000_bank_atm_cash_deposit.sql').read_text(encoding='utf8')
atm_clause = atm_sql.split('$atm$')[1]
assert candidate_definition.count(atm_clause) == 1
for app in ('netunim-kupa', 'netunim-orders'):
    base = ROOT/app/'supabase'
    assert (base/'bank_atm_cash_deposit_v1_upgrade.sql').read_text(encoding='utf8') == atm_sql
    assert (base/'setup.sql').read_text(encoding='utf8').count(atm_clause) == 1
if name_prefix_pending:
    assert candidate_definition.count(name_prefix_clause) == 1, \
        'the new prefix reconciliation must add exactly one narrowly guarded name identity branch'
if bank_migration_pending:
    assert candidate_definition != reviewed_definition, \
        'instant-credit migration did not replace the reviewed merge function body'
else:
    def without_pending_upgrade_fragments(definition, *, expect_batch_completion=False, expect_insert_identity=False):
        if any(row['name'] == 'bank_atm_cash_deposit' for row in receipt_pending):
            definition = definition.replace(atm_clause, '', 1)
        if sender_account_pending:
            definition=definition.replace(',credit_settlement_details,sender_account)',',credit_settlement_details)')
            definition=definition.replace(",nullif(r->'senderAccount','null'::jsonb))",")")
            definition=definition.replace("        sender_account=coalesce(nullif(r->'senderAccount','null'::jsonb),b.sender_account),\n",'')
            definition=definition.replace("        or b.sender_account is distinct from coalesce(nullif(r->'senderAccount','null'::jsonb),b.sender_account)\n",'')
        for fragment in (
            '      perform netunim_internal.move_check_bank_claim(v_pending_id,v_id);\n',
            '        and netunim_internal.check_bank_pending_compatible(b,r)\n',
            '          netunim_internal.check_bank_pending_items_equal(b,r)\n          or\n',
        ):
            definition=definition.replace(fragment,'')
        if pending_date_rollover_pending:
            # Production evidence predates the strict pending->pending date/value-day rollover fix.
            # Remove only that migration's declarations and guarded identity/healing blocks before
            # comparing the rest of the reviewed merge function to authenticated Production.
            for fragment in (
                "  v_direct_pending_reference text;\n  v_stale_pending_id bigint;\n  v_stale_pending_candidates int;\n",
                """    -- Reuse the already-reviewed strict provisional-reference classifier instead of duplicating
    -- its Hapoalim-shape rules here. The JSON keys are mapped explicitly to the archive row type.
    v_direct_pending_reference:=netunim_internal.check_bank_pending_reference_number(jsonb_populate_record(
      null::public.bank_transactions,jsonb_build_object(
        'status',v_status,'amount',v_amount,'currency',coalesce(nullif(r->>'currency',''),'ILS'),
        'cheque',coalesce((r->>'cheque')::boolean,false),'activity_type_code',v_activity,
        'bank_serial',v_serial,'description',v_description,'check_details',r->'checkDetails',
        'bank_reference',v_reference)));
""",
                """    -- Hapoalim can first expose a direct-cheque pending row on the physical deposit day and
    -- later move that SAME pending row to the future business/value day. mergeKey/date are then
    -- different, and the running balance can also move because the bank reorders pending rows.
    -- The processed/value day remains stable. Reuse the old archive id only for the exact strict
    -- provisional-reference shape, exact cheque reference + amount + value day, one candidate,
    -- and only when the old representation is absent from the current bank payload.
    if v_id is null and v_direct_pending_reference<>'' and v_processed is not null then
      select count(*),min(b.id) into v_candidates,v_candidate
      from public.bank_transactions b
      where b.owner_id=v_owner and b.account_key=p_account_key and b.account_role=p_account_role
        and b.status='pending' and b.amount=v_amount and b.currency='ILS'
        and netunim_internal.check_bank_pending_reference_number(b)=v_direct_pending_reference
        and b.processed_date is not null
        and (b.processed_date at time zone 'Asia/Jerusalem')::date=(v_processed at time zone 'Asia/Jerusalem')::date
        and not exists(select 1 from jsonb_array_elements(p_transactions) src(value)
          where src.value->>'mergeKey'=b.merge_key);
      if v_candidates=1 then v_id:=v_candidate; end if;
    end if;

""",
                """    -- Heal the pre-upgrade false-positive pair: the old deposit-day pending row may already be
    -- stored beside the current value-day pending row. Delete only ONE stale strict provisional
    -- representation with the same cheque reference + amount + processed/value day, and never a
    -- row whose mergeKey is still present in this payload. This preserves genuine simultaneous
    -- source rows and fails closed when historical evidence is ambiguous.
    if v_direct_pending_reference<>'' and v_processed is not null and v_id is not null then
      select count(*),min(b.id) into v_stale_pending_candidates,v_stale_pending_id
      from public.bank_transactions b
      where b.owner_id=v_owner and b.account_key=p_account_key and b.account_role=p_account_role
        and b.id<>v_id and b.status='pending' and b.amount=v_amount and b.currency='ILS'
        and netunim_internal.check_bank_pending_reference_number(b)=v_direct_pending_reference
        and b.processed_date is not null
        and (b.processed_date at time zone 'Asia/Jerusalem')::date=(v_processed at time zone 'Asia/Jerusalem')::date
        and not exists(select 1 from jsonb_array_elements(p_transactions) src(value)
          where src.value->>'mergeKey'=b.merge_key);
      if v_stale_pending_candidates=1 then
        perform netunim_internal.move_check_bank_claim(v_stale_pending_id,v_id);
        delete from public.bank_transactions b
        where b.id=v_stale_pending_id and b.owner_id=v_owner and b.account_key=p_account_key
          and b.account_role=p_account_role and b.status='pending'
          and netunim_internal.check_bank_pending_reference_number(b)=v_direct_pending_reference
          and b.amount=v_amount and b.processed_date is not null
          and (b.processed_date at time zone 'Asia/Jerusalem')::date=(v_processed at time zone 'Asia/Jerusalem')::date;
      end if;
    end if;

""",
            ):
                definition=definition.replace(fragment,'')
        if pending_batch_completion_pending and expect_batch_completion:
            # Production evidence predates the N-pending -> one completed structured cheque batch
            # archive cleanup. Strip only this migration's declarations and final per-item cleanup
            # block from the replayed candidate before comparing the remaining merge body to
            # authenticated Production. The reviewed baseline intentionally does not contain this
            # pending migration, so it must not be required to carry candidate-only fragments.
            batch_declarations=(
                "  v_completed_pack jsonb;\n  v_completed_item jsonb;\n  v_completed_item_number text;\n  v_completed_item_amount numeric;\n  v_batch_pending_id bigint;\n  v_batch_pending_candidates int;\n  v_batch_claim_count int;\n  v_batch_claim_safe boolean;\n"
            )
            assert batch_declarations in definition, \
                'batch-completion migration declarations were not found in candidate merge definition'
            definition=definition.replace(batch_declarations,'',1)
            start=definition.find("\n\n    -- Hapoalim finalizes a multi-cheque mobile/machine deposit by replacing N separate\n")
            end=definition.find("  end loop;\n  -- Self-verify the statement before returning.",start)
            assert start>=0 and end>start, 'batch-completion migration block was not found in candidate merge definition'
            definition=definition[:start]+definition[end:]
        if pending_insert_identity_pending:
            # Production evidence predates the inserted-row identity follow-up. Normalize exactly the
            # new INSERT ... RETURNING lifecycle token back to the old terminating semicolon. Match
            # after normalized_sql_text(), so this cannot depend on CRLF or pg_get_functiondef wrappers.
            returning_line="\n      returning id into v_id;"
            serial_guarded_clause="""        and b.transaction_date::date=v_date::date and b.bank_serial=v_serial and b.amount=v_amount
        and not exists(select 1 from jsonb_array_elements(p_transactions) src(value)
          where src.value->>'mergeKey'=b.merge_key);"""
            serial_baseline_clause="        and b.transaction_date::date=v_date::date and b.bank_serial=v_serial and b.amount=v_amount;"
            reference_guarded_clause="""        and b.transaction_date::date=v_date::date and b.bank_reference=v_reference and b.amount=v_amount
        and b.description=v_description and b.memo=v_memo
        and not exists(select 1 from jsonb_array_elements(p_transactions) src(value)
          where src.value->>'mergeKey'=b.merge_key);"""
            reference_baseline_clause="""        and b.transaction_date::date=v_date::date and b.bank_reference=v_reference and b.amount=v_amount
        and b.description=v_description and b.memo=v_memo;"""
            if expect_insert_identity:
                assert definition.count(returning_line)==1, \
                    'inserted-row identity migration RETURNING clause was not found exactly once in candidate merge definition'
                assert definition.count(serial_guarded_clause)==1 and definition.count(reference_guarded_clause)==1, \
                    'inserted-row identity migration source-presence guards were not found exactly once in candidate merge definition'
            definition=definition.replace(returning_line,';',1)
            definition=definition.replace(serial_guarded_clause,serial_baseline_clause,1)
            definition=definition.replace(reference_guarded_clause,reference_baseline_clause,1)
        if cheque_pending_transition_pending:
            # Production evidence predates the cheque-deposit presentation transition fix.
            # Normalize only that reviewed body change back to its previous exact-label gate;
            # every other SQL token must still match the authenticated baseline.
            definition=definition.replace(
                """            and (\n              b.description=v_description\n              or (\n                netunim_internal.check_bank_kind(b.description)='deposit'\n                and netunim_internal.check_bank_kind(v_description)='deposit'\n              )\n            ))""",
                '            and b.description=v_description)'
            )
        if credit_identity_migration_pending:
            # The authenticated snapshot predates the reviewed 18:30 migration. Strip
            # only that migration's three persistence edits for the semantic baseline
            # comparison, then assert those edits independently below.
            definition=definition.replace(',credit_settlement_details)\n',')\n')
            definition=definition.replace(",r->'creditSettlementDetails');\n",");\n")
            definition=definition.replace("        credit_settlement_details=coalesce(r->'creditSettlementDetails',b.credit_settlement_details),\n",'')
            definition=definition.replace("        or b.credit_settlement_details is distinct from coalesce(r->'creditSettlementDetails',b.credit_settlement_details)\n",'')
        if name_prefix_pending:
            # The authenticated Production receipt predates the new, additive and
            # independently tested single-letter name variant. Normalize only its
            # precisely reviewed OR branch, never the established identity gates.
            definition=definition.replace(name_prefix_clause,'',1)
        return definition
    assert without_pending_upgrade_fragments(
        candidate_definition, expect_batch_completion=pending_batch_completion_pending, expect_insert_identity=pending_insert_identity_pending
    ) == without_pending_upgrade_fragments(reviewed_definition), \
        'authenticated Production bank merge SQL differs semantically from replayed candidate outside reviewed pending migrations'
assert 'perform netunim_internal.move_check_bank_claim(v_pending_id,v_id)' in candidate_definition
assert 'and netunim_internal.check_bank_pending_compatible(b,r)' in candidate_definition
assert 'netunim_internal.check_bank_pending_items_equal(b,r)' in candidate_definition
assert "netunim_internal.check_bank_kind(b.description)='deposit'" in candidate_definition
assert "netunim_internal.check_bank_kind(v_description)='deposit'" in candidate_definition
assert "v_direct_pending_reference<>'' and v_processed is not null" in candidate_definition
assert "netunim_internal.check_bank_pending_reference_number(b)=v_direct_pending_reference" in candidate_definition
assert "if v_stale_pending_candidates=1 then" in candidate_definition
assert "returning id into v_id;" in candidate_definition, 'bank merge INSERT must expose the generated id to same-iteration reconciliation/healing'
assert candidate_definition.count("and not exists(select 1 from jsonb_array_elements(p_transactions) src(value)\n          where src.value->>'mergeKey'=b.merge_key);") >= 2, \
    'bank merge stable-field fallback identity must not recycle an archive row that is still a separate row in the current source payload'
if credit_identity_migration_pending:
    credit_columns=[row for row in (candidate.get('columns') or []) if row.get('schema')=='public' and row.get('table')=='bank_transactions' and row.get('name')=='credit_settlement_details']
    assert len(credit_columns)==1, 'credit settlement migration did not add exactly one bank_transactions.credit_settlement_details column'
    for fragment in (
        ',check_details,credit_settlement_details)',
        "r->'checkDetails',r->'creditSettlementDetails'",
        "credit_settlement_details=coalesce(r->'creditSettlementDetails',b.credit_settlement_details)",
        "b.credit_settlement_details is distinct from coalesce(r->'creditSettlementDetails',b.credit_settlement_details)",
    ):
        assert fragment in candidate_definition, f'credit settlement migration is missing reviewed persistence fragment: {fragment}'

required_bank_merge_fragments = (
    'v_amount>0', "v_description ~ 'מיידי|זה.?ב'", 'pending_party_norm', 'pending_detail_digits',
    "interval '1 day'", "position(' '||v_party_norm||' '",
    'right(v_detail_digits,least(length(v_detail_digits),length(hints.pending_detail_digits)))',
    'if v_candidates=1 then', 'delete from public.bank_transactions b',
)
assert all(fragment in bank_merge['definition'] for fragment in required_bank_merge_fragments), \
    'replayed bank merge function is missing the reviewed fail-closed instant-credit reconciliation contract'

# Keep the clean-install authorization/fencing regression independent from the
# Production-only historical table. This verifies that the canonical migration chain
# still installs from scratch and preserves the RPC boundary/security contract.
with IsolatedPostgres(schema_files=all_files) as db:
    clean = json.loads(db.sql((ROOT / 'supabase/schema_inventory.sql').read_text(encoding='utf8')))
    assert_morning_schema_contract(clean)
    db.sql((ROOT / 'tests/google_oauth_intents_server.sql').read_text(encoding='utf8'))
    clean_bank_merge = one_function(clean, bank_merge_key)
    assert clean_bank_merge == bank_merge, \
        'Production-upgrade replay and clean install disagree on the bank merge function contract'
    db.sql((ROOT / 'tests/finance_fencing_server.sql').read_text(encoding='utf8'))
    db.sql((ROOT / 'tests/bank_transaction_evidence_server.sql').read_text(encoding='utf8'))
    from bank_identity_pipeline import run as bank_identity_pipeline
    bank_identity_pipeline(db)
    bank_instant_credit_name_prefix(db)
    temporal_sql = (ROOT / 'tests/bank_temporal_authority_server.sql').read_text(encoding='utf8')
    db.sql(temporal_sql)
    # Remove the actual installed guard: the durable T1/future/T2 regression must
    # expose acceptance, not merely match a source string or a stubbed SQL model.
    temporal_definition = db.sql("select pg_get_functiondef('public.sync_bank_transactions_snapshot_v6(text,text,jsonb,timestamptz,date,date,boolean,text,text,bigint)'::regprocedure)")
    temporal_guard = """  if p_snapshot_at is null or not isfinite(p_snapshot_at)
    or p_snapshot_at > clock_timestamp() + interval '5 minutes' then
    raise exception 'invalid_bank_snapshot_time' using errcode='22023';
  end if;
"""
    assert temporal_definition.count(temporal_guard) == 1
    db.sql(temporal_definition.replace(temporal_guard, '', 1))
    try:
        db.sql(temporal_sql)
    except RuntimeError as error:
        assert 'invalid_temporal_snapshot_accepted' in str(error), str(error)
    else:
        raise AssertionError('removing the actual SQL temporal guard did not expose poisoning')
    finally:
        db.sql(temporal_definition)
    db.sql(temporal_sql)
    business_cases = json.loads((ROOT / 'tests/fixtures/bank-business-wire-evidence.json').read_text(encoding='utf8'))
    business_sql = (ROOT / 'tests/bank_business_evidence_server.sql').read_text(encoding='utf8')
    db.sql(business_sql.replace('__BANK_BUSINESS_CASES__', json.dumps(business_cases).replace("'", "''")))
    authorization(db)
    notes_workbook_delete(db)
    notes_workbook_delete(db, "orders")

bank_atm_cash_deposit()

with IsolatedPostgres(schema_files=all_files) as db:
    check_bank_reconciliation(db)

with IsolatedPostgres(schema_files=all_files) as db:
    bank_aggregate_cheque_transition(db)
    check_bank_items(db)
    check_notification_retention(db)

print('PASS candidate migration chain: authenticated prefix replay, generic pending suffix, clean install, authorization and fence regressions pass')

with IsolatedPostgres(schema_files=all_files) as db:
    checks_upgrade(db)
    morning_multiple_bank_sources(db)
