import {esc} from '../../core/values.js';
import {money} from '../../core/money.js';
import {readBankMoney} from '../../shared/bank-money-value.js';
import {bankMorningEligibility} from '../finance/bank-morning.js';
function field(root,id){return root.querySelector?.('#'+id)||root.getElementById?.(id)||null}

const MAX_RESULTS=80;
const RECENT_DAYS=60;
const SEARCH_HINT='חפש לפי לקוח, פעולה, אסמכתא, תאריך או סכום…';
const ADD_HINT='בחר תנועה נוספת לקישור…';
function clean(value,max=260){return String(value??'').trim().replace(/\s+/g,' ').slice(0,max)}
function bankDate(value){const text=String(value||'').slice(0,10),match=text.match(/^(\d{4})-(\d{2})-(\d{2})$/);return match?`${match[3]}/${match[2]}/${match[1].slice(2)}`:text||'—'}
function amountLabel(row){const amount=readBankMoney(row?.amount);return amount===null?'סכום לא ידוע':money(amount)}
function searchText(row){return [bankDate(row?.processedDate||row?.date),row?.description,row?.memo,row?.partyName,row?.partyHeadline,row?.messageHeadline,row?.messageDetail,row?.bankReference,row?.bankSerial,readBankMoney(row?.amount)?.toFixed(2)??''].map(value=>clean(value,260).toLocaleLowerCase('he')).filter(Boolean).join(' ')}
function label(row){const party=clean(row?.partyName||row?.partyHeadline,90),description=clean(row?.description,110)||'תנועת זכות',date=bankDate(row?.processedDate||row?.date);return `${party?party+' · ':''}${description} · ${date} · ${amountLabel(row)}`}
function links(row){return Array.isArray(row?.documentLinks)?row.documentLinks:[]}

function localDateKey(value){const d=value instanceof Date?value:new Date(value);if(!Number.isFinite(d.getTime()))return'';const pad=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`}
function recentCutoffDate(today=new Date(),days=RECENT_DAYS){
  const now=today instanceof Date?today:new Date(today),safe=Number.isFinite(now.getTime())?now:new Date(),cutoff=new Date(safe.getFullYear(),safe.getMonth(),safe.getDate()-days);
  return localDateKey(cutoff);
}
function transactionDateKey(row){return String(row?.processedDate||row?.date||'').slice(0,10)}

export function morningLinkableBankTransactions(rows=[],{today=new Date(),days=RECENT_DAYS}={}){
  const cutoff=recentCutoffDate(today,days);
  return (Array.isArray(rows)?rows:[]).filter(row=>bankMorningEligibility(row,'business').eligible&&transactionDateKey(row)>=cutoff).sort((a,b)=>String(b?.processedDate||b?.date||'').localeCompare(String(a?.processedDate||a?.date||''))||Number(b?.archiveId||0)-Number(a?.archiveId||0));
}

function rowMarkup(row,activeTransactionIds){
  const id=Number(row?.archiveId),selected=activeTransactionIds.includes(id),existing=links(row),alreadyLinked=existing.length>0,detail=clean(row?.memo,180),reference=clean(row?.bankReference,80),title=alreadyLinked?'לתנועה זו כבר מקושר מסמך Morning מאומת. כדי למנוע כפילות היא אינה ניתנת לבחירה מהמסלול ההפוך; אפשר לצפות במסמך מתצוגת הבנק.':'בחר תנועת בנק זו';
  return `<button type="button" class="morning-bank-transaction-row ${selected?'selected':''} ${alreadyLinked?'already-linked':''}" data-bank-transaction-row data-bank-transaction-id="${esc(id)}" data-bank-transaction-search="${esc(searchText(row))}" data-action="morning-bank-transaction-select" data-click-arg0="${esc(id)}" aria-pressed="${selected?'true':'false'}" title="${esc(title)}" ${alreadyLinked&&!selected?'disabled':''}>
    <span class="morning-bank-transaction-cell" data-label="תאריך"><b>${esc(bankDate(row?.processedDate||row?.date))}</b></span>
    <span class="morning-bank-transaction-cell morning-bank-transaction-description" data-label="פעולה"><b>${esc(row?.description||'תנועת זכות')}</b>${detail?`<small>${esc(detail)}</small>`:''}${row?.partyName?`<small>${esc(row.partyName)}</small>`:''}</span>
    <span class="morning-bank-transaction-cell" data-label="אסמכתא">${esc(reference||'—')}</span>
    <span class="morning-bank-transaction-cell money" data-label="זכות"><b>${amountLabel(row)}</b></span>
    <span class="morning-bank-transaction-cell" data-label="מצב">${alreadyLinked?`<span class="badge green">מסמך ${esc(existing[0]?.documentNumber||'מקושר')}</span>`:selected?'<span class="badge green">מקושרת</span>':'<span class="badge blue">זמין</span>'}</span>
  </button>`;
}

function linkedSummaryMarkup(rows){
  const total=rows.reduce((sum,row)=>sum+Math.round((readBankMoney(row?.amount)??0)*100),0)/100;
  return `<div class="morning-bank-transaction-linked-head"><b>${rows.length} תנועות מקושרות למסמך</b><span>סה״כ ${money(total)}</span></div>
    <ul class="morning-bank-transaction-linked-list">${rows.map(row=>{const text=label(row);return `<li><span>${esc(text)}</span><button type="button" class="icon-btn morning-bank-transaction-unlink" data-action="morning-bank-transaction-unlink" data-click-arg0="${esc(Number(row?.archiveId))}" title="בטל קישור לתנועה זו" aria-label="${esc(`בטל קישור לתנועה: ${text}`)}">×</button></li>`}).join('')}</ul>`;
}

export function morningBankTransactionPickerMarkup({activeTransaction=null,loading=false}={}){
  const selected=activeTransaction&&Number(activeTransaction.archiveId)>0?activeTransaction:null;
  return `<div class="morning-form-card morning-bank-transaction-link"><div class="morning-section-title"><span>קישור לתנועת בנק <small>(רשות)</small></span><small>מוצגות תנועות זכות עסקיות סופיות מ־${RECENT_DAYS} הימים האחרונים שמתאימות להפקת קבלה</small></div>
    <div class="morning-bank-transaction-selected" id="morningBankTransactionSelected" ${selected?'':'hidden'}>${selected?`<b>תנועה שנבחרה:</b> ${esc(label(selected))}`:''}</div>
    <div class="morning-bank-transaction-search-shell">
      <div class="morning-bank-transaction-toolbar">
        <input id="morningBankTransactionSearch" type="search" autocomplete="off" data-focus="select-input" placeholder="${SEARCH_HINT}" data-input="morning-bank-transaction-search">
        <button type="button" class="btn small morning-bank-transaction-add" data-action="morning-bank-transaction-add" ${selected?'':'hidden'}><span aria-hidden="true">+</span> <span data-add-label>הוסף קישור לתנועה נוספת</span></button>
        <button type="button" class="btn small morning-bank-transaction-clear" data-action="morning-bank-transaction-clear" ${selected?'':'hidden'}>בטל קישור</button>
      </div>
      <div class="morning-bank-transaction-results" id="morningBankTransactionResults"><div class="morning-bank-transaction-table-wrap"><div class="morning-bank-transaction-table" aria-label="תנועות זכות עסקיות"><div class="morning-bank-transaction-table-head" aria-hidden="true"><span>תאריך</span><span>פעולה</span><span>אסמכתא</span><span>זכות</span><span>מצב</span></div><div id="morningBankTransactionRows" class="morning-bank-transaction-table-body"></div></div><div id="morningBankTransactionEmpty" class="morning-bank-transaction-empty">${loading?'טוען תנועות בנק…':'אין תנועות מתאימות להצגה.'}</div></div><small id="morningBankTransactionCount" class="morning-bank-match-note"></small></div>
    </div>
  </div>`;
}

export function renderMorningBankTransactionPicker({rows=[],query='',activeTransactionIds=[],root=globalThis.document}={}){
  if(!root)return 0;const all=morningLinkableBankTransactions(rows),needle=clean(query,180).toLocaleLowerCase('he'),filtered=needle?all.filter(row=>searchText(row).includes(needle)):all,shown=filtered.slice(0,MAX_RESULTS),host=field(root,'morningBankTransactionRows'),empty=field(root,'morningBankTransactionEmpty'),count=field(root,'morningBankTransactionCount');
  if(host)host.innerHTML=shown.map(row=>rowMarkup(row,activeTransactionIds)).join('');
  if(empty){empty.hidden=shown.length>0;empty.textContent=all.length?'אין תנועות שמתאימות לחיפוש.':`אין תנועות זכות מתאימות מ־${RECENT_DAYS} הימים האחרונים.`}
  if(count)count.textContent=filtered.length>shown.length?`מציג ${shown.length} מתוך ${filtered.length} תנועות · צמצם את החיפוש כדי להגיע לתנועה הרצויה`:filtered.length?`מציג ${filtered.length} תנועות מתאימות`:'';return filtered.length;
}

export function syncMorningBankTransactionSelection({transactions=[],adding=false,root=globalThis.document}={}){
  if(!root)return;const ids=transactions.map(row=>Number(row?.archiveId)||0),single=transactions.length===1?transactions[0]:null,several=transactions.length>1;
  const input=field(root,'morningBankTransactionSearch'),selected=field(root,'morningBankTransactionSelected'),clear=root.querySelector?.('.morning-bank-transaction-clear'),add=root.querySelector?.('.morning-bank-transaction-add');
  if(input){input.value=single&&!adding?label(single):'';input.placeholder=adding||several?ADD_HINT:SEARCH_HINT;input.dataset.selectedBankTransactionId=single?String(ids[0]||''):''}
  if(selected){selected.hidden=!transactions.length;selected.innerHTML=several?linkedSummaryMarkup(transactions):single?`<b>תנועה שנבחרה:</b> ${esc(label(single))}`:''}
  if(clear){clear.hidden=!transactions.length;clear.textContent=several?'בטל את כל הקישורים':'בטל קישור'}
  if(add){
    add.hidden=!transactions.length;add.classList.toggle('is-adding',adding);
    const text=add.querySelector('[data-add-label]');if(text)text.textContent=adding?'ביטול הוספת תנועה':'הוסף קישור לתנועה נוספת';
  }
  root.querySelectorAll?.('[data-bank-transaction-row]').forEach(row=>{const active=ids.includes(Number(row.dataset.bankTransactionId));row.classList.toggle('selected',active);row.setAttribute('aria-pressed',active?'true':'false')});
}

export function morningBankTransactionLabel(row){return label(row)}
