"""One verified Morning document that settles several bank transactions."""
import json
from isolated_sync_postgres import quote

FUNCTION = 'public.record_verified_bank_morning_document(uuid,uuid)'
CHEQUES = [{'bankNumber': '12', 'branchNumber': '34', 'accountNumber': '567', 'checkNumber': str(number), 'amount': amount}
           for number, amount in ((801, 30), (802, 70))]


def run(db):
    def scalar(sql):
        return db.sql(sql).strip()

    owner, stranger = scalar('select gen_random_uuid()'), scalar('select gen_random_uuid()')
    db.sql(f'insert into auth.users(id) values({quote(owner)}),({quote(stranger)})')
    sequence = 0

    def transaction(amount, *, account_role='business', status='completed', deposit=None, account=owner):
        nonlocal sequence
        sequence += 1
        details = json.dumps({'kind': 'deposit', 'checkCount': len(deposit), 'checkItems': deposit}) if deposit else '{}'
        return int(scalar(
            'insert into public.bank_transactions(owner_id,account_key,account_role,merge_key,amount,description,'
            'transaction_date,processed_date,status,presence_state,last_seen_at,cheque,check_details) values('
            f"{quote(account)},'multi-{account_role}',{quote(account_role)},'multi-{sequence}',{amount},'Credit',"
            f"'2026-10-14','2026-10-14',{quote(status)},'present',now(),{'true' if deposit else 'false'},{quote(details)}::jsonb) returning id"))

    def reserve(sources, amount, *, state='reserved', kind='bank', document_type=320, checks=None):
        operation = scalar('select gen_random_uuid()')
        primary, *additional = sources
        db.sql(
            'insert into public.morning_document_operations(owner_id,environment,operation_id,request_fingerprint,state,'
            'document_type,amount,document_date,client_name,description,source_kind,source_bank_transaction_id,'
            f"additional_bank_transaction_ids,check_intent) values({quote(owner)},'sandbox',{quote(operation)},{quote(operation)},"
            f"{quote(state)},{document_type},{amount},'2026-10-20','Client','Two transfers',{quote(kind)},{primary},"
            f"{quote('{' + ','.join(map(str, additional)) + '}') if additional else 'null'},{quote(json.dumps(checks)) if checks else 'null'}::jsonb)")
        return operation

    def verify(operation):
        # Recovery lists show a missing link only after a short grace period.
        db.sql("update public.morning_document_operations set state='created',check_payment_evidence='matched',"
               f"issuance_started_at=now()-interval '10 minutes',verified_at=now()-interval '10 minutes',document_id={quote('doc-' + operation)},document_number='5001' "
               f'where operation_id={quote(operation)}')

    def record(operation, account=owner, role='service_role'):
        return json.loads(scalar(
            f"begin;set local request.jwt.claim.role={quote(role)};select coalesce(json_agg(row),'[]') from "
            f'public.record_verified_bank_morning_document({quote(account)},{quote(operation)}) row;commit;'))

    def rejected(action, code):
        try:
            action()
        except RuntimeError as error:
            assert code in str(error), str(error)
        else:
            raise AssertionError('accepted instead of ' + code)

    def state(ids):
        return json.loads(scalar(
            "select json_build_object('handled',(select count(*) from public.bank_transactions where handled_at is not null and id=any(x)),"
            "'links',(select count(*) from public.bank_transaction_document_links where transaction_id=any(x))) "
            f"from (select array[{','.join(map(str, ids))}]::bigint[] as x) ids"))

    def stages(operation, mode='active'):
        rows = []
        for version in ('_v2', '_v3', '_v4'):
            rows.append(json.loads(scalar(
                f"select coalesce(json_agg(row),'[]') from public.list_morning_recovery_operations{version}("
                f"{quote(owner)},'sandbox',{quote(mode)},'',null,null,null) row where row.operation_id={quote(operation)}")))
        return [[row['stage'] for row in page] for page in rows]

    def listed(operation):
        return scalar(f"select count(*) from public.list_morning_recovery_operations({quote(owner)},'sandbox') row "
                      f'where row.operation_id={quote(operation)}')

    # Both transactions are linked and handled by one call, primary first.
    first, second = transaction(600.10), transaction(400.25)
    operation = reserve([second, first], 1000.35)
    verify(operation)
    assert stages(operation) == [['bank_link']] * 3 and listed(operation) == '1', stages(operation)
    rows = record(operation)
    assert [row['transaction_id'] for row in rows] == [second, first], rows
    assert all(row['handled_at'] and row['link_id'] for row in rows)
    assert state([first, second]) == {'handled': 2, 'links': 2}
    assert record(operation) == rows, 'a replay returns the same links'
    assert state([first, second]) == {'handled': 2, 'links': 2}
    assert stages(operation) == [[]] * 3 and listed(operation) == '0', stages(operation)
    assert stages(operation, 'resolved') == [['registered']] * 3, 'two links are still one operation'
    # A lost second link keeps exactly one recovery row until both exist again.
    db.sql(f'delete from public.bank_transaction_document_links where transaction_id={first}')
    assert stages(operation) == [['bank_link']] * 3 and listed(operation) == '1', stages(operation)
    assert len(record(operation)) == 2 and stages(operation) == [[]] * 3

    # One unsuitable source leaves every transaction untouched.
    for label, other in (('pending', transaction(50, status='pending')), ('home account', transaction(50, account_role='home')),
                         ('foreign', transaction(50, account=stranger))):
        good = transaction(100)
        blocked = reserve([good, other], 150)
        verify(blocked)
        rejected(lambda: record(blocked), 'bank_morning_transaction_not_eligible')
        assert state([good, other]) == {'handled': 0, 'links': 0}, label
    left, right = transaction(100), transaction(200)
    short = reserve([left, right], 299.99)
    verify(short)
    rejected(lambda: record(short), 'bank_morning_document_below_transaction_amount')
    assert state([left, right]) == {'handled': 0, 'links': 0}
    unverified = reserve([left, right], 300)
    rejected(lambda: record(unverified), 'bank_morning_operation_not_verified')
    rejected(lambda: record(operation, account=stranger), 'bank_morning_operation_not_verified')
    rejected(lambda: record(operation, role='authenticated'), 'service_role_required')
    for role in ('anon', 'authenticated'):
        assert scalar(f"select has_function_privilege({quote(role)},{quote(FUNCTION)},'execute')") == 'f'

    # The set of sources is validated once and frozen with the reservation.
    for sources in ([left, left], [left, right, right], [left, -1], list(range(1, 14))):
        rejected(lambda: reserve(sources, 300), 'orning_')
    for invalid in ({'kind': 'standalone'}, {'state': 'pending'}, {'document_type': 305}):
        rejected(lambda: reserve([left, right], 300, **invalid), 'orning_')
    for change in ('null', "'{%d}'" % first):
        rejected(lambda: db.sql(f'update public.morning_document_operations set additional_bank_transaction_ids={change} '
                                f'where operation_id={quote(unverified)}'), 'morning_bank_sources_immutable')

    # A transfer with a partly settled deposit: the deposit is linked, not handled,
    # and its cheque is registered under the deposit it came from.
    transfer, deposit = transaction(500), transaction(100, deposit=CHEQUES)
    cheque = {'paymentIndex': 1, 'name': 'Client', 'amount': 30, 'dueDate': '2026-10-14', 'checkNumber': '801', 'bankName': 'Test',
              'bankNumber': '12', 'branchNumber': '34', 'accountNumber': '567', 'bankSourceKey': 'check:12:34:567:801'}
    mixed = reserve([transfer, deposit], 530, checks=[{**cheque, 'bankTransactionId': deposit}])
    verify(mixed)
    handled = {row['transaction_id']: row['handled_at'] for row in record(mixed)}
    assert handled[transfer] and handled[deposit] is None and state([transfer, deposit]) == {'handled': 1, 'links': 2}
    single = reserve([deposit], 70, checks=[{**cheque, 'paymentIndex': 0, 'amount': 70, 'checkNumber': '802', 'bankSourceKey': 'check:12:34:567:802'}])
    verify(single)
    assert len(record(single)) == 1, 'another document may settle the rest of the same deposit'
    db.sql('select netunim_internal.retry_morning_check_registrations()')
    checks = json.loads(scalar("select state->'checks' from public.shared_checks_documents "
                               f"where owner_id={quote(owner)} and document_name='main'"))
    imported = {check['checkNumber']: check for check in checks if check.get('morningSource')}
    assert set(imported) == {'801', '802'}, checks
    for check in imported.values():
        assert check['morningSource']['bankTransactionId'] == deposit, check
        assert 'bankTransactionId' not in check, check
    print('PASS several bank transactions in one Morning document: atomic links, frozen sources, exact amounts, one recovery row and cheque ownership')
