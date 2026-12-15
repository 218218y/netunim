import {kupaAccountCashflowData} from './readout.js';
import {bankChequeTransitionNeedsReview} from '../../shared/bank-transaction-order.js';
import {readBankMoney} from '../../shared/bank-money-value.js';
import {evidenceDate,evidenceTimestamp} from '../../shared/observation-time.js';

const RETURNED_CHEQUE_ALERT_KIND='returned_cheque';
const RETURNED_CHEQUE_PATTERNS=[
  /^החזרת\s+(?:שיק(?:ים)?|צ[׳']?ק(?:ים)?|המחא(?:ה|ות))(?:$|[\s.:,;()\-–—־])/u,
  /^(?:שיק|צ[׳']?ק|המחאה)\s+(?:הוחזר|חזר)(?:$|[\s.:,;()\-–—־])/u,
  /^(?:returned|return)\s+(?:check|cheque)s?(?:$|[\s.:,;()\-–—])/iu,
];

// Keep the explicit redeposit descriptions aligned with the Bridge classifier
// and check_bank_kind. Older archive rows can have kind='deposit' for these.
const REDEPOSIT_PATTERNS=[
  /^הצ\.?\s*(?:שיק|צ'?ק)\s+חוזר(?:\s*[\-–—־]\s*|\s+)נט$/u,
  /^הפק(?:דת|דה)?\.?\s*(?:שיק(?:ים)?|צ'?ק(?:ים)?|המחא(?:ה|ות))\s+חוזר(?:ים)?$/u,
];
const CHEQUE_IDENTITY_FIELDS=['bankNumber','branchNumber','accountNumber','checkNumber'];
const BANK_DAY_FORMAT=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'});

function text(value){return String(value??'').replace(/\s+/g,' ').trim()}
function trimReason(value){return text(value).replace(/^[\s:;,.·•\-–—]+|[\s:;,.·•\-–—]+$/gu,'').trim()}
function returnedChequeAcknowledged(row){return !!row?.alertAcknowledgements?.[RETURNED_CHEQUE_ALERT_KIND]}

export function bankReturnedCheque(row){
  const description=text(row?.description);
  return !!description&&RETURNED_CHEQUE_PATTERNS.some(pattern=>pattern.test(description));
}

function bankRedepositedCheque(row){
  const description=text(row?.description).replace(/[\u05f3\u05f4'’׳״]/g,"'");
  return REDEPOSIT_PATTERNS.some(pattern=>pattern.test(description));
}
function archiveIdOf(row){
  const id=Number(row?.archiveId);
  return Number.isSafeInteger(id)&&id>0?id:null;
}
function chequeIdentifier(value){
  if(typeof value!=='string')return '';
  const raw=value.trim();
  return /^[0-9]+$/u.test(raw)?raw.replace(/^0+/u,''):'';
}
function positiveCents(value){
  const amount=readBankMoney(value);
  if(amount===null||amount<=0||!/^\d+(?:\.\d{1,2})?$/u.test(String(amount)))return null;
  const cents=Math.round(amount*100);
  return Number.isSafeInteger(cents)?cents:null;
}
function bankEventDay(value){
  if(evidenceDate(value))return value;
  if(!evidenceTimestamp(value))return '';
  const parts=Object.fromEntries(BANK_DAY_FORMAT.formatToParts(new Date(value)).map(part=>[part.type,part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// Require the complete structured cheque table: full printed identity, exact
// cents, matching transaction total, and no conflicting/partial detail. Never
// substitute the movement reference or amount alone for a cheque identity.
function chequeEvidenceKeys(row,kind){
  const detail=row?.checkDetails,items=detail?.checkItems,amount=readBankMoney(row?.amount);
  if(row?.currency!=='ILS'||amount===null||(kind==='return'?amount>=0:amount<=0)||
    !Array.isArray(items)||!items.length||items.length>50||text(detail.warning)||
    (detail.checkCount!=null&&detail.checkCount!==items.length))return null;
  if(detail.kind&&(kind==='return'?detail.kind!=='returned':!['returned_credit','deposit'].includes(detail.kind)))return null;
  const total=positiveCents(Math.abs(amount)),keys=new Set(),numbers=new Set();
  if(total===null)return null;
  let sum=0;
  for(const item of items){
    const parts=CHEQUE_IDENTITY_FIELDS.map(field=>chequeIdentifier(item?.[field])),cents=positiveCents(item?.amount);
    if(parts.some(part=>!part)||cents===null)return null;
    const key=JSON.stringify([...parts,cents]);
    if(keys.has(key))return null;
    keys.add(key);numbers.add(parts[3]);sum+=cents;
  }
  if(sum!==total)return null;
  if(detail.checkNumbers!=null&&(!Array.isArray(detail.checkNumbers)||
    detail.checkNumbers.some(number=>!numbers.has(chequeIdentifier(number)))))return null;
  return keys;
}

// An incomplete intervening debit may represent the same printed cheque.
// Such evidence cannot resolve anything, but it can make an otherwise exact
// pair ambiguous. Only a complete, independent list of different cheque
// numbers or an insufficient debit total can rule this possibility out.
function unverifiedReturnEvidence(row,day){
  const amount=readBankMoney(row.amount),detail=row.checkDetails;
  if(row.currency!=='ILS'||(amount!==null&&amount>=0))return null;
  const numbers=new Set((Array.isArray(detail?.checkNumbers)?detail.checkNumbers:[]).map(chequeIdentifier).filter(Boolean));
  for(const item of Array.isArray(detail?.checkItems)?detail.checkItems:[]){
    const number=chequeIdentifier(item?.checkNumber);if(number)numbers.add(number);
  }
  const completeNumbers=!text(detail?.warning)&&Number.isSafeInteger(detail?.checkCount)&&detail.checkCount>0&&detail.checkCount===numbers.size;
  return {day,total:amount===null?null:positiveCents(-amount),numbers,completeNumbers};
}
function hasUnverifiedReturn(rows,from,to,key){
  const [,,,number,cents]=JSON.parse(key);
  let low=0,high=rows.length;
  while(low<high){const mid=Math.floor((low+high)/2);if(rows[mid].day<from)low=mid+1;else high=mid;}
  for(let i=low;i<rows.length&&rows[i].day<=to;i++){
    const candidate=rows[i];
    if((candidate.total===null||candidate.total>=cents)&&(!candidate.completeNumbers||candidate.numbers.has(number)))return true;
  }
  return false;
}

// Project active incidents from the authoritative archive, without writing a
// manual acknowledgement or altering a transaction. Each credit can close at
// most one earlier return per printed cheque. Same-day event order is not
// proven by Hapoalim's dates (nor by archive ids), so ambiguous cycles stay
// visible. A batch warning closes only when every item has been represented.
function resolvedReturnedCheques(rows){
  const eventsByCheque=new Map(),remainingByReturn=new Map(),unverifiedReturns=[];
  for(const row of rows){
    const kind=bankReturnedCheque(row)?'return':bankRedepositedCheque(row)?'redeposit':'';
    if(!kind||archiveIdOf(row)===null)continue;
    const day=bankEventDay(row.date),keys=chequeEvidenceKeys(row,kind);
    if(!day)continue;
    if(!keys){
      if(kind==='return'){const evidence=unverifiedReturnEvidence(row,day);if(evidence)unverifiedReturns.push(evidence);}
      continue;
    }
    const confirmed=row.status==='completed'&&row.presenceState==='present';
    if(kind==='redeposit'&&!confirmed)continue;
    if(kind==='return'&&confirmed)remainingByReturn.set(row,new Set(keys));
    for(const key of keys){
      if(!eventsByCheque.has(key))eventsByCheque.set(key,[]);
      eventsByCheque.get(key).push({row,kind,day});
    }
  }
  unverifiedReturns.sort((a,b)=>a.day.localeCompare(b.day));
  for(const [key,events] of eventsByCheque){
    events.sort((a,b)=>a.day.localeCompare(b.day));
    let waiting=null,ambiguous=false;
    for(let i=0;i<events.length;){
      const event=events[i];let end=i+1;
      while(end<events.length&&events[end].day===event.day)end++;
      if(end>i+1){
        // Do not infer a sequence within the same day or reuse a credit.
        ambiguous=ambiguous||!!waiting||events.slice(i,end).some(x=>x.kind==='return');
        waiting=null;
      }else if(event.kind==='return'){
        if(waiting||ambiguous){waiting=null;ambiguous=true;}
        else waiting=event;
      }else{
        if(waiting&&!ambiguous&&!hasUnverifiedReturn(unverifiedReturns,waiting.day,event.day,key))
          remainingByReturn.get(waiting.row)?.delete(key);
        waiting=null;ambiguous=false;
      }
      i=end;
    }
  }
  return new Set([...remainingByReturn].filter(([,remaining])=>remaining.size===0).map(([row])=>row));
}

export function bankReturnedChequeReason(row){
  const headline=text(row?.messageHeadline),detail=text(row?.messageDetail),memo=text(row?.memo);
  const marker=/סיבת\s+החזרה\s*[:\-–—]?\s*(.*)$/u;
  for(const value of [headline,detail,memo]){
    const match=value.match(marker);
    if(match){const inline=trimReason(match[1]);if(inline)return inline;if(value===headline){const fallback=trimReason(detail);if(fallback&&!marker.test(fallback))return fallback}}
  }
  if(/^סיבת\s+החזרה\s*[:\-–—]?$/u.test(headline)){const fallback=trimReason(detail);if(fallback)return fallback}
  return '';
}

export function bankWarningItems(bank){
  if(!bank||typeof bank!=='object')return [];
  const result=[];
  for(const [role,account,feed] of [['business','עסקי',bank.feed],['home','ביתי',bank.homeFeed]]){
    const rows=Array.isArray(feed?.transactions)?feed.transactions:[];
    const resolved=resolvedReturnedCheques(rows);
    for(const row of rows){
      const archiveId=archiveIdOf(row);
      if(archiveId===null)continue;
      if(row?.presenceState==='missing'&&!row?.missingAcknowledgedAt){
        result.push({
          id:`bank_missing:${archiveId}`,
          kind:'bank_missing',
          account,role,archiveId,
          amount:readBankMoney(row?.amount),
          description:text(row?.description)||'תנועת בנק',
          date:row?.date||row?.processedDate||null,
          lastSeenAt:row?.lastSeenAt||null,
          missingSince:row?.missingSince||null,
          cheque:!!row?.cheque,
          chequeTransitionNeedsReview:bankChequeTransitionNeedsReview(row),
        });
      }
      if(bankReturnedCheque(row)&&!returnedChequeAcknowledged(row)&&!resolved.has(row)){
        result.push({
          id:`bank_returned_cheque:${archiveId}`,
          kind:'bank_returned_cheque',
          alertKind:RETURNED_CHEQUE_ALERT_KIND,
          account,role,archiveId,
          amount:readBankMoney(row?.amount),
          description:text(row?.description)||'החזרת שיק',
          reason:bankReturnedChequeReason(row),
          date:row?.date||row?.processedDate||null,
          bankReference:text(row?.bankReference),
        });
      }
    }
  }
  return result.sort((a,b)=>{
    const severity=kind=>kind==='bank_returned_cheque'?0:1,delta=severity(a.kind)-severity(b.kind);
    if(delta)return delta;
    return String(b.date||b.missingSince||'').localeCompare(String(a.date||a.missingSince||''));
  });
}

export function cashflowWarningItems(kupa){
  if(!kupa||typeof kupa!=='object')return [];
  const rows=['עסקי','ביתי'].map(account=>kupaAccountCashflowData(kupa,account).breach);
  return rows.filter(row=>row.active).map(row=>({
    id:`cashflow:${row.account}`,
    kind:'cashflow',
    account:row.account,
    projected:row.projected,
    minimum:row.minimum,
    breachDate:row.breachDate,
    daysUntilBreach:row.daysUntilBreach,
    reason:row.reason,
    ...(row.unverifiedCreditCount?{unverifiedCreditCount:row.unverifiedCreditCount,projectedWithoutUnverifiedCredit:row.projectedWithoutUnverifiedCredit,breachDependsOnUnverifiedCredit:row.breachDependsOnUnverifiedCredit,projectedExcludesUnverifiedCredit:row.projectedExcludesUnverifiedCredit,confirmedBreach:row.confirmedBreach}:{}),
  }));
}
