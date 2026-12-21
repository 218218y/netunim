import test from 'node:test';
import assert from 'node:assert/strict';
import {edgeFixture} from './edge_handler_fixture.mjs';
import {createMorningBankTransactionLinker} from '../netunim-orders/site/assets/js/domains/customers/morning-bank-transaction-link.js';
import {createMorningBankLinkForm} from '../netunim-orders/site/assets/js/domains/customers/morning-bank-link-form.js';
import {createMorningCommandForm} from '../netunim-orders/site/assets/js/domains/customers/morning-command-form.js';
import {decodeMorningCreatedDocument} from '../netunim-orders/site/assets/js/domains/customers/morning-operation-evidence.js';
import {morningPaymentTotalCents} from '../netunim-orders/site/assets/js/domains/customers/morning-payments.js';
import {bankMorningEligibility,bankMorningPrefill} from '../netunim-orders/site/assets/js/domains/finance/bank-morning.js';

const clone=value=>JSON.parse(JSON.stringify(value));
const transfer=(archiveId,amount,date,extra={})=>({archiveId,amount,date,currency:'ILS',status:'processed',partyName:'Bank client',description:'Transfer',bankReference:`REF-${archiveId}`,...extra});
const chequeDeposit=(archiveId,date,amounts)=>transfer(archiveId,amounts.reduce((sum,amount)=>sum+amount,0),date,{description:'Cheque deposit',cheque:true,
  checkDetails:{kind:'deposit',checkCount:amounts.length,checkItems:amounts.map((amount,index)=>({bankNumber:'12',branchNumber:'34',accountNumber:'1234567',checkNumber:String(archiveId*100+index),amount}))}});

function editor({kind='standalone',transactions,clientName='',description='Kitchen'}={}){
  let source={kind},payments=[{type:4,date:'2026-10-01',price:'',currency:'ILS'}];
  const messages=[],selections=[],focus=[];
  const fields={morningClientName:{value:clientName},morningAmount:{value:''},morningDocumentDate:{value:'2026-10-01'},morningDescription:{value:description}};
  const invoice={disabled:false,checked:false,closest:()=>null};
  const form=createMorningBankLinkForm({
    source:{read:()=>source,set:next=>{source=next}},
    fields:{get:id=>fields[id]??null,query:selector=>selector.includes('305')?invoice:null,date:value=>{fields.morningDocumentDate.value=value}},
    payments:{read:()=>clone(payments),replace:rows=>{payments=clone(rows)},sync(){}},document:{type:()=>320,sync(){}},
  });
  const linker=createMorningBankTransactionLinker({
    session:{generation:()=>1,isActive:()=>true},catalog:{read:()=>transactions,ensure:async()=>true},form,
    policy:{eligible:row=>bankMorningEligibility(row,'business'),prefill:bankMorningPrefill},
    presentation:{panel:()=>'',exists:()=>true,query:()=>'',render:()=>0,select:(rows,adding)=>{selections.push({ids:rows.map(row=>row.archiveId),adding})},
      focus:()=>{focus.push('focus')},blur:()=>{focus.push('blur')},toast:text=>{messages.push(text)},error:error=>{throw error}},
  });
  linker.reset({kind});
  const command=createMorningCommandForm({
    session:{context:()=>({operationId:'123e4567-e89b-42d3-a456-426614174000',debtId:kind==='debt'?'debt-1':'',source})},
    fields:{read:id=>fields[id]??null,type:()=>320},receipts:{read:()=>clone(payments),totalCents:morningPaymentTotalCents},format:{money:value=>`₪${value}`},
  });
  return {linker,form,command,fields,messages,selections,focus,invoice,get source(){return source},get payments(){return payments},set payments(rows){payments=rows}};
}

test('a second transfer adds its own receipt, exact total and link to the same document',()=>{
  const first=transfer(71,600.1,'2026-10-14'),second=transfer(72,400.25,'2026-10-20',{description:'Second transfer',senderAccount:{bankNumber:'12',branchNumber:'600',accountNumber:'000123'}});
  const f=editor({transactions:[first,second]});
  assert.equal(f.linker.add(),false,'nothing to add to before the first link');
  assert.equal(f.linker.link(71),true);
  assert.equal(f.source.additionalBankSources,undefined,'one link keeps its original source shape');
  assert.equal(f.linker.add(),true);assert.equal(f.focus.at(-1),'focus');assert.deepEqual(f.selections.at(-1),{ids:[71],adding:true});
  assert.equal(f.linker.link(72),true);assert.deepEqual(f.selections.at(-1),{ids:[71,72],adding:false});
  assert.equal(f.fields.morningAmount.value,'1000.35');
  assert.equal(f.fields.morningDocumentDate.value,'2026-10-20','the document is dated by its latest transaction');
  assert.equal(f.fields.morningDescription.value,'Kitchen · Transfer · Bank client · Second transfer','only new bank phrases are added');
  assert.equal(f.fields.morningClientName.value,'Bank client');
  assert.deepEqual(f.payments.map(row=>[row.bankTransactionId,row.price,row.date,row.transactionId,row.bankAccount]),
    [[71,600.1,'2026-10-14','REF-71',''],[72,400.25,'2026-10-20','REF-72','000123']]);
  const payload=f.command.read();
  assert.deepEqual(payload.source,{kind:'bank',debtId:'',bankTransactionId:71,additionalBankTransactionIds:[72]});
  assert.equal(payload.document.amount,1000.35);assert.equal(payload.document.payment.length,2);
  assert.equal(f.invoice.disabled,true);
});

test('user edits, manual receipts and the debt customer survive a further link',()=>{
  const f=editor({kind:'debt',transactions:[transfer(71,600,'2026-10-14'),transfer(72,400,'2026-10-10')],clientName:'Debt customer'});
  f.linker.link(71);
  f.fields.morningDescription.value='Edited by the user';f.fields.morningDocumentDate.value='2026-10-30';
  f.payments=[{...f.payments[0],bankName:'Completed bank'},{type:1,date:'2026-10-14',price:50.5,currency:'ILS'}];
  f.linker.add();f.linker.link(72);
  assert.equal(f.fields.morningClientName.value,'Debt customer');assert.equal(f.fields.morningDescription.value,'Edited by the user');
  assert.equal(f.fields.morningDocumentDate.value,'2026-10-30');assert.equal(f.fields.morningAmount.value,'1050.50');
  assert.equal(f.payments[0].bankName,'Completed bank');
  assert.deepEqual(f.payments.map(row=>row.bankTransactionId),[71,undefined,72]);
  assert.equal(f.command.read().source.debtId,'debt-1');
});

test('unlinking one transaction removes only its receipt; the last or full unlink restores the original form',()=>{
  const transactions=[transfer(71,600,'2026-10-14',{partyName:'Wrong client'}),transfer(72,400,'2026-10-12',{partyName:'Right client',description:'Other'}),transfer(73,10,'2026-10-13',{partyName:'Right client'})];
  const f=editor({transactions});
  f.linker.link(71);f.linker.add();f.linker.link(72);
  assert.equal(f.linker.link(73),true,'a document with several links always adds the next choice');
  assert.equal(f.linker.unlink(99),false);
  assert.equal(f.linker.unlink(71),true);
  assert.equal(f.source.bankTransactionId,72,'the next transaction becomes the primary source');
  assert.deepEqual(f.source.additionalBankSources.map(item=>item.bankTransactionId),[73]);
  assert.equal(f.fields.morningClientName.value,'Right client');assert.equal(f.fields.morningAmount.value,'410.00');
  assert.equal(f.fields.morningDocumentDate.value,'2026-10-13');assert.equal(f.fields.morningDescription.value.includes('Wrong client'),false);
  assert.deepEqual(f.command.read().source,{kind:'bank',debtId:'',bankTransactionId:72,additionalBankTransactionIds:[73]});
  f.linker.unlink(73);
  assert.deepEqual(f.command.read().source,{kind:'bank',debtId:'',bankTransactionId:72});assert.equal(f.payments.length,1);
  f.linker.unlink(72);
  assert.deepEqual(f.source,{kind:'standalone'});assert.equal(f.fields.morningDescription.value,'Kitchen');
  assert.equal(f.fields.morningDocumentDate.value,'2026-10-01');assert.equal(f.invoice.disabled,false);
  f.linker.link(71);f.linker.add();f.linker.link(72);assert.equal(f.linker.clear(),true);
  assert.deepEqual(f.source,{kind:'standalone'});assert.equal(f.payments.length,1);assert.equal(f.payments[0].bankSourceKey,undefined);
});

test('duplicates, linked rows, blocked forms and more than twelve receipts are refused without a change',()=>{
  const deposit=chequeDeposit(80,'2026-10-15',Array.from({length:12},()=>10));
  const f=editor({transactions:[transfer(71,600,'2026-10-14'),transfer(72,400,'2026-10-14',{documentLinks:[{documentId:'other'}]}),deposit]});
  f.linker.link(71);f.linker.add();
  const before=JSON.stringify([f.source,f.payments,f.fields]);
  for(const id of [71,72,80,404])assert.equal(f.linker.link(id),false);
  assert.match(f.messages[0],/כבר מקושרת למסמך/);assert.match(f.messages[2],/עד 12 תקבולים/);
  for(const state of [{blocked:true},{busy:true}])for(const run of ['add','clear'])assert.equal(f.linker[run](state),false);
  assert.equal(f.linker.unlink(71,{busy:true}),false);
  assert.equal(JSON.stringify([f.source,f.payments,f.fields]),before);
  assert.equal(f.linker.add(),true,'a second request cancels the addition');assert.equal(f.selections.at(-1).adding,false);
  assert.equal(f.linker.link(80),true,'a single link is still replaced by the next choice');
  assert.equal(f.source.bankTransactionId,80);assert.equal(f.source.additionalBankSources,undefined);assert.equal(f.payments.length,12);
});

test('each linked transaction must keep its own receipt before a command can leave the form',()=>{
  const f=editor({transactions:[transfer(71,600,'2026-10-14'),transfer(72,400,'2026-10-14'),chequeDeposit(80,'2026-10-15',[30,70])]});
  f.linker.link(71);f.linker.add();f.linker.link(72);f.linker.link(80);
  const valid=clone(f.payments);assert.equal(f.command.read().document.amount,1100);
  f.payments=valid.filter(row=>row.price!==30);f.fields.morningAmount.value='1070';assert.equal(f.command.read().document.payment.length,3,'a cheque subset stays valid');
  f.payments=valid.filter(row=>row.bankTransactionId!==80);f.fields.morningAmount.value='1000';assert.throws(()=>f.command.read(),/לפחות תקבול אחד/);
  // The same total split differently between the two transfers is not evidence for either.
  f.payments=valid.map(row=>row.bankTransactionId===71?{...row,price:500}:row.bankTransactionId===72?{...row,price:500}:row);f.fields.morningAmount.value='1100';
  assert.throws(()=>f.command.read(),/זהה לתנועת הבנק המקורית/);
});

const owner='11111111-1111-4111-8111-111111111111',documentId='00000000-0000-4000-8000-000000000002';
const bankRow=(id,amount,extra={})=>({id,owner_id:owner,account_role:'business',status:'completed',amount,currency:'ILS',bank_reference:`REF-${id}`,bank_serial:'',cheque:false,check_details:null,handled_at:null,...extra});

async function edge({transactions,rpcError=null}){
  const tables={bank_transactions:transactions,bank_transaction_document_links:[],morning_document_operations:[]},posts=[],rpcCalls=[],failures={readback:false};
  let created=null;
  class Query{
    constructor(name){this.name=name;this.filters=[]}
    select(){return this}order(){return this}limit(){return this}
    eq(key,value){this.filters.push(row=>row[key]===value);return this}
    in(key,values){this.filters.push(row=>values.includes(row[key]));return this}
    insert(row){this.added={...row,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),reconciliation_attempts:0};return this}
    update(patch){this.patch=patch;return this}
    maybeSingle(){this.one=true;return this}single(){return this.maybeSingle()}
    then(resolve,reject){
      const table=tables[this.name];
      if(this.added)table.push(this.added);
      const found=this.added?[this.added]:table.filter(row=>this.filters.every(filter=>filter(row)));
      if(this.patch)for(const row of found)Object.assign(row,this.patch);
      return Promise.resolve({data:this.one?clone(found[0]??null):clone(found),error:null}).then(resolve,reject);
    }
  }
  const rpc=async(name,args)=>{
    rpcCalls.push([name,args]);
    assert.equal(name,'record_verified_bank_morning_document');
    if(rpcError)return {data:null,error:rpcError};
    const operation=tables.morning_document_operations.find(row=>row.operation_id===args.p_operation_id);
    return {data:[operation.source_bank_transaction_id,...(operation.additional_bank_transaction_ids??[])].map((id,index)=>{
      const row=tables.bank_transactions.find(item=>item.id===id);row.handled_at=operation.verified_at;
      tables.bank_transaction_document_links.push({id:900+index,transaction_id:id,owner_id:owner,environment:'sandbox',operation_id:operation.operation_id});
      return {transaction_id:id,handled_at:row.handled_at,link_id:900+index};
    }),error:null};
  };
  const fetch=async(url,init)=>{
    if(url.includes('oauth/token'))return Response.json({access_token:'fixture',expires_in:3600});
    if(url.includes('/documents/types'))return Response.json([]);
    if(url.endsWith('/documents')){const payload=JSON.parse(init.body);posts.push(payload);created={id:documentId,number:'5001',type:payload.type,amount:payload.income[0].price,documentDate:payload.date,client:payload.client,description:payload.description,payment:payload.payment};return Response.json(created)}
    if(url.includes(`/documents/${documentId}`))return failures.readback?Response.json({},{status:503}):Response.json(created);
    throw new Error('unexpected request '+url);
  };
  const fixture=await edgeFixture('morning-documents',{user:{id:owner,factors:[],app_metadata:{morning_documents_write:true}},database:name=>new Query(name),rpc,fetch,env:{MORNING_CLIENT_ID:'fixture',MORNING_CLIENT_SECRET:'fixture'}});
  const call=async body=>{
    const response=await fixture.handler(new Request('https://example.supabase.co/functions/v1/morning-documents',{method:'POST',headers:{Authorization:fixture.authorization,Origin:'https://app.example.test','Content-Type':'application/json'},body:JSON.stringify(body)}));
    return {status:response.status,...await response.json()};
  };
  return {tables,posts,rpcCalls,failures,call};
}
function issue({ids=[71,72],payments=[[71,600.1],[72,400.25]],operationId=crypto.randomUUID(),source={}}={}){
  const amount=payments.reduce((sum,[,price])=>sum+Math.round(price*100),0)/100;
  return {action:'create',operation_id:operationId,source:{kind:'bank',debtId:'',bankTransactionId:ids[0],...(ids.length>1?{additionalBankTransactionIds:ids.slice(1)}:{}),...source},
    document:{type:320,amount,date:'2026-10-20',description:'Two transfers',client:{name:'Client'},
      payment:payments.map(([id,price,extra={}])=>({type:4,date:'2026-10-14',price,currency:'ILS',transactionId:`REF-${id}`,bankSourceKey:'transfer',bankTransactionId:id,...extra}))}};
}

test('one provider document with two receipts links and confirms both transactions',async()=>{
  const f=await edge({transactions:[bankRow(71,600.1),bankRow(72,400.25)]}),command=issue(),result=await f.call(command);
  assert.equal(result.status,200);assert.equal(result.bank_link_pending,false);
  assert.equal(f.posts.length,1);assert.deepEqual(f.posts[0].payment.map(row=>[row.type,row.price,row.transactionId]),[[4,600.1,'REF-71'],[4,400.25,'REF-72']]);
  assert.equal(JSON.stringify(f.posts[0]).includes('bankTransactionId'),false,'internal bank identities never reach the provider');
  const operation=f.tables.morning_document_operations[0];
  assert.equal(operation.source_bank_transaction_id,71);assert.deepEqual([...operation.additional_bank_transaction_ids],[72]);
  assert.equal(result.bank_link.transactionId,71);assert.deepEqual(result.bank_link.transactions.map(item=>[item.transactionId,item.linkId]),[[71,900],[72,901]]);
  assert.ok(result.bank_link.transactions.every(item=>item.handledAt));
  const decoded=decodeMorningCreatedDocument(result,command);assert.deepEqual(decoded.bank_link.transactions.map(item=>item.transactionId),[71,72]);
  // A replay and a later status read the recorded links instead of writing them again.
  assert.equal((await f.call(command)).replayed,true);
  const status=await f.call({action:'status',operation_id:command.operation_id});
  assert.deepEqual(status.bank_link.transactions.map(item=>item.transactionId),[71,72]);assert.equal(f.rpcCalls.length,1);assert.equal(f.posts.length,1);
});

test('one transaction keeps the previous ledger and response contract',async()=>{
  const f=await edge({transactions:[bankRow(71,600.1)]}),command=issue({ids:[71],payments:[[71,600.1]]});delete command.document.payment[0].bankTransactionId;
  const result=await f.call(command);
  assert.equal(result.bank_link.transactionId,71);assert.equal(result.bank_link.linkId,900);assert.ok(result.bank_link.handledAt);
  assert.equal('additional_bank_transaction_ids' in f.tables.morning_document_operations[0],false);
});

test('unproved, foreign, repeated or misassigned transactions fail before the ledger and provider',async()=>{
  const transactions=()=>[bankRow(71,600.1),bankRow(72,400.25),bankRow(73,400.25,{owner_id:'foreign'}),bankRow(74,400.25,{status:'pending'})];
  for(const [label,command,code] of [
    ['missing second receipt',issue({payments:[[71,600.1]]}),'bank_payment_mismatch'],
    ['swapped amounts',issue({payments:[[71,400.25],[72,600.1]]}),'bank_payment_mismatch'],
    ['same total, different split',issue({payments:[[71,500.1],[72,500.25]]}),'bank_payment_mismatch'],
    ['receipt of an unlinked transaction',issue({ids:[71],payments:[[71,600.1],[72,400.25]]}),'bank_payment_mismatch'],
    ['unidentified second receipt',issue({payments:[[71,600.1],[72,400.25,{bankTransactionId:undefined}]]}),'bank_payment_mismatch'],
    ['wrong reference',issue({payments:[[71,600.1],[72,400.25,{transactionId:'REF-71'}]]}),'bank_reference_mismatch'],
    ['foreign owner',issue({ids:[71,73],payments:[[71,600.1],[73,400.25]]}),'invalid_bank_source'],
    ['pending transaction',issue({ids:[71,74],payments:[[71,600.1],[74,400.25]]}),'invalid_bank_source'],
    ['repeated transaction',issue({ids:[71,71]}),'invalid_bank_source'],
    ['malformed list',issue({source:{additionalBankTransactionIds:'72'}}),'invalid_bank_source'],
    ['too many transactions',issue({ids:Array.from({length:13},(_,index)=>71+index)}),'invalid_bank_source'],
    ['transactions without a bank source',issue({source:{kind:'standalone'}}),'invalid_source'],
  ]){
    const f=await edge({transactions:transactions()}),result=await f.call(command);
    assert.equal(result.status,400,label);assert.equal(result.code,code,label);
    assert.equal(f.posts.length,0,label);assert.equal(f.tables.morning_document_operations.length,0,label);
  }
});

test('a reservation cannot be issued for other transactions, and an incomplete link stays pending',async()=>{
  const f=await edge({transactions:[bankRow(71,500),bankRow(72,500,{bank_reference:'REF-71'}),bankRow(73,500,{bank_reference:'REF-71'})]});
  const command=issue({payments:[[71,500],[72,500,{transactionId:'REF-71'}]]});
  assert.equal((await f.call({...command,action:'reserve'})).reserved,true);
  const switched=issue({ids:[71,73],payments:[[71,500],[73,500,{transactionId:'REF-71'}]],operationId:command.operation_id});
  assert.equal((await f.call(switched)).code,'morning_operation_conflict');assert.equal(f.posts.length,0);
  assert.equal((await f.call(command)).status,200);
  f.tables.bank_transaction_document_links.pop();
  const status=await f.call({action:'status',operation_id:command.operation_id});
  assert.equal(status.bank_link_pending,true);assert.equal(status.bank_link,null,'one of two links is never reported as complete');
  const failed=await edge({transactions:[bankRow(71,600.1),bankRow(72,400.25)],rpcError:{code:'22023'}}),result=await failed.call(issue());
  assert.equal(result.verified,true);assert.equal(result.bank_link_pending,true);
});

test('linked transaction evidence rejects contradictory server replies',()=>{
  const payload={operation_id:'123e4567-e89b-42d3-a456-426614174000',document:{type:320,amount:42}};
  const reply=transactions=>({ok:true,verified:true,document:{id:documentId,type:320,amount:42},bank_link_pending:false,bank_link:{pending:false,transactionId:71,transactions}});
  assert.deepEqual(decodeMorningCreatedDocument(reply([{transactionId:71,linkId:1,handledAt:null},{transactionId:72,linkId:2}]),payload).bank_link.transactions,[{transactionId:71,linkId:1},{transactionId:72,linkId:2}]);
  for(const value of ['71',[{transactionId:72}],[{transactionId:71},{transactionId:71}],[{transactionId:'71'}],[{transactionId:71,linkId:0}]])
    assert.throws(()=>decodeMorningCreatedDocument(reply(value),payload),{code:'morning_operation_response_invalid'});
});
