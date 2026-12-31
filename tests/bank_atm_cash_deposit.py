"""ATM cash deposits through the real fenced snapshot RPC in disposable PostgreSQL."""
import json
from isolated_sync_postgres import ROOT, OWNER, IsolatedPostgres, quote


def run():
    migrations = sorted((ROOT / 'supabase/migrations').glob('*.sql'))
    upgrade = next(p for p in migrations if p.name.endswith('_bank_atm_cash_deposit.sql'))
    with IsolatedPostgres(schema_files=[p for p in migrations if p < upgrade]) as db:
        exercise(db, upgrade)


def exercise(db, upgrade):
    lease = json.loads(db.auth_sql(
        "select to_jsonb(x) from public.claim_finance_sync_lease('bank','atm-proof',120) x"
    ))
    assert lease['acquired']
    stamp = 0

    def snapshot(account, source):
        nonlocal stamp
        stamp += 1
        db.auth_sql(
            "select * from public.sync_bank_transactions_snapshot_v6("
            + quote(account) + ",'business'," + quote(json.dumps(source, ensure_ascii=False))
            + "::jsonb," + quote(f'2026-11-06T12:00:{stamp:02d}Z')
            + ",'2026-11-01','2026-11-06',true,'bank','atm-proof'," + str(lease['fence_epoch']) + ")"
        )
        return json.loads(db.sql(
            "select jsonb_agg(jsonb_build_array(id,status,presence_state,balance_after,missing_since is null)"
            " order by balance_after,id) from public.bank_transactions where owner_id="
            + quote(OWNER) + " and account_role='business' and account_key=" + quote(account)
        ))

    def pair(index, amount, balance):
        pending = dict(mergeKey=f'pending:{index}', date='2026-11-04T10:00:00Z',
                       processedDate='2026-11-05T10:00:00Z', amount=amount, currency='ILS',
                       description='העברה', status='pending', balanceAfter=balance, activityTypeCode=1,
                       bankReference='58300', bankSerial='0', cheque=False, checkDetails=None,
                       creditSettlementDetails=None, partyName='', messageDetail='', memo='')
        completed = dict(pending, mergeKey=f'final:{index}', date=pending['processedDate'],
                         description='הפק מזומן-בנקט', status='completed', bankReference='5830',
                         bankSerial=str(index))
        return pending, completed

    p, c = pair(1, 1800, 3400.25)
    q, d = pair(2, 900, 4300.25)
    snapshot('atm-old', [p, q])
    before = snapshot('atm-old', [d, c])
    assert len(before) == 4 and sum(row[2] == 'missing' for row in before) == 2, before
    db.migrate(upgrade.read_text(encoding='utf8'))
    healed = snapshot('atm-old', [d, c])
    assert healed == [row for row in before if row[1] == 'completed'], healed
    assert snapshot('atm-old', [c, d]) == healed

    # Equal deposits from one card on one day, returned in reverse order.
    q, d = pair(2, 1800, 5200.25)
    original = snapshot('atm-equal', [p, q])
    assert len(original) == 2, original
    rows = snapshot('atm-equal', [d, c])
    assert rows == [[row[0], 'completed', 'present', row[3], True] for row in original], rows

    for key, change in (
        ('balance', dict(balanceAfter=3400.26)), ('missing', dict(balanceAfter=None)),
        ('reference', dict(bankReference='5831')), ('date', dict(processedDate=p['date'])),
        ('currency', dict(currency='USD')), ('activity', dict(activityTypeCode=2)),
        ('amount', dict(amount=1801)), ('label', dict(description='זיכוי')),
        ('serial', dict(bankSerial='0')), ('party', dict(partyName='דוגמה')),
    ):
        snapshot('atm-'+key, [p])
        rows = snapshot('atm-'+key, [dict(c, **change)])
        assert sorted(row[2] for row in rows) == ['missing', 'present'], (key, rows)

    snapshot('atm-visible', [p])
    rows = snapshot('atm-visible', [c, p])
    assert len(rows) == 2 and all(row[2] == 'present' for row in rows), rows
    snapshot('atm-many', [p])
    rows = snapshot('atm-many', [c, dict(c, mergeKey='second', bankSerial='2')])
    assert len(rows) == 3 and sum(row[2] == 'missing' for row in rows) == 1, rows
    snapshot('atm-ambiguous', [p, dict(p, mergeKey='another')])
    rows = snapshot('atm-ambiguous', [c])
    assert len(rows) == 3 and sum(row[2] == 'missing' for row in rows) == 2, rows
    print('PASS ATM deposit upgrade, stale alerts, repeated references, ambiguity and replay', flush=True)


if __name__ == '__main__':
    run()
