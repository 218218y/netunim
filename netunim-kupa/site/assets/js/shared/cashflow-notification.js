import {cashflowAlertForAccount} from './cashflow.js';
import {creditBillingISODate} from './credit-billing-cycles.js';

function today(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}

// Consume the engine's warning window, which can extend beyond the displayed
// projection. Any first threshold crossing inside that explicit window is active.
// Net same-day movements together; never invent intraday order.
/** @param {import('./cashflow-contracts.js').WarningInput} cashflow @param {unknown} [settings] @param {string} [reference] @returns {import('./cashflow-contracts.js').CashflowNotification} */
export function cashflowNotificationData(cashflow,settings={},reference=today()){
  const asOf=creditBillingISODate(reference)||today(),role=cashflow.account;
  const window=cashflow.warningProjection||cashflow;
  const base=cashflowAlertForAccount(cashflow.balance,settings,role),result={...base,active:false,breachDate:'',daysUntilBreach:null,projectedAtHorizon:cashflow.projected,warningTargetDate:window.targetDate||'',forecastIncomplete:!!window.forecastIncomplete};
  if(cashflow.balance===null||cashflow.balance===undefined||!Number.isFinite(Number(cashflow.balance)))return result;
  /** @type {Map<string,{known:number,estimated:number,unverifiedCount:number}>} */ const movements=new Map();
  const add=(/** @type {import('./cashflow-contracts.js').Movement[]|undefined} */ rows,/** @type {1|-1} */ sign,/** @type {'date'|'dueDate'} */ dateKey)=>{
    for(const row of rows||[]){
      const due=creditBillingISODate(row[dateKey]);if(!due)continue;
      const date=due<asOf?asOf:due,delta=sign*Math.round(Number(row.amount||0)*100),movement=movements.get(date)||{known:0,estimated:0,unverifiedCount:0};
      if(row.billingAmountUncertain&&delta!==0)movement.unverifiedCount++;
      else movement.known+=delta;
      movement.estimated+=delta;movements.set(date,movement);
    }
  };
  add(window.creditRows,-1,'date');add(window.expenseRows,-1,'dueDate');add(window.checkRows,1,'dueDate');add(window.incomeRows,1,'dueDate');
  let knownCents=Math.round(Number(cashflow.balance)*100),estimatedCents=knownCents,unverifiedCount=0;
  /** @type {import('./cashflow-contracts.js').CashflowNotification|null} */ let firstWarning=null;
  const breach=(/** @type {string} */ date,/** @type {number} */ cents)=>{const alert=cashflowAlertForAccount(cents/100,settings,role),daysUntilBreach=Math.round((Date.parse(date)-Date.parse(asOf))/86400000);return alert.active?{...result,...alert,active:true,breachDate:date,daysUntilBreach}:null};
  // A real bank balance below the threshold is never conditional on purchases.
  const current=breach(asOf,knownCents);if(current)return current;
  for(const [date,delta] of [...movements].sort(([a],[b])=>a.localeCompare(b))){
    knownCents+=delta.known;estimatedCents+=delta.estimated;unverifiedCount+=delta.unverifiedCount;
    const known=breach(date,knownCents),estimate=breach(date,estimatedCents);
    if(!firstWarning&&(known||estimate)){
      // Use the displayed estimate when it crosses; unverified refunds must
      // never hide a crossing in the track without unverified charges.
      const chosen=estimate||known;
      if(chosen)firstWarning={...chosen,...(unverifiedCount?{
        unverifiedCreditCount:unverifiedCount,
        projectedWithoutUnverifiedCredit:knownCents/100,
        breachDependsOnUnverifiedCredit:!known,
        ...(estimate?{}:{projectedExcludesUnverifiedCredit:true}),
      }:{})};
    }
    if(known&&firstWarning){
      if(firstWarning.breachDependsOnUnverifiedCredit&&known.projected!==null)
        return {...firstWarning,confirmedBreach:{date,projected:known.projected}};
      return firstWarning;
    }
  }
  return firstWarning||{...result,reason:'ok'};
}
