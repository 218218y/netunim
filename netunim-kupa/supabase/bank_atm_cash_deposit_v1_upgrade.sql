-- Add a single identity inside the existing scoped, unique pending-candidate
-- search. Keep the source visibility guard, ID reuse and stale-row cleanup.
begin;
do $migration$
declare
  definition text := pg_get_functiondef('netunim_internal.merge_bank_transactions(text,text,jsonb)'::regprocedure);
  anchor text := $ref$          (v_reference not in ('','0') and b.bank_reference=v_reference$ref$;
  atm_clause text := $atm$          (
            b.description='העברה' and v_description ~ '^הפק(דת|[.])? +מזומן *[-־] *בנקט$'
            and v_amount>0 and b.currency='ILS' and r->>'currency'='ILS'
            and b.activity_type_code=1 and v_activity=1
            and b.balance_after=v_balance
            and b.bank_serial='0' and v_serial ~ '^[1-9][0-9]*$'
            and v_reference ~ '^[0-9]{4}$' and v_reference<>'0000'
            and b.bank_reference=v_reference||'0'
            and (b.processed_date at time zone 'Asia/Jerusalem')::date=(v_date at time zone 'Asia/Jerusalem')::date
            and (v_processed at time zone 'Asia/Jerusalem')::date=(v_date at time zone 'Asia/Jerusalem')::date
            and (b.transaction_date at time zone 'Asia/Jerusalem')::date<=(v_date at time zone 'Asia/Jerusalem')::date
            and not b.cheque and (r->>'cheque')::boolean=false
            and nullif(b.check_details,'null'::jsonb) is null and r->>'checkDetails' is null
            and nullif(b.credit_settlement_details,'null'::jsonb) is null and r->>'creditSettlementDetails' is null
            and r->>'senderAccount' is null
            and coalesce(b.party_name,'')='' and v_party_name=''
            and coalesce(b.message_detail,'')='' and coalesce(r->>'messageDetail','')=''
            -- The four-digit reference can repeat. Refuse competing final rows
            -- with the same amount and running balance, regardless of order.
            and not exists (
              select 1 from jsonb_array_elements(p_transactions) other(value)
              where other.value->>'mergeKey'<>r->>'mergeKey'
                and other.value->>'status' is distinct from 'pending'
                and nullif(other.value->>'amount','')::numeric=v_amount
                and nullif(other.value->>'balanceAfter','')::numeric=v_balance
                and (nullif(other.value->>'date','')::timestamptz at time zone 'Asia/Jerusalem')::date
                    =(v_date at time zone 'Asia/Jerusalem')::date
            )
          )
          or
$atm$;
begin
  if length(definition)-length(replace(definition,anchor,''))<>length(anchor)
    or position(atm_clause in definition)>0 then
    raise exception 'Unexpected bank merge definition for ATM cash deposits';
  end if;
  execute replace(definition,anchor,atm_clause||anchor);
end
$migration$;
commit;
