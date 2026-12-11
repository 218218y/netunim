import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeCreditSyncResult as kupa} from '../netunim-kupa/site/assets/js/domains/credit/sync-feed.js';
import {mergeCreditSyncResult as orders} from '../netunim-orders/site/assets/js/domains/finance/credit-feed.js';
import {creditBillingRowsData} from '../shared/credit-billing-cycles.js';

// Synthetic reconstruction of the reported rollover; no real issuer identifiers or merchants.
const oldAt='2026-12-09T19:00:00Z',newAt='2026-12-11T03:00:00Z';
const tx={id:'installment-2',type:'installments',status:'completed',date:'2026-11-26T00:00:00Z',transactionDate:'2026-11-26T00:00:00Z',transactionTime:'',description:'Synthetic merchant',originalAmount:-60,originalCurrency:'ILS',chargedAmount:-20,chargedCurrency:'ILS',foreignTransaction:false,installments:{number:2,total:3},processedDate:'2027-01-10T00:00:00Z'};
const month=(month,transactions,at=newAt)=>({month,tier:'core',fetchStatus:'success',fetchedAt:at,transactions});
const payload=(months,pending=[],at=newAt,pendingStatus='success')=>({syncedAt:at,profiles:[{profileId:'P',provider:'max',syncedAt:at,attemptedAt:at,coreComplete:true,accounts:[{accountNumber:'C',months,pendingStatus,pendingFetchedAt:at,pendingTransactions:pending}]}]});
const seed={cardMappings:{'P:C':{included:true,account:'ביתי'}}};
const account=s=>s.profiles[0].accounts[0];
const normal=(id,amount,time)=>({...tx,id,type:'normal',installments:null,description:'Synthetic transit',date:'2026-12-08T00:00:00Z',transactionDate:'2026-12-08T00:00:00Z',transactionTime:time,originalAmount:-amount,chargedAmount:-amount,processedDate:'2026-12-10T00:00:00Z'});
const pending=(amount,index)=>({...normal('',amount,''),status:'pending',date:`2026-12-08T15:0${index}:00Z`,transactionDate:`2026-12-08T15:0${index}:00Z`,processedDate:null,chargedAmount:null});
for(const [name,merge] of [['kupa',kupa],['orders',orders]]){
 test(`${name}: a missing purchase time must not freeze rollover or leave posted authorizations in January`,()=>{
  const posted=[50,50,50,100].map((amount,i)=>normal(`transit-${i}`,amount,`15:0${i}`));
  const approvals=posted.map((row,i)=>pending(-row.originalAmount,i));
  const stillPending={...pending(157.5,4),date:'2026-12-09T13:24:00Z',transactionDate:'2026-12-09T13:24:00Z'};
  const base=normal('old-posted',1000,'12:34');
  const before=merge(seed,payload([month('2026-12',[base],oldAt),month('2027-01',[tx],oldAt)], [...approvals,stillPending],oldAt));
  const updated=payload([month('2026-12',[base,...posted]),month('2027-01',[{...tx,transactionTime:'21:13'}])],[stillPending]);
  const after=merge(before,updated);
  assert.equal(after.errors.length,0);assert.equal(after.profiles[0].coreComplete,true);
  assert.equal(account(after).months.find(m=>m.month==='2026-12').transactions.length,5);
  assert.equal(account(after).months.find(m=>m.month==='2027-01').transactions[0].transactionTime,'21:13');
  assert.equal(account(after).pendingTransactions.length,1);
  const rows=creditBillingRowsData({creditSync:after},{asOf:'2026-12-11'});
  assert.equal(rows.filter(r=>r.status==='pending').reduce((sum,r)=>sum+r.amount,0),157.5);
  assert.equal(rows.filter(r=>r.status!=='pending'&&r.date==='2026-12-10').reduce((sum,r)=>sum+r.amount,0),1250);
  const replay=merge(after,updated);assert.equal(replay.errors.length,0);assert.deepEqual(account(replay).months,account(after).months);
 });
 test(`${name}: missing time is retained on a later omission, never overwritten by a conflicting known time`,()=>{
  const known={...tx,transactionTime:'21:13'},before=merge(seed,payload([month('2027-01',[known],oldAt)],[],oldAt));
  const omitted=merge(before,payload([month('2027-01',[tx])]));
  assert.equal(omitted.errors.length,0);assert.equal(account(omitted).months[0].transactions[0].transactionTime,'21:13');
  const conflict=merge(omitted,payload([month('2027-01',[{...tx,transactionTime:'22:13'}])]));
  assert.equal(conflict.errors[0].code,'CREDIT_HISTORICAL_MONTH_REGRESSION');
 });
 test(`${name}: enrichment is limited to uniquely matched stable sources and cannot authorize a financial replacement`,()=>{
  for(const changed of [{id:''},{id:'different'},{chargedAmount:-21},{originalAmount:-61},{description:'Other merchant'},{transactionDate:'2026-11-27T00:00:00Z'},{processedDate:'2027-01-11T00:00:00Z'},{installments:{number:3,total:3}},{status:'pending'}]){
   const before=merge(seed,payload([month('2027-01',[tx],oldAt)],[],oldAt));
   const after=merge(before,payload([month('2027-01',[{...tx,transactionTime:'21:13',...changed}])]));
   assert.equal(after.errors[0]?.code,'CREDIT_HISTORICAL_MONTH_REGRESSION',JSON.stringify(changed));
  }
  const before=merge(seed,payload([month('2027-01',[tx],oldAt)],[],oldAt));
  const ambiguous=merge(before,payload([month('2027-01',[{...tx,transactionTime:'21:13'},{...tx,transactionTime:'22:13'}])]));
  assert.equal(ambiguous.errors[0]?.code,'CREDIT_HISTORICAL_MONTH_REGRESSION');
  const missing=merge(before,payload([month('2027-01',[])]));assert.equal(missing.errors[0]?.code,'CREDIT_HISTORICAL_MONTH_REGRESSION');
 });
 test(`${name}: missing money and time can be enriched together, without changing known money`,()=>{
  const unknown={...tx,chargedAmount:null,chargeAmountStatus:'missing'},known={...tx,transactionTime:'21:13',chargeAmountStatus:'reported'};
  const before=merge(seed,payload([month('2027-01',[unknown],oldAt)],[],oldAt));
  const after=merge(before,payload([month('2027-01',[known])]));
  assert.equal(after.errors.length,0);assert.equal(account(after).months[0].transactions[0].chargedAmount,-20);
 });
}
for(const [name,merge] of [['kupa',kupa],['orders',orders]]){
 test(`${name}: no clock enrichment may consume two distinct retained occurrences`,()=>{
  const known={...tx,transactionTime:'21:13'};
  const before=merge(seed,payload([month('2027-01',[{...known,memo:'first'},{...known,memo:'second'}],oldAt)],[],oldAt));
  const after=merge(before,payload([month('2027-01',[{...known,memo:'first'},{...tx,memo:'first'}])]));
  assert.equal(after.errors[0]?.code,'CREDIT_HISTORICAL_MONTH_REGRESSION');
  assert.equal(account(after).months[0].transactions.length,2);
 });
 test(`${name}: clock enrichment works for a closed month after a missed refresh, but only for the same issuer placement`,()=>{
  const old={...tx,processedDate:'2026-10-10T00:00:00Z',date:'2026-09-26T00:00:00Z',transactionDate:'2026-09-26T00:00:00Z'};
  const before=merge(seed,payload([month('2026-10',[old],'2026-10-09T00:00:00Z')],[],'2026-10-09T00:00:00Z'));
  const known={...old,transactionTime:'00:00'};
  const after=merge(before,payload([month('2026-10',[known])]));
  assert.equal(after.errors.length,0);assert.equal(account(after).months[0].transactions[0].transactionTime,'00:00');
  const moved=merge(before,payload([month('2026-10',[]),month('2026-11',[{...known,processedDate:'2026-11-10T00:00:00Z'}])]));
  assert.equal(moved.errors[0]?.code,'CREDIT_HISTORICAL_MONTH_REGRESSION');
 });
}
