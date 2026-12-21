// @ts-check
/** @typedef {import('./morning-bank-link-form.js').BankSource} BankSource */
/** @typedef {{bankSourceKey?:unknown,bankTransactionId?:unknown}} BankReceipt */

// The same limit as the receipt editor and the Morning function.
export const MAX_MORNING_RECEIPTS=12;

/**
 * A document may settle several bank transactions. The primary transaction is
 * the source itself, so a single link keeps its original shape everywhere.
 * @template {{kind:string}} Source
 * @param {Source & {additionalBankSources?:Source[]|undefined}} source @returns {Source[]}
 */
export function morningBankSources(source){
  if(source.kind!=='bank')return [];
  return [source,...(source.additionalBankSources??[])];
}
/** @param {BankSource} source @returns {number[]} */
export function morningBankTransactionIds(source){return morningBankSources(source).map(item=>Number(item.bankTransactionId))}
/**
 * Receipts of a single link carry no transaction identity and belong to the primary.
 * @param {{bankTransactionId?:number|undefined}} source @param {BankReceipt} receipt
 */
export function morningReceiptTransactionId(source,receipt){return Number(receipt.bankTransactionId??source.bankTransactionId)}
/**
 * Bank receipts that represent one linked transaction.
 * @template {BankReceipt} Receipt
 * @param {{bankTransactionId?:number|undefined}} source @param {{bankTransactionId?:number|undefined}} linked @param {Receipt[]} receipts @returns {Receipt[]}
 */
export function morningBankReceipts(source,linked,receipts){
  return receipts.filter(row=>!!String(row.bankSourceKey||'')&&morningReceiptTransactionId(source,row)===Number(linked.bankTransactionId));
}
/**
 * Identity fields of the source in the issuance command.
 * @param {{kind:string,bankTransactionId?:number|undefined,additionalBankSources?:{kind:string,bankTransactionId?:number|undefined}[]|undefined}} source
 * @returns {{bankTransactionId:number,additionalBankTransactionIds?:number[]}}
 */
export function morningBankSourceIdentity(source){
  const [primary,...additional]=morningBankSources(source).map(item=>Number(item.bankTransactionId));
  return {bankTransactionId:Number(primary),...(additional.length?{additionalBankTransactionIds:additional}:{})};
}
