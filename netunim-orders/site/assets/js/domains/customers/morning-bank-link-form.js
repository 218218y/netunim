// @ts-check
import {MAX_MORNING_RECEIPTS,morningBankTransactionIds,morningReceiptTransactionId} from './morning-bank-sources.js';
/** @typedef {{kind:string,bankTransactionId?:number,bankTransaction?:unknown,linkedFrom?:string,additionalBankSources?:BankSource[],[key:string]:unknown}} BankSource */
/** @typedef {{source:BankSource,customerName:string,amount:number,date:string,description:string,payment:unknown}} BankPrefill */
/** @typedef {{id:number,row:unknown,prefill:BankPrefill}} LinkedTransaction */
/** @typedef {{type:number,clientName:string,amount:string,date:string,description:string,payments:unknown[]}} BankFormSnapshot */
/** @typedef {{source:()=>BankSource,capture:()=>BankFormSnapshot,link:(prefill:BankPrefill,row:unknown,origin:BankSource,snapshot:BankFormSnapshot)=>undefined,relink:(links:readonly LinkedTransaction[],origin:BankSource,snapshot:BankFormSnapshot)=>boolean,clear:(origin:BankSource,snapshot:BankFormSnapshot|null)=>undefined}} BankLinkForm */
/** @typedef {{price?:unknown,bankSourceKey?:unknown,bankTransactionId?:unknown,[key:string]:unknown}} Receipt */
/** @param {unknown} value @param {number} max */
function clean(value,max=250){return String(value??'').trim().slice(0,max)}
/** @param {string} base @param {string} bank */
function combineDescription(base,bank){const left=clean(base,250),right=clean(bank,250);if(!left)return right;if(!right||left.toLocaleLowerCase('he').includes(right.toLocaleLowerCase('he')))return left;return clean(`${left} · ${right}`,250)}
/** Adds only the phrases a further transaction contributes, and never a cut one.
 * @param {string} text @param {string} bank */
function extendDescription(text,bank){
  let result=clean(text,250);
  for(const part of clean(bank,250).split(' · ')){
    const phrase=part.trim(),next=result?`${result} · ${phrase}`:phrase;
    if(phrase&&next.length<=250&&!result.toLocaleLowerCase('he').includes(phrase.toLocaleLowerCase('he')))result=next;
  }
  return result;
}
/** @param {unknown} value @returns {Receipt[]} */
function receipts(value){return (Array.isArray(value)?value:[value]).filter(row=>row!==null&&typeof row==='object').map(row=>({...row}))}
/** @param {readonly Receipt[]} rows */
function totalAmount(rows){return rows.reduce((sum,row)=>{const price=Number(row.price);return sum+(Number.isFinite(price)&&price>0?Math.round(price*100):0)},0)/100}
/** @param {{
 * source:{read:()=>BankSource,set:(value:BankSource)=>undefined},
 * fields:{get:(id:string)=>{value:string}|null,query:(selector:string)=>Pick<HTMLInputElement,'checked'|'disabled'|'closest'>|null,date:(value:string)=>undefined},
 * payments:{read:()=>unknown[],replace:(rows:unknown)=>unknown,sync:()=>undefined},
 * document:{type:()=>number,sync:()=>undefined}
 * }} ports @returns {BankLinkForm} */
export function createMorningBankLinkForm({source,fields,payments,document}){
  // The last value a link wrote to each field. Anything else in the field is the
  // user's own edit, which further links must not replace.
  /** @type {Record<string,string|undefined>} */ let written={};
  /** @param {string} id */
  function value(id){return fields.get(id)?.value??''}
  /** @param {string} id @param {unknown} next */
  function set(id,next){const field=fields.get(id);if(field)field.value=String(next??'')}
  /** @param {string} id @param {string} next */
  function write(id,next){if(id==='morningDocumentDate')fields.date(next);else set(id,next);written[id]=value(id)}
  /** @param {string} id @param {string} next */
  function update(id,next){if(value(id)===written[id])write(id,next)}
  /** @param {number} type */
  function setType(type){const radio=fields.query(`input[name="morningDocumentType"][value="${Number(type)}"]`);if(radio)radio.checked=true}
  /** @param {boolean} linked */
  function restrictType(linked){
    const invoice=fields.query('input[name="morningDocumentType"][value="305"]');
    if(invoice){invoice.disabled=linked;invoice.closest('.morning-type-option')?.classList.toggle('disabled',linked)}
    if(linked&&document.type()===305)setType(320);
  }
  function sync(){document.sync();payments.sync()}
  function capture(){return {type:document.type(),clientName:value('morningClientName'),amount:value('morningAmount'),date:value('morningDocumentDate'),description:value('morningDescription'),payments:payments.read()}}
  /** @param {BankPrefill} prefill @param {unknown} row @param {BankSource} origin @param {BankFormSnapshot} snapshot @returns {undefined} */
  function link(prefill,row,origin,snapshot){
    source.set({...prefill.source,kind:'bank',bankTransaction:row,linkedFrom:origin.kind});restrictType(true);written={};
    if(origin.kind==='standalone'&&!clean(snapshot.clientName,160))write('morningClientName',prefill.customerName||'');
    set('morningAmount',Number(prefill.amount)>0?Number(prefill.amount).toFixed(2):'');write('morningDocumentDate',prefill.date);
    write('morningDescription',combineDescription(snapshot.description,prefill.description));
    payments.replace(Array.isArray(prefill.payment)?prefill.payment:[prefill.payment]);sync();
  }
  /**
   * Reconciles an already linked form with the complete ordered list of its
   * transactions. Receipts that stay linked, and receipts the user added, keep
   * their edits; the document amount becomes the exact total of all receipts.
   * @param {readonly LinkedTransaction[]} links @param {BankSource} origin @param {BankFormSnapshot} snapshot
   */
  function relink(links,origin,snapshot){
    const current=source.read(),previous=morningBankTransactionIds(current),ids=links.map(item=>item.id);
    const kept=receipts(payments.read()).flatMap(row=>{
      if(!row.bankSourceKey)return [row];
      const id=morningReceiptTransactionId(current,row);
      return ids.includes(id)?[{...row,bankTransactionId:id}]:[];
    });
    const added=links.filter(item=>!previous.includes(item.id)).flatMap(item=>receipts(item.prefill.payment).map(row=>({...row,bankTransactionId:item.id})));
    const rows=[...kept,...added],[primary,...additional]=links.map(item=>/** @type {BankSource} */ ({...item.prefill.source,kind:'bank',bankTransaction:item.row,linkedFrom:origin.kind}));
    if(!primary||rows.length>MAX_MORNING_RECEIPTS)return false;
    source.set(additional.length?{...primary,additionalBankSources:additional}:primary);
    update('morningClientName',links.map(item=>clean(item.prefill.customerName,160)).find(Boolean)??'');
    set('morningAmount',totalAmount(rows).toFixed(2));
    update('morningDocumentDate',links.map(item=>item.prefill.date).reduce((latest,date)=>date>latest?date:latest,''));
    update('morningDescription',links.slice(1).reduce((text,item)=>extendDescription(text,item.prefill.description),combineDescription(snapshot.description,links[0]?.prefill.description??'')));
    payments.replace(rows);sync();return true;
  }
  /** @param {BankSource} origin @param {BankFormSnapshot|null} snapshot @returns {undefined} */
  function clear(origin,snapshot){
    source.set(origin);restrictType(false);written={};if(!snapshot)return;
    setType(snapshot.type||320);set('morningClientName',snapshot.clientName);set('morningAmount',snapshot.amount);
    fields.date(snapshot.date);set('morningDescription',snapshot.description);payments.replace(snapshot.payments||[]);sync();
  }
  return {source:source.read,capture,link,relink,clear};
}
