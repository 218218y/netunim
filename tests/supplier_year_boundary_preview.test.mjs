import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomainsSuppliersBulk } from '../netunim-orders/site/assets/js/domains/suppliers/bulk.js';
import { supplierYearContextData, supplierViewRowsData } from '../netunim-orders/site/assets/js/domains/suppliers/model.js';
import { supplierYearBoundaryPreview } from '../netunim-orders/site/assets/js/domains/suppliers/year-boundary-preview.js';
import { supplierTransactionCells, supplierTransactionHeaders } from '../netunim-orders/site/assets/js/domains/suppliers/view.js';
import { money } from '../netunim-orders/site/assets/js/core/money.js';

function fixture(){
    const rows=Array.from({length:10},(_,index)=>({
        id:`t${index+1}`,supplierId:'S',sequence:index+1,action:`Order ${index+1}`,
        debit:10,credit:0,invoiceReceived:true,signed:true,supplied:true,
    }));
    Object.assign(rows[2],{yearEnd:2024});
    Object.assign(rows[5],{action:'Order <6> & "test"',invoiceReceived:false,signed:null,supplied:false,credit:20});
    Object.assign(rows[8],{yearEnd:2026});
    const state={suppliers:[{id:'S',name:'Supplier <S>'},{id:'other',name:'Other'}],transactions:[...rows.reverse(),{id:'foreign',supplierId:'other',sequence:6,action:'FOREIGN',debit:999}]};
    return {state,context:supplierYearContextData(state,'S')};
}
function sequences(html){return [...html.matchAll(/<td class="col-seq"[^>]*>(\d+)<\/td>/g)].map(match=>Number(match[1]))}

test('year boundary preview follows full ledger order, not active year/status/search filters; balance starts at the first real transaction',()=>{
    const {state,context}=fixture();
    assert.deepEqual(supplierViewRowsData(state,['S'],'current','pending').map(({t})=>t.id),['t6']);
    const before=structuredClone(state);
    const html=supplierYearBoundaryPreview(state,'S',context,'t6');
    assert.deepEqual(sequences(html),[3,4,5,6,7,8,9]);
    assert.match(html,/Supplier &lt;S&gt;/);
    assert.match(html,/Order &lt;6&gt; &amp; &quot;test&quot;/);
    assert.doesNotMatch(html,/FOREIGN/);
    const target=html.match(/<tr class="[^"]*supplier-year-target-row[^"]*">([\s\S]*?)<\/tr>/)?.[1];
    assert.ok(target);
    assert.match(target,/tri-status-no/);
    assert.match(target,/aria-label="חתום: לא רלוונטי"/);
    assert.match(target,/תנועה אחרונה בשנה/);
    assert.ok(target.includes(money(-40)), 'balance includes omitted earlier transactions');
    assert.ok(html.indexOf('supplier-year-divider')>html.indexOf('Order &lt;6&gt;'));
    assert.ok(html.indexOf('supplier-year-divider')<html.indexOf('Order 7'));
    assert.equal((html.match(/class="supplier-year-divider"/g)||[]).length,1);
    assert.equal((html.match(/<th /g)||[]).length,8);
    assert.match(html,/colspan="8"/);
    assert.match(html,/סוף 2024/);assert.match(html,/סוף 2026/);
    assert.doesNotMatch(html,/<(?:button|input|select|textarea)\b|\bdata-(?:action|tx-id|search|change|click-arg\d+)=/);
    assert.deepEqual(state,before);
});

test('first, last, singleton and missing targets render only existing neighbors',()=>{
    const {state,context}=fixture();
    const render=id=>supplierYearBoundaryPreview(state,'S',context,id);
    assert.deepEqual(sequences(render('t1')),[1,2,3,4]);
    assert.deepEqual(sequences(render('t10')),[7,8,9,10]);
    assert.match(render('t10'),/אין תנועות אחריה/);
    assert.equal(render('foreign'),'');assert.equal(render('missing'),'');
    const single={suppliers:state.suppliers,transactions:[context.rows[0]]};
    const html=supplierYearBoundaryPreview(single,'S',supplierYearContextData(single,'S'),'t1');
    assert.deepEqual(sequences(html),[1]);
    assert.match(html,/אין תנועות אחריה/);
});

test('shared cells retain editable controls only in the main ledger, and use the same financial/status styling',()=>{
    const {context}=fixture(),row=context.rows[5];
    const editable=supplierTransactionCells(row,-40),preview=supplierTransactionCells(row,-40,{readOnly:true});
    assert.match(editable,/data-action="set-inline-tri"/);
    assert.doesNotMatch(preview,/data-action=/);
    for(const cell of editable.matchAll(/<td class="([^"]+)">/g))assert.ok(preview.includes(cell[0]));
    for(const cls of ['col-action','col-money','col-balance','col-invoice','col-status'])assert.ok(supplierTransactionHeaders().includes(cls));
});

test('bulk action opens read-only contextual confirmation with original year/count and save/remove controls; opening does not persist',async()=>{
    const {state}=fixture();let opened;
    const supplierUi={currentSupplierId:'S',supplierBulkSelected:new Set(['t6']),supplierYearView:'current',filterMode:'pending',searchText:'test'};
    const bulk=createDomainsSuppliersBulk({model:{state},supplierUi,supplierYearContext:id=>supplierYearContextData(state,id),modal:(...args)=>{opened=args},toast:message=>assert.fail(message),scheduleSave:()=>assert.fail('opening must not save')});
    const before=structuredClone(state);
    await bulk.openSelectedSupplierYearBoundary();
    assert.equal(opened[0],'סימון סוף שנה');
    assert.match(opened[1],/value="2025"/);assert.match(opened[1],/3 תנועות ישויכו/);
    assert.deepEqual(sequences(opened[1]),[3,4,5,6,7,8,9]);
    assert.match(opened[2],/data-action="save-supplier-year-boundary" data-click-arg0="t6"/);
    assert.doesNotMatch(opened[2],/remove-supplier-year-boundary/);
    assert.deepEqual(opened[3],{startAtTop:true});
    await bulk.openSupplierYearBoundaryModal('t3');
    assert.equal(opened[0],'עריכת סימון סוף שנה');
    assert.match(opened[1],/value="2024"/);
    assert.match(opened[2],/data-action="remove-supplier-year-boundary" data-click-arg0="t3"/);
    const existing=opened;
    await bulk.openSupplierYearBoundaryModal('foreign');assert.equal(opened,existing);
    assert.deepEqual(state,before);
    assert.deepEqual([...supplierUi.supplierBulkSelected],['t6']);
});


test('preview waits for the on-demand module and rereads synchronized ledger state',async()=>{
    const {state}=fixture();let opened,release,loads=0;
    const supplierUi={currentSupplierId:'S',supplierBulkSelected:new Set(['t6'])};
    const bulk=createDomainsSuppliersBulk({model:{state},supplierUi,supplierYearContext:id=>supplierYearContextData(state,id),modal:(...args)=>{opened=args},toast:message=>assert.fail(message),loadYearBoundaryPreview:()=>{loads++;return new Promise(resolve=>{release=resolve})}});
    assert.equal(loads,0);
    const opening=bulk.openSelectedSupplierYearBoundary();
    assert.equal(loads,1);assert.equal(opened,undefined);
    state.transactions.find(row=>row.id==='t6').action='Synchronized change';
    release({supplierYearBoundaryPreview});await opening;
    assert.match(opened[1],/Synchronized change/);
});

test('late preview cannot reopen after selection, view or transaction changes; load errors can be retried',async()=>{
    const {state}=fixture();let active=true,opened=0,notices=[],pending=[];
    const supplierUi={currentSupplierId:'S',supplierBulkSelected:new Set(['t6'])};
    const bulk=createDomainsSuppliersBulk({model:{state},supplierUi,supplierYearContext:id=>supplierYearContextData(state,id),modal:()=>{opened++},toast:message=>notices.push(message),canOpenYearBoundary:()=>active,loadYearBoundaryPreview:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))});
    const first=bulk.openSelectedSupplierYearBoundary();supplierUi.supplierBulkSelected=new Set(['t7']);pending.shift().resolve({supplierYearBoundaryPreview});await first;assert.equal(opened,0);
    const second=bulk.openSelectedSupplierYearBoundary();active=false;pending.shift().resolve({supplierYearBoundaryPreview});await second;assert.equal(opened,0);
    active=true;
    const third=bulk.openSelectedSupplierYearBoundary();state.transactions=state.transactions.filter(row=>row.id!=='t7');pending.shift().resolve({supplierYearBoundaryPreview});await third;assert.equal(opened,0);
    supplierUi.supplierBulkSelected=new Set(['t6']);
    const failure=bulk.openSelectedSupplierYearBoundary();pending.shift().reject(new Error('module unavailable'));await failure;assert.equal(notices.length,1);assert.equal(opened,0);
    const retry=bulk.openSelectedSupplierYearBoundary();pending.shift().resolve({supplierYearBoundaryPreview});await retry;assert.equal(opened,1);
});
