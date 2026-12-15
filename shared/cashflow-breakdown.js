import {esc} from './html.js';

const money=value=>new Intl.NumberFormat('he-IL',{style:'currency',currency:'ILS',minimumFractionDigits:0,maximumFractionDigits:2}).format(value);
const date=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'')?value.split('-').reverse().join('/'):'לא ידוע';
const signed=value=>`${value>0?'+':''}${money(value)}`;

// Shared wording for the bank, startup notice and the persistent alert center.
/** @param {import('./cashflow-contracts.js').CashflowNotification|Pick<import('./cashflow-contracts.js').CashflowNotification,'unverifiedCreditCount'|'projectedWithoutUnverifiedCredit'|'breachDependsOnUnverifiedCredit'|'projectedExcludesUnverifiedCredit'|'confirmedBreach'>} breach */
export function cashflowUnverifiedCreditNote(breach){
  if(!breach?.unverifiedCreditCount)return '';
  const alternative=breach.projectedWithoutUnverifiedCredit;
  const count=breach.unverifiedCreditCount,subject=count===1?'עסקת אשראי ממתינה שסכום החיוב שלה טרם אומת':`${count} עסקאות אשראי ממתינות שסכום החיוב שלהן טרם אומת`;
  return `לתשומת לב: ${subject}; ייתכן שמדובר בתשלומים. ${breach.breachDependsOnUnverifiedCredit?'האזהרה תלויה באומדן זה.':breach.projectedExcludesUnverifiedCredit?'האזהרה קיימת גם ללא הסכומים הלא מאומתים; הסכום המוצג אינו כולל אותם.':'גם ללא הסכומים הלא מאומתים צפויה חריגה.'}${alternative===undefined?'':` יתרה צפויה בלעדיהן במועד זה: ${money(alternative)}.`}${breach.confirmedBreach?` חריגה נוספת גם ללא האומדן צפויה ב־${date(breach.confirmedBreach.date)} (${money(breach.confirmedBreach.projected)}).`:''}`;
}

export function cashflowBreachMarkup(cashflow){
  const breach=cashflow.breach;
  if(!breach?.breachDate)return '';
  const note=cashflowUnverifiedCreditNote(breach);
  return `<aside class="cashflow-breach soft-note" role="status">אזהרת תזרים · ${esc(date(breach.breachDate))}: עו״ש תזרימי צפוי ${esc(money(breach.projected))}${breach.reason==='minimum'?` · הגיע לסף המינימום ${esc(money(breach.minimum))}`:' · כניסה למינוס'}${breach.forecastIncomplete?' · התחזית חלקית':''}${note?`<p>${esc(note)}</p>`:''}</aside>`;
}

export function cashflowExplorerMarkup(cashflow,action,role,dateEditorMarkup){
  const editor=dateEditorMarkup('cashflowTargetDate',cashflow.targetDate,{label:'תאריך התחזית',minDate:cashflow.reference,change:`${action}-date`,data:{'change-arg0':role}});
  return `<div data-cashflow-explorer><div class="cashflow-date-controls" data-no-draft-guard dir="rtl"><div><span>תאריך התחזית</span>${editor}</div><button type="button" class="btn" data-action="${esc(action)}" data-click-arg0="${esc(role)}">חזרה לחישוב האוטומטי</button><p class="muted">אשראי ידוע, צ׳קים, הכנסות והוצאות קבועות בכל חודש עד התאריך, כולל. רכישות אשראי עתידיות שטרם התקבלו אינן כלולות בתחזית.</p><p data-cashflow-date-error class="cashflow-breach" role="status" hidden></p></div><div data-cashflow-result>${cashflowExplorerResultMarkup(cashflow)}</div></div>`;
}
function cashflowExplorerResultMarkup(cashflow){
  const warningEnd=cashflow.warningProjection?.targetDate,warningNote=!cashflow.customTarget&&warningEnd&&warningEnd>cashflow.targetDate?`<p class="muted">בדיקת האזהרות נמשכת עד ${esc(date(warningEnd))}; הפירוט והסכום הרגיל שלהלן מחושבים עד ${esc(date(cashflow.targetDate))}.</p>`:'';
  return `<p class="muted">${cashflow.customTarget?'תחזית לתאריך שנבחר':'תחזית אוטומטית עד השלמת החיובים החודשיים הקרובים'}${cashflow.awaitingSettlement?' · חיובים שמועדם חלף ממתינים להתאמה בבנק ונכללים ביתרה הצפויה מהיום.':''}</p>${warningNote}${cashflowBreachMarkup(cashflow)}${cashflowBreakdownMarkup(cashflow)}`;
}
// Only replace results: the shared date editor must retain focus during typing.
export function updateCashflowExplorer(input,calculate){
  const root=input.closest('[data-cashflow-explorer]'),error=root.querySelector('[data-cashflow-date-error]');
  if(!input.value){error.textContent='יש לבחור תאריך תחזית';error.hidden=false;return}
  try{
    const cashflow=calculate(input.value);
    root.querySelector('[data-cashflow-result]').innerHTML=cashflowExplorerResultMarkup(cashflow);
    error.textContent='';error.hidden=true;
  }catch(problem){
    if(!(problem instanceof RangeError))throw problem;
    error.textContent=problem.message;error.hidden=false;
  }
}

// Consume the exact contributing rows returned by the cash-flow calculation.
// Never reconstruct the horizon or re-read unreconciled issuer transactions here.
export function cashflowBreakdownMarkup(cashflow){
  const groups=new Map();
  for(const row of cashflow.creditRows||[]){
    const key=JSON.stringify([row.hidden?'hidden':row.creditAccountKey,row.date]),group=groups.get(key)||{label:`אשראי ${row.account} · ${row.card}`,date:row.date,cents:0,estimated:false,unverified:[]};
    group.cents+=Math.round(row.amount*100);group.estimated ||= row.amountEstimated||row.billingDateConfidence==='inferred';if(row.billingAmountUncertain)group.unverified.push(`${row.description||'עסקה ממתינה'} (${money(row.amount)})`);groups.set(key,group);
  }
  const credit=[...groups.values()].map(row=>({...row,amount:-row.cents/100,note:row.unverified.length?`סכום חיוב לא מאומת · ייתכן תשלומים: ${row.unverified.join(' · ')}`:''}));
  const expenses=(cashflow.expenseRows||[]).map(row=>({label:row.name||row.description||row.note||'הוצאה',date:row.dueDate,amount:-row.amount,estimated:row.amountEstimated,note:row.source==='bank_recurring'?`לפי חיוב בנק מ־${date(row.sourceDate)}${row.bankSettlementState==='awaiting'?' · ממתין לרישום בבנק':''}`:''}));
  const income=(cashflow.incomeRows||[]).map(row=>({label:row.name,date:row.dueDate,amount:row.amount,estimated:true,note:`לפי זיכוי בנק מ־${date(row.sourceDate)}${row.bankSettlementState==='awaiting'?' · ממתין לזיכוי בבנק':''}`}));
  const checks=(cashflow.checkRows||[]).map(row=>({label:[row.name||row.customerName||row.payer||'צ׳ק',row.checkNumber?`מס׳ ${row.checkNumber}`:''].filter(Boolean).join(' · '),date:row.dueDate,amount:Number(row.amount)}));
  const section=(title,rows,total)=>`<section class="cashflow-breakdown-section"><h3>${esc(title)}</h3>${rows.length?`<table><colgroup><col><col class="cashflow-date-column"><col class="cashflow-amount-column"></colgroup><thead><tr><th>פירוט</th><th>מועד צפוי</th><th>שינוי בחשבון</th></tr></thead><tbody>${rows.sort((a,b)=>a.date.localeCompare(b.date)).map(row=>`<tr><td>${esc(row.label)}${row.estimated?'<small>אומדן · כולל סכום או מועד משוער</small>':''}${row.note?`<small>${esc(row.note)}</small>`:''}</td><td>${esc(date(row.date))}</td><td dir="ltr">${esc(signed(row.amount))}</td></tr>`).join('')}</tbody><tfoot><tr><th colspan="2">סה״כ ${esc(title)}</th><td dir="ltr">${esc(signed(total))}</td></tr></tfoot></table>`:'<p class="muted">אין תנועות בטווח החישוב · סה״כ 0 ₪</p>'}</section>`;
  const incomplete=cashflow.incompleteCreditRows||[],warnings=cashflow.expiredSettlementWarnings||[];
  const reason=row=>!row.date?'אין מחזור חיוב מוכח':row.status==='pending'&&!row.pendingFresh?'נתוני העסקה הממתינה אינם עדכניים':row.billingAmountUncertain?(row.installmentPlanKnown?'זוהתה עסקת תשלומים; סכום החיוב החודשי טרם אומת':'סכום החיוב החודשי טרם אומת; ייתכן שמדובר בתשלומים'):row.unconverted?'סכום במט״ח ללא המרה לשקלים':row.unknownAmount?'סכום החיוב חסר':'נתוני חברת האשראי חלקיים';
  const incompleteMarkup=incomplete.length?[
    '<aside class="soft-note"><b>התחזית חלקית</b>',
    '<p>סכומים שאינם ידועים או אינם עדכניים לא נוספו לסכום המחושב. נתונים סופיים חלקיים נכללים לפי הסכום הידוע. סכום רכישה ממתינה שסוג החיוב שלה אינו ודאי נכלל כאומדן ועשוי להפעיל אזהרה מסומנת. כאשר ידוע שמדובר בתשלומים אך סכום החיוב חסר, אין ממציאים סכום חודשי.</p>',
    '<ul>',
    ...incomplete.map(row=>`<li>${esc(row.card)} · ${esc(row.description||'נתוני מחזור')} · ${esc(date(row.date))}: ${esc(reason(row))}</li>`),
    '</ul></aside>',
  ].join(''):'';
  const settlementWarningsMarkup=warnings.length?[
    '<aside class="soft-note">חיובי אשראי שמועדם חלף ללא התאמה מוכחת בבנק נשארים בתחזית עד לזיהוי פירעון:<ul>',
    ...warnings.map(row=>`<li>${esc(row.card)} · ${esc(date(row.dueDate))} · ${row.amountKnown===false?'סכום לא ידוע':esc(money(row.amount))}</li>`),
    '</ul></aside>',
  ].join(''):'';
  return [
    '<div class="cashflow-breakdown" dir="rtl">',
    `<p>חשבון ${esc(cashflow.account)} · יתרת בסיס ל־${esc(date(cashflow.start))} · תחזית עד ${esc(date(cashflow.targetDate))}</p>`,
    `<p class="muted">אשראי והוצאות מפחיתים את היתרה; צ׳קים שבקופה מוסיפים לתחזית לפי מועד הפירעון, עד ${esc(date(cashflow.checkCutoffDate))}. מועדים שחלפו הם סכומים שעדיין נכללים בחישוב. החיובים שנמצאו כפרועים בבנק הוסרו.</p>`,
    section('אשראי',credit,-cashflow.credit),
    section('הוצאות',expenses,-cashflow.expenses),
    income.length?section('הכנסות צפויות',income,cashflow.incomes):'',
    section('צ׳קים צפויים להפקדה',checks,cashflow.checks),
    `<div class="cashflow-breakdown-total"><span>סה״כ שינוי צפוי${cashflow.forecastIncomplete?' · חלקי':''}</span><b dir="ltr">${esc(signed(cashflow.expectedChange))}</b></div>`,
    `<div class="cashflow-breakdown-total"><span>יתרת בסיס + שינוי צפוי = עו״ש תזרימי</span><b dir="ltr">${cashflow.projected===null?'—':esc(money(cashflow.projected))}</b></div>`,
    incompleteMarkup,
    bankRecurringObligationsMarkup(cashflow),
    bankRecurringIncomeMarkup(cashflow),
    settlementWarningsMarkup,
    '</div>',
  ].join('');
}

export function bankRecurringObligationsMarkup(cashflow){
  const obligations=cashflow.recurringObligations||[],warnings=cashflow.recurringExpenseWarnings||[];
  if(!obligations.length)return '';
  return `<section class="cashflow-breakdown-section"><h3>חיובים קבועים במעקב בנקאי</h3><p class="muted">המועד הוא אומדן ל־15 בחודש, או ל־16 כשה־15 בשבת. האומדן נשאר בחישוב עד זיהוי החיוב החודשי בבנק, גם אם המועד חלף. החיוב הבא נכלל בסכומים רק כשהוא בטווח התחזית.</p><ul>${obligations.map(row=>`<li><b>${esc(row.name)}</b> · ${esc(row.account)}: ${row.lastDebit?`חיוב אחרון בבנק ${esc(date(row.lastDebit.date))} · ${esc(money(row.lastDebit.amount))}; ${row.status==='awaiting'?'ממתין לרישום בבנק':'אומדן הבא'} ${esc(date(row.nextDueDate))} · ${esc(money(row.nextAmount))}`:'טרם נמצא חיוב בנק מזוהה; אין אומדן אוטומטי'}</li>`).join('')}</ul>${warnings.length?`<aside class="soft-note"><b>התחזית חלקית · נדרשת בדיקה</b><ul>${warnings.map(row=>`<li>${esc(row.name)}${row.dueDate?` · ${esc(date(row.dueDate))}`:''}: ${row.kind==='ambiguous'?'נמצאו כמה חיובים באותו חודש; לא נקבעה התאמה אוטומטית. אומדן קודם, אם קיים, נשאר בחישוב.':'אין חיוב בנק סופי שממנו ניתן לחשב אומדן. יש לרענן את נתוני הבנק ולבדוק את התנועה.'}</li>`).join('')}</ul></aside>`:''}</section>`;
}

function bankRecurringIncomeMarkup(cashflow){
  const sources=(cashflow.recurringIncomeObligations||[]).filter(row=>row.lastCredit),warnings=cashflow.recurringIncomeWarnings||[];
  if(!sources.length&&!warnings.length)return '';
  return `<section class="cashflow-breakdown-section"><h3>הכנסות קבועות במעקב בנקאי</h3><p class="muted">קצבת הילדים מחושבת כאומדן ל־20 בכל חודש לפי הזיכוי האחרון. זיכוי סופי באותו חודש, מוקדם או מאוחר, מחליף את האומדן. הקדמה בחודש מסוים אינה משנה את מועד האומדן הבא.</p><ul>${sources.map(row=>`<li><b>${esc(row.name)}</b>: זיכוי אחרון ${esc(date(row.lastCredit.date))} · ${esc(money(row.lastCredit.amount))}; אומדן ממתין / הבא ${esc(date(row.nextDueDate))} · ${esc(money(row.nextAmount))}</li>`).join('')}</ul>${warnings.length?'<aside class="soft-note">התחזית חלקית: נתוני קצבת הילדים חסרים או שיש כמה זיכויים באותו חודש. לא נבחר סכום חדש מתוך זיכויים מסופקים; יש לבדוק את התנועות בבנק.</aside>':''}</section>`;
}

const positionMoney=value=>value===null||value===undefined?'—':new Intl.NumberFormat('he-IL',{style:'currency',currency:'ILS',maximumFractionDigits:2}).format(value);

// Render the actual contributing rows, never a second financial calculation.
export function businessPositionDetailsMarkup(position,{includeCash=false,customerOpen=null,supplierNet=null,total=null}={}){
  if(!position)return '<p class="muted">ממתין לנתוני המאזן מהענן.</p>';
  const component=(label,amount)=>`<tr><th scope="row">${esc(label)}</th><td dir="ltr">${esc(positionMoney(amount))}</td></tr>`;
  const rows=(title,list,description,day)=>`<details class="position-rows"><summary>${esc(title)} · ${list.length} שורות</summary><ul>${list.map(row=>`<li><span>${esc(description(row)||'ללא תיאור')} · ${esc(date(day(row)))}</span><b dir="ltr">${esc(positionMoney(row.amountStatus&&row.amountStatus!=='known_ils'?null:row.amount))}</b></li>`).join('')||'<li>אין תנועות לחישוב</li>'}</ul></details>`;
  const creditRows=position.creditRows||[],expenseRows=position.expenseRows||[],checkRows=position.checkRows||[],incomplete=position.incompleteCreditRows||[];
  return `<details class="business-position-details" dir="rtl"><summary>פירוט חישוב המאזן</summary>
    <p>המאזן כולל את כל הצ׳קים העסקיים שבקופה ואת כל חיובי האשראי העסקיים הידועים שטרם נפרעו, גם מעבר לאופק התחזית הקרובה. הוצאות: ${esc(date(position.expenseStart))} עד ${esc(date(position.expenseEnd))}. סכומים נשמרים באגורות.</p>
    <table aria-label="רכיבי המאזן"><tbody>${component('עו״ש עסקי',position.bank)}${component('צ׳קים עסקיים שבקופה (+)',position.checks)}${component('אשראי עסקי שטרם נפרע (−)',position.credit)}${component('הוצאות עסקיות בחלון המוצג (−)',position.expenses)}${includeCash?component('מזומן בקופה (+)',position.cash):''}${component('חוב לקוחות פתוח (+)',customerOpen)}${component('נטו ספקים (+)',supplierNet)}</tbody><tfoot>${component('מאזן כולל לפי הנתונים הידועים',total)}</tfoot></table>
    ${rows('אשראי עסקי שטרם נפרע',creditRows,row=>[row.card,row.description].filter(Boolean).join(' · '),row=>row.date)}
    ${rows('הוצאות עסקיות בחלון המוצג',expenseRows,row=>row.description||row.name,row=>row.dueDate)}
    ${rows('כל הצ׳קים העסקיים שבקופה',checkRows,row=>[row.name,row.checkNumber].filter(Boolean).join(' · '),row=>row.dueDate)}
    ${position.forecastIncomplete?`<p class="soft-note" role="status">המאזן חלקי. ${incomplete.length?`${incomplete.length} שורות אשראי עם סכום חסר, כיסוי חלקי או מועד לא ידוע.`:'נדרשת בדיקה של הוצאות קבועות בבנק.'}</p>`:''}
    ${incomplete.length?rows('אשראי הדורש בדיקה',incomplete,row=>[row.card,row.description,row.amountStatus!=='known_ils'?'סכום ₪ לא ידוע':'כיסוי חלקי',!row.date?'מועד חיוב לא ידוע':''].filter(Boolean).join(' · '),row=>row.date):''}
    <p class="muted">צ׳קים שהופקדו אינם נוספים שוב ליתרת הבנק. ${includeCash?'המזומן נוסף פעם אחת.':'המזומן אינו כלול במאזן זה.'} חוב לקוחות ויתרת ספקים מחושבים מכל השנים; סינון תקופה בטבלאות אינו משנה את המאזן. הסכום תלוי גם ברישום תשלומים ותקבולים בכרטיסי הספקים והלקוחות.</p>
  </details>`;
}
