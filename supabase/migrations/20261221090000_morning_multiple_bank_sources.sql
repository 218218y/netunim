-- One Morning receipt may settle several bank credits of the same customer.
-- source_bank_transaction_id remains the primary source for every existing
-- reader; the remaining sources are frozen beside it when the operation is
-- reserved. Bank links are recorded for all sources together or for none.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

alter table public.morning_document_operations
  add column additional_bank_transaction_ids bigint[],
  add constraint morning_document_operations_additional_sources_check check (
    additional_bank_transaction_ids is null or (
      source_kind='bank'
      and array_ndims(additional_bank_transaction_ids)=1
      and cardinality(additional_bank_transaction_ids) between 1 and 11
      and array_position(additional_bank_transaction_ids,null) is null
      and array_position(additional_bank_transaction_ids,source_bank_transaction_id) is null
      and 0<all(additional_bank_transaction_ids)
    ) is true
  );

create function netunim_internal.freeze_morning_additional_bank_sources()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' then
    if new.additional_bank_transaction_ids is distinct from old.additional_bank_transaction_ids then
      raise exception 'morning_bank_sources_immutable' using errcode='22023';
    end if;
  elsif new.additional_bank_transaction_ids is not null and (
    new.state<>'reserved' or new.document_type not in (320,400)
    or (select count(distinct id) from unnest(new.additional_bank_transaction_ids) id)
      <>cardinality(new.additional_bank_transaction_ids)
  ) then
    raise exception 'invalid_morning_bank_sources' using errcode='22023';
  end if;
  return new;
end $$;
create trigger morning_additional_bank_sources_frozen
  before insert or update on public.morning_document_operations
  for each row execute function netunim_internal.freeze_morning_additional_bank_sources();
revoke all on function netunim_internal.freeze_morning_additional_bank_sources()
  from public,anon,authenticated,service_role;

-- A document still belongs to exactly one operation (enforced by the ledger).
-- Its link identity is now the pair of document and bank transaction.
alter table public.bank_transaction_document_links
  drop constraint bank_transaction_document_links_owner_id_operation_id_key,
  drop constraint bank_transaction_document_links_environment_document_id_key,
  add constraint bank_transaction_document_links_operation_transaction_key
    unique(owner_id,operation_id,transaction_id),
  add constraint bank_transaction_document_links_document_transaction_key
    unique(environment,document_id,transaction_id);

-- Same service-only entry point and row shape as before. It returns one row per
-- source, primary first, so an older Edge deployment keeps reading the primary.
create or replace function public.record_verified_bank_morning_document(
  p_owner_id uuid,
  p_operation_id uuid
)
returns table(transaction_id bigint,handled_at timestamptz,link_id bigint)
language plpgsql
security invoker
set search_path=pg_catalog,public
as $$
declare
  v_op public.morning_document_operations%rowtype;
  v_sources bigint[];
  v_partial_deposits bigint[];
  v_eligible integer;
  v_required numeric;
begin
  if p_owner_id is null or p_operation_id is null then
    raise exception 'invalid_bank_morning_link_input' using errcode='22023';
  end if;
  if auth.role() is distinct from 'service_role' then
    raise exception 'service_role_required' using errcode='42501';
  end if;

  select * into v_op
    from public.morning_document_operations o
   where o.operation_id=p_operation_id and o.owner_id=p_owner_id
   for update;
  if not found or v_op.source_kind<>'bank' or v_op.source_bank_transaction_id is null
     or v_op.state<>'created' or v_op.document_id is null or v_op.verified_at is null
     or v_op.document_type not in (320,400) then
    raise exception 'bank_morning_operation_not_verified' using errcode='22023';
  end if;
  v_sources:=array[v_op.source_bank_transaction_id]||coalesce(v_op.additional_bank_transaction_ids,'{}'::bigint[]);

  -- One lock order for every document that shares any of these transactions.
  perform 1 from public.bank_transactions b
   where b.owner_id=p_owner_id and b.id=any(v_sources)
   order by b.id
   for update;

  -- A document may intentionally cover only some cheques of an aggregate
  -- deposit; such a deposit neither bounds the amount nor becomes handled.
  with sources as (
    select b.id,round(b.amount::numeric,2) as amount,
      case when coalesce(b.cheque,false)
          and coalesce(b.check_details->>'kind','')='deposit'
          and jsonb_typeof(b.check_details->'checkItems')='array'
        then jsonb_array_length(b.check_details->'checkItems')>1
        else false end as partial_deposit
      from public.bank_transactions b
     where b.owner_id=p_owner_id and b.id=any(v_sources)
       and b.account_role='business' and b.status='completed'
       and upper(coalesce(b.currency,'ILS'))='ILS' and b.amount>0
  )
  select count(*),coalesce(sum(s.amount) filter (where not s.partial_deposit),0),
         coalesce(array_agg(s.id) filter (where s.partial_deposit),'{}'::bigint[])
    into v_eligible,v_required,v_partial_deposits
    from sources s;
  if v_eligible<>cardinality(v_sources) then
    raise exception 'bank_morning_transaction_not_eligible' using errcode='22023';
  end if;
  if round(v_op.amount::numeric,2)<v_required then
    raise exception 'bank_morning_document_below_transaction_amount' using errcode='22023';
  end if;

  insert into public.bank_transaction_document_links(
    owner_id,transaction_id,operation_id,environment,document_id,document_number,
    document_type,document_amount,bank_amount,verified_at
  )
  select p_owner_id,b.id,v_op.operation_id,v_op.environment,v_op.document_id,coalesce(v_op.document_number,''),
         v_op.document_type,v_op.amount,b.amount,v_op.verified_at
    from unnest(v_sources) with ordinality s(id,position)
    join public.bank_transactions b on b.id=s.id and b.owner_id=p_owner_id
   order by s.position
  on conflict on constraint bank_transaction_document_links_operation_transaction_key do update
    set document_id=excluded.document_id,
        document_number=excluded.document_number,
        document_type=excluded.document_type,
        document_amount=excluded.document_amount,
        bank_amount=excluded.bank_amount,
        verified_at=excluded.verified_at;

  update public.bank_transactions b
     set handled_at=coalesce(b.handled_at,v_op.verified_at,now())
   where b.owner_id=p_owner_id and b.id=any(v_sources) and b.id<>all(v_partial_deposits);

  return query
    select b.id,b.handled_at,l.id
      from unnest(v_sources) with ordinality s(id,position)
      join public.bank_transactions b on b.id=s.id and b.owner_id=p_owner_id
      join public.bank_transaction_document_links l
        on l.owner_id=p_owner_id and l.operation_id=v_op.operation_id and l.transaction_id=b.id
     order by s.position;
end $$;
revoke all on function public.record_verified_bank_morning_document(uuid,uuid) from public,anon,authenticated;
grant execute on function public.record_verified_bank_morning_document(uuid,uuid) to service_role;

-- A cheque imported from a multi-source document belongs to its own deposit.
-- The recovery lists must return one row per operation, linked only when every
-- source is linked. Fail if any expected prior definition has changed.
do $migration$
declare
  target regprocedure;
  definition text;
  changes text[][];
  previous text;
begin
  changes:=array[
    array['netunim_internal.register_morning_checks(uuid)',
      $sql$'bankTransactionId',case when payment->>'bankSourceKey' like 'check:%' then op.source_bank_transaction_id end,$sql$,
      $sql$'bankTransactionId',case when payment->>'bankSourceKey' like 'check:%'
        then coalesce((payment->>'bankTransactionId')::bigint,op.source_bank_transaction_id) end,$sql$],
    array['netunim_internal.register_morning_checks(uuid)',
      $sql$c:=(payment-'paymentIndex')||$sql$,
      $sql$c:=(payment-'paymentIndex'-'bankTransactionId')||$sql$]
  ];
  for i in 1..4 loop
    changes:=changes||array[array[
      case i when 1 then 'public.list_morning_recovery_operations(uuid,text)'
        else format('public.list_morning_recovery_operations_v%s(uuid,text,text,text,int,timestamptz,uuid)',i) end,
      $sql$left join public.bank_transaction_document_links l on l.owner_id=m.owner_id and l.operation_id=m.operation_id$sql$,
      $sql$left join lateral (select max(link.id) as id,max(link.created_at) as created_at
      from public.bank_transaction_document_links link
      where link.owner_id=m.owner_id and link.operation_id=m.operation_id
      having count(*)>coalesce(cardinality(m.additional_bank_transaction_ids),0)) l on true$sql$]];
  end loop;
  for i in 1..array_length(changes,1) loop
    target:=changes[i][1]::regprocedure;
    definition:=pg_get_functiondef(target);
    previous:=changes[i][2];
    if length(definition)-length(replace(definition,previous,''))<>length(previous) then
      raise exception 'Unexpected Morning function definition: %',target;
    end if;
    execute replace(definition,previous,changes[i][3]);
  end loop;
end
$migration$;

commit;
notify pgrst,'reload schema';
