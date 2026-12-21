// @ts-check
import {MAX_MORNING_RECEIPTS,morningBankSources,morningBankTransactionIds} from './morning-bank-sources.js';
/** @typedef {import('./morning-bank-link-form.js').BankSource} BankSource */
/** @typedef {import('./morning-bank-link-form.js').BankFormSnapshot} BankFormSnapshot */
/** @typedef {import('./morning-bank-link-form.js').LinkedTransaction} LinkedTransaction */
/** @typedef {{blocked?:boolean,busy?:boolean}} EditState */
/** @param {unknown} value */
function identity(value){if(typeof value!=='number'&&typeof value!=='string')return NaN;const id=Number(value);return Number.isSafeInteger(id)&&id>0?id:NaN}
/** @param {unknown} row */
function archiveId(row){return row!==null&&typeof row==='object'&&!Array.isArray(row)&&'archiveId' in row?identity(row.archiveId):NaN}
/** @param {unknown} row */
function hasLinks(row){return row!==null&&typeof row==='object'&&'documentLinks' in row&&Array.isArray(row.documentLinks)&&row.documentLinks.length>0}
/**
 * Owns catalog intent, the ordered linked transactions and the original form
 * snapshot. A first link fills the form; every further one adds its receipts.
 * Form effects and Bank eligibility/prefill policy remain separate capabilities.
 * Accepted refreshes are awaited by the enclosing Morning operation lifetime.
 * @param {{
 * session:{generation:()=>number,isActive:(generation:number)=>boolean},
 * catalog:{read:()=>unknown,ensure:()=>Promise<unknown>},
 * policy:{eligible:(row:unknown)=>{eligible:boolean,reason?:string},prefill:(row:unknown)=>import('./morning-bank-link-form.js').BankPrefill},
 * form:import('./morning-bank-link-form.js').BankLinkForm,
 * presentation:{panel:()=>string,exists:()=>boolean,query:()=>string,render:(rows:readonly unknown[],query:string,ids:readonly number[])=>number,select:(rows:readonly unknown[],adding:boolean)=>undefined,focus:()=>undefined,blur:()=>undefined,toast:(text:string)=>undefined,error:(error:unknown)=>undefined}
 * }} ports
 */
export function createMorningBankTransactionLinker({session,catalog,policy,form,presentation}){
  /** @type {BankSource} */ let originSource={kind:'standalone'};
  /** @type {BankFormSnapshot|null} */ let baseSnapshot=null;
  /** @type {unknown[]} */ let rows=[];
  /** @type {readonly LinkedTransaction[]} */ let links=[];
  let sequence=0,adding=false;
  /** @param {BankSource|null} source */
  function reset(source){sequence++;originSource=source&&typeof source==='object'?source:{kind:'standalone'};baseSnapshot=null;rows=[];links=[];adding=false}
  /** @param {EditState} state */
  function editable({blocked=false,busy=false}){return session.isActive(session.generation())&&originSource?.kind!=='bank'&&!blocked&&!busy}
  /** @param {BankSource} source */
  function panelMarkup(source=form.source()){return source?.kind==='bank'?'':presentation.panel()}
  /** @returns {unknown[]} */
  function businessRows(){try{const value=catalog.read();return Array.isArray(value)?value:[]}catch{return[]}}
  function linkedTransactions(){
    return morningBankSources(form.source()).flatMap(source=>{
      const id=identity(source.bankTransactionId),row=rows.find(item=>archiveId(item)===id)||source.bankTransaction;
      return row&&Number.isSafeInteger(id)?[row]:[];
    });
  }
  /** @param {string} query @returns {number} */
  function render(query=''){return presentation.render(rows,query,morningBankTransactionIds(form.source()))}
  function present(){render('');presentation.select(linkedTransactions(),adding)}
  /** @returns {Promise<boolean>} */
  async function refresh(){
    const generation=session.generation(),request=++sequence,canPublish=()=>request===sequence&&session.isActive(generation);
    if(!canPublish()||!presentation.exists())return false;
    rows=businessRows();render(presentation.query());
    try{await catalog.ensure()}catch(error){if(canPublish())presentation.error(error)}
    if(!canPublish()||!presentation.exists())return false;
    rows=businessRows();render(presentation.query());presentation.select(linkedTransactions(),adding);return true;
  }
  /**
   * Replaces the only link, or adds a transaction once the user asked for one
   * or the document already settles several.
   * @param {unknown} transactionId @param {EditState} state @returns {boolean}
   */
  function link(transactionId,state={}){
    if(!editable(state))return false;
    const id=identity(transactionId),row=rows.find(item=>archiveId(item)===id)||businessRows().find(item=>archiveId(item)===id);
    if(!row){presentation.toast('תנועת הבנק שנבחרה אינה זמינה כרגע');return false}
    const eligibility=policy.eligible(row);
    if(!eligibility.eligible){presentation.toast(eligibility.reason||'תנועת הבנק אינה מתאימה להפקת מסמך');return false}
    if(hasLinks(row)){presentation.toast('לתנועת הבנק הזו כבר מקושר מסמך Morning מאומת. כדי למנוע כפילות יש לבחור תנועה אחרת.');return false}
    const append=adding||links.length>1;
    if(append&&links.some(item=>item.id===id)){presentation.toast('תנועת הבנק הזו כבר מקושרת למסמך. יש לבחור תנועה אחרת.');return false}
    let prefill;try{prefill=policy.prefill(row)}catch{presentation.toast('לא ניתן להכין את פרטי תנועת הבנק למסמך');return false}
    if(!baseSnapshot)baseSnapshot=form.capture();
    const next=append?[...links,{id,row,prefill}]:[{id,row,prefill}];
    if(!append)form.link(prefill,row,originSource,baseSnapshot);
    else if(!form.relink(next,originSource,baseSnapshot)){presentation.toast(`ניתן לכלול עד ${MAX_MORNING_RECEIPTS} תקבולים במסמך אחד. התנועה לא נוספה.`);return false}
    links=next;adding=false;present();presentation.blur();return true;
  }
  /** Opens the catalog for one further transaction; a second request cancels it.
   * @param {EditState} state @returns {boolean} */
  function add(state={}){
    if(!editable(state)||!links.length)return false;
    adding=!adding;present();if(adding)presentation.focus();else presentation.blur();return true;
  }
  /** @param {unknown} transactionId @param {EditState} state @returns {boolean} */
  function unlink(transactionId,state={}){
    const id=identity(transactionId),next=links.filter(item=>item.id!==id);
    if(!editable(state)||!baseSnapshot||next.length===links.length)return false;
    if(!next.length)return clear(state);
    if(!form.relink(next,originSource,baseSnapshot))return false;
    links=next;adding=false;present();return true;
  }
  /** @param {EditState} state @returns {boolean} */
  function clear(state={}){
    if(!editable(state))return false;
    form.clear(originSource,baseSnapshot);baseSnapshot=null;links=[];adding=false;present();return true;
  }
  /** @param {string} query @returns {number|false} */
  function filter(query=''){return session.isActive(session.generation())?render(query):false}
  return {reset,panelMarkup,refresh,filter,link,add,unlink,clear};
}
