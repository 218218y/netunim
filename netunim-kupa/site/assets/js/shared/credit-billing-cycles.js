import {creditObservationKey,creditPendingSourceKey,creditPlacementOverlap} from './credit-transaction-identity.js';
import {creditCardAccountForDateData} from './credit-card-account.js';
/** @typedef {import('./credit-calculation-contracts.js').CreditCalculation} Calculation */
/** @typedef {import('./credit-calculation-contracts.js').Transaction} Transaction */
/** @typedef {import('./credit-calculation-contracts.js').AccountEntry} AccountEntry */
/** @typedef {import('./credit-calculation-contracts.js').BillingRow} BillingRow */
/** @typedef {import('./credit-calculation-contracts.js').BillingCycle} BillingCycle */
/** @type {Record<string,string>} */
const PROVIDER_LABELS={visaCal:'כאל',max:'MAX',isracard:'ישראכרט',amex:'American Express'};

/** @type {Calculation['finite']} */
function finite(value){if(value===null||value===undefined||value==='')return null;const number=Number(value);return Number.isFinite(number)?number:null}
/** @type {Calculation['roundMoney']} */
function roundMoney(value){return Math.round(Number(value||0)*100)/100}
/** @type {Calculation['pad2']} */
function pad2(value){return String(value).padStart(2,'0')}
/** @type {Calculation['creditBillingISODate']} */
export function creditBillingISODate(value){const raw=String(value||'').slice(0,10),match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);if(!match)return '';const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]);return month>=1&&month<=12&&day>=1&&day<=daysInMonth(year,month)?raw:''}
/** @type {Calculation['creditBillingMonthKey']} */
export function creditBillingMonthKey(value){const date=creditBillingISODate(value);return date?date.slice(0,7):''}
function localTodayISO(){const date=new Date();return `${date.getFullYear()}-${pad2(date.getMonth()+1)}-${pad2(date.getDate())}`}
/** @type {Calculation['daysInMonth']} */
function daysInMonth(year,month){return new Date(Date.UTC(year,month,0)).getUTCDate()}
/** @type {Calculation['addMonthsISO']} */
function addMonthsISO(value,delta){const raw=creditBillingISODate(value);if(!raw)return '';const year=Number(raw.slice(0,4)),month=Number(raw.slice(5,7)),day=Number(raw.slice(8,10)),index=year*12+month-1+Number(delta||0),targetYear=Math.floor(index/12),targetMonth=index-targetYear*12+1;return `${targetYear}-${pad2(targetMonth)}-${pad2(Math.min(day,daysInMonth(targetYear,targetMonth)))}`}
/** @type {Calculation['transactionTime']} */
function transactionTime(value){const match=/^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(value??'').trim());if(!match)return '';const hour=Number(match[1]),minute=Number(match[2]);return hour>=0&&hour<=23&&minute>=0&&minute<=59?`${pad2(hour)}:${pad2(minute)}`:''}
/** @type {Calculation['normalizedCurrency']} */
function normalizedCurrency(value){return String(value||'').trim().toUpperCase().replace(/\s+/g,'')}
/** @type {Calculation['creditBillingIsShekelCurrency']} */
export function creditBillingIsShekelCurrency(value){const currency=normalizedCurrency(value);return !currency||['ILS','NIS','₪','ש״ח','שח'].includes(currency)}
/** @type {Calculation['transactionOriginDate']} */
function transactionOriginDate(tx){return creditBillingISODate(tx?.transactionDate)||creditBillingISODate(tx?.date)||creditBillingISODate(tx?.processedDate)}
/** @type {Calculation['transactionBillingDate']} */
function transactionBillingDate(tx){return creditBillingISODate(tx?.processedDate)}
/** @type {Calculation['transactionBillingLowerBound']} */
function transactionBillingLowerBound(tx){const origin=transactionOriginDate(tx),scheduled=creditBillingISODate(tx?.date);return scheduled>origin?scheduled:origin}
/** @type {Calculation['transactionPart']} */
function transactionPart(tx){return Math.max(1,Math.trunc(Number(tx?.installments?.number)||1))}
/** @type {Calculation['transactionTotalParts']} */
function transactionTotalParts(tx){return Math.max(1,Math.trunc(Number(tx?.installments?.total)||1))}
/** @type {Calculation['cardMappingKey']} */
function cardMappingKey(profile,account){return `${String(profile?.profileId||'').trim()}:${String(account?.accountNumber||'').trim()}`}
/** @type {Calculation['synchronizedCardKey']} */
function synchronizedCardKey(profile,account){return `sync:${String(profile?.profileId||'').trim()}:${String(account?.accountNumber||'').trim()}`}
/** @type {Calculation['accountRole']} */
function accountRole(value){return value==='ביתי'||value==='home'?'ביתי':'עסקי'}

/** @type {Calculation['creditTransactionAmountData']} */
export function creditTransactionAmountData(tx={}){
  const charged=finite(tx.chargedAmount),original=finite(tx.originalAmount),chargedCurrency=normalizedCurrency(tx.chargedCurrency),originalCurrency=normalizedCurrency(tx.originalCurrency),chargedShekel=creditBillingIsShekelCurrency(chargedCurrency||originalCurrency),originalShekel=creditBillingIsShekelCurrency(originalCurrency||chargedCurrency);
  if(tx.status!=='pending'&&tx.chargeAmountStatus==='not_billed')return {amount:0,rawAmount:0,currency:'ILS',included:true,estimated:false,source:'issuer_not_billed'};
  if(tx.status!=='pending'&&tx.chargeAmountStatus==='missing')return {amount:0,rawAmount:null,currency:chargedCurrency||originalCurrency||'ILS',included:false,estimated:false,source:'unknown'};
  if(tx.status!=='pending'&&charged===null)return {amount:0,rawAmount:null,currency:chargedCurrency||originalCurrency||'ILS',included:false,estimated:false,source:'unknown'};
  if(tx.status!=='pending'&&charged===0)return {amount:0,rawAmount:0,currency:chargedCurrency||originalCurrency||'ILS',included:true,estimated:false,source:'charged_amount'};
  if(charged!==null&&Math.abs(charged)>0.0001){
    if(chargedShekel)return {amount:roundMoney(-charged),rawAmount:charged,currency:'ILS',included:true,estimated:false,source:'charged_amount'};
    return {amount:0,rawAmount:charged,currency:chargedCurrency||originalCurrency,included:false,estimated:false,source:'foreign_only'};
  }
  if(tx.status==='pending'&&original!==null&&Math.abs(original)>0.0001){
    if(originalShekel)return {amount:roundMoney(-original),rawAmount:original,currency:'ILS',included:true,estimated:true,source:'original_ils_estimate'};
    return {amount:0,rawAmount:original,currency:originalCurrency||chargedCurrency,included:false,estimated:true,source:'foreign_only'};
  }
  return {amount:0,rawAmount:null,currency:chargedCurrency||originalCurrency||'ILS',included:false,estimated:true,source:'unknown'};
}

// An authorization is not necessarily the next monthly debit. MAX may send the
// whole purchase as the pending amount, even before the installment plan is
// known. Preserve the existing authorization estimate for ordinary pending
// rows, explicitly marking it as an unverified contribution to the warning.
/** @param {Transaction} tx @param {string|undefined} provider */
function pendingBillingEvidence(tx, provider) {
  const amountData = creditTransactionAmountData(tx);
  const installment = tx.type === 'installments' || transactionTotalParts(tx) > 1;
  if (tx.status !== 'pending' || (!installment && provider !== 'max'))
    return { amountData, uncertain: false };
  const original = finite(tx.originalAmount), charged = finite(tx.chargedAmount);
  const sameCurrency = creditBillingIsShekelCurrency(tx.originalCurrency) && creditBillingIsShekelCurrency(tx.chargedCurrency);
  const partialCharge = sameCurrency && original !== null && charged !== null && Math.sign(original) === Math.sign(charged) && Math.abs(charged) > 0 && Math.abs(charged) < Math.abs(original);
  if (partialCharge) return { amountData, uncertain: !installment && provider === 'max' };
  if (installment) {
    // Neither a total nor a division by the number of payments proves the next
    // debit (rounding, fees and unequal payments exist). Keep the purchase visible.
    /** @type {import('./credit-calculation-contracts.js').TransactionAmount} */
    const unknown = {amount:0,rawAmount:null,currency:amountData.currency,included:false,estimated:true,source:'unknown'};
    return {amountData:unknown,uncertain:true};
  }
  return {amountData,uncertain:amountData.included && amountData.amount !== 0};
}

// Day-based forecast: a successful snapshot is usable on its fetch day and the
// next two LOCAL calendar days, matching localTodayISO/asOf (not elapsed hours).
// Date-only legacy values already represent a calendar date; do not shift them.
/** @type {Calculation['creditPendingFreshData']} */
export function creditPendingFreshData(account={},asOf=localTodayISO()){
  const raw=String(account.pendingFetchedAt||''),timestamp=new Date(raw),fetched=/^\d{4}-\d{2}-\d{2}$/.test(raw)?creditBillingISODate(raw):creditBillingISODate(raw)&&Number.isFinite(timestamp.getTime())?`${timestamp.getFullYear()}-${pad2(timestamp.getMonth()+1)}-${pad2(timestamp.getDate())}`:'',reference=creditBillingISODate(asOf);
  if(account.pendingStatus!=='success'||!fetched||!reference||!Number.isFinite(Date.parse(String(account.pendingFetchedAt))))return false;
  const age=(Date.parse(reference)-Date.parse(fetched))/86400000;
  return age>=0&&age<=2;
}

/** @type {Calculation['creditPendingAuthorizationTotalData']} */
export function creditPendingAuthorizationTotalData(account={},asOf=localTodayISO()){
  if(!creditPendingFreshData(account,asOf))return 0;
  const entries=accountTransactionEntries(account),matched=matchedPendingIndexes(entries);
  let total=0;
  for(const [index,{tx}] of entries.entries()){if(tx?.status!=='pending'||matched.has(index))continue;const amount=creditTransactionAmountData(tx);if(amount.included)total+=amount.amount}
  return roundMoney(total);
}

/** @type {Calculation['accountTransactionEntries']} */
function accountTransactionEntries(account = {}) {
    const months = Array.isArray(account.months) ? account.months : [];
    if (months.length) {
        /** @type {AccountEntry[]} */ const rows = [];
        for (const slice of months) {
            const hint = String(slice?.providerSchemaVersion || '') === 'legacy-credit-feed' ? '' : creditBillingMonthKey(`${String(slice?.month || '')}-01`), transactions = Array.isArray(slice?.transactions) ? slice.transactions : [], coverageIncomplete = slice?.status === 'missing' || (!!slice?.fetchStatus && slice.fetchStatus !== 'success');
            for (const tx of transactions)
                rows.push({
                    tx,
                    billingMonthHint: hint,
                    coverageIncomplete,
                    coverageStatus: String(slice?.status || slice?.fetchStatus || '')
                });
            if (coverageIncomplete && !transactions.length)
                rows.push({
                    tx: null,
                    billingMonthHint: hint,
                    coverageIncomplete: true,
                    coverageStatus: String(slice?.status || slice?.fetchStatus || ''),
                    coveragePlaceholder: true
                })
        }
        for (const tx of Array.isArray(account.pendingTransactions) ? account.pendingTransactions : [])
            rows.push({ tx, billingMonthHint: '', coverageIncomplete: false });
        for (const tx of Array.isArray(account.unassignedTransactions) ? account.unassignedTransactions : [])
            rows.push({ tx, billingMonthHint: '', coverageIncomplete: false });
        return rows;
    }
    return (Array.isArray(account.txns) ? account.txns : []).map(tx => ({ tx, billingMonthHint: '', coverageIncomplete: false }));
}
/** @type {Calculation['accountTransactions']} */
function accountTransactions(account={}){return accountTransactionEntries(account).map(entry=>entry.tx)}

/** @type {Calculation['canonicalBillingDates']} */
function canonicalBillingDates(account){
  /** @type {Map<string,(Transaction|null)[]>} */ const groups=new Map();const months=Array.isArray(account?.months)?account.months:[];
  if(months.length){for(const slice of months){const key=String(slice?.month||'');const entries=groups.get(key)||[];entries.push(...(Array.isArray(slice?.transactions)?slice.transactions:[]));groups.set(key,entries)}}
  else for(const tx of accountTransactions(account)){const key=creditBillingMonthKey(transactionBillingDate(tx));const entries=groups.get(key)||[];entries.push(tx);groups.set(key,entries)}
  /** @type {string[]} */ const dates=[];const preferredDay=Number(creditBillingISODate(account?.balanceDate).slice(8,10));
  for(const transactions of groups.values()){
    /** @type {Map<string,number>} */ const counts=new Map();for(const tx of transactions){if(tx?.status==='pending')continue;const date=creditBillingISODate(tx?.processedDate);if(date)counts.set(date,(counts.get(date)||0)+1)}
    const ranked=[...counts.entries()].sort((a,b)=>b[1]-a[1]||(Number(b[0].slice(8,10))===preferredDay?1:0)-(Number(a[0].slice(8,10))===preferredDay?1:0)||a[0].localeCompare(b[0]));
    const [first,second]=ranked;if(first&&(!second||first[1]>second[1]||Number(first[0].slice(8,10))===preferredDay))dates.push(first[0]);
  }
  return [...new Set(dates)].sort();
}

/** @type {Calculation['knownBillingDates']} */
function knownBillingDates(account,reference,transactionDate){return canonicalBillingDates(account).filter(date=>date>=reference&&(!transactionDate||date>=transactionDate))}

/** @type {Calculation['nominalBillingDay']} */
function nominalBillingDay(date){
  const raw=creditBillingISODate(date);if(!raw)return null;const year=Number(raw.slice(0,4)),month=Number(raw.slice(5,7)),day=Number(raw.slice(8,10));
  if(day===11&&new Date(Date.UTC(year,month-1,10)).getUTCDay()===6)return 10;
  if(day===16&&new Date(Date.UTC(year,month-1,15)).getUTCDay()===6)return 15;
  return day;
}

/** @type {Calculation['inferredBillingDay']} */
function inferredBillingDay(account){
  const dates=canonicalBillingDates(account);/** @type {Map<number,number>} */ const counts=new Map();
  for(const date of dates){const day=nominalBillingDay(date);if(day!==null)counts.set(day,(counts.get(day)||0)+1)}
  const ranked=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0]-b[0]);
  const [first,second]=ranked;
  if(!first||first[1]<2||second?.[1]===first[1]||first[1]/dates.length<0.6)return null;
  return first[0];
}

/** @type {Calculation['nextDateForBillingDay']} */
function nextDateForBillingDay(day,reference,transactionDate){
  let candidate=`${reference.slice(0,7)}-${pad2(Math.min(day,daysInMonth(Number(reference.slice(0,4)),Number(reference.slice(5,7)))))}`;
  if(candidate<reference||(transactionDate&&candidate<transactionDate))candidate=addMonthsISO(candidate,1);
  return candidate;
}

/** @type {Calculation['dateForBillingMonth']} */
function dateForBillingMonth(day,key){const match=/^(\d{4})-(\d{2})$/.exec(String(key||''));if(!match)return '';const year=Number(match[1]),month=Number(match[2]);return `${key}-${pad2(Math.min(day,daysInMonth(year,month)))}`}
/** @type {Calculation['billingCycleDateForMonth']} */
function billingCycleDateForMonth(day,key){
  const nominal=dateForBillingMonth(day,key);if(!nominal)return '';
  if((day===10||day===15)&&new Date(`${nominal}T00:00:00Z`).getUTCDay()===6){
    const year=Number(nominal.slice(0,4)),month=Number(nominal.slice(5,7)),date=Number(nominal.slice(8,10)),shifted=new Date(Date.UTC(year,month-1,date+1));
    return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth()+1)}-${pad2(shifted.getUTCDate())}`;
  }
  return nominal;
}

/** @type {Calculation['creditAccountStatementCycleDateData']} */
export function creditAccountStatementCycleDateData(account={},value=''){
  const eventDate=creditBillingISODate(value);if(!eventDate)return {date:'',nominalDay:null,source:'unassigned',confidence:'unassigned'};
  const historicalDay=inferredBillingDay(account),issuerDate=creditBillingISODate(account?.balanceDate),issuerDay=issuerDate?nominalBillingDay(issuerDate):null,day=historicalDay??issuerDay;
  if(day===null)return {date:'',nominalDay:null,source:'unassigned',confidence:'unassigned'};
  let key=eventDate.slice(0,7),date=billingCycleDateForMonth(day,key);
  if(date&&date<eventDate){key=addMonthsISO(`${key}-01`,1).slice(0,7);date=billingCycleDateForMonth(day,key)}
  return date?{date,nominalDay:day,source:historicalDay!==null?'inferred_billing_day':'issuer_billing_day_projection',confidence:historicalDay!==null?'inferred':'issuer'}:{date:'',nominalDay:day,source:'unassigned',confidence:'unassigned'};
}

/** @type {Calculation['creditFinalizedBillingDateData']} */
export function creditFinalizedBillingDateData(account={},tx={},billingMonthHint=''){
  const issuerDate=transactionBillingDate(tx);if(issuerDate)return {date:issuerDate,source:'issuer_processed_date',confidence:'authoritative'};
  const lowerBound=transactionBillingLowerBound(tx),known=canonicalBillingDates(account),hint=creditBillingMonthKey(`${String(billingMonthHint||'')}-01`),hinted=hint?known.filter(date=>creditBillingMonthKey(date)===hint):[];
  if(hinted[0])return {date:hinted[0],source:'known_billing_cycle',confidence:'known_cycle'};
  const nextKnown=lowerBound?known.find(date=>date>=lowerBound):'';if(nextKnown)return {date:nextKnown,source:'known_billing_cycle',confidence:'known_cycle'};
  const historyDay=inferredBillingDay(account),issuerNext=creditBillingISODate(account?.balanceDate),inferredDay=historyDay??(hint&&issuerNext?Number(issuerNext.slice(8,10)):null);if(inferredDay!==null){const date=hint?dateForBillingMonth(inferredDay,hint):lowerBound?nextDateForBillingDay(inferredDay,lowerBound,lowerBound):'';if(date)return {date,source:historyDay!==null?'inferred_billing_day':'issuer_next_charge_day',confidence:'inferred'}}
  return {date:'',source:'unassigned',confidence:'unassigned'};
}

/** @type {Calculation['creditPendingBillingDateData']} */
export function creditPendingBillingDateData(account={},tx={},asOf=localTodayISO()){
  const reference=creditBillingISODate(asOf)||localTodayISO(),transactionDate=transactionOriginDate(tx),issuerDate=creditBillingISODate(account.balanceDate);
  if(issuerDate&&issuerDate>=reference&&(!transactionDate||issuerDate>=transactionDate))return {date:issuerDate,source:'issuer_next_charge',confidence:'issuer'};
  const known=knownBillingDates(account,reference,transactionDate);if(known[0])return {date:known[0],source:'known_future_cycle',confidence:'known_cycle'};
  return {date:'',source:'unassigned',confidence:'unassigned'};
}

/** @type {Calculation['creditAccountNextDisplayBillingDateData']} */
export function creditAccountNextDisplayBillingDateData(account={},asOf=localTodayISO()){
  const reference=creditBillingISODate(asOf)||localTodayISO(),issuerDate=creditBillingISODate(account?.balanceDate);
  if(issuerDate&&issuerDate>=reference)return {date:issuerDate,source:'issuer_next_charge',confidence:'issuer'};
  const known=knownBillingDates(account,reference,'');if(known[0])return {date:known[0],source:'known_future_cycle',confidence:'known_cycle'};
  const day=inferredBillingDay(account);if(day!==null)return {date:nextDateForBillingDay(day,reference,''),source:'inferred_billing_day',confidence:'inferred'};
  return {date:'',source:'unassigned',confidence:'unassigned'};
}

/** @type {Calculation['transactionDisplayAmount']} */
function transactionDisplayAmount(tx,amountData){
  const original=finite(tx?.originalAmount),charged=finite(tx?.chargedAmount);
  if(original!==null&&Math.abs(original)>0.0001)return -original;
  if(charged!==null&&Math.abs(charged)>0.0001)return -charged;
  return amountData.amount;
}

/** @type {Calculation['transactionTotalAmount']} */
function transactionTotalAmount(tx,amountData){
  const original=finite(tx?.originalAmount),charged=finite(tx?.chargedAmount),originalCurrency=normalizedCurrency(tx?.originalCurrency),chargedCurrency=normalizedCurrency(tx?.chargedCurrency);
  if(amountData.included&&originalCurrency&&!creditBillingIsShekelCurrency(originalCurrency))return charged!==null&&Math.abs(charged)>0.0001&&creditBillingIsShekelCurrency(chargedCurrency)?-charged:amountData.amount;
  if(original!==null&&Math.abs(original)>0.0001&&creditBillingIsShekelCurrency(originalCurrency||chargedCurrency))return -original;
  return transactionDisplayAmount(tx,amountData);
}

// The stored connector ID is the issuer's voucher or confirmation number for
// numeric IDs. MAX appends the installment ordinal to that number internally.
/** @param {import('./credit-calculation-contracts.js').Transaction} tx @param {string|undefined} provider */
function issuerReference(tx,provider){
    const id=String(tx.id||tx.identifier||'').trim();
    const suffix=`_${tx.installments?.number}`;
    const reference=provider==='max'&&id.endsWith(suffix)?id.slice(0,-suffix.length):id;
    if(/^\d{8}-\d{4}-\d{4}-\d{4}-\d{12}$/.test(reference))return '';
    return /^\d+(?:[ -]\d+)*$/.test(reference)?reference:'';
}

/** @type {Calculation['transactionIdentity']} */
function transactionIdentity(profile,account,tx,index,date,amountData){
  const id=String(tx?.id||tx?.identifier||'').trim(),part=transactionPart(tx),stable=`${id||'idless'}|${date}|${part}|${creditObservationKey(tx)}|${index}`;
  return `${String(profile?.profileId||'')}|${String(account?.accountNumber||'')}|${stable}`;
}

/** @type {Calculation['correlationKey']} */
function correlationKey(tx){
  // Account/provider scope is supplied by the caller. Require a precise purchase
  // minute, merchant, signed original amount and explicit currency. Date-only
  // and installment matches are intentionally left visible rather than guessed.
  if(!tx||transactionTotalParts(tx)>1)return '';
  const date=creditBillingISODate(tx.transactionDate)||creditBillingISODate(tx.date),time=transactionTime(tx.transactionTime),merchant=String(tx.description||'').normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase(),amount=finite(tx.originalAmount),currency=normalizedCurrency(tx.originalCurrency);
  if(!date||!time||!merchant||amount===null||!amount||!currency)return '';
  return JSON.stringify([date,time,merchant,roundMoney(amount),creditBillingIsShekelCurrency(currency)?'ILS':currency]);
}

// MAX appends the ordinal to the ARN only when the installment details arrive.
// A pending purchase may therefore have a different ID shape from installment
// 1. Require a unique, card-scoped purchase witness; never match installment 2+
// to an authorization or infer identity from amount/date alone.
/** @param {Transaction} pending @param {Transaction} posted */
function pendingFirstInstallmentMatch(pending, posted) {
  if (pending.status !== 'pending' || posted.status !== 'completed' ||
      transactionTotalParts(posted) <= 1 || transactionPart(posted) !== 1 ||
      transactionPart(pending) !== 1 ||
      (transactionTotalParts(pending) > 1 && transactionTotalParts(pending) !== transactionTotalParts(posted))) return false;
  const purchase = transactionOriginDate(pending), merchant = String(pending.description || '').trim(), amount = finite(pending.originalAmount), currency = normalizedCurrency(pending.originalCurrency);
  if (!purchase || purchase !== transactionOriginDate(posted) || !merchant || merchant === 'עסקת אשראי' || merchant !== String(posted.description || '').trim() || amount === null || !amount || amount !== finite(posted.originalAmount) || !currency || currency !== normalizedCurrency(posted.originalCurrency)) return false;
  const oldId = String(pending.id || pending.identifier || ''), newId = String(posted.id || posted.identifier || ''), oldTime = transactionTime(pending.transactionTime), newTime = transactionTime(posted.transactionTime);
  if (oldTime && newTime && oldTime !== newTime) return false;
  if (oldId && newId) return oldId === newId || `${oldId}_1` === newId;
  return !!oldTime && oldTime === newTime;
}

/** @type {Calculation['matchedPendingIndexes']} */
function matchedPendingIndexes(entries){
  /** @type {Map<string,{pending:number[],final:number[]}>} */ const groups=new Map();
  /** @type {Set<number>} */ const matched=new Set();
  const consumedFinal=new Set();
  // Multisets: an old completed occurrence cannot hide all pending rows sharing
  // its issuer ID. Consume one purchase observation for each completed row.
  for(const [index,{tx}] of entries.entries()){
    if(!tx)continue;
    const key=creditPendingSourceKey(tx);if(!key)continue;
    let group=groups.get(key);if(!group){group={pending:[],final:[]};groups.set(key,group)}
    group[tx.status==='pending'?'pending':'final'].push(index);
  }
  for(const group of groups.values()){const count=Math.min(group.pending.length,group.final.length);for(const index of group.pending.slice(0,count))matched.add(index);for(const index of group.final.slice(0,count))consumedFinal.add(index)}
  // Existing strict minute/merchant correlation supports an issuer changing IDs
  // between authorization and posting, only when each side is unique.
  groups.clear();
  for(const [index,{tx}] of entries.entries()){
    if(!tx||matched.has(index)||consumedFinal.has(index))continue;const key=correlationKey(tx);if(!key)continue;
    let group=groups.get(key);if(!group){group={pending:[],final:[]};groups.set(key,group)}
    group[tx.status==='pending'?'pending':'final'].push(index);
  }
  for(const group of groups.values())if(group.pending.length===1&&group.final.length===1){
    const [index]=group.pending,[finalIndex]=group.final;if(index!==undefined)matched.add(index);if(finalIndex!==undefined)consumedFinal.add(finalIndex);
  }
  const pending = entries.map(({tx},index)=>({tx,index})).filter(({tx,index})=>tx?.status==='pending'&&!matched.has(index));
  const posted = entries.map(({tx},index)=>({tx,index})).filter(({tx,index})=>tx?.status==='completed'&&!consumedFinal.has(index)&&transactionTotalParts(tx)>1&&transactionPart(tx)===1);
  for (const old of pending) {
    const matches = posted.filter(next=>old.tx&&next.tx&&pendingFirstInstallmentMatch(old.tx,next.tx));
    const match = matches.length===1 ? matches[0] : undefined;
    if (match && !consumedFinal.has(match.index) && pending.filter(other=>other.tx&&match.tx&&pendingFirstInstallmentMatch(other.tx,match.tx)).length===1) {
      matched.add(old.index);consumedFinal.add(match.index);
    }
  }
  return matched;
}

/** @type {Calculation['synchronizedRows']} */
function synchronizedRows(state, asOf, includeHidden) {
    const sync = state?.creditSync && typeof state.creditSync === 'object' && !Array.isArray(state.creditSync) ? state.creditSync : {}, mappings = sync.cardMappings && typeof sync.cardMappings === 'object' && !Array.isArray(sync.cardMappings) ? sync.cardMappings : {};
    /** @type {BillingRow[]} */ const rows = [];
    for (const profile of Array.isArray(sync.profiles) ? sync.profiles : [])
        for (const account of Array.isArray(profile?.accounts) ? profile.accounts : []) {
            const mapping = mappings[cardMappingKey(profile, account)] || {};
            if (mapping.included !== true)
                continue;
            const hidden = mapping.hidden === true;
            if (hidden && !includeHidden)
                continue;
            const transactions = accountTransactionEntries(account), matchedPending = matchedPendingIndexes(transactions), occurrences = new Map(), cardName = mapping.cardName || [PROVIDER_LABELS[String(profile.provider||'')] || profile.label || profile.provider || 'כרטיס אשראי', account.accountNumber ? `••${String(account.accountNumber).slice(-4)}` : ''].filter(Boolean).join(' '), pendingFresh = creditPendingFreshData(account, asOf);
            for (const [index, entry] of transactions.entries()) {
                if (entry.coveragePlaceholder) {
                    const projection = creditFinalizedBillingDateData(account, {}, entry.billingMonthHint), date = projection.date, role = creditCardAccountForDateData(mapping, profile.defaultAccount, date), identity = `coverage|${String(profile.profileId || '')}|${String(account.accountNumber || '')}|${entry.billingMonthHint || index}`;
                    rows.push({
                        source: 'credit_unknown',
                        creditId: `SYNC:${identity}`,
                        profileId: String(profile.profileId || ''),
                        provider: String(profile.provider || ''),
                        accountNumber: String(account.accountNumber || ''),
                        creditAccountKey: synchronizedCardKey(profile, account),
                        date,
                        billingDate: date,
                        billingMonth: creditBillingMonthKey(date),
                        transactionDate: '',
                        transactionTime: '',
                        amount: 0,
                        displayAmount: 0,
                        transactionAmount: 0,
                        displayCurrency: 'ILS',
                        isShekel: true,
                        foreignCurrency: false,
                        originalAmount: null,
                        originalCurrency: '',
                        part: 1,
                        totalParts: 1,
                        card: hidden ? 'כרטיסים מוסתרים' : cardName,
                        account: role,
                        ownerLabel: String(profile.ownerLabel || ''),
                        hidden,
                        description: 'כיסוי נתוני האשראי לחודש אינו מלא',
                        memo: '',
                        status: 'coverage_missing',
                        pendingFresh: false,
                        chargeDateSource: projection.source,
                        billingDateConfidence: projection.confidence,
                        includedInIlsTotal: false,
                        amountEstimated: true,
                        amountSource: 'coverage_missing',
                        amountStatus: 'unknown_amount',
                        unconverted: false,
                        unknownAmount: true,
                        uncertainBillingDate: !date,
                        coverageIncomplete: true,
                        coverageStatus: entry.coverageStatus,
                        totalAmount: 0
                    });
                    continue
                }
                const tx=entry.tx,pending = tx.status === 'pending',observation=creditObservationKey(tx),ordinal=occurrences.get(observation)||0;
                occurrences.set(observation,ordinal+1);
                const placementAmbiguous=!pending&&!entry.billingMonthHint&&!tx.processedDate&&transactions.some(other=>other.tx&&(other.billingMonthHint||other.tx.processedDate)&&creditPlacementOverlap(tx,other.tx));
                if (matchedPending.has(index))
                    continue;
                const projection = pending ? creditPendingBillingDateData(account, tx, asOf) : creditFinalizedBillingDateData(account, tx, entry.billingMonthHint),
                      date = projection.date,
                      role = creditCardAccountForDateData(mapping, profile.defaultAccount, date),
                      billingEvidence = pendingBillingEvidence(tx, profile.provider),
                      amountData = billingEvidence.amountData,
                      freshEnough = !pending || pendingFresh,
                      includedInIlsTotal = !!date && amountData.included && freshEnough && !placementAmbiguous,
                      amount = includedInIlsTotal ? amountData.amount : 0,
                      identity = transactionIdentity(profile, account, tx, ordinal, date, amountData),
                      coverageIncomplete = placementAmbiguous || entry.coverageIncomplete === true || (pending && !pendingFresh) || billingEvidence.uncertain,
                      coverageStatus = placementAmbiguous?'ambiguous_credit_placement':entry.coverageStatus || (pending && !pendingFresh ? String(account.pendingStatus || 'missing') : billingEvidence.uncertain ? 'pending_billing_amount_unverified' : '');
                const original = finite(tx?.originalAmount),
                      foreignCurrency = tx?.foreignTransaction === true || (!!normalizedCurrency(tx?.originalCurrency) && !creditBillingIsShekelCurrency(tx.originalCurrency)) || (!!normalizedCurrency(tx?.chargedCurrency) && !creditBillingIsShekelCurrency(tx.chargedCurrency)),
                      part = transactionPart(tx),
                      totalParts = transactionTotalParts(tx),
                      source = placementAmbiguous ? 'credit_unknown' : pending ? 'credit_pending' : amountData.included ? 'credit_sync' : amountData.source === 'foreign_only' ? 'credit_foreign' : 'credit_unknown',
                      amountStatus = placementAmbiguous ? 'unknown_amount' : amountData.included ? 'known_ils' : amountData.source === 'foreign_only' ? 'foreign_unconverted' : 'unknown_amount';
                rows.push({
                    source,
                    creditId: `${pending ? 'PENDING' : 'SYNC'}:${identity}`,
                    issuerReference: issuerReference(tx,profile.provider),
                    seriesSourceKey: JSON.stringify([profile.profileId,account.accountNumber,String(tx.id||tx.identifier||'').replace(/_\d+$/,''),transactionOriginDate(tx),tx.description,tx.originalAmount,tx.originalCurrency,transactionTotalParts(tx),ordinal]),
                    profileId: String(profile.profileId || ''),
                    provider: String(profile.provider || ''),
                    accountNumber: String(account.accountNumber || ''),
                    creditAccountKey: synchronizedCardKey(profile, account),
                    date,
                    billingDate: date,
                    billingMonth: creditBillingMonthKey(date),
                    transactionDate: transactionOriginDate(tx),
                    transactionTime: transactionTime(tx?.transactionTime),
                    amount,
                    displayAmount: transactionDisplayAmount(tx, amountData),
                    transactionAmount: transactionDisplayAmount(tx, amountData),
                    displayCurrency: amountData.included ? 'ILS' : amountData.currency,
                    isShekel: amountData.included,
                    foreignCurrency,
                    originalAmount: original === null ? null : -original,
                    originalCurrency: String(tx?.originalCurrency || '').trim(),
                    part,
                    totalParts,
                    card: hidden ? 'כרטיסים מוסתרים' : cardName,
                    account: role,
                    ownerLabel: String(profile.ownerLabel || ''),
                    hidden,
                    description: String(tx?.description || ''),
                    memo: String(tx?.memo || ''),
                    status: pending ? 'pending' : String(tx?.status || 'completed'),
                    pendingFresh,
                    chargeDateSource: projection.source,
                    billingDateConfidence: projection.confidence,
                    includedInIlsTotal,
                    amountEstimated: amountData.estimated || pending,
                    ...(billingEvidence.uncertain ? {billingAmountUncertain:true,...(tx.type==='installments'||totalParts>1?{installmentPlanKnown:true}:{})} : {}),
                    amountSource: amountData.source,
                    amountStatus,
                    unconverted: amountStatus === 'foreign_unconverted',
                    unknownAmount: amountStatus === 'unknown_amount',
                    uncertainBillingDate: !date,
                    coverageIncomplete,
                    coverageStatus,
                    totalAmount: transactionTotalAmount(tx, amountData)
                });
            }
        }
    return rows;
}

/** @type {Calculation['manualRows']} */
function manualRows(state, asOf) {
    /** @type {BillingRow[]} */ const rows = [];
    for (const record of Array.isArray(state?.credits) ? state.credits : []) {
        if(record.archived===true)continue;
        const first = creditBillingISODate(record?.firstChargeDate), count = Math.max(0, Math.trunc(Number(record?.installments) || 0));
        if (!first || !count)
            continue;
        const total = finite(record.totalAmount) || 0, base = roundMoney(total / count);
        let used = 0;
        for (let index = 0; index < count; index++) {
            const amount = index === count - 1 ? roundMoney(total - used) : base;
            used = roundMoney(used + amount);
            const date = addMonthsISO(first, index);
            if (record.active === false && date >= asOf)
                continue;
            const creditId = String(record.id || `manual-${index}`);
            rows.push({
                source: 'manual',
                creditId,
                profileId: '',
                provider: 'manual',
                accountNumber: '',
                creditAccountKey: `manual:${String(record.card || record.id || index)}`,
                date,
                billingDate: date,
                billingMonth: creditBillingMonthKey(date),
                transactionDate: creditBillingISODate(record.transactionDate),
                transactionTime: '',
                amount,
                displayAmount: total,
                transactionAmount: total,
                displayCurrency: 'ILS',
                isShekel: true,
                foreignCurrency: false,
                originalAmount: total,
                originalCurrency: 'ILS',
                part: index + 1,
                totalParts: count,
                card: String(record.card || 'תוספת ידנית'),
                account: accountRole(record.account),
                ownerLabel: String(record.ownerLabel || ''),
                hidden: false,
                description: String(record.description || record.note || ''),
                memo: '',
                status: 'completed',
                pendingFresh: true,
                chargeDateSource: 'manual_schedule',
                billingDateConfidence: 'manual',
                includedInIlsTotal: true,
                amountEstimated: false,
                amountSource: 'manual',
                amountStatus: 'known_ils',
                unconverted: false,
                unknownAmount: false,
                uncertainBillingDate: false,
                coverageIncomplete: false,
                coverageStatus: '',
                totalAmount: total,
                record
            });
        }
    }
    return rows;
}

/** @type {Calculation['seriesKey']} */
function seriesKey(row){
  if(row.source!=='credit_sync'||row.totalParts<=1)return row.creditId;
  if(row.seriesSourceKey)return row.seriesSourceKey;
  const raw=String(row.creditId||'').replace(/\|[^|]*\|\d+$/,'').replace(/_\d+$/,'');
  return `${raw}|${row.totalParts}|${row.transactionDate}|${row.description}`;
}

/** @type {Calculation['enrichSeries']} */
function enrichSeries(rows) {
    /** @type {Map<string,[BillingRow,...BillingRow[]]>} */ const groups = new Map();
    for (const row of rows.filter(item => item.source === 'credit_sync')) {
        const key = seriesKey(row);
        const group=groups.get(key);if(group)group.push(row);else groups.set(key,[row]);
    }
    for (const [key, items] of groups) {
        const parts = new Set(items.map(row => row.part)), totalParts = Math.max(...items.map(row => row.totalParts)), explicitTotal = items.map(row => row.totalAmount).find(value => Number.isFinite(Number(value)) && Number(value) !== 0), series = {
            id: key,
            totalAmount: explicitTotal ?? roundMoney(items.reduce((sum, row) => sum + row.amount, 0)),
            partial: parts.size < totalParts,
            transactionDate: items[0]?.transactionDate || '',
            transactionTime: items[0]?.transactionTime || ''
        };
        for (const row of items) {
            row.series = series;
            row.charge = {
                date: row.date,
                amount: row.amount,
                part: row.part,
                totalParts: row.totalParts
            }
        }
    }
    for (const row of rows) {
        if (row.source === 'credit_pending')
            row.pending = { id: row.creditId, isShekel: row.isShekel };
        if (row.source === 'credit_foreign')
            row.foreign = { id: row.creditId }
    }
    return rows;
}

/** @type {Calculation['cycleRows']} */
function cycleRows(rows) {
    /** @type {Map<string,[BillingRow,...BillingRow[]]>} */ const groups = new Map();
    for (const row of rows) {
        if (!row.date || row.amountSource === 'issuer_not_billed')
            continue;
        const key = `${row.creditAccountKey}|${row.date}`;
        const group=groups.get(key);if(group)group.push(row);else groups.set(key,[row]);
    }
    return [...groups.entries()].map(/** @returns {BillingCycle} */ ([id, items]) => {
        const finalized = items.filter(row => row.status !== 'pending' && row.includedInIlsTotal),
              pending = items.filter(row => row.status === 'pending' && row.includedInIlsTotal),
              unconverted = items.filter(row => row.amountStatus === 'foreign_unconverted'),
              unknownAmount = items.filter(row => row.amountStatus === 'unknown_amount'),
              stalePending = items.filter(row => row.status === 'pending' && !row.pendingFresh),
              missingAmount = items.filter(row => row.amountStatus !== 'known_ils'),
              coverageGap = items.filter(row => row.coverageIncomplete),
              incomplete = items.filter(row => !row.includedInIlsTotal || row.coverageIncomplete);
        return {
            id,
            creditAccountKey: items[0].creditAccountKey,
            billingDate: items[0].date,
            date: items[0].date,
            billingMonth: items[0].billingMonth,
            card: items[0].card,
            account: items[0].account,
            provider: items[0].provider,
            profileId: items[0].profileId,
            accountNumber: items[0].accountNumber,
            hidden: items[0].hidden,
            rows: items,
            finalizedTotal: roundMoney(finalized.reduce((sum, row) => sum + row.amount, 0)),
            pendingTotal: roundMoney(pending.reduce((sum, row) => sum + row.amount, 0)),
            total: roundMoney(items.reduce((sum, row) => sum + row.amount, 0)),
            pendingCount: pending.length,
            unconvertedCount: unconverted.length,
            unknownAmountCount: unknownAmount.length,
            stalePendingCount: stalePending.length,
            missingAmountCount: missingAmount.length,
            coverageGapCount: coverageGap.length,
            incompleteCount: incomplete.length,
            status: incomplete.length ? 'incomplete' : pending.length || items.some(row => row.amountEstimated || row.billingDateConfidence === 'inferred') ? 'estimated' : 'finalized'
        }
    }).sort((a, b) => a.billingDate.localeCompare(b.billingDate) || String(a.card).localeCompare(String(b.card), 'he'));
}

/** @type {Calculation['creditBillingModelData']} */
export function creditBillingModelData(state={},options={}){
  const asOf=creditBillingISODate(options.asOf)||localTodayISO(),includeHidden=options.includeHidden!==false,rows=enrichSeries([...synchronizedRows(state,asOf,includeHidden),...manualRows(state,asOf)]).sort((a,b)=>String(a.date||'9999').localeCompare(String(b.date||'9999'))||String(a.card).localeCompare(String(b.card),'he')||String(a.description).localeCompare(String(b.description),'he')),unassignedRows=rows.filter(row=>!row.date);
  return {asOf,rows,cycles:cycleRows(rows),unassignedRows};
}

/** @type {Calculation['creditBillingRowsData']} */
export function creditBillingRowsData(state={},options={}){return creditBillingModelData(state,options).rows}
/** @type {Calculation['creditBillingCyclesData']} */
export function creditBillingCyclesData(state={},options={}){return creditBillingModelData(state,options).cycles}
/** @type {Calculation['creditForecastRowsData']} */
export function creditForecastRowsData(state={},options={}){const model=creditBillingModelData(state,options);return model.rows.filter(row=>row.date&&row.date>=model.asOf)}

/** @type {Calculation['creditCyclesThroughHorizonRowsData']} */
export function creditCyclesThroughHorizonRowsData(inputRows = [], account = 'עסקי', reference = localTodayISO(), unassignedRows = [], horizonDate = '') {
    const asOf = creditBillingISODate(reference) || localTodayISO(), allAccounts = account === 'all', role = accountRole(account), rows = Array.isArray(inputRows) ? inputRows : [], future = cycleRows(rows).filter(cycle => (allAccounts || cycle.account === role) && cycle.billingDate >= asOf && (Math.abs(cycle.total) > 0.004 || cycle.status === 'incomplete')), nextByCard = /** @type {Map<string,string>} */ (new Map());
    for (const cycle of future) {
        const current = nextByCard.get(cycle.creditAccountKey);
        if (!current || cycle.billingDate < current)
            nextByCard.set(cycle.creditAccountKey, cycle.billingDate)
    }
    const nextCycles = future.filter(cycle => nextByCard.get(cycle.creditAccountKey) === cycle.billingDate),
          targetDate = creditBillingISODate(horizonDate) || nextCycles.reduce((latest, cycle) => cycle.billingDate > latest ? cycle.billingDate : latest, asOf),
          cycles = future.filter(cycle => cycle.billingDate <= targetDate),
          horizonRows = cycles.flatMap(cycle => cycle.rows.filter(row => row.includedInIlsTotal && Math.abs(row.amount) > 0.004)),
          uncertain = (Array.isArray(unassignedRows) ? unassignedRows : []).filter(row => allAccounts || row.account === role),
          incompleteRows = [...uncertain,
        ...cycles.flatMap(cycle => cycle.rows.filter(row => !row.includedInIlsTotal || row.coverageIncomplete))];
    return { rows: horizonRows, cycles, nextCycles, total: roundMoney(horizonRows.reduce((sum, row) => sum + row.amount, 0)), targetDate, targetMonth: creditBillingMonthKey(targetDate), targetEnd: targetDate, unassignedRows: uncertain, incompleteRows };
}

/** @type {Calculation['creditCyclesThroughHorizonData']} */
export function creditCyclesThroughHorizonData(state={},account='עסקי',reference=localTodayISO()){
  const asOf=creditBillingISODate(reference)||localTodayISO(),model=creditBillingModelData(state,{asOf});
  return creditCyclesThroughHorizonRowsData(model.rows,account,asOf,model.unassignedRows);
}

/** @type {Calculation['creditAccountKnownFutureCommitmentData']} */
export function creditAccountKnownFutureCommitmentData(account={},asOf=localTodayISO()){
  const state={creditSync:{profiles:[{profileId:'account',provider:'',defaultAccount:'עסקי',accounts:[account]}],cardMappings:{[`account:${String(account.accountNumber||'')}`]:{included:true,hidden:false,account:'עסקי'}}}},model=creditBillingModelData(state,{asOf});
  return roundMoney(model.rows.filter(row=>row.status!=='pending'&&row.date>=model.asOf&&row.includedInIlsTotal).reduce((sum,row)=>sum+row.amount,0));
}

/** @type {Calculation['creditAccountUpcomingChargeData']} */
export function creditAccountUpcomingChargeData(account={},provider='',asOf=localTodayISO()){
  const state={creditSync:{profiles:[{profileId:'account',provider,defaultAccount:'עסקי',accounts:[account]}],cardMappings:{[`account:${String(account.accountNumber||'')}`]:{included:true,hidden:false,account:'עסקי'}}}},model=creditBillingModelData(state,{asOf}),cycle=model.cycles.find(item=>item.billingDate>=model.asOf&&(Math.abs(item.total)>0.004||item.status==='incomplete'));
  if(cycle)return {amount:cycle.total,date:cycle.billingDate,source:'transactions',pendingAmount:cycle.pendingTotal,estimated:cycle.status!=='finalized',status:cycle.status,incompleteCount:cycle.incompleteCount,missingAmountCount:cycle.missingAmountCount,coverageGapCount:cycle.coverageGapCount,stalePendingCount:cycle.stalePendingCount,unconvertedCount:cycle.unconvertedCount,unknownAmountCount:cycle.unknownAmountCount,amountKnown:cycle.missingAmountCount===0,complete:cycle.incompleteCount===0};
  if(provider==='visaCal'){const amount=finite(account.balance),date=creditBillingISODate(account.balanceDate);if(amount!==null)return {amount:roundMoney(Math.abs(amount)),date,source:'issuer_balance',pendingAmount:0,estimated:false}}
  return null;
}
