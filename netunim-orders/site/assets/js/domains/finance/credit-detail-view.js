import {esc} from '../../core/values.js';
import {money} from '../../core/money.js';
import {amountSelectionAttr} from '../../shared/amount-selection.js';
import {checkDateFmt} from '../../core/dates.js';
import {CREDIT_PROVIDER_LABELS} from './credit-feed.js';

function creditOriginalAmountCell(row){
  const format=value=>new Intl.NumberFormat('he-IL',{maximumFractionDigits:2}).format(value);
  const original=row.originalAmount;
  let value,ils;
  if(row.amountSource==='unknown'||row.source==='credit_unknown'){
    if(original==null)value='—';
    else if(row.foreignCurrency)value=`${format(original)} ${esc(row.originalCurrency)}`;
    else {value=money(original);if(row.originalCurrency==='ILS')ils=original;}
  }
  else if(row.foreignCurrency&&Number.isFinite(original)&&row.originalCurrency)value=`${format(original)} ${esc(row.originalCurrency)}`;
  else if(row.source==='credit_foreign')value=`${format(row.displayAmount)} ${esc(row.displayCurrency||row.originalCurrency||'')}`;
  else {ils=row.series?.totalAmount??row.totalAmount??row.displayAmount??row.amount;value=money(ils);}
  return `<td class="amount credit-detail-total"${amountSelectionAttr(ils)}>${value}</td>`;
}

export function creditDetailRowMarkup(row,{cardBoundary=false}={}){
  const pending=row.status==='pending',
  foreign=row.foreignCurrency===true,
  unknown=row.amountStatus==='unknown_amount',
  coverage=row.coverageIncomplete===true,
  descriptionTags=`${pending?'<span class="credit-transaction-pending">ממתינה</span>':''}${foreign?'<span class="credit-transaction-fx">מט״ח</span>':''}${unknown?`<span class="credit-transaction-pending">${coverage?'כיסוי חסר':'סכום חסר'}</span>`:''}${coverage&&!unknown?'<span class="credit-transaction-pending">LKG/כיסוי חלקי</span>':''}`,
  excluded=coverage?'נתוני החברה לחודש אינם מלאים':unknown?'הסכום השקלי טרם נמסר':'לא נכלל בסה״כ ₪',
  chargeAmount=row.amountSource==='issuer_not_billed'?'<div class="muted credit-pending-no-total">לא נכלל בחיוב לפי כאל</div>':row.includedInIlsTotal?`<div class="amount"${amountSelectionAttr(row.amount)}>${money(row.amount)}</div>`:`<div class="muted credit-pending-no-total">${excluded}</div>`,
  estimateLabels={issuer_next_charge:'משוער לפי מועד החיוב הבא',known_future_cycle:'משוער לפי מחזור עתידי ידוע',known_billing_cycle:'מועד חיוב שהושלם ממחזור ידוע',issuer_next_charge_day:'משוער לפי יום החיוב הבא מהחברה',inferred_billing_day:'משוער לפי יום החיוב ההיסטורי',bank_settlement_next_known_cycle:'הועבר למחזור הידוע הבא לאחר פירעון בבנק',unassigned_after_bank_settlement:'המחזור הקודם נפרע בבנק · אין מועד אמין למחזור הבא',unassigned:'מחזור לא ודאי · אין מועד חיוב מספיק'},
  estimatedDate=!['authoritative','manual'].includes(String(row.billingDateConfidence||'')),
  estimate=estimatedDate?`<small class="credit-pending-estimate">${esc(estimateLabels[row.chargeDateSource]||'מועד חיוב משוער')}${pending&&row.pendingFresh===false?' · נתון קודם':''}</small>`:'',
  cycleNominal=Number(row.detailCycleNominalDay),
  statementCycle=row.detailCycleBillingDate?`<small class="credit-pending-estimate">חיוב מיידי בפועל · משויך למחזור ${esc(Number.isInteger(cycleNominal)&&cycleNominal>0?`${cycleNominal} בחודש`:checkDateFmt(row.detailCycleBillingDate))}</small>`:'',
  payment=pending?'<span class="muted">אישור</span>':row.totalParts>1?`<b>${esc(row.part)}/${esc(row.totalParts)}</b>`:'תשלום אחד',
  sourceLabel=row.source==='manual'?'תוספת ידנית · קריאה בלבד':esc(CREDIT_PROVIDER_LABELS[row.provider]||'מסונכרן'),
  reference=row.issuerReference?`<small class="muted">אסמכתא <bdi>${esc(row.issuerReference)}</bdi></small>`:'',
  rowClass=[
    cardBoundary?'credit-card-boundary':'',
    pending||unknown||coverage?'credit-pending-detail-row':row.source==='credit_foreign'?'credit-foreign-detail-row':'',
  ].filter(Boolean).join(' '),
  time=/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(row.transactionTime||''))?String(row.transactionTime):'',
  transactionLabel=row.transactionDate?`${checkDateFmt(row.transactionDate)}${time?` <small class="credit-transaction-time">${esc(time)}</small>`:''}`:'—',
  chargeDate=row.date?checkDateFmt(row.date):'לא נקבע';
  return `<tr class="${rowClass}">`+
  `<td><b>${esc(row.card)}</b><small>${esc([row.account,row.ownerLabel].filter(Boolean).join(' · '))}</small></td>`+
  `<td class="credit-detail-description"><div class="credit-detail-description-line"><span>${esc(row.description)||'—'}</span>${descriptionTags}</div>${reference}</td>`+
  `<td>${transactionLabel}</td>${creditOriginalAmountCell(row)}<td>${payment}</td>`+
  `<td class="credit-detail-charge"><b>${esc(chargeDate)}</b>${chargeAmount}${statementCycle}${estimate}</td>`+
  `<td><span class="checks-badge ${row.source==='manual'?'orange':'blue'}">${sourceLabel}</span></td></tr>`;
}
