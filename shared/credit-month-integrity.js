import {creditSourceTransfer,creditPlacementOverlap,creditAmountEnrichment,sameCreditSource,creditObservationKey,creditHistoryKey as financialKey} from './credit-transaction-identity.js';
// @ts-check
/** Normalized retained records, after the current-response evidence boundary.
 * @typedef {Record<string,unknown> & {installments?:{number?:unknown,total?:unknown}|null}} Transaction
 * @typedef {{month:string,tier:string,fetchStatus:string,status:string,fetchedAt:string|null,transactions:Transaction[],lastErrorCode:string,lastErrorAt:string|null}} Month
 */
export const CREDIT_HISTORICAL_MONTH_REGRESSION='CREDIT_HISTORICAL_MONTH_REGRESSION';

/** @type {Intl.DateTimeFormat|undefined} */
let billingDayFormat;
/** Use the same business calendar as the SQL guard, including month/year
 * boundaries that arrive in Israel before UTC midnight. @param {string} at */
function billingObservationDay(at){
  billingDayFormat??=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'});
  const date=new Date(at),parts=billingDayFormat.formatToParts(Number.isFinite(date.getTime())?date:new Date());
  /** @param {string} type */
  const part=type=>parts.find(item=>item.type===type)?.value||'';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** A missing clock is not conflicting purchase evidence. Only a stable issuer
 * identifier and otherwise identical financial/purchase/placement evidence may
 * fill it. Preserve a previously reported clock on a later omission; do not
 * substitute a different known clock. Unknown money may be enriched under its
 * existing, equally strict contract. Return the exact row to publish, or null.
 * @param {Transaction} old @param {Transaction} next @returns {Transaction|null} */
function monthEvidenceEnrichment(old,next){
  if(creditAmountEnrichment(old,next))return next;
  const id=String(old.id||old.identifier||'');
  if(!id||id!==String(next.id||next.identifier||'')||old.status!=='completed'||next.status!=='completed')return null;
  const oldTime=old.transactionTime,newTime=next.transactionTime;
  /** @param {unknown} time */
  const missing=time=>time==null||time==='';
  /** @param {unknown} time */
  const known=time=>typeof time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
  if(!(missing(oldTime)&&known(newTime)||known(oldTime)&&missing(newTime)))return null;
  const comparable={...next,transactionTime:oldTime};
  if(!sameCreditSource(old,comparable)||!old.description||old.description==='עסקת אשראי')return null;
  if(financialKey(old)!==financialKey(comparable)&&!creditAmountEnrichment(old,comparable))return null;
  return missing(newTime)?comparable:next;
}

/** Match the same protected occurrences for both the decision and its diagnostic.
 * @param {Month} prior @param {Month} next @param {string} at */
function retainedMonthEvidence(prior,next,at){
  const day=billingObservationDay(at);
  const protectedRows=prior.month<day.slice(0,7)?prior.transactions:prior.transactions.filter(tx=>
    tx.status==='completed'&&!(tx.type==='statement_adjustment'&&
      /^\d{4}-\d{2}-\d{2}/.test(String(tx.processedDate||''))&&String(tx.processedDate).slice(0,10)>day));
  const consumed=new Set(),remaining=[];
  for(const old of protectedRows){
    const index=next.transactions.findIndex((tx,index)=>!consumed.has(index)&&financialKey(old)===financialKey(tx));
    if(index>=0)consumed.add(index);else remaining.push(old);
  }
  const unmatched=[],transactions=[...next.transactions];
  for(const old of remaining){
    const matches=next.transactions.map((tx,index)=>({tx,index})).filter(({tx,index})=>!consumed.has(index)&&monthEvidenceEnrichment(old,tx));
    const match=matches.length===1?matches[0]:null;
    if(!match||remaining.filter(row=>monthEvidenceEnrichment(row,match.tx)).length!==1)unmatched.push(old);
    else {
      const enriched=monthEvidenceEnrichment(old,match.tx);
      // Restoring a clock must not create a pagination mirror that the account
      // normalizer would deduplicate, losing a previously protected occurrence.
      if(!enriched||enriched!==match.tx&&transactions.some((tx,index)=>index!==match.index&&creditObservationKey(tx)===creditObservationKey(enriched)))unmatched.push(old);
      else {consumed.add(match.index);transactions[match.index]=enriched;}
    }
  }
  return {protectedCount:protectedRows.length,unmatched,consumed,transactions};
}

/** Calendar history is protected conservatively: the protocol has no issuer
 * statement-closed flag. Protect every retained completed row, including future
 * billing dates. A scheduled debit does not make posted evidence disposable. Never infer removal authority from success,
 * recovery mode or an empty array. Late additions/refunds remain supported.
 * @param {Month|undefined} prior @param {Month} next @param {string|null} [reference]
 * @returns {Month} */
export function mergeCreditMonthSnapshot(prior,next,reference=null){
  if(next.fetchStatus!=='success')return prior&&(prior.fetchedAt||prior.transactions.length)
    ?{...prior,status:'stale',fetchStatus:next.fetchStatus,lastErrorCode:next.lastErrorCode,lastErrorAt:next.lastErrorAt}
    :{...next,status:'missing'};
  if(prior?.transactions.length){
    const at=[reference,prior.fetchedAt,next.fetchedAt].filter(Boolean).sort().at(-1)||new Date().toISOString();
    const evidence=retainedMonthEvidence(prior,next,at);
    if(evidence.unmatched.length)
      return {...prior,status:'stale',fetchStatus:'schema_error',lastErrorCode:CREDIT_HISTORICAL_MONTH_REGRESSION,lastErrorAt:at};
    return {...next,transactions:evidence.transactions,status:'fresh'};
  }
  return {...next,status:'fresh'};
}

/** A diagnostic candidate is NOT permission to replace a retained occurrence.
 * Use either a shared issuer ID or the same purchase/merchant/amount evidence.
 * No transaction values or identifiers are returned to the UI or logs.
 * @param {Transaction} old @param {Transaction} tx */
function possibleDiagnosticSource(old,tx){
  const oldId=String(old.id||old.identifier||''),newId=String(tx.id||tx.identifier||'');
  return (!!oldId&&oldId===newId)||(
    !!old.date&&old.date===tx.date&&!!old.description&&old.description===tx.description&&
    old.originalAmount!=null&&old.originalAmount===tx.originalAmount&&!!old.originalCurrency&&old.originalCurrency===tx.originalCurrency&&
    (old.installments?.number??null)===(tx.installments?.number??null)&&
    (old.installments?.total??null)===(tx.installments?.total??null));
}

/** Summarize the rejected comparison at its real owner, not at the Bridge.
 * The existing error message is persisted and displayed by both sites. This is
 * read-only evidence; even a unique candidate does not authorize a transfer.
 * @param {Month} prior @param {{months:Month[],pendingTransactions:Transaction[],pendingStatus:string,unassignedTransactions:Transaction[]}|undefined} incoming */
export function describeCreditMonthRegression(prior,incoming){
  if(!incoming)return '';
  const next=incoming.months.find(row=>row.month===prior.month&&row.fetchStatus==='success');
  if(!next||!prior.lastErrorAt)return '';
  const {protectedCount,unmatched,consumed}=retainedMonthEvidence(prior,next,prior.lastErrorAt);
  if(!unmatched.length)return '';
  const candidates=[...incoming.months.filter(row=>row.fetchStatus==='success').flatMap(row=>row.transactions
    .filter((_,index)=>row.month!==prior.month||!consumed.has(index)).map(tx=>({tx,location:row.month===prior.month?'same':'other'}))),
    ...(incoming.pendingStatus==='success'?incoming.pendingTransactions.map(tx=>({tx,location:'pending'})):[]),
    ...incoming.unassignedTransactions.map(tx=>({tx,location:'unassigned'}))];
  const counts={same:0,other:0,pending:0,unassigned:0,ambiguous:0,missing:0};
  const fields=new Set();
  const groups=[['id','identifier'],['status','type'],['processedDate'],['date','transactionDate'],['transactionTime'],['description'],['originalAmount','originalCurrency','chargedAmount','chargedCurrency','chargeAmountStatus','foreignTransaction'],['installments']];
  const labels=['מזהה','מצב/סוג','תאריך חיוב','תאריך רכישה','שעת רכישה','בית עסק','סכום/מטבע','תשלומים'];
  for(const old of unmatched){
    const matches=candidates.filter(({tx})=>possibleDiagnosticSource(old,tx));
    if(!matches.length){counts.missing++;continue}
    const match=matches[0];
    if(matches.length!==1||!match||unmatched.filter(row=>possibleDiagnosticSource(row,match.tx)).length!==1){counts.ambiguous++;continue}
    const {tx,location}=match;
    if(location==='same')counts.same++;
    else if(location==='other')counts.other++;
    else if(location==='pending')counts.pending++;
    else counts.unassigned++;
    groups.forEach((group,index)=>{if(group.some(key=>JSON.stringify(old[key]??null)!==JSON.stringify(tx[key]??null)))fields.add(labels[index]||'')});
  }
  const summary=[`מוגנות: ${protectedCount}, התקבלו: ${next.transactions.length}, ללא התאמה: ${unmatched.length}`,
    ...[[counts.same,'באותו חודש'],[counts.other,'בחודש אחר'],[counts.pending,'ממתינות'],[counts.unassigned,'ללא חודש'],[counts.ambiguous,'עמומות'],[counts.missing,'לא נמצאו']].filter(([n])=>n).map(([n,label])=>`${label}: ${n}`),
    ...(fields.size?[`שדות שונים: ${[...fields].join(', ')}`]:[])].join(' · ');
  return `הנתונים הקודמים נשמרו. מועמדות להשוואה בלבד: ${summary}`;
}

export {creditSourceTransfer as sameUnassignedEvidence};

/** Unassigned absence never proves deletion. Consume matching observations once
 * so duplicate issuer IDs and anonymous multiplicity cannot erase a source row.
 * On uncertainty reject the account's transaction replacement as a unit, rather
 * than unioning two competing billing placements and double counting them.
 * @param {Transaction[]} previous @param {Transaction[]} incoming
 * @param {Month[]} months @param {string|null} reference */
export function reconcileUnassignedCredit(previous,incoming,months,reference){
  const candidates=[...incoming.map(tx=>({tx,month:''})),
    ...months.flatMap(month=>month.transactions.map(tx=>({tx,month:month.month})))];
  if(incoming.some(source=>months.some(month=>month.transactions.some(tx=>creditPlacementOverlap(source,tx)))))
    return {blocked:true,transactions:previous,transfers:[]};
  const consumed=new Set(),transfers=[],remaining=[];
  // Reserve unchanged financial evidence first, including repeated issuer IDs.
  // A retained occurrence cannot also authorize another source's transfer.
  for(const old of previous){
    const index=candidates.findIndex((row,index)=>!row.month&&!consumed.has(index)&&financialKey(old)===financialKey(row.tx));
    if(index>=0)consumed.add(index);else remaining.push(old);
  }
  for(const old of remaining){
    const matches=candidates.map((row,index)=>({row,index})).filter(({row,index})=>
      !consumed.has(index)&&(!row.month&&financialKey(old)===financialKey(row.tx)||creditSourceTransfer(old,row.tx)));
    if(matches.length!==1||remaining.filter(source=>creditSourceTransfer(source,matches[0]?.row.tx||{})).length!==1)return {blocked:true,transactions:previous,transfers:[]};
    const match=matches[0];
    if(!match)return {blocked:true,transactions:previous,transfers:[]};
    const {row,index}=match;consumed.add(index);
    if(row.month)transfers.push({transaction:old,month:row.month,at:reference});
  }
  return {blocked:false,transactions:incoming,transfers};
}
