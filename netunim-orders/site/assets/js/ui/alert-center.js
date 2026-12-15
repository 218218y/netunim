import {cashflowUnverifiedCreditNote} from '../shared/cashflow-breakdown.js';
import {immutableProjection} from '../shared/revision-selector.js';
import {withFinanceDerivations} from '../shared/finance-derivations.js';
import {checkBankReviewItems,checkBankReviewCard,checkBankNoMatchIsActionable} from '../shared/check-bank-review.js';
import {esc} from '../core/values.js';
import {money} from '../core/money.js';
import {checkDateFmt,checkTodayISO} from '../core/dates.js';
import {bankWarningItems,cashflowWarningItems} from '../domains/bank/alerts.js';
import {dueCheckWarningItems} from '../domains/checks/alerts.js';
import {debtUrgencyWarningItems} from '../domains/customers/model.js';
import {noteReminderWarningItems} from '../domains/notes/alerts.js';

function cashflowReason(item){
  return item.reason==='negative'
    ?'התחזית עוברת למינוס.'
    :`התחזית הגיעה לסף המינימום שהוגדר (${money(item.minimum)}) או ירדה מתחתיו.`;
}

function bankWhen(value){
  if(!value)return '';
  const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
  return `${d.toLocaleDateString('he-IL')} · ${d.toLocaleTimeString('he-IL',{hour:'2-digit',minute:'2-digit'})}`;
}

function bankAlertCard(item){
  const returned=item.kind==='bank_returned_cheque';
  const title=returned?'החזרת שיק':item.chequeTransitionNeedsReview?'התאמת הפקדת צ׳ק דורשת בדיקה':
    item.cheque?'הפקדת צ׳ק נגרעה מתנועות הבנק':'תנועה נגרעה מתנועות הבנק';
  const facts=returned
    ?[bankWhen(item.date),item.bankReference?`אסמכתא ${item.bankReference}`:''].filter(Boolean)
    :[item.lastSeenAt?`נראתה לאחרונה ${bankWhen(item.lastSeenAt)}`:'',item.missingSince?`${item.chequeTransitionNeedsReview?'ממתינה לבדיקת התאמה מאז':'חסרה מאז'} ${bankWhen(item.missingSince)}`:''].filter(Boolean);
  const amount=item.amount===null?'סכום לא ידוע':money(item.amount);
  const detail=returned?(item.reason?`סיבת ההחזרה: ${item.reason}`:item.description):item.description;
  return `<div class="alert-center-card bank-warning ${returned?'bank-returned-warning':'bank-missing-warning'} alert-center-bank-card"><button type="button" class="alert-center-bank-open alert-center-card-action" data-action="open-alert-target" data-click-arg0="${esc(item.id)}"><div class="alert-center-card-icon" aria-hidden="true">!</div><div class="alert-center-card-main"><div class="alert-center-card-kicker">בנק · חשבון ${esc(item.account)}</div><div class="alert-center-card-title"><span>${esc(title)}</span><strong>${amount}</strong></div><p>${esc(detail)}</p>${facts.length?`<small>${facts.map(esc).join(' · ')}</small>`:''}</div><span class="alert-center-card-open" aria-hidden="true">פתח</span></button><div class="alert-center-bank-actions"><button type="button" class="alert-center-card-dismiss" data-action="dismiss-bank-alert" data-click-arg0="${esc(item.id)}">${returned?'אישור · הסר התראה':'בדקתי · הסר התראה'}</button></div></div>`;
}

function reminderAlertCard(item){
  const debt=item.kind==='debt_urgency_reminder';
  const kicker=debt?'חוב דחוף לטיפול':'תזכורת מהערות';
  const title=debt?(item.customerName||'חוב לקוח'):'התראה פעילה';
  const content=item.content||(debt?'':'הערה ללא תוכן');
  const dismissAction=debt?'dismiss-debt-urgency-reminder':'dismiss-note-reminder';
  return `<div class="alert-center-card note-warning alert-center-note-card">
    <button type="button" class="alert-center-note-open alert-center-card-action" data-action="open-alert-target" data-click-arg0="${esc(item.id)}">
    <div class="alert-center-card-icon" aria-hidden="true">!</div>
    <div class="alert-center-card-main">
    <div class="alert-center-card-kicker">${kicker}</div>
    <div class="alert-center-card-title"><span>${esc(title)}</span></div>${content?`<p>${esc(content)}</p>`:''}
    <small>ההתראה פעילה מ־${esc(checkDateFmt(item.reminderDate))} ותישאר פעילה עד לביטול.</small>
    </div><span class="alert-center-card-open" aria-hidden="true">פתח</span></button>
    <div class="alert-center-note-actions"><button type="button" class="alert-center-card-dismiss" data-action="${dismissAction}" data-click-arg0="${esc(item.id)}">בטל התראה</button></div></div>`;
}

function alertCard(item){
  if(item.kind==='sync_incident')return `<button type="button" class="alert-center-card" data-action="open-alert-target" data-click-arg0="${esc(item.id)}"><div class="alert-center-card-main"><strong>אזהרת סנכרון בין מחשבים</strong><p>${esc(item.description)}</p></div></button>`;
  if(item.kind==='check_bank')return checkBankReviewCard(item);
  if(item.kind==='bank_returned_cheque'||item.kind==='bank_missing')return bankAlertCard(item);
  if(item.kind==='note_reminder'||item.kind==='debt_urgency_reminder')return reminderAlertCard(item);
  const actionAttrs=`type="button" class="alert-center-card ${item.kind==='cashflow'?'cashflow-warning':'check-warning'} alert-center-card-action" data-action="open-alert-target" data-click-arg0="${esc(item.id)}"`;
  if(item.kind==='cashflow')return `<button ${actionAttrs}><div class="alert-center-card-icon" aria-hidden="true">!</div><div class="alert-center-card-main"><div class="alert-center-card-kicker">עו״ש תזרימי · חשבון ${esc(item.account)}</div><div class="alert-center-card-title">יתרה צפויה <strong>${money(item.projected)}</strong></div><p>${esc(cashflowReason(item))}${item.breachDate?` · מועד צפוי: ${esc(checkDateFmt(item.breachDate))}`:''}</p><small>התחזית מבוססת על יתרת העו״ש ועל החיובים והתקבולים הצפויים בחשבון עד מועד החריגה.</small>${item.unverifiedCreditCount?`<p>${esc(cashflowUnverifiedCreditNote(item))}</p>`:''}</div><span class="alert-center-card-open" aria-hidden="true">פתח</span></button>`;
  const dueText=item.isToday?`הגיע זמן להפקיד · ${checkDateFmt(item.dueDate)}`:`מועד ההפקדה עבר · ${checkDateFmt(item.dueDate)}`;
  const facts=[item.checkNumber?`מס׳ צ׳ק ${item.checkNumber}`:'',item.note?item.note:''].filter(Boolean);
  return `<div class="alert-center-card check-warning alert-center-check-card"><button type="button" class="alert-center-check-open alert-center-card-action" data-action="open-alert-target" data-click-arg0="${esc(item.id)}"><div class="alert-center-card-icon" aria-hidden="true">!</div><div class="alert-center-card-main"><div class="alert-center-card-kicker">צ׳ק ${esc(item.account||'עסקי')} להפקדה</div><div class="alert-center-card-title"><span>${esc(item.name||'ללא שם')}</span><strong>${money(item.amount)}</strong></div><p>${esc(dueText)}</p>${facts.length?`<small>${facts.map(esc).join(' · ')}</small>`:''}</div><span class="alert-center-card-open" aria-hidden="true">פתח</span></button><div class="alert-center-check-actions"><button type="button" class="alert-center-card-deposit" data-action="mark-alert-check-deposited" data-click-arg0="${esc(item.checkId)}">סמן כהופקד</button></div></div>`;
}

export function createUiAlertCenter({alertsRevision,runFinance=withFinanceDerivations,model,financeSnapshot,modal,closeModal=()=>{},navigateToChecks=()=>{},navigateToCashflow=()=>{},navigateToBank=navigateToCashflow,navigateToNote=()=>{},navigateToDebtUrgency=()=>{},markCheckDeposited=()=>false,dismissBankWarning=async()=>false,dismissNoteReminder=async()=>false,dismissDebtUrgencyReminder=async()=>false,syncIncidents=()=>[],openSyncIncidents=()=>{}}){
  let startupHandled=false,openMode=null,dateRefreshTimer=null,lastKnownDate=checkTodayISO();

  let cachedAlerts=null,cachedRevision=null,cachedDate='';
  let combinedBase=null,combinedSignature='',combinedAlerts=null;
  function withSyncIncidents(alerts){
    const incidents=syncIncidents();
    if(!incidents.length)return alerts;
    const signature=JSON.stringify(incidents);
    if(combinedBase!==alerts||combinedSignature!==signature){combinedBase=alerts;combinedSignature=signature;combinedAlerts=immutableProjection([...alerts,...incidents])}
    return combinedAlerts;
  }
  function currentAlerts(today=checkTodayISO()){
    const revision=alertsRevision?.();
    if(revision!==undefined&&revision!==null&&cachedAlerts&&revision===cachedRevision&&today===cachedDate)return withSyncIncidents(cachedAlerts);
    const result=runFinance(()=>calculateAlerts(today));
    cachedAlerts=immutableProjection(result);cachedRevision=revision;cachedDate=today;
    return withSyncIncidents(cachedAlerts);
  }
  function calculateAlerts(today){
    const snapshot=financeSnapshot?.()||{};
    const bankCheckItems=checkBankReviewItems(model?.state?.checks);
    const explainedChecks=new Set(bankCheckItems.map(item=>item.checkId));
    for(const check of model?.state?.checks||[]){
      if(check.bankMatch?.phase==='overdue'&&checkBankNoMatchIsActionable(check.bankMatch)&&check.bankReview===check.bankMatch.eventId)explainedChecks.add(check.id);
    }
    return [
      ...(snapshot.bankAlertsReady===true?bankWarningItems(snapshot.bank):[]),
      ...cashflowWarningItems(snapshot.kupa),
      ...bankCheckItems,
      ...dueCheckWarningItems(model?.state?.checks,today).filter(item=>!explainedChecks.has(item.checkId)),
      ...noteReminderWarningItems(model?.state?.notes,today),
      ...debtUrgencyWarningItems(model?.state?.customerDebts,today),
    ];
  }

  function refreshIndicator(){
    const button=document.getElementById('alertCenterButton'),slot=document.getElementById('alertCenterSlot'),countEl=document.getElementById('alertCenterCount');
    if(!button||!countEl)return currentAlerts();
    const alerts=currentAlerts(),count=alerts.length,active=count>0;
    if(slot)slot.hidden=!active;
    button.hidden=!active;
    button.classList.toggle('active',active);
    button.setAttribute('aria-label',active?`${count} אזהרות פעילות`:'אין אזהרות פעילות');
    button.title=active?`${count} אזהרות פעילות`:'אין אזהרות פעילות';
    countEl.textContent=String(count);
    countEl.hidden=!active;
    return alerts;
  }

  function modalBody(alerts,{startup=false}={}){
    const count=alerts.length;
    const intro=startup
      ?`<div class="alert-center-intro"><div class="alert-center-intro-icon" aria-hidden="true">!</div><div><b>${count===1?'יש אזהרה שדורשת תשומת לב':`יש ${count} אזהרות שדורשות תשומת לב`}</b><span>הפרטים מוצגים כאן בצורה מרוכזת וברורה. אותן אזהרות זמינות גם מסימן האזהרה בראש המסך.</span></div></div>`
      :`<div class="alert-center-summary"><b>${count?`${count} אזהרות פעילות`:'אין כרגע אזהרות פעילות'}</b><span>${count?'הרשימה מתעדכנת לפי הנתונים הנוכחיים.':'כשהמערכת תזהה אירוע בנק חשוב, חריגה תזרימית, צ׳ק שהגיע להפקדה או תזכורת, הם יופיעו כאן.'}</span></div>`;
    const list=count?`<div class="alert-center-list">${alerts.map(alertCard).join('')}</div>`:'<div class="alert-center-empty"><span aria-hidden="true">✓</span><b>הכול תקין כרגע</b></div>';
    return `${intro}${list}`;
  }

  function renderOpenAlertCenter(){
    const startup=openMode==='startup',alerts=refreshIndicator();
    if(!alerts.length){closeModal();openMode=null;return 0}
    modal(startup?'התראות בפתיחת המערכת':'מרכז אזהרות',modalBody(alerts,{startup}),'<button class="btn primary" type="button" data-action="close-modal">הבנתי</button>');
    return alerts.length;
  }

  function openAlertCenter({startup=false}={}){
    openMode=startup?'startup':'manual';
    return renderOpenAlertCenter();
  }

  function markAlertCheckDeposited(checkId){
    const item=currentAlerts().find(row=>row.kind==='check_due'&&row.checkId===String(checkId||''));
    if(!item)return false;
    if(markCheckDeposited(item.checkId)!==true)return false;
    renderOpenAlertCenter();
    return true;
  }

  async function dismissBankAlert(alertId){
    const item=currentAlerts().find(row=>row.id===String(alertId||'')&&(row.kind==='bank_returned_cheque'||row.kind==='bank_missing'));
    if(!item)return false;
    const ok=await dismissBankWarning(item);
    if(ok===true)renderOpenAlertCenter();
    return ok===true;
  }

  async function dismissNoteAlert(alertId){
    const item=currentAlerts().find(row=>row.id===String(alertId||'')&&row.kind==='note_reminder');
    if(!item)return false;
    const ok=await dismissNoteReminder(item.noteId);
    if(ok===true)renderOpenAlertCenter();
    return ok===true;
  }

  async function dismissDebtUrgencyAlert(alertId){
    const item=currentAlerts().find(row=>row.id===String(alertId||'')&&row.kind==='debt_urgency_reminder');
    if(!item)return false;
    const ok=await dismissDebtUrgencyReminder(item.debtId,{expectedDate:item.reminderDate});
    if(ok===true)renderOpenAlertCenter();
    return ok===true;
  }

  function openAlertTarget(alertId){
    const item=currentAlerts().find(row=>row.id===String(alertId||''));
    if(!item)return false;
    closeModal();openMode=null;
    if(item.kind==='sync_incident'){openSyncIncidents();return true}
    if(item.kind==='check_due'){navigateToChecks(item.checkId,item.account);return true}
    if(item.kind==='cashflow'){navigateToCashflow(item.account);return true}
    if(item.kind==='bank_returned_cheque'||item.kind==='bank_missing'){navigateToBank(item.account);return true}
    if(item.kind==='note_reminder'){navigateToNote(item.noteId);return true}
    if(item.kind==='debt_urgency_reminder'){navigateToDebtUrgency(item.debtId);return true}
    return false;
  }

  function showStartupAlerts(){
    if(startupHandled)return false;
    startupHandled=true;
    const alerts=refreshIndicator();
    if(!alerts.length)return false;
    openAlertCenter({startup:true});
    return true;
  }

  function scheduleDateRefresh(){
    if(dateRefreshTimer)clearTimeout(dateRefreshTimer);
    const now=new Date(),next=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1,0,0,2,0);
    dateRefreshTimer=setTimeout(()=>{
      const current=checkTodayISO(),dateChanged=current!==lastKnownDate;lastKnownDate=current;
      if(dateChanged){if(openMode)renderOpenAlertCenter();else refreshIndicator()}
      scheduleDateRefresh();
    },Math.max(1000,next.getTime()-now.getTime()));
  }

  function startDateWatcher(){lastKnownDate=checkTodayISO();scheduleDateRefresh();return true}
  function stopDateWatcher(){if(dateRefreshTimer)clearTimeout(dateRefreshTimer);dateRefreshTimer=null}

  return {currentAlerts,refreshIndicator,openAlertCenter,markAlertCheckDeposited,dismissBankAlert,dismissNoteAlert,dismissDebtUrgencyAlert,openAlertTarget,showStartupAlerts,startDateWatcher,stopDateWatcher};
}
