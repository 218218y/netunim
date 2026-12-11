begin;
set local lock_timeout='2s';
set local statement_timeout='60s';

-- A previously absent issuer purchase clock may become available, including
-- on a future installment. Keep all other protected evidence and consume each
-- occurrence exactly once. The browser retains a known clock on omission;
-- direct writes that erase or alter known clocks remain prohibited here.
create function netunim_internal.credit_month_evidence_enrichment(old_tx jsonb,new_tx jsonb) returns boolean
language sql immutable set search_path=pg_catalog,netunim_internal as $f$
 select coalesce(netunim_internal.credit_amount_enrichment(old_tx,new_tx),false) or coalesce((
  coalesce(nullif(old_tx->>'id',''),old_tx->>'identifier','')<>''
  and coalesce(nullif(old_tx->>'id',''),old_tx->>'identifier','')=coalesce(nullif(new_tx->>'id',''),new_tx->>'identifier','')
  and old_tx->>'status'='completed' and new_tx->>'status'='completed'
  and coalesce(old_tx->>'transactionTime','')=''
  and new_tx->>'transactionTime'~'^([01][0-9]|2[0-3]):[0-5][0-9]$'
  and coalesce(old_tx->>'description','') not in ('','עסקת אשראי')
  and netunim_internal.credit_source_evidence(old_tx,new_tx || jsonb_build_object('transactionTime',old_tx->'transactionTime'))
  and (netunim_internal.credit_financial_key(old_tx)=netunim_internal.credit_financial_key(new_tx || jsonb_build_object('transactionTime',old_tx->'transactionTime'))
    or netunim_internal.credit_amount_enrichment(old_tx,new_tx || jsonb_build_object('transactionTime',old_tx->'transactionTime')))
 ),false)
$f$;
revoke all on function netunim_internal.credit_month_evidence_enrichment(jsonb,jsonb) from public,anon,authenticated;

create or replace function netunim_internal.credit_history_preserved(previous jsonb,incoming jsonb,day text) returns boolean
language plpgsql immutable set search_path=pg_catalog,netunim_internal as $f$
declare source jsonb;candidate jsonb;candidates jsonb;remaining jsonb:='[]';used bigint[]:=array[]::bigint[];matches bigint[];position bigint;
begin
 select coalesce(jsonb_agg(jsonb_build_object('month',month,'tx',tx)),'[]') into candidates from netunim_internal.credit_month_rows(incoming);
 for source in select jsonb_build_object('month',month,'tx',tx) from netunim_internal.credit_month_rows(previous)
 where month<left(day,7) or coalesce(tx->>'status','completed')='completed' and (coalesce(tx->>'type','')<>'statement_adjustment'
 or not coalesce(tx->>'processedDate'~'^[0-9]{4}-[0-9]{2}-[0-9]{2}',false) or left(tx->>'processedDate',10)<=day) loop
  select ordinal into position from jsonb_array_elements(candidates) with ordinality rows(value,ordinal)
  where not(ordinal=any(used)) and value->>'month'=source->>'month'
   and netunim_internal.credit_financial_key(value->'tx')=netunim_internal.credit_financial_key(source->'tx') limit 1;
  if position is null then remaining:=remaining||jsonb_build_array(source);else used:=array_append(used,position);end if;
 end loop;
 for source in select value from jsonb_array_elements(remaining) loop
  select array_agg(ordinal) into matches from jsonb_array_elements(candidates) with ordinality rows(value,ordinal)
  where not(ordinal=any(used)) and value->>'month'=source->>'month' and netunim_internal.credit_month_evidence_enrichment(source->'tx',value->'tx');
  if coalesce(cardinality(matches),0)<>1 then return false;end if;
  candidate:=candidates->((matches[1]-1)::integer);
  if (select count(*) from jsonb_array_elements(remaining) old where old->>'month'=candidate->>'month'
    and netunim_internal.credit_month_evidence_enrichment(old->'tx',candidate->'tx'))<>1 then return false;end if;
  used:=used||matches;
 end loop;
 return true;
end $f$;
commit;
