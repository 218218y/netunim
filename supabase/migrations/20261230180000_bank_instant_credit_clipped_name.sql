-- Settlement can clip the start of the first Hebrew word, leaving the
-- rest of a multi-word party name intact. The existing merge caller requires
-- a unique pending candidate, equal balance, activity, amount, local day
-- and matching account digits before it can use this variant.
begin;

create or replace function netunim_internal.bank_instant_credit_name_prefix_variant(
  p_pending_party text,p_completed_party text)
returns boolean language plpgsql immutable strict
set search_path=pg_catalog
as $name$
declare
  pending_words text[]:=regexp_split_to_array(lower(btrim(p_pending_party)),'[[:space:]]+');
  completed_words text[]:=regexp_split_to_array(lower(btrim(p_completed_party)),'[[:space:]]+');
  word_count integer;
begin
  word_count:=cardinality(pending_words);
  if word_count<3 or word_count<>cardinality(completed_words)
    or length(pending_words[1])<3 or length(completed_words[1])<3
    or pending_words[2:word_count] is distinct from completed_words[2:word_count] then
    return false;
  end if;
  return pending_words[1]='מ'||completed_words[1]
    or completed_words[1]='מ'||pending_words[1]
    or (
      length(pending_words[1])-length(completed_words[1]) between 1 and 3
      and pending_words[1] collate "C" ~ '^[א-ת]+$'
      and completed_words[1] collate "C" ~ '^[א-ת]{4,}$'
      and right(pending_words[1],length(completed_words[1]))=completed_words[1]
    );
end
$name$;
revoke all on function netunim_internal.bank_instant_credit_name_prefix_variant(text,text)
  from public,anon,authenticated;

commit;
