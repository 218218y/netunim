import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeMaxRawTransaction,extractMaxTransactionCandidates,maxResponseEvidence} from '../netunim-kupa/bank-bridge/max-model.mjs';
import {normalizeCreditScrapeTransaction} from '../netunim-kupa/bank-bridge/credit-transaction-model.mjs';
import {genericMonthlyAccount} from '../netunim-kupa/bank-bridge/credit-monthly-projection.mjs';
import {buildCreditDataDiagnosticPayload} from '../netunim-kupa/bank-bridge/credit-data-diagnostics.mjs';
import {mergeCreditSyncResult as kupaMerge} from '../netunim-kupa/site/assets/js/domains/credit/sync-feed.js';
import {mergeCreditSyncResult as ordersMerge} from '../netunim-orders/site/assets/js/domains/finance/credit-feed.js';
import {creditBillingRowsData as kupaRows} from '../netunim-kupa/site/assets/js/shared/credit-billing-cycles.js';
import {creditBillingRowsData as ordersRows} from '../netunim-orders/site/assets/js/shared/credit-billing-cycles.js';
import {kupaAccountCashflowData as kupaCashflow} from '../netunim-kupa/site/assets/js/shared/kupa-cashflow.js';
import {kupaAccountCashflowData as ordersCashflow} from '../netunim-orders/site/assets/js/shared/kupa-cashflow.js';
import {createDomainsBankAlerts} from '../netunim-kupa/site/assets/js/domains/bank/alerts.js';
import {cashflowWarningItems} from '../netunim-orders/site/assets/js/domains/bank/alerts.js';
import {createUiAlertCenter} from '../netunim-orders/site/assets/js/ui/alert-center.js';
import {cashflowBreakdownMarkup,cashflowBreachMarkup} from '../shared/cashflow-breakdown.js';

// Synthetic source observations, not a reconstruction of a missing live reply.
const reference='2026-12-09',at=reference+'T10:00:00Z',purchase='2026-12-08',
  raw=(overrides={})=>({shortCardNumber:'0042',purchaseDate:purchase,paymentDate:null,
    merchantName:'Synthetic merchant',originalAmount:9100,originalCurrency:'ILS',
    actualPaymentAmount:null,paymentCurrency:376,planName:'רגילה',planTypeId:5,comments:'',
    dealData:{arn:'SYNTHETIC',purchaseTime:'11:50'},...overrides}),
  normalized=overrides=>normalizeCreditScrapeTransaction(normalizeMaxRawTransaction(raw(overrides))),
  posted=(part=1,overrides={})=>raw({paymentDate:part===1?'2026-12-10':'2027-01-10',
    planName:'תשלומים',planTypeId:2,comments:`תשלום ${part} מתוך 10`,actualPaymentAmount:910,...overrides});
const mappings={'p:0042':{included:true,account:'ביתי'}};
function profile(rows,provider='max'){
  return {profileId:'p',provider,defaultAccount:'ביתי',coreComplete:true,accounts:[genericMonthlyAccount({accountNumber:'0042',balanceDate:'2026-12-10',txns:rows.map(normalizeMaxRawTransactionSafe)},provider,{startDate:new Date('2026-12-01'),futureMonths:1,now:new Date(at)})]};
}
function normalizeMaxRawTransactionSafe(row){return normalizeMaxRawTransaction(row)}
function state(merge,rows,old={},balance=5000){
  const creditSync=merge({cardMappings:mappings,...old},{syncedAt:at,profiles:[profile(rows)]});
  return {credits:[],expenses:[],checks:[],cashflowSettings:{homeMinimum:0},bank:{homeFeed:{balance,syncedAt:at,transactions:[]}},creditSync};
}
const implementations=[['Kupa',kupaMerge,kupaRows,kupaCashflow],['Orders',ordersMerge,ordersRows,ordersCashflow]];

test('MAX plan evidence survives a pending row without inventing the installment count',()=>{
  for(const fields of [{planName:'תשלומים',planTypeId:5},{planName:'קרדיט',planTypeId:5},{planName:'',planTypeId:2},{planName:'',planTypeId:3},{comments:'10 תשלומים'},{comments:'עסקה ב-10 תשלומים'},{comments:'ב־10 תשלומים'},{comments:'תשלומים'}]){
    const tx=normalized(fields);assert.equal(tx.type,'installments');assert.equal(tx.installments,null);assert.equal(tx.chargedAmount,null);assert.equal(tx.status,'pending');
  }
  assert.deepEqual(normalized({planName:'תשלומים',comments:'תשלום 1 מתוך 10'}).installments,{number:1,total:10});
  assert.deepEqual(normalized({planName:'תשלומים',comments:'1/10'}).installments,{number:1,total:10});
  assert.equal(normalized({comments:'דמי שירות 2/10/2026'}).installments,null);
  assert.equal(normalized({comments:'אפשר לפרוס ל-10 תשלומים'}).type,'normal');
  assert.equal(normalized({planName:'רגילה',planTypeId:2}).type,'normal','contradictory plan codes keep the amount at risk');
  assert.equal(normalized({comments:'1 תשלומים'}).type,'normal');
  assert.equal(normalized({planName:'תשלומים',comments:'תשלום 11 מתוך 10'}).installments,null);
  assert.equal(normalized({dealData:{arn:'SYNTHETIC',originalTerm:10,amountLeft:8190}}).installments,null,'unverified nested fields are not an installment ordinal');
});
for(const [name,merge,rows,calculate] of implementations){
  test(`${name}: 9,100 ILS authorization without plan evidence activates a conditional warning until the plan is confirmed`,()=>{
    for(const actualPaymentAmount of [null,0,9100]){
      const initial=state(merge,[raw({actualPaymentAmount})]),flow=calculate(initial,'ביתי',reference,{targetDate:'2026-12-10'});
      assert.equal(flow.credit,9100);assert.equal(flow.projected,-4100);assert.equal(flow.forecastIncomplete,true);assert.equal(flow.breach.active,true);
      assert.equal(flow.incompleteCreditRows[0].billingAmountUncertain,true);
      assert.equal(flow.breach.breachDate,'2026-12-10');assert.equal(flow.breach.projected,-4100);
      assert.equal(flow.breach.breachDependsOnUnverifiedCredit,true);assert.equal(flow.breach.projectedWithoutUnverifiedCredit,5000);
      assert.match(cashflowBreachMarkup(flow),/האזהרה תלויה באומדן זה/);
      assert.match(cashflowBreakdownMarkup(flow),/Synthetic merchant/);
      assert.match(cashflowBreakdownMarkup(flow),/ייתכן תשלומים/);
      assert.match(cashflowBreakdownMarkup(flow),/סכום החיוב החודשי טרם אומת/);
      const final=state(merge,[posted(1),posted(2)],initial.creditSync),finalFlow=calculate(final,'ביתי',reference,{targetDate:'2027-01-10'});
      assert.equal(final.creditSync.errors.length,0);
      assert.deepEqual(rows(final,{asOf:reference}).map(r=>[r.amount,r.part,r.totalParts,r.status]),[[910,1,10,'completed'],[910,2,10,'completed']]);
      assert.equal(finalFlow.credit,1820);assert.equal(finalFlow.projected,3180);assert.equal(finalFlow.breach.active,false);
      assert.equal(finalFlow.incompleteCreditRows.length,0);
    }
  });
  test(`${name}: partial MAX debit with no confirmed plan stays marked as unverified`,()=>{
    const initial=state(merge,[raw({actualPaymentAmount:910})],{},800),flow=calculate(initial,'ביתי',reference,{targetDate:'2026-12-10'});
    assert.equal(flow.credit,910);assert.equal(flow.breach.active,true);assert.equal(flow.breach.breachDependsOnUnverifiedCredit,true);assert.equal(flow.breach.projectedWithoutUnverifiedCredit,800);
  });
  test(`${name}: explicit pending installments with an unknown debit do not consume the whole purchase`,()=>{
    for(const comments of ['', 'תשלום 1 מתוך 10'])for(const actualPaymentAmount of [null,0,9100]){
      const value=state(merge,[raw({planName:'תשלומים',planTypeId:2,comments,actualPaymentAmount})]);
      const flow=calculate(value,'ביתי',reference,{targetDate:'2026-12-10'}),[row]=rows(value,{asOf:reference});
      assert.equal(row.displayAmount,9100);assert.equal(row.includedInIlsTotal,false);assert.equal(row.amount,0);assert.equal(row.billingAmountUncertain,true);assert.equal(row.installmentPlanKnown,true);assert.match(cashflowBreakdownMarkup(flow),/זוהתה עסקת תשלומים/);
      assert.equal(flow.credit,0);assert.equal(flow.forecastIncomplete,true);assert.equal(flow.breach.active,false);
    }
  });
  test(`${name}: a reported partial debit and actual bank/other confirmed breaches are not silenced`,()=>{
    let value=state(merge,[raw({planName:'תשלומים',planTypeId:2,comments:'תשלום 1 מתוך 10',actualPaymentAmount:910})],{},800);
    let flow=calculate(value,'ביתי',reference,{targetDate:'2026-12-10'});
    assert.equal(flow.credit,910);assert.equal(flow.breach.active,true);assert.equal(flow.breach.projected,-110);
    value=state(merge,[raw(),posted(1,{dealData:{arn:'OTHER',purchaseTime:'10:30'},merchantName:'Other merchant'})],{},800);
    flow=calculate(value,'ביתי',reference,{targetDate:'2026-12-10'});assert.equal(flow.breach.projected,-9210);assert.equal(flow.breach.active,true);assert.equal(flow.breach.projectedWithoutUnverifiedCredit,-110);assert.equal(flow.breach.breachDependsOnUnverifiedCredit,false);
    value=state(merge,[raw()],{},-1);flow=calculate(value,'ביתי',reference,{targetDate:'2026-12-10'});assert.equal(flow.breach.breachDate,reference);assert.equal(flow.breach.active,true);
    value=state(merge,[raw({paymentDate:'2026-12-10',actualPaymentAmount:9100})]);flow=calculate(value,'ביתי',reference,{targetDate:'2026-12-10'});assert.equal(flow.breach.active,true,'a completed one-time charge is not treated as provisional');
  });
  test(`${name}: pending and posted first installment are reconciled only with unique purchase evidence`,()=>{
    let value=state(merge,[raw(),posted(1),posted(2)]);
    assert.deepEqual(rows(value,{asOf:reference}).map(r=>r.amount),[910,910]);
    value=state(merge,[raw({dealData:{arn:'SYNTHETIC',purchaseTime:'12:51'}}),posted(1)]);
    assert.equal(rows(value,{asOf:reference}).filter(r=>r.status==='pending').length,1,'different purchase minutes must remain separate');
    value=state(merge,[raw(),posted(2)]);
    assert.equal(rows(value,{asOf:reference}).filter(r=>r.status==='pending').length,1,'a later installment alone cannot prove a pending transition');
    value=state(merge,[raw({dealData:{purchaseTime:'11:50'}}),raw({dealData:{purchaseTime:'11:50'}}),posted(1)]);
    assert.equal(rows(value,{asOf:reference}).filter(r=>r.status==='pending').length,2,'anonymous multiplicity cannot be removed by guessing');
  });
}

test('bounded diagnostic evidence includes pending plan and amount fields without exposing identifiers',()=>{
  const observation=raw({planName:'תשלומים',planTypeId:2,dealData:{arn:'SYNTHETIC-PRIVATE',originalTerm:10,amountLeft:8190,plan:1234,transactionType:2,purchaseAmount:9100,amount:910,amountIls:910}});
  const result=extractMaxTransactionCandidates({result:{transactions:[observation]}});
  const evidence=maxResponseEvidence('p','2026-12',result.evidence,1,new Set());
  // The evidence owner is used by the existing diagnostic export.
  const payload=buildCreditDataDiagnosticPayload({profiles:[{profileId:'p',provider:'max',accounts:[]}],rawSamples:[evidence]});
  const audit=payload.profiles[0].providerEvidence[0].candidateAuditSamples[0];
  assert.equal(audit.pending,true);assert.equal(audit.installmentPlan,true);assert.equal(audit.originalTerm,10);assert.equal(audit.amountLeft,8190);assert.equal(audit.installments,null);assert.equal(audit.dealPlan,1234);assert.equal(audit.dealTransactionType,2);assert.equal(audit.dealPurchaseAmount,9100);assert.equal(audit.dealAmount,910);assert.equal(audit.dealAmountIls,910);
  assert.equal(JSON.stringify(payload).includes('SYNTHETIC-PRIVATE'),false);
});


test('conditional warning reaches both alert UIs and clears after issuer settlement',t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(at)});
  let current=state(kupaMerge,[raw()]);
  let kupaBody='',ordersBody='';
  const make=()=>createDomainsBankAlerts({model:{state:current},bankProjectedThisMonth:()=>null,bankHomeProjectedThisMonth:()=>-4100,modal:(_title,body)=>{kupaBody=body},closeModal:()=>{}});
  assert.equal(make().maybeShowStartupCashflowAlert(),true);assert.match(kupaBody,/ייתכן שמדובר בתשלומים/);assert.match(kupaBody,/האזהרה תלויה באומדן זה/);
  const [item]=cashflowWarningItems(current);assert.equal(item.account,'ביתי');assert.equal(item.breachDependsOnUnverifiedCredit,true);assert.equal(item.projectedWithoutUnverifiedCredit,5000);
  const previous=globalThis.document;globalThis.document={getElementById:()=>null};
  try{
    const center=createUiAlertCenter({model:{state:{}},financeSnapshot:()=>({kupa:current}),modal:(_title,body)=>{ordersBody=body}});
    assert.equal(center.openAlertCenter(),1);assert.match(ordersBody,/ייתכן שמדובר בתשלומים/);
    current=state(kupaMerge,[posted(1),posted(2)],current.creditSync);
    assert.equal(cashflowWarningItems(current).length,0);assert.equal(center.refreshIndicator().length,0);
  }finally{globalThis.document=previous}
});
