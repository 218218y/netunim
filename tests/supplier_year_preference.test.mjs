import test from 'node:test';
import assert from 'node:assert/strict';
import {createContexts} from '../netunim-orders/site/assets/js/state/contexts.js';
import {createDomainsSuppliersNavigation} from '../netunim-orders/site/assets/js/domains/suppliers/navigation.js';
import {createDomainsSuppliersView} from '../netunim-orders/site/assets/js/domains/suppliers/view.js';
import {createDomainsSuppliersBulk} from '../netunim-orders/site/assets/js/domains/suppliers/bulk.js';
import {ALL_SUPPLIERS_ID, orderedSuppliersData, supplierYearContextData} from '../netunim-orders/site/assets/js/domains/suppliers/model.js';
import {createUiNavigation} from '../netunim-orders/site/assets/js/ui/navigation.js';
import {createUiGlobalSearch} from '../netunim-orders/site/assets/js/ui/global-search.js';

const key='orders.supplier.year-view.v1';
const noop=()=>{};
function replaceGlobal(t,name,value){
  const previous=Object.getOwnPropertyDescriptor(globalThis,name);
  Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,name,previous);else delete globalThis[name]});
}
function harness(t,initial){
  const storage=new Map(initial===undefined?[]:[[key,initial]]),writes=[];
  replaceGlobal(t,'localStorage',{getItem:name=>storage.get(name)??null,setItem:(name,value)=>{writes.push([name,value]);storage.set(name,value)}});
  const contexts=createContexts(),{model,supplierUi,ui}=contexts;
  model.state={suppliers:[{id:'a',name:'A'},{id:'b',name:'B'}],transactions:[
    {id:'old',supplierId:'a',sequence:1,yearEnd:2025,debit:10,invoiceReceived:true,signed:true,supplied:true},
    {id:'new',supplierId:'a',sequence:2,debit:20,invoiceReceived:true,signed:true,supplied:true},
  ]};
  supplierUi.currentSupplierId='a';
  const main={dataset:{},innerHTML:'',querySelector:()=>null,querySelectorAll:()=>[]};
  const yearInput={value:'2026'};
  replaceGlobal(t,'document',{querySelector:s=>s==='#main'?main:s==='#supplierYearEndInput'?yearInput:null,querySelectorAll:()=>[]});
  replaceGlobal(t,'requestAnimationFrame',callback=>{callback();return 1});
  const supplierYearContext=id=>supplierYearContextData(model.state,id);
  const view=createDomainsSuppliersView({model,supplierUi,orderedSuppliers:()=>orderedSuppliersData(model.state),mountViewLayout:noop,captureSupplierViewport:()=>null,restoreSupplierViewport:noop,syncSupplierBulkUi:noop,supplierMoveTargetRow:()=>'',storeSupplierViewport:noop,scrollSupplierTransactionsEnd:noop,scheduleSave:noop});
  const renderSupplier=options=>view.renderSupplier(options);
  const navigation=createUiNavigation({...contexts,renderSupplier,renderCustomers:noop,renderSummary:noop});
  const suppliers=createDomainsSuppliersNavigation({supplierUi,ui,supplierYearContext,renderSupplier,render:navigation.render});
  const search=createUiGlobalSearch({...contexts,prepareView:navigation.prepareView,render:navigation.render});
  const bulk=createDomainsSuppliersBulk({model,supplierUi,supplierYearContext,renderSupplier,toast:message=>assert.fail(message),scheduleSave:noop,closeModal:noop,confirmDialog:async()=>true});
  const rows=()=>[...main.innerHTML.matchAll(/data-tx-id="([^"]+)"/g)].map(match=>match[1]);
  return {supplierUi,ui,storage,writes,suppliers,navigation,search,bulk,rows,renderSupplier};
}

test('explicit year preferences survive new contexts and every ordinary supplier entry route',t=>{
  const h=harness(t);
  assert.equal(h.supplierUi.supplierYearView,'current');
  h.renderSupplier();assert.deepEqual(h.rows(),['new']);
  h.suppliers.setSupplierYearView('all');
  assert.deepEqual(h.rows(),['old','new']);
  assert.equal(createContexts().supplierUi.supplierYearView,'all');
  h.suppliers.switchSupplier('b');assert.equal(h.supplierUi.supplierYearView,'all');
  h.suppliers.switchSupplier(ALL_SUPPLIERS_ID);assert.equal(h.supplierUi.supplierYearView,'all');
  h.navigation.prepareView('customers');h.navigation.prepareView('supplier');assert.equal(h.supplierUi.supplierYearView,'all');
  h.suppliers.openSupplier('a');assert.deepEqual(h.rows(),['old','new']);
  h.search.navigateItem({group:'suppliers',kind:'supplier',id:'a'});assert.deepEqual(h.rows(),['old','new']);
  h.suppliers.setSupplierYearView('current');assert.deepEqual(h.rows(),['new']);
  assert.equal(createContexts().supplierUi.supplierYearView,'current');
  h.suppliers.switchSupplier('b');h.suppliers.openSupplier('a');assert.deepEqual(h.rows(),['new']);
  assert.deepEqual(h.writes,[[key,'all'],[key,'current']]);
  assert.equal(h.ui.summarySupplierYearView,'current');
});

test('archive selection, invalid archive and historical search never overwrite the default',t=>{
  const h=harness(t,'all');
  h.suppliers.setSupplierYearView('2025');assert.deepEqual(h.rows(),['old']);
  assert.equal(h.storage.get(key),'all');
  h.suppliers.setSupplierYearView('2024');assert.deepEqual(h.rows(),['old','new']);
  h.supplierUi.supplierYearView='2024';h.renderSupplier();assert.deepEqual(h.rows(),['old','new']);
  h.suppliers.setSupplierYearView('current');
  h.search.navigateItem({group:'suppliers',kind:'supplier-transaction',id:'old',parentId:'a'});
  assert.deepEqual(h.rows(),['old','new']);assert.equal(h.supplierUi.supplierYearDefault,'current');
  h.navigation.prepareView('customers');h.navigation.prepareView('supplier');h.renderSupplier();assert.deepEqual(h.rows(),['new']);
  assert.deepEqual(h.writes,[[key,'current']]);
});

test('year boundary changes restore the remembered default without persisting a new choice',async t=>{
  const h=harness(t,'all');
  h.suppliers.setSupplierYearView('2025');
  h.bulk.saveSupplierYearBoundary('new');assert.equal(h.supplierUi.supplierYearView,'all');
  h.suppliers.setSupplierYearView('2025');
  await h.bulk.removeSupplierYearBoundary('old');assert.equal(h.supplierUi.supplierYearView,'all');
  assert.deepEqual(h.writes,[]);assert.equal(h.storage.get(key),'all');
});

test('invalid persisted values and unavailable browser storage are safe',t=>{
  const h=harness(t,'2025');
  assert.equal(h.supplierUi.supplierYearView,'current');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw new Error('storage denied')}});
  assert.equal(createContexts().supplierUi.supplierYearView,'current');
  h.suppliers.setSupplierYearView('all');assert.deepEqual(h.rows(),['old','new']);
  h.suppliers.switchSupplier('b');h.suppliers.openSupplier('a');assert.deepEqual(h.rows(),['old','new']);
  h.suppliers.setSupplierYearView('current');assert.deepEqual(h.rows(),['new']);
});
