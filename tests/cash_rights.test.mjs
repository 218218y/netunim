import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDomainsCashView} from '../netunim-kupa/site/assets/js/domains/cash/view.js';
import {createDomainsCashEditor} from '../netunim-kupa/site/assets/js/domains/cash/editor.js';
import {createDomainsCashController} from '../netunim-kupa/site/assets/js/domains/cash/controller.js';
import {createCashActions} from '../netunim-kupa/site/assets/js/ui/actions.js';
import {createUiDateEditor} from '../netunim-kupa/site/assets/js/ui/date-editor.js';
import {createStateNormalization} from '../netunim-kupa/site/assets/js/composition/state-normalization.js';
import {moneyWithCents} from '../netunim-kupa/site/assets/js/core/money.js';
import {applyLedgerTypeSign,ledgerEditorAmount,ledgerTypeLabel} from '../netunim-kupa/site/assets/js/domains/cash/model.js';

function fakeKpi(label,value,_accent,_dot,_hint,formatValue=v=>String(v)){return `<article class="test-kpi" data-label="${label}" data-value="${formatValue(value)}"></article>`}
const {dateEditorMarkup}=createUiDateEditor({markCheckSeriesManual:()=>{},syncCheckSeriesFromFirst:()=>{},toast:()=>{}});

test('cash page renders only the two requested independent ledger columns',()=>{
  const content={innerHTML:''};
  Object.defineProperty(globalThis,'document',{value:{getElementById:id=>id==='content'?content:null},configurable:true});
  const synced=[];
  const model={state:{rightsLastCalculatedDate:'2026-08-30',cash:[{id:'C1',date:'2026-09-01',type:'הכנסה',description:'מזומן',amount:100,note:''}],rights:[{id:'R1',date:'2026-08-31',type:'הכנסה',description:'זכות',amount:40.5,note:''}]}};
  const view=createDomainsCashView({model,ui:{bulkSelected:new Set()},cashBalance:()=>100,rightsBalance:()=>40.5,kpi:fakeKpi,syncBulkUi:c=>synced.push(c),bulkControls:()=>'',bulkHeader:()=>'',bulkCell:()=>'',dateEditorMarkup});
  view.renderCash();
  assert.match(content.innerHTML,/cash-ledgers/);
  assert.ok(content.innerHTML.indexOf('cash-ledger-cash')<content.innerHTML.indexOf('cash-ledger-rights'),'cash is the first RTL grid item (right column)');
  assert.match(content.innerHTML,/יתרת מזומן/);assert.match(content.innerHTML,/תנועות מזומן/);
  assert.match(content.innerHTML,/יתרת מעשר/);assert.match(content.innerHTML,/תנועות מעשר/);assert.match(content.innerHTML,/data-bulk-collection="rights"[\s\S]*?data-label="סוג">זכות למעשר<\/td>/);assert.match(content.innerHTML,/40\.50/);
  assert.match(content.innerHTML,/חושב לאחרונה בתאריך/);assert.match(content.innerHTML,/value="2026-08-30"/);assert.match(content.innerHTML,/data-change="set-rights-last-calculated-date"/);
  assert.doesNotMatch(content.innerHTML,/יציאות \/ התאמות/);assert.doesNotMatch(content.innerHTML,/>כניסות</);
  assert.match(content.innerHTML,/data-action="open-right-modal"/);assert.match(content.innerHTML,/data-action="open-right-modal-2"/);
  assert.deepEqual(synced,['cash','rights']);
});


test('manual rights calculation date is stateful and saved independently of ledger activity',()=>{
  let saved='',toast='';
  const model={state:{rights:[],rightsLastCalculatedDate:null}};
  const controller=createDomainsCashController({model,saveState:msg=>{saved=msg},toast:msg=>{toast=msg}});
  assert.equal(controller.setRightsLastCalculatedDate('2026-09-02'),true);
  assert.equal(model.state.rightsLastCalculatedDate,'2026-09-02');assert.equal(saved,'תאריך חישוב המעשר נשמר');
  assert.equal(controller.setRightsLastCalculatedDate('2026-02-31'),false);assert.equal(model.state.rightsLastCalculatedDate,'2026-09-02');assert.match(toast,/אינו תקין/);
  controller.setRightsLastCalculatedDate('');assert.equal(model.state.rightsLastCalculatedDate,null);assert.equal(saved,'תאריך חישוב המעשר נוקה');
});

test('ledger reset requires a current confirmation and keeps a negative balance to the agora',async()=>{
  const model={state:{cash:[{id:'cash',amount:100}],rights:[{id:'z',amount:1.10},{id:'a',amount:-1.30,note:'old note'}],rightsLastCalculatedDate:'2026-08-30'}};
  let confirm,options;
  const controller=createDomainsCashController({model,saveState:(_message,value)=>{options=value;return true},toast:()=>{},
    captureSourceScope:()=>()=>{},confirmDialog:()=>new Promise(resolve=>{confirm=resolve}),onLedgerReset:()=>{}});
  const stale=controller.resetLedger('rights');
  model.state.rights.push({id:'b',amount:0.01});
  confirm(true);
  assert.equal(await stale,false);
  assert.equal(options,undefined);
  const fresh=controller.resetLedger('rights');
  confirm(true);
  assert.equal(await fresh,true);
  const [record]=model.state.rights;
  assert.equal(model.state.rights.length,1);
  assert.equal(record.amount,-0.19);
  assert.equal(record.description,'יתרת פתיחה-איפוס');
  assert.equal(record.note,'');
  assert.equal(model.state.rightsLastCalculatedDate,'2026-08-30');
  assert.deepEqual(model.state.cash,[{id:'cash',amount:100}]);
  assert.deepEqual(options.operations,[{type:'put',collection:'rights',id:'a',mode:'replace',record},
    {type:'delete',collection:'rights',id:'z'},{type:'delete',collection:'rights',id:'b'}]);
  assert.equal(options.mutationType,'bulk-delete');
  assert.deepEqual(options.deleteIntents,{rights:['z','b']});
});

test('rights editor keeps canonical types, shows requested labels and applies the sign automatically',()=>{
  let typeChange=null;
  const amountTone=new Set(),amountField={classList:{remove:(...names)=>names.forEach(name=>amountTone.delete(name)),add:name=>amountTone.add(name)}},amountLabel={textContent:''},amountGuide={className:'',innerHTML:''};
  const fields={
    mDate:{value:'2026-09-01'},mType:{value:'הכנסה',addEventListener:(name,fn)=>{if(name==='change')typeChange=fn}},mDesc:{value:'בדיקה'},mAmount:{value:'75.48'},
    ledgerAmountField:amountField,ledgerAmountLabel:amountLabel,ledgerAmountGuide:amountGuide
  };
  Object.defineProperty(globalThis,'document',{value:{getElementById:id=>fields[id]},configurable:true});
  let modalSave=null,modalBody='',saved='',cashOpened=0,rightOpened=0,renders=0;
  const model={state:{cash:[],rights:[]}};
  const editor=createDomainsCashEditor({model,armModalDraftGuard:()=>{},modal:(_t,body,_s,onSave)=>{modalBody=body;modalSave=onSave},deleteRecord:()=>{},saveState:msg=>{saved=msg},toast:msg=>{throw new Error(msg)},closeModal:()=>{},dateEditorMarkup,renderCash:()=>{renders++}});
  editor.openRightModal();assert.match(modalBody,/step="1"/);assert.match(modalBody,/inputmode="decimal"/);assert.match(modalBody,/value="הכנסה" selected>זכות למעשר/);assert.match(modalBody,/value="הוצאה" >חובה למעשר/);assert.match(modalBody,/סכום · יישמר כפלוס \(\+\)/);assert.match(modalBody,/נשמר אוטומטית כחיובי/);assert.doesNotMatch(modalBody,/id="mNote"/);assert.doesNotMatch(modalBody,/<label>הערה<\/label>/);assert.match(modalBody,/<label>תיאור<\/label><input id="mDesc"[^>]*><\/div><div id="ledgerAmountField"/);
  assert.ok(typeChange,'the amount cue must react to operation changes');assert.equal(amountLabel.textContent,'סכום · יישמר כפלוס (+)');assert.ok(amountTone.has('is-positive'));
  fields.mType.value='הוצאה';typeChange();assert.equal(amountLabel.textContent,'סכום · יישמר כמינוס (−)');assert.ok(amountTone.has('is-negative'));assert.match(amountGuide.innerHTML,/נשמר אוטומטית כשלילי/);
  fields.mType.value='הכנסה';typeChange();assert.ok(amountTone.has('is-positive'));modalSave();
  assert.equal(model.state.cash.length,0);assert.equal(model.state.rights.length,1);assert.equal(model.state.rights[0].type,'הכנסה');assert.equal(model.state.rights[0].amount,75.48);assert.equal(saved,'תנועת המעשר נשמרה');
  model.state.rights[0].note='הערה ישנה';fields.mType.value='הוצאה';fields.mAmount.value='12.34';editor.saveRight(model.state.rights[0].id);assert.equal(model.state.rights[0].amount,-12.34);assert.equal(model.state.rights[0].note,'הערה ישנה','removing the note field must not erase historical note data');
  fields.mAmount.value='-9.99';editor.saveRight(model.state.rights[0].id);assert.equal(model.state.rights[0].amount,-9.99,'a typed minus must not invert a debit into a credit');
  assert.equal(renders,3,'each local ledger mutation refreshes the cash view immediately');
  const actions=createCashActions({ui:{},domainsCashView:{setCashSearch(){}},domainsCashEditor:{openCashModal:()=>cashOpened++,openRightModal:()=>rightOpened++}});
  actions['open-cash-modal']({dataset:{}},{});actions['open-right-modal']({dataset:{}},{});
  assert.equal(cashOpened,1);assert.equal(rightOpened,1);
});

test('cash income and expense derive their sign from the selected operation while neutral types preserve manual sign',()=>{
  assert.equal(applyLedgerTypeSign('הכנסה',-500),500);
  assert.equal(applyLedgerTypeSign('הוצאה',500),-500);
  assert.equal(applyLedgerTypeSign('הוצאה',-500),-500);
  assert.equal(applyLedgerTypeSign('התאמה',-500),-500);
  assert.equal(ledgerEditorAmount('הוצאה',-500),500);
  assert.equal(ledgerEditorAmount('הכנסה',500),500);
  assert.equal(ledgerEditorAmount('התאמה',-500),-500);
  assert.equal(ledgerTypeLabel('cash','הכנסה'),'הכנסה');
  assert.equal(ledgerTypeLabel('rights','הכנסה'),'זכות למעשר');
  assert.equal(ledgerTypeLabel('rights','הוצאה'),'חובה למעשר');
});


test('rights amounts preserve agorot through normalization while cash keeps its whole-shekel contract',()=>{
  const normalization=createStateNormalization({model:{}});
  const normalized=normalization.normalizeState({version:4,checks:[],credits:[],cash:[{id:'C1',amount:10.57}],rights:[{id:'R1',amount:10.57},{id:'R2',amount:-1.005}],expenses:[],cards:[],bank:{adjustments:[]}});
  assert.equal(normalized.cash[0].amount,11);
  assert.equal(normalized.rights[0].amount,10.57);
  assert.equal(normalized.rights[1].amount,-1.01);
  assert.match(moneyWithCents(75.5),/75\.50/);
  assert.doesNotMatch(moneyWithCents(75),/75\.00/);
});

test('cash ledger CSS keeps desktop columns aligned to the page without artificial viewport stretching',()=>{
  const css=readFileSync(new URL('../netunim-kupa/site/assets/app.css',import.meta.url),'utf8');
  assert.match(css,/\.cash-ledgers\{[^}]*align-items:start[^}]*width:100%[^}]*margin-inline:0[^}]*min-height:0/);
  assert.doesNotMatch(css,/\.cash-ledgers\{[^}]*(?:calc\(100% \+ 20px\)|margin-inline:-10px|min-height:calc\(100dvh - 140px\))/);
  assert.match(css,/\.cash-ledger-column\{[^}]*grid-template-rows:auto auto[^}]*align-content:start/);
  assert.match(css,/\.cash-ledger-section\{[^}]*height:auto/);
  assert.match(css,/\.cash-ledger-section \.table-scroll\{[^}]*overflow-x:hidden/);
  assert.match(css,/\.cash-ledger-section \.cash-table\{[^}]*min-width:0[^}]*table-layout:fixed/);
  assert.doesNotMatch(css,/\.cash-ledger-section \.cash-table\{[^}]*min-width:540px/);
  assert.match(css,/@media\(max-width:1180px\)\{[\s\S]*?\.cash-ledgers\{grid-template-columns:1fr/);
  assert.match(css,/\.ledger-amount-field\.is-positive>label\{color:#2f7952\}/);
  assert.match(css,/\.ledger-amount-field\.is-negative>label\{color:#b5443c\}/);
});
