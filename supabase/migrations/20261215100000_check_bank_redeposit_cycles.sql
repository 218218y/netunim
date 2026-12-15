-- Distinguish a repeated cheque presentation from a new payment.
begin;

create or replace function netunim_internal.check_bank_kind(p_description text)
returns text language sql immutable set search_path=pg_catalog as $$
  select case
    when btrim(p_description) ~ '^הצ[.]?[[:space:]]*(שיק|צ[''׳]?ק)[[:space:]]+חוזר[[:space:]–—־-]+נט$'
      or btrim(p_description) ~ '^הפק(דת|דה)?[.]?[[:space:]]*(שיק(ים)?|צ[''׳]?ק(ים)?|המחא(ה|ות))[[:space:]]+חוזר(ים)?$' then 'redeposit'
    when btrim(p_description) ~* '^(החזרת[[:space:]]+(שיק|צ.?ק|המחא)|(שיק|צ.?ק|המחאה)[[:space:]]+(חזר|הוחזר)|return(ed)?[[:space:]]+(check|cheque))' then 'return'
    when btrim(p_description) ~* '^(הפק[.[:space:]]*(דת[[:space:]]*)?(שיק|צ.?ק|המחא)|הפקדת[[:space:]]+(שיק|צ.?ק|המחא)|cheque deposit|check deposit)'
      and p_description !~ 'עמל|ביטול|החזר' then 'deposit' end;
$$;

-- A new deposit cycle needs full, independent bank-item identity. The
-- transaction reference belongs to the movement, not to the printed cheque.
create function netunim_internal.check_bank_full_item_equal(a jsonb,b jsonb)
returns boolean language sql immutable set search_path=pg_catalog,public as $$
  select netunim_internal.check_bank_same_item(a,b)
    and not exists(select 1 from unnest(array['checkNumber','bankNumber','branchNumber','accountNumber']) k
      where netunim_internal.check_bank_number(a->>k) !~ '^[0-9]+$'
        or netunim_internal.check_bank_number(b->>k) !~ '^[0-9]+$');
$$;

create function netunim_internal.check_bank_redeposit_eligible(p_check jsonb,p_tx public.bank_transactions)
returns boolean language sql stable set search_path=pg_catalog,public as $$
  select coalesce(
    p_check->>'status'='חזר' and p_check->'bankMatch'->>'phase'='returned'
    and coalesce(p_check->>'bankAutomationDisabled','false')<>'true'
    and coalesce(p_check->>'account','עסקי')=case p_tx.account_role when 'home' then 'ביתי' else 'עסקי' end
    and p_check->'bankMatch'->>'accountKey'=p_tx.account_key
    and p_check->'bankMatch'->>'accountRole'=p_tx.account_role
    and netunim_internal.check_bank_kind(p_tx.description)='redeposit'
    and p_tx.amount>0 and p_tx.currency='ILS' and p_tx.status in ('pending','completed') and p_tx.presence_state='present'
    and netunim_internal.check_bank_item_matches(p_check,p_check->'bankMatch'->'bankItem')
    and netunim_internal.check_bank_date(p_check->>'dueDate')<=(p_tx.transaction_date at time zone 'Asia/Jerusalem')::date
    and netunim_internal.check_bank_items(p_tx)->>'kind'='valid'
    and (select count(*) from jsonb_array_elements(netunim_internal.check_bank_items(p_tx)->'items') i
      where netunim_internal.check_bank_full_item_equal(p_check->'bankMatch'->'bankItem',i))=1
    and exists(select 1 from netunim_internal.check_bank_claims l where l.owner_id=p_tx.owner_id
      and l.account_key=p_tx.account_key and l.account_role=p_tx.account_role and not l.conflicted
      and l.check_ids ? (p_check->>'id')
      and (l.transaction_id::text=p_check->'bankMatch'->>'transactionId'
        or l.previous_transaction_ids ? (p_check->'bankMatch'->>'transactionId')))
    and exists(select 1 from public.bank_transactions ret where ret.owner_id=p_tx.owner_id
      and ret.account_key=p_tx.account_key and ret.account_role=p_tx.account_role
      and ret.id::text=p_check->'bankMatch'->>'returnTransactionId'
      and ret.amount<0 and ret.currency='ILS' and ret.status='completed' and ret.presence_state='present'
      and netunim_internal.check_bank_kind(ret.description)='return'
      and (ret.transaction_date at time zone 'Asia/Jerusalem')::date>=netunim_internal.check_bank_date(p_check->'bankMatch'->>'date')
      and (ret.transaction_date at time zone 'Asia/Jerusalem')::date=netunim_internal.check_bank_date(p_check->'bankMatch'->>'returnDate')
      and (ret.transaction_date at time zone 'Asia/Jerusalem')::date<(p_tx.transaction_date at time zone 'Asia/Jerusalem')::date
      and netunim_internal.check_bank_items(ret)->>'kind'='valid'
      and (select count(*) from jsonb_array_elements(netunim_internal.check_bank_items(ret)->'items') i
        where netunim_internal.check_bank_full_item_equal(p_check->'bankMatch'->'bankItem',i))=1)
    -- A same-day return cannot be ordered reliably from value dates or arbitrary
    -- archive IDs. Leave that cycle for review rather than applying the old debit.
    and not exists(select 1 from public.bank_transactions ret where ret.owner_id=p_tx.owner_id
      and ret.account_key=p_tx.account_key and ret.account_role=p_tx.account_role
      and ret.amount<0 and ret.currency='ILS' and ret.status='completed' and ret.presence_state='present'
      and netunim_internal.check_bank_kind(ret.description)='return'
      and (ret.transaction_date at time zone 'Asia/Jerusalem')::date=(p_tx.transaction_date at time zone 'Asia/Jerusalem')::date
      and netunim_internal.check_bank_return_matches(p_check,p_check->'bankMatch',ret))
  ,false);
$$;

-- Match each structured item only to its own proven returned cheque. Do not
-- rerun the ordinary amount/subset inference on another item of the same batch.
create function netunim_internal.check_bank_redeposit_proposals(p_checks jsonb,p_tx public.bank_transactions)
returns jsonb language sql stable set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind',case when matched.n=1 then 'unique' else 'ambiguous' end,
    'ids',matched.ids,'candidates',matched.candidates,'bankItem',i,'slot',md5(i::text),'transactionId',p_tx.id)),'[]')
  from jsonb_array_elements(netunim_internal.check_bank_items(p_tx)->'items') i
  cross join lateral (select count(*) n,jsonb_agg(x->>'id' order by x->>'id') ids,jsonb_agg(x order by x->>'id') candidates
    from jsonb_array_elements(p_checks) x
    where netunim_internal.check_bank_full_item_equal(x->'bankMatch'->'bankItem',i)) matched
  where netunim_internal.check_bank_items(p_tx)->>'kind'='valid' and matched.n>0;
$$;

revoke all on function netunim_internal.check_bank_full_item_equal(jsonb,jsonb),
  netunim_internal.check_bank_redeposit_eligible(jsonb,public.bank_transactions),
  netunim_internal.check_bank_redeposit_proposals(jsonb,public.bank_transactions)
  from public,anon,authenticated,service_role;

create or replace function netunim_internal.evaluate_check_bank_snapshot(p_snapshot public.bank_transaction_snapshots,p_fresh boolean)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare doc record; tx public.bank_transactions; ret public.bank_transactions; c jsonb; m jsonb;
  rows jsonb; nextrows jsonb; proposals jsonb:='[]'; proposal jsonb; match jsonb; ids jsonb;
  phase text; event text; txday date; clearafter date; settled_evidence_date date; cleared_history_date date; cleared_history_ord bigint; resume_from_prior_clear boolean; returncount int; overlapcount int; claim netunim_internal.check_bank_claims;
  pack jsonb; mapped_item jsonb; mapped_count int; oldclaim netunim_internal.check_bank_claims; already_claimed boolean; number_confirmed boolean;
  batches jsonb:='{}'; remainder jsonb; members jsonb; reduced_survivor boolean; provisional_reference boolean; replacing_provisional_reference boolean;
  legacy_member jsonb; legacy_item jsonb; legacy_number text;
  source_transactions jsonb;
  lifecycle_pass integer:=1; lifecycle_rows jsonb; redeposit_ids jsonb;
begin
  -- The existing archive RPC supplies authenticated identity and complete, fenced snapshots.
  if auth.uid() is null or p_snapshot.owner_id<>auth.uid() then return; end if;
  if p_snapshot.snapshot_at>clock_timestamp()+interval '5 minutes' then return; end if;
  select * into doc from public.shared_checks_documents d where d.owner_id=p_snapshot.owner_id and d.document_name='main' for update;
  if not found then return; end if;
  rows:=doc.state->'checks';
  select coalesce(jsonb_object_agg(source_row.value->'morningSource'->>'bankTransactionId',true),'{}') into source_transactions
    from jsonb_array_elements(rows) source_row where source_row.value->'morningSource'->>'bankTransactionId' is not null
      and source_row.value->'morningSource'->>'bankSourceKey' like 'check:%';

  -- Older reconciliation treated an amount-only pending match as a durable claim.
  -- Live Hapoalim evidence now proves that a very specific pending direct-deposit
  -- presentation carries the cheque number in bank_reference. Convert only a
  -- single-member exact-number/amount legacy claim back to provisional evidence,
  -- so the later completed multi-cheque row can replace it atomically.
  for claim in select l.* from netunim_internal.check_bank_claims l where l.owner_id=p_snapshot.owner_id
    and l.account_key=p_snapshot.account_key and l.account_role=p_snapshot.account_role and not l.conflicted
  loop
    select * into tx from public.bank_transactions where id=claim.transaction_id and owner_id=p_snapshot.owner_id;
    legacy_number:=case when found then netunim_internal.check_bank_pending_reference_number(tx) else '' end;
    if legacy_number<>'' and jsonb_array_length(claim.check_ids)=1 and jsonb_array_length(claim.members)=1 then
      select value into legacy_member from jsonb_array_elements(claim.members) member
        where netunim_internal.check_bank_number(member->>'checkNumber')=legacy_number
          and netunim_internal.check_bank_money(member->>'amount')=abs(tx.amount) limit 1;
      if found and exists(select 1 from jsonb_array_elements(rows) current_check
        where claim.check_ids ? (current_check->>'id')
          and current_check->'bankMatch'->>'transactionId'=claim.transaction_id::text
          and current_check->'bankMatch'->>'phase'='deposited'
          and not (current_check->'bankMatch' ? 'warning')
          and coalesce(current_check->>'bankAutomationDisabled','false')<>'true'
          and netunim_internal.check_bank_number(current_check->>'checkNumber')=legacy_number
          and netunim_internal.check_bank_money(current_check->>'amount')=abs(tx.amount)) then
        -- Legacy amount/date inference created a durable claim before this bank
        -- presentation was understood. Remove only that exact single-member claim
        -- and mark its current evidence provisional so the stronger rule can replace it.
        delete from netunim_internal.check_bank_claims l where l.owner_id=claim.owner_id and l.transaction_id=claim.transaction_id;
        legacy_item:=jsonb_build_object('checkNumber',legacy_number,'bankNumber','','branchNumber','','accountNumber','','amount',abs(tx.amount));
        select coalesce(jsonb_agg(case when claim.check_ids ? (current_check->>'id')
          and current_check->'bankMatch'->>'transactionId'=claim.transaction_id::text
          and netunim_internal.check_bank_number(current_check->>'checkNumber')=legacy_number
          and netunim_internal.check_bank_money(current_check->>'amount')=abs(tx.amount)
          then current_check||jsonb_build_object('bankMatch',((current_check->'bankMatch')-'autoConfirmed')||jsonb_build_object(
            'provisionalReference',true,'provisional',true,'bankReference',tx.bank_reference,
            'bankItem',legacy_item,'matchMethod','number')) else current_check end order by ord),'[]') into rows
          from jsonb_array_elements(rows) with ordinality a(current_check,ord);
      end if;
    end if;
  end loop;

  -- Reserve reduced successors BEFORE proposing fresh deposits, so a replacement
  -- cannot consume unrelated open checks and leave its original group stranded.
  for claim in select l.* from netunim_internal.check_bank_claims l where l.owner_id=p_snapshot.owner_id
    and l.account_key=p_snapshot.account_key and l.account_role=p_snapshot.account_role and not l.conflicted
  loop
    select * into tx from public.bank_transactions where id=claim.transaction_id and owner_id=p_snapshot.owner_id;
    pack:=netunim_internal.check_bank_items(tx);
    if claim.bank_members is null and tx.amount=(claim.source_transaction->>'amount')::numeric
      and tx.last_seen_at=p_snapshot.snapshot_at and tx.presence_state='present' and pack->>'kind'='valid'
      and not exists(select 1 from jsonb_array_elements(claim.members) member where not exists(
        select 1 from jsonb_array_elements(pack->'items') i where netunim_internal.check_bank_item_matches(coalesce(nullif(member->'bankItem','null'::jsonb),member),i))) then
      update netunim_internal.check_bank_claims set bank_members=pack->'items' where owner_id=claim.owner_id and transaction_id=claim.transaction_id;
      claim.bank_members:=pack->'items';
    end if;
    remainder:=netunim_internal.check_bank_remainder(claim,p_snapshot);
    if remainder->>'kind'='reduced' and (remainder->>'transactionId')::bigint<>claim.transaction_id then
      perform netunim_internal.move_check_bank_claim(claim.transaction_id,(remainder->>'transactionId')::bigint);
    end if;
    if remainder is not null then
      batches:=batches||jsonb_build_object(claim.transaction_id::text,remainder,(remainder->>'transactionId'),remainder);
    end if;
  end loop;

  -- First reconcile ordinary deposits and their returns. Only then propose a
  -- redeposit against the returned state, including returns just found in this
  -- very snapshot. Claims remain per movement; the prior cycle is never moved.
  -- Subsequent iterations can only create a new claim, so progress is finite.
  loop
    proposals:='[]';redeposit_ids:='[]';
    -- Within each phase all competing proposals see the SAME check list.
    for tx in select b.* from public.bank_transactions b
      where b.owner_id=p_snapshot.owner_id and b.account_key=p_snapshot.account_key and b.account_role=p_snapshot.account_role
        and b.amount>0 and b.currency='ILS' and b.status in ('pending','completed')
        and b.presence_state='present' and b.last_seen_at=p_snapshot.snapshot_at
        and (
          ((b.transaction_date at time zone 'Asia/Jerusalem')::date between p_snapshot.coverage_from and least(p_snapshot.coverage_to,(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date)
            and (b.transaction_date>=p_snapshot.snapshot_at-interval '30 days'
              or source_transactions ? b.id::text))
          -- A pending direct cheque deposit can be visible TODAY while Hapoalim gives
          -- it the future value/event date. It is current evidence because this exact
          -- row was observed in the fenced snapshot, not because its future date is trusted.
          or netunim_internal.check_bank_pending_reference_number(b)<>''
        )
        and netunim_internal.check_bank_kind(b.description)=case when lifecycle_pass=1 then 'deposit' else 'redeposit' end
      order by b.id
    loop
      if lifecycle_pass=1 then
        proposals:=proposals||netunim_internal.check_bank_proposals(rows,tx);
      else
        select coalesce(jsonb_agg(x),'[]') into lifecycle_rows from jsonb_array_elements(rows) x
          where netunim_internal.check_bank_redeposit_eligible(x,tx)
            -- When several cycles arrived together, a separate proven return
            -- between two credits separates them. Without that proof, both
            -- proposals compete and neither can acquire a claim.
            and not exists(select 1 from public.bank_transactions earlier
              where earlier.owner_id=tx.owner_id and earlier.account_key=tx.account_key and earlier.account_role=tx.account_role
                and earlier.last_seen_at=p_snapshot.snapshot_at
                and earlier.transaction_date>=p_snapshot.snapshot_at-interval '30 days'
                and (earlier.transaction_date at time zone 'Asia/Jerusalem')::date>=p_snapshot.coverage_from
                and (earlier.transaction_date at time zone 'Asia/Jerusalem')::date<(tx.transaction_date at time zone 'Asia/Jerusalem')::date
                and netunim_internal.check_bank_redeposit_eligible(x,earlier)
                and exists(select 1 from public.bank_transactions intervening_return
                  where intervening_return.owner_id=tx.owner_id and intervening_return.account_key=tx.account_key and intervening_return.account_role=tx.account_role
                    and intervening_return.amount<0 and intervening_return.currency='ILS' and intervening_return.status='completed' and intervening_return.presence_state='present'
                    and netunim_internal.check_bank_kind(intervening_return.description)='return'
                    and (intervening_return.transaction_date at time zone 'Asia/Jerusalem')::date>(earlier.transaction_date at time zone 'Asia/Jerusalem')::date
                    and (intervening_return.transaction_date at time zone 'Asia/Jerusalem')::date<(tx.transaction_date at time zone 'Asia/Jerusalem')::date
                    and netunim_internal.check_bank_items(intervening_return)->>'kind'='valid'
                    and (select count(*) from jsonb_array_elements(netunim_internal.check_bank_items(intervening_return)->'items') i
                      where netunim_internal.check_bank_full_item_equal(x->'bankMatch'->'bankItem',i))=1));
        proposals:=proposals||netunim_internal.check_bank_redeposit_proposals(lifecycle_rows,tx);
      end if;
    end loop;
    for proposal in select value from jsonb_array_elements(proposals) loop
      select * into tx from public.bank_transactions where id=(proposal->>'transactionId')::bigint;
      ids:=proposal->'ids';
      provisional_reference:=coalesce((proposal->>'provisionalReference')::boolean,false);
      -- If the same snapshot already contains a completed structured bank item for
      -- this check, never let the weaker pending-reference proposal compete with it.
      if provisional_reference and exists(select 1 from jsonb_array_elements(proposals) stronger
        where not coalesce((stronger->>'provisionalReference')::boolean,false)
          and stronger->>'kind'='unique' and stronger ? 'bankItem'
          and exists(select 1 from jsonb_array_elements(stronger->'candidates') sc where ids ? (sc->>'id'))) then
        continue;
      end if;
      select * into claim from netunim_internal.check_bank_claims where owner_id=p_snapshot.owner_id and transaction_id=tx.id;
      already_claimed:=found;
      if lifecycle_pass>1 and already_claimed and claim.conflicted then continue; end if;
      if already_claimed and proposal->>'kind'='unique' and not exists(select 1 from jsonb_array_elements_text(ids) id where not (claim.check_ids ? id)) then continue; end if;
      if already_claimed and proposal ? 'bankItem' and (
        exists(select 1 from jsonb_array_elements(claim.members) member where
          netunim_internal.check_bank_same_item(coalesce(nullif(member->'bankItem','null'::jsonb),member),proposal->'bankItem'))
        or (select sum((member->>'amount')::numeric) from jsonb_array_elements(claim.members) member)=(claim.source_transaction->>'amount')::numeric
      ) then continue; end if;
      -- An amount-only claim reserves the entire movement, including deleted checks.
      if already_claimed and not (proposal ? 'bankItem') then continue; end if;
      -- Every alternative (including an ambiguous/over-limit deposit) blocks shared candidates.
      select count(*) into overlapcount from jsonb_array_elements(proposals) p
      where (p->>'transactionId',p->>'slot') is distinct from (proposal->>'transactionId',proposal->>'slot')
        and not (not provisional_reference and proposal ? 'bankItem'
          and coalesce((p->>'provisionalReference')::boolean,false))
        and exists(select 1 from jsonb_array_elements(p->'candidates') x where ids ? (x->>'id'));
      phase:=case when proposal->>'kind'='unique' and overlapcount=0 then 'deposited' else 'ambiguous' end;
      if phase='deposited' and exists(select 1 from jsonb_array_elements(rows) x where ids ? (x->>'id')
        and (x->>'status'='נפרע' or x->'bankMatch'->>'phase' in ('deposited','cleared','missing'))
        and not (coalesce((x->'bankMatch'->>'provisionalReference')::boolean,false)
          and proposal ? 'bankItem' and netunim_internal.check_bank_same_item(x,proposal->'bankItem'))) then phase:='ambiguous'; end if;
      -- Never replace a proven returned state with an ambiguous advisory. It
      -- carries the prior debit identity needed for a future complete snapshot.
      if lifecycle_pass>1 then
        if phase<>'deposited' or not (proposal ? 'bankItem') or provisional_reference
          or jsonb_array_length(ids)<>1 or exists(select 1 from jsonb_array_elements(rows) x where ids ? (x->>'id')
            and (not netunim_internal.check_bank_redeposit_eligible(x,tx)
              or not netunim_internal.check_bank_full_item_equal(x->'bankMatch'->'bankItem',proposal->'bankItem')))
          or (select count(*) from jsonb_array_elements(rows) x
            where coalesce(x->>'account','עסקי')=case tx.account_role when 'home' then 'ביתי' else 'עסקי' end
              and netunim_internal.check_bank_same_item(coalesce(nullif(x->'bankMatch'->'bankItem','null'::jsonb),x),proposal->'bankItem'))<>1 then
          continue;
        end if;
      end if;
      if phase='deposited' and not provisional_reference then
        select jsonb_agg(jsonb_build_object('id',member->>'id','name',member->>'name','amount',member->'amount','dueDate',member->>'dueDate',
          'account',coalesce(member->>'account','עסקי'),'status','בקופה','checkNumber',member->>'checkNumber','bankItem',proposal->'bankItem')) into members
        from jsonb_array_elements(rows) member where ids ? (member->>'id');
        insert into netunim_internal.check_bank_claims(owner_id,document_name,transaction_id,account_key,account_role,check_ids,members,source_transaction,bank_members)
        values(p_snapshot.owner_id,'main',tx.id,p_snapshot.account_key,p_snapshot.account_role,ids,members,to_jsonb(tx),
          case when netunim_internal.check_bank_items(tx)->>'kind'='valid' then netunim_internal.check_bank_items(tx)->'items' end)
        on conflict(owner_id,transaction_id) do update set
          check_ids=netunim_internal.check_bank_claims.check_ids||excluded.check_ids,
          members=netunim_internal.check_bank_claims.members||excluded.members;
      elsif phase<>'deposited' then
        select jsonb_agg(x->>'id') into ids from jsonb_array_elements(proposal->'candidates') x;
      end if;
      nextrows:='[]';
      for c in select value from jsonb_array_elements(rows) loop
        if ids ? (c->>'id') and c->>'status' in ('בקופה','הופקד - במעקב','חזר')
          and (coalesce(c->'bankMatch'->>'phase','') not in ('deposited','cleared','missing')
            or (coalesce((c->'bankMatch'->>'provisionalReference')::boolean,false)
              and proposal ? 'bankItem' and netunim_internal.check_bank_same_item(c,proposal->'bankItem'))) then
          if lifecycle_pass>1 then
            -- Preserve the original return event, even when the return and
            -- redeposit were discovered together. Start a fresh maturity window.
            c:=netunim_internal.check_bank_record_history(c,p_snapshot.snapshot_at);
            redeposit_ids:=redeposit_ids||jsonb_build_array(c->>'id');
          end if;
          replacing_provisional_reference:=coalesce((c->'bankMatch'->>'provisionalReference')::boolean,false);
          event:=tx.id::text||':'||phase||case when phase='ambiguous' then ':'||md5(ids::text) else '' end;
          m:=jsonb_build_object('transactionId',tx.id,'accountKey',tx.account_key,'accountRole',tx.account_role,'phase',phase,'eventId',event,
            'bankItem',proposal->'bankItem','provisional',tx.status='pending',
            'matchMethod',case when proposal ? 'bankItem' and netunim_internal.check_bank_number(c->>'checkNumber')<>''
              and netunim_internal.check_bank_number(c->>'checkNumber')=proposal->'bankItem'->>'checkNumber' then 'number' else 'amount' end,
            'description',tx.description,'amount',tx.amount,'date',case when provisional_reference then (p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date else (tx.transaction_date at time zone 'Asia/Jerusalem')::date end,
            'detectedAt',case when c->'bankMatch'->>'eventId'=event then c->'bankMatch'->'detectedAt' else to_jsonb(p_snapshot.snapshot_at) end,
            'completedSeenDate',case when tx.status='completed' and phase='deposited' then (p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date end,
            'checkIds',ids,
            'previousStatus',case when replacing_provisional_reference then coalesce(c->'bankMatch'->>'previousStatus',c->>'status') else c->>'status' end,
            'previousDepositDate',case when replacing_provisional_reference then c->'bankMatch'->'previousDepositDate' else c->'depositDate' end);
          if proposal ? 'warning' then m:=m||jsonb_build_object('warning',proposal->>'warning'); end if;
          if provisional_reference then m:=m||jsonb_build_object('provisionalReference',true,'bankReference',tx.bank_reference); end if;
          c:=c||jsonb_build_object('bankMatch',m);
          if phase='deposited' then c:=c||jsonb_build_object('status','הופקד - במעקב',
            'depositDate',case when replacing_provisional_reference then coalesce(c->>'depositDate',m->>'date') else m->>'date' end,
            'clearedDate',null); end if;
        end if;
        nextrows:=nextrows||jsonb_build_array(c);
      end loop;
      rows:=nextrows;
    end loop;

    if lifecycle_pass>1 and redeposit_ids='[]'::jsonb then exit; end if;
    -- Linked checks keep their claim even after rejection, deletion or manual correction.
    -- Only new cycles are evaluated again within the same observation.
    nextrows:='[]';
    for c in select value from jsonb_array_elements(rows) loop
      m:=c->'bankMatch'; phase:=m->>'phase';
      remainder:=batches->(m->>'transactionId');reduced_survivor:=false;
      if (lifecycle_pass=1 or redeposit_ids ? (c->>'id'))
        and phase in ('deposited','cleared','missing') and coalesce(c->>'bankAutomationDisabled','false')<>'true'
        and m->>'accountKey'=p_snapshot.account_key
        and coalesce(c->>'account','עסקי')=(case p_snapshot.account_role when 'home' then 'ביתי' else 'עסקי' end) then
        select * into claim from netunim_internal.check_bank_claims where owner_id=p_snapshot.owner_id
          and (transaction_id=(m->>'transactionId')::bigint or previous_transaction_ids ? (m->>'transactionId'));
        select * into tx from public.bank_transactions where owner_id=p_snapshot.owner_id and id=coalesce(claim.transaction_id,(m->>'transactionId')::bigint) and account_role=p_snapshot.account_role;
        if found then
          m:=m||jsonb_build_object('transactionId',tx.id);
          if claim.check_ids is not null and not (m ? 'remainder') then m:=m||jsonb_build_object('checkIds',claim.check_ids); end if;
          pack:=netunim_internal.check_bank_items(tx);
          if pack->>'kind'='valid' and tx.presence_state='present' and tx.last_seen_at=p_snapshot.snapshot_at and (m->'bankItem' is null or m->'bankItem'='null'::jsonb) then
            select count(*),jsonb_agg(i)->0 into mapped_count,mapped_item from jsonb_array_elements(pack->'items') i where netunim_internal.check_bank_item_matches(c,i)
              and exists(select 1 from jsonb_array_elements(netunim_internal.check_bank_claim_members(claim)) member
                where member->>'id'=c->>'id' and netunim_internal.check_bank_same_item(member,i));
            if mapped_count=1 then m:=m||jsonb_build_object('bankItem',mapped_item,'matchMethod',case when netunim_internal.check_bank_number(c->>'checkNumber')=mapped_item->>'checkNumber' then 'number' else 'amount' end); end if;
          end if;
          if tx.status='completed' then m:=m||jsonb_build_object('provisional',false); end if;
          -- Clearing maturity belongs to the claimed deposit cycle, not to the latest
          -- enrichment response. New settlements receive a durable server-owned marker.
          -- For records already affected before this migration, recover the marker only
          -- when history proves the same claim was cleared and every later event is the
          -- benign continuity break fixed here (details unavailable / same row missing).
          settled_evidence_date:=netunim_internal.check_bank_date(m->>'settledEvidenceDate');
          cleared_history_date:=null;cleared_history_ord:=null;
          resume_from_prior_clear:=phase='cleared' and c->>'status'='נפרע';
          if settled_evidence_date is null and resume_from_prior_clear then
            settled_evidence_date:=netunim_internal.check_bank_date(c->>'clearedDate');
          end if;
          if jsonb_typeof(c->'bankHistory')='array' then
            select h.ord,netunim_internal.check_bank_date(left(h.value->>'recordedAt',10))
            into cleared_history_ord,cleared_history_date
            from jsonb_array_elements(c->'bankHistory') with ordinality h(value,ord)
            where h.value->>'phase'='cleared' and h.value->>'accountKey'=p_snapshot.account_key
              and (h.value->>'transactionId'=tx.id::text or claim.previous_transaction_ids ? (h.value->>'transactionId'))
            order by h.ord desc limit 1;
            if settled_evidence_date is null then settled_evidence_date:=cleared_history_date; end if;
            if not resume_from_prior_clear and cleared_history_ord is not null and phase in ('deposited','missing')
              and coalesce(m->>'warning','') in ('','details_unavailable')
              and exists(select 1 from jsonb_array_elements(c->'bankHistory') with ordinality h(value,ord)
                where h.ord>cleared_history_ord
                  and (h.value->>'transactionId'=tx.id::text or claim.previous_transaction_ids ? (h.value->>'transactionId'))
                  and (h.value->>'phase'='missing' or h.value->>'warning'='details_unavailable'))
              and not exists(select 1 from jsonb_array_elements(c->'bankHistory') with ordinality h(value,ord)
                where h.ord>cleared_history_ord and (
                  not (h.value->>'transactionId'=tx.id::text or claim.previous_transaction_ids ? (h.value->>'transactionId'))
                  or h.value->>'phase' not in ('deposited','missing')
                  or coalesce(h.value->>'warning','') not in ('','details_unavailable'))) then
              resume_from_prior_clear:=true;
            end if;
          end if;
          if settled_evidence_date is not null and m->>'settlementReopenReason'='deposit_missing' then resume_from_prior_clear:=true; end if;
          if settled_evidence_date is not null then m:=m||jsonb_build_object('settledEvidenceDate',settled_evidence_date); end if;
          if remainder is null and m ? 'remainder' then
            m:=m-'remainder';
            if m->>'warning' in ('batch_missing','batch_ambiguous') then m:=m-'warning'; end if;
          end if;
          if remainder->>'kind'='full' and m ? 'remainder' then
            m:=(m-'remainder')||jsonb_build_object('amount',remainder->'originalAmount','checkIds',remainder->'originalIds');
          end if;
          if remainder->>'kind'='reduced' then
            reduced_survivor:=remainder->'remainingIds' ? (c->>'id');
            m:=m||jsonb_build_object('remainder',remainder);
            if reduced_survivor then
              -- Verify future amount/number/count against the surviving subset, while
              -- immutable original membership stays available in the claim forever.
              m:=m||jsonb_build_object('amount',tx.amount,'checkIds',remainder->'remainingIds');
            end if;
          end if;
          number_confirmed:=netunim_internal.check_bank_number_confirmed(c,m,tx,rows);
          if number_confirmed then m:=m||jsonb_build_object('matchMethod','number'); end if;
          txday:=greatest((tx.transaction_date at time zone 'Asia/Jerusalem')::date,(tx.processed_date at time zone 'Asia/Jerusalem')::date);
          -- Amount-only returns are alerts and block clearing, but do not prove WHICH cheque returned.
          returncount:=0;
          for ret in select r.* from public.bank_transactions r where r.owner_id=p_snapshot.owner_id
            and r.account_key=p_snapshot.account_key and r.account_role=p_snapshot.account_role and r.amount<0
            and r.currency='ILS' and r.presence_state<>'missing'
            and netunim_internal.check_bank_kind(r.description)='return'
            and (r.transaction_date at time zone 'Asia/Jerusalem')::date>=txday
            and (r.transaction_date at time zone 'Asia/Jerusalem')::date<=txday+30
            and (r.transaction_date at time zone 'Asia/Jerusalem')::date<=(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date
          loop
            ret.amount:=-ret.amount;
            if netunim_internal.check_bank_candidates(netunim_internal.check_bank_claim_members(claim),ret)->>'kind'<>'none' then
              returncount:=returncount+1;
            end if;
          end loop;
          if reduced_survivor and remainder->>'evidence'='return_debits' then returncount:=0; end if;
          select r.* into ret from public.bank_transactions r where r.owner_id=p_snapshot.owner_id
            and r.account_key=p_snapshot.account_key and r.account_role=p_snapshot.account_role and r.amount<0
            and r.status='completed' and r.currency='ILS' and r.presence_state='present'
            and netunim_internal.check_bank_kind(r.description)='return'
            and (r.transaction_date at time zone 'Asia/Jerusalem')::date>=txday
            and (r.transaction_date at time zone 'Asia/Jerusalem')::date<=(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date
            and netunim_internal.check_bank_return_matches(c,m,r)
            and (select count(*) from jsonb_array_elements(rows) x where coalesce(x->>'account','עסקי')=coalesce(c->>'account','עסקי')
              and netunim_internal.check_bank_same_item(coalesce(nullif(x->'bankMatch'->'bankItem','null'::jsonb),x),coalesce(nullif(m->'bankItem','null'::jsonb),c)))=1
            order by r.transaction_date,r.id limit 1;
          if claim.conflicted then
            phase:='missing';m:=(m-'settlementReopenReason')||jsonb_build_object('warning','identity_conflict');
            c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null);
          elsif found then
            c:=netunim_internal.check_bank_record_history(c,p_snapshot.snapshot_at);
            phase:='returned'; c:=c||jsonb_build_object('status','חזר','clearedDate',null);
            m:=(m-'warning'-'settlementReopenReason')||jsonb_build_object('returnTransactionId',ret.id,'returnDate',(ret.transaction_date at time zone 'Asia/Jerusalem')::date,'reason',concat_ws(' · ',nullif(ret.message_headline,''),nullif(ret.message_detail,''),ret.description));
          elsif remainder->>'kind'='reduced' and not reduced_survivor then
            phase:='missing';m:=(m-'settlementReopenReason')||jsonb_build_object('warning','batch_missing');
            c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null);
          elsif remainder->>'kind'='ambiguous' then
            phase:='missing';m:=(m-'settlementReopenReason')||jsonb_build_object('warning','batch_ambiguous','remainder',remainder);
            c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null);
          elsif reduced_survivor and c->'bankMatch'->'remainder' is distinct from remainder then
            phase:='deposited';m:=(m-'warning'-'settlementReopenReason')||jsonb_build_object('completedSeenDate',case when tx.status='completed' then (p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date end);
            c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null);
          elsif tx.presence_state='missing' then
            phase:='missing';
            -- A removed credit revokes the visible cleared state and must alert. If it
            -- was already mature, remember that only this same-deposit disappearance
            -- caused the reopen so an exact reappearance can restore maturity at once.
            if settled_evidence_date is not null and resume_from_prior_clear then
              m:=m||jsonb_build_object('settlementReopenReason','deposit_missing');
            else m:=m-'settlementReopenReason'; end if;
            if c->>'status'='נפרע' then c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null); end if;
          elsif returncount>0 then
            m:=(m-'settlementReopenReason')||jsonb_build_object('warning','possible_return');
            if c->>'status'='נפרע' then phase:='deposited';c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null); end if;
          elsif pack->>'kind'='none' and m->'bankItem' is not null and m->'bankItem'<>'null'::jsonb
            and not (tx.status='pending' and coalesce((m->>'provisionalReference')::boolean,false)) then
            if settled_evidence_date is not null and resume_from_prior_clear then
              -- Loss of cheque-detail enrichment is not evidence that an already
              -- matured cheque became unsettled. Keep the cleared state and expose
              -- a diagnostic warning until structured details return.
              phase:='cleared';
              m:=(m-'settlementReopenReason')||jsonb_build_object('warning','details_unavailable_after_clear');
              c:=c||jsonb_build_object('status','נפרע','clearedDate',coalesce(nullif(c->>'clearedDate',''),settled_evidence_date::text));
            else
              m:=(m-'settlementReopenReason')||jsonb_build_object('warning','details_unavailable');
              if c->>'status'='נפרע' then phase:='deposited';c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null); end if;
            end if;
          elsif tx.amount<>(m->>'amount')::numeric or tx.currency<>'ILS' or tx.status not in ('pending','completed')
            or coalesce(netunim_internal.check_bank_kind(tx.description),'') not in ('deposit','redeposit')
            or pack->>'kind'='invalid'
            or (pack->>'kind'='valid' and not exists(select 1 from jsonb_array_elements(pack->'items') i
              where netunim_internal.check_bank_item_matches(coalesce(nullif(m->'bankItem','null'::jsonb),c),i)))
            or (pack->>'kind'='valid' and m->'bankItem' is not null and m->'bankItem'<>'null'::jsonb and not exists(
              select 1 from jsonb_array_elements(pack->'items') i where netunim_internal.check_bank_same_item(m->'bankItem',i)))
            or (pack->>'kind'='none' and netunim_internal.check_bank_number(c->>'checkNumber')<>''
              and jsonb_typeof(tx.check_details->'checkNumbers')='array' and tx.check_details->'checkNumbers'<>'[]'::jsonb
              and not exists(select 1 from jsonb_array_elements_text(tx.check_details->'checkNumbers') n where netunim_internal.check_bank_number(n)=netunim_internal.check_bank_number(c->>'checkNumber')))
            or (pack->>'kind'<>'valid' and coalesce(remainder->>'evidence','')<>'return_debits' and coalesce(tx.check_details->>'checkCount','') ~ '^[1-9][0-9]*$'
              and (tx.check_details->>'checkCount')::numeric<>jsonb_array_length(m->'checkIds')) then
            phase:='missing';m:=(m-'settlementReopenReason')||jsonb_build_object('warning','changed');
            c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null);
          elsif tx.last_seen_at=p_snapshot.snapshot_at and pack->>'kind'='valid'
            and netunim_internal.check_bank_number(c->>'checkNumber')<>'' and not number_confirmed then
            phase:='deposited';m:=(m-'settlementReopenReason')||jsonb_build_object('warning','number_ambiguous');
            c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null);
          elsif phase='missing' and tx.presence_state='present' and tx.last_seen_at=p_snapshot.snapshot_at then
            m:=m-'warning';
            if settled_evidence_date is not null and resume_from_prior_clear then
              -- Reappearance of the same claimed deposit restores the already-proven
              -- cleared state immediately; it does not start a new clearing window.
              phase:='cleared';m:=m-'settlementReopenReason';
              c:=c||jsonb_build_object('status','נפרע','clearedDate',settled_evidence_date::text);
            else phase:='deposited'; end if;
          elsif p_fresh and tx.status='completed' and tx.presence_state='present' and tx.last_seen_at=p_snapshot.snapshot_at then
            if m->>'completedSeenDate' is null then m:=m||jsonb_build_object('completedSeenDate',(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date); end if;
            clearafter:=netunim_internal.check_bank_clear_after(greatest(txday,(m->>'completedSeenDate')::date));
            m:=m||jsonb_build_object('clearAfter',clearafter);
            if clearafter is null then m:=m||jsonb_build_object('warning','calendar');
            elsif m->>'warning' in ('calendar','possible_return','details_unavailable','details_unavailable_after_clear','number_ambiguous') then m:=m-'warning'; end if;
            if settled_evidence_date is not null and resume_from_prior_clear and not (m ? 'warning') then
              phase:='cleared';m:=m-'settlementReopenReason';
              c:=c||jsonb_build_object('status','נפרע','clearedDate',settled_evidence_date::text);
            elsif p_fresh and clearafter is not null and (p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date>=clearafter
              and p_snapshot.coverage_from<=txday and p_snapshot.coverage_to>=(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date
              and (number_confirmed or c->>'bankReview'=m->>'eventId') and not (c->'bankMatch' ? 'warning')
              and m->'bankItem' is not distinct from c->'bankMatch'->'bankItem' and coalesce((c->'bankMatch'->>'provisional')::boolean,false)=false
              and phase='deposited' then
              phase:='cleared';settled_evidence_date:=(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date;
              m:=(m-'settlementReopenReason')||jsonb_build_object('settledEvidenceDate',settled_evidence_date);
              c:=c||jsonb_build_object('status','נפרע','clearedDate',settled_evidence_date::text);
            end if;
          end if;
          if tx.last_seen_at=p_snapshot.snapshot_at then
            m:=m||jsonb_build_object('autoConfirmed',number_confirmed and phase in ('deposited','cleared') and not (m ? 'warning'));
          elsif phase not in ('deposited','cleared') or m ? 'warning' then m:=m-'autoConfirmed'; end if;
          event:=m->>'eventId';
          if coalesce((m->>'autoConfirmed')::boolean,false) is distinct from coalesce((c->'bankMatch'->>'autoConfirmed')::boolean,false) or phase is distinct from c->'bankMatch'->>'phase' or m->>'warning' is distinct from c->'bankMatch'->>'warning'
            or m->'remainder' is distinct from c->'bankMatch'->'remainder'
            or m->'bankItem' is distinct from c->'bankMatch'->'bankItem' or m->'provisional' is distinct from c->'bankMatch'->'provisional'
            or m->'provisionalReference' is distinct from c->'bankMatch'->'provisionalReference' then
            event:=tx.id::text||':'||phase||':'||p_snapshot.snapshot_at::text;
          end if;
          c:=c||jsonb_build_object('bankMatch',m||jsonb_build_object('phase',phase,'eventId',event));
        else
          c:=c||jsonb_build_object('status','הופקד - במעקב','clearedDate',null,'bankMatch',(m-'autoConfirmed')||jsonb_build_object('phase','missing','eventId',(m->>'transactionId')||':missing'));
        end if;
      end if;
      nextrows:=nextrows||jsonb_build_array(c);
    end loop;
    rows:=nextrows;
    lifecycle_pass:=lifecycle_pass+1;
  end loop;
  nextrows:='[]';
  for c in select value from jsonb_array_elements(rows) loop
    if coalesce(c->>'bankAutomationDisabled','false')<>'true'
      and coalesce(c->'bankMatch'->>'phase','') in ('','overdue','unverified')
      and coalesce(c->>'account','עסקי')=(case p_snapshot.account_role when 'home' then 'ביתי' else 'עסקי' end)
      and c->>'status' in ('בקופה','הופקד - במעקב')
      and netunim_internal.check_bank_date(c->>'dueDate') between p_snapshot.coverage_from and (p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date-1
      and p_snapshot.coverage_to>=(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date then
      phase:=case c->>'status' when 'בקופה' then 'overdue' else 'unverified' end;
      event:='no-bank:'||p_snapshot.account_key||':'||(c->>'id')||':'||(c->>'dueDate')||':'||phase;
      if c->'bankMatch'->>'eventId' is distinct from event then
        c:=c||jsonb_build_object('bankMatch',jsonb_build_object('phase',phase,'eventId',event,'accountKey',p_snapshot.account_key,
          'observedDate',(p_snapshot.snapshot_at at time zone 'Asia/Jerusalem')::date,'date',c->>'dueDate'));
      end if;
    end if;
    nextrows:=nextrows||jsonb_build_array(c);
  end loop;
  select coalesce(jsonb_agg(netunim_internal.check_bank_record_history(a.c,p_snapshot.snapshot_at) order by a.ord),'[]')
    into nextrows from jsonb_array_elements(nextrows) with ordinality a(c,ord);
  if nextrows is distinct from doc.state->'checks' then
    perform set_config('app.check_bank_reconcile','1',true);
    perform netunim_internal.save_shared_checks_document('main',doc.revision,jsonb_build_object('checks',nextrows));
    perform set_config('app.check_bank_reconcile','0',true);
  end if;
  return;
end $$;

-- Invalidate cached reconciliation results for the new matching policy.
insert into netunim_internal.check_bank_refresh_state(owner_id,requested_at)
  select distinct b.owner_id,statement_timestamp() from public.bank_transaction_snapshots b
  where exists(select 1 from public.shared_checks_documents d where d.owner_id=b.owner_id and d.document_name='main')
  on conflict(owner_id) do update set evaluated_key=null,requested_at=excluded.requested_at;

commit;
