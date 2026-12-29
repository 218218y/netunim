"""Representative workflows through real controls, with actual offline persistence."""
from browser_harness import BrowserSession, ROOT
import json
from notes_workbook_workflow import run as notes_workbook_workflow
from shared_workbook_workflow import run as shared_workbook_workflow
from service_workflow import run as service_workflow

helpers=r"""
 const element=s=>{const e=document.querySelector(s);if(!e)throw new Error('Missing control '+s);return e};
 const action=name=>element('[data-action="'+name+'"]');
 const click=name=>action(name).click();
 const fill=values=>{for(const [id,value]of Object.entries(values)){const e=element('#'+id);e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}))}};
 const saved=()=>new Promise(r=>setTimeout(r,60));
 const waitFor=async(predicate,message,timeoutMs=3000)=>{const deadline=performance.now()+timeoutMs;do{if(predicate())return;await new Promise(r=>setTimeout(r,10))}while(performance.now()<deadline);if(predicate())return;throw new Error(message)};
 const acceptStyledConfirm=async()=>{
   const backdrop=document.getElementById('confirmBackdrop');
   await waitFor(()=>backdrop?.classList.contains('open'),'Styled confirmation did not open');
   const accept=document.getElementById('confirmAccept');if(!accept)throw new Error('Missing styled confirmation accept button');
   accept.click();
   await waitFor(()=>!backdrop.classList.contains('open'),'Styled confirmation did not settle');
 };
 const assert=(v,m)=>{if(!v)throw new Error(m)};
 const ctrlClick=e=>e.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}));
 const selectedAmount=()=>Number(element('[data-amount-selection-total]:not([hidden]) bdi').textContent.replace(/[^\d.-]/g,''));
 const saveModal=()=>{const b=document.querySelector('#modal [data-modal-save],#modal .btn.primary');if(!b)throw new Error('Missing save');b.click()};
 Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
"""
flows={
'kupa':r"""
 state=normalizeState({version:4,businessName:'workflow',checks:[],credits:[],cash:[],expenses:[],cards:[{name:'VISA',active:true,chargeDay:10}],bank:{currentBalance:1000,snapshotSeq:0,adjustments:[]}});
 const kupaHead=await mainStorageV2.cloudState();
 await mainStorageV2.replaceLocalAuthoritativeState(state,{boundaryId:'workflow-fixture',expectedSeq:kupaHead.seq});
 backendReady=true;connectionMode='supabase';dbRevision=1;lastSavedSnapshot=JSON.stringify(prepareKupaCloudState(state));sharedChecksBase=[];
 setPage('cash');click('open-cash-modal');fill({mDate:'2026-08-27',mDesc:'Cash receipt',mAmount:'120'});saveModal();await waitFor(()=>state.cash.length===1&&!!document.querySelector('[data-action="open-cash-modal-2"]'),'Cash save did not render');
 assert(state.cash.length===1&&state.cash[0].amount===120,'cash create');
 click('open-cash-modal-2');fill({mAmount:'125'});saveModal();await saved();assert(cashBalance()===125,'cash edit');
 setPage('credit');element('[data-action="expenses-hub-tab"][data-click-arg0="expenses"]').click();await waitFor(()=>!!document.querySelector('[data-action="open-expense-modal"]'),'Expenses tab did not render');click('open-expense-modal');fill({eDesc:'Rent',eAmount:'50',eDate:'2026-09-10'});saveModal();await saved();assert(state.expenses.length===1,'expense create');
 element('[data-action="expenses-hub-tab"][data-click-arg0="credit"]').click();await waitFor(()=>!!document.querySelector('.credit-filter-toolbar'),'Credit tab did not render');assert(!document.querySelector('[data-action="open-credit-modal"]'),'manual credit add control must be absent');const creditCount=state.credits.length;credit.actions['open-credit-modal-2']({dataset:{clickArg0:''}});await saved();assert(state.credits.length===creditCount,'manual credit creation path must stay disabled');
 setPage('checks');click('open-check-modal');fill({fName:'Customer'});
 const row=element('#checkSeriesRows .check-series-row');
 row.querySelector('[data-series-field="amount"]').value='200';row.querySelector('[data-series-field="number"]').value='0007';
 for(const [part,value]of [['day','10'],['month','09'],['year','26']]){const e=row.querySelector('[data-date-part="'+part+'"]');e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new FocusEvent('blur',{bubbles:false}))}
 saveModal();await saved();assert(state.checks.length===1&&state.checks[0].dueDate==='2026-09-10','check create/date controls');
 click('mark-deposited');await saved();assert(state.checks[0].status==='הופקד - במעקב'&&bankCurrentBalance()===1000,'deposit preserves authoritative bank balance');
 checkTab='deposited';renderChecks();click('mark-cleared');await saved();assert(state.checks[0].status==='נפרע'&&bankCurrentBalance()===1000,'cleared preserves authoritative bank balance');
 const auto=state.checks[0];auto.status='הופקד - במעקב';auto.depositDate='2026-09-11';auto.bankMatch={phase:'deposited',eventId:'bank:deposited',transactionId:91,description:'הפק.שיק בסלולר',amount:200,date:'2026-09-11',checkIds:[auto.id],previousStatus:'בקופה',previousDepositDate:null};
 checkTab='open';setPage('checks');assert(!element('#checkBankAlerts').hidden,'Kupa global check warning');
 element('#checkBankAlerts').click();const reviewModal=element('#modal'),reviewAction=reviewModal.querySelector('[data-action="review-check-bank"][data-click-arg2="accept"]');assert(reviewModal.textContent.includes('הפק.שיק בסלולר')&&reviewAction,'Kupa evidence modal exposes the bank evidence and confirmation action');
 reviewAction.click();await saved();assert(auto.bankReview==='bank:deposited'&&auto.status==='הופקד - במעקב','Kupa confirmation persists without clearing');
 openCheckModal(auto.id);fill({fStatus:'נפרע'});saveModal();await saved();assert(state.checks[0].depositDate==='2026-09-11','Kupa status edit preserves the actual bank deposit date');
 state.checks[0].status='הופקד - במעקב';
 state.checks[0].bankMatch={...auto.bankMatch,eventId:'bank:again'};setPage('checks');element('[data-action="review-check-bank"][data-click-arg2="reject"]').click();await saved();assert(state.checks[0].status==='בקופה'&&state.checks[0].bankAutomationDisabled,'Kupa rejection restores pending manual check');
 const quiet=state.checks[0];quiet.status='הופקד - במעקב';quiet.bankAutomationDisabled=false;quiet.bankMatch={...auto.bankMatch,eventId:'bank:certain',autoConfirmed:true,matchMethod:'number',bankItem:{checkNumber:'0007',amount:200}};quiet.bankHistory=[{...quiet.bankMatch,recordedAt:'2026-09-11T12:00:00Z'}];

 const imageBank=state.bank;const imageRole=quiet.account==='\u05d1\u05d9\u05ea\u05d9'?'home':'business',imageFeed=imageRole==='home'?'homeFeed':'feed',imageDate=new Date().toLocaleDateString('en-CA');quiet.bankMatch.accountRole=imageRole;quiet.bankMatch.accountKey='image-account';quiet.bankMatch.bankItem={checkNumber:'0007',amount:quiet.amount};imageBank[imageFeed]={accountNumber:'image-account',syncedAt:imageDate,balance:1000,transactions:[{id:String(quiet.bankMatch.transactionId),date:imageDate,amount:quiet.amount,description:'cheque deposit',checkDetails:{checkItems:[{checkNumber:'0007',amount:quiet.amount,imageFrontKey:'a'.repeat(64)}]}}]};
 setPage('checks');assert(element('#checkBankAlerts').hidden,'Kupa certain match does not raise the global warning');
 const activity=element('.check-bank-activity');activity.querySelector('summary').click();assert(activity.open&&activity.textContent.includes('אושרה אוטומטית'),'Kupa quiet history opens on demand');assert(document.querySelector('[data-action="view-bank-cheque-image"]')?.dataset.clickArg1==='a'.repeat(64),'Check activity links the individually matched front image through the bank viewer');
 assert(!document.querySelector('[data-action="review-check-bank"][data-click-arg2="accept"]'),'Kupa does not request confirmation for exact evidence');
 activity.querySelector('.check-bank-activity-item summary').click();activity.querySelector('[data-click-arg2="reject"]').click();await saved();assert(state.checks[0].bankAutomationDisabled,'Kupa quiet match remains manually rejectable');
 quiet.bankHistory.push(...Array.from({length:30},(_,i)=>({...quiet.bankHistory[0],eventId:'older:'+i,phase:'cleared',recordedAt:'2026-08-01T12:00:00Z'})));renderChecks();
 element('.check-bank-activity > summary').click();assert(document.querySelectorAll('.check-bank-activity-item').length===1,'Many bank milestones for one cheque stay in one activity group');
 element('.check-bank-activity-item summary').click();assert(document.querySelectorAll('.check-bank-activity-timeline li').length===31,'The grouped cheque keeps its meaningful internal timeline');
 const originalCheckStatus=quiet.status;quiet.status='הופקד - במעקב';ui.checkTab='open';ui.checkSearchValue='';
 state.checks.push({...quiet,id:'future-total',name:'Future total only',amount:4230,status:'בקופה',bankMatch:undefined,bankHistory:[]});renderChecks();
 ctrlClick(element('#checkGroups [data-bulk-id="'+quiet.id+'"] [data-amount-agorot]'));
 ctrlClick(element('#checkGroups [data-bulk-id="future-total"] [data-amount-agorot]'));
 assert(selectedAmount()===4430,'cheque selection sums both rows regardless of status');
 assert(Number(element('#checksGrandTotal b').textContent.replace(/[^\d.]/g,''))===4230,'All-tab total excludes deposited cheques: '+element('#checksGrandTotal').textContent+' '+JSON.stringify({tab:ui.checkTab,account:ui.checkAccount,year:ui.checkYear,rows:state.checks.map(c=>({id:c.id,status:c.status,amount:c.amount,account:c.account}))}));
 assert(document.querySelectorAll('[data-check-summary-status]').length===2,'Monthly summary separates deposited and future cheques');
 renderChecksSearch('Future total only');assert(Number(element('#checksGrandTotal b').textContent.replace(/[^\d.]/g,''))===4230,'Search preserves future-only total');
 assert(!document.querySelector('.amount-selected, [data-amount-selection-total]:not([hidden])'),'cheque search clears the old amount selection');
 renderChecksSearch('');state.checks=state.checks.filter(c=>c.id!=='future-total');renderChecks();
 const beforeRemoval=quiet.bankHistory.length;element('[data-click-arg2="remove"]').click();await saved();assert(state.checks[0].bankHistory.length<beforeRemoval&&state.checks.length===1,'Grouped notification removal retains the cheque: '+JSON.stringify({beforeRemoval,length:state.checks[0].bankHistory.length,requests:state.checks[0].bankHistoryDismiss}));
 assert(state.checks[0].bankHistoryDismiss.length>=30,'Grouped removal persists all visible cheque notification requests');
 quiet.status=originalCheckStatus;renderChecks();



 setPage('cash');click('open-cash-modal-2');element('[data-modal-delete]').click();await acceptStyledConfirm();await saved();assert(state.cash.length===0,'cash delete');
 const addLedger=async(actionName,type,amount,description)=>{
   click(actionName);fill({mType:type,mDate:'2026-08-27',mDesc:description,mAmount:String(amount)});saveModal();await mainStorageV2.commitPromise;
 };
 await addLedger('open-cash-modal','הכנסה',35000,'cash before reset');
 await addLedger('open-cash-modal','הוצאה',1000,'cash offset');
 await addLedger('open-right-modal','הכנסה',25.10,'rights before reset');
 await addLedger('open-right-modal','הוצאה',25.10,'rights offset');
 const reset=collection=>element('[data-action="reset-cash-ledger"][data-click-arg0="'+collection+'"]').click();
 const rightsBefore=JSON.stringify(state.rights);
 const headBeforeCancel=(await mainStorageV2.cloudState()).seq;
 reset('cash');
 assert(element('#confirmMessage').textContent.includes('34,000')&&state.cash.length===2,'reset previews the balance before modifying cash');
 element('#confirmCancel').click();await saved();
 assert(state.cash.length===2&&(await mainStorageV2.cloudState()).seq===headBeforeCancel,'cancel leaves the cash journal intact');
 const search=element('[data-input="cash-search"]');
 search.value='cash before reset';search.dispatchEvent(new Event('input',{bubbles:true}));
 await waitFor(()=>document.querySelectorAll('.cash-ledger-cash [data-amount-agorot]').length===1,'cash search did not filter rows');
 reset('cash');await acceptStyledConfirm();await mainStorageV2.commitPromise;
 assert(state.cash.length===1&&state.cash[0].amount===34000&&JSON.stringify(state.rights)===rightsBefore,'cash reset includes hidden rows and leaves rights alone');
 assert(element('.cash-ledger-cash .cash-col-description b').textContent==='יתרת פתיחה-איפוס','opening balance appears after reset while search was active');
 reset('rights');await acceptStyledConfirm();await mainStorageV2.commitPromise;
 assert(state.rights.length===1&&state.rights[0].amount===0&&state.cash[0].amount===34000,'rights reset retains a zero opening and leaves cash alone');
 await Promise.all([mainStorageV2.commitPromise,sharedChecksV2.commitPromise]);
 const savedMain=(await mainStorageV2.recover()).state;
 const savedShared=(await sharedChecksV2.recover()).state;
 assert(savedMain.cash.length===1&&savedMain.cash[0].amount===34000&&savedMain.cash[0].description==='יתרת פתיחה-איפוס','cash opening balance survives offline Main V2 journal recovery');
 assert(savedMain.rights.length===1&&savedMain.rights[0].amount===0&&savedMain.rights[0].description==='יתרת פתיחה-איפוס'&&savedMain.expenses.length===1,'rights opening balance and unrelated expenses survive journal recovery');
 assert(savedShared.checks.length===1,'actual offline Shared Checks V2 journal');
 assert(!localStorage.getItem('kupa.browser.state.v1'),'no V1 browser snapshot');
 assert(!localStorage.getItem('kupa.shared.checks.pending.v1'),'no V1 Shared Checks outbox');
 return {cash:true,expense:true,credit:true,checks:true,depositClear:true,delete:true,offlinePersistence:true};
""",
'orders':r"""
 state=normalizeState({version:4,suppliers:[],transactions:[],customerDebts:[],customerOrders:[],serviceCalls:[],inventoryItems:[],inventoryEvents:[],warehouseOrders:[],notes:[],checks:[]});
 const ordersHead=await mainStorageV2.cloudState();
 await mainStorageV2.replaceLocalAuthoritativeState(state,{boundaryId:'workflow-fixture',expectedSeq:ordersHead.seq});
 switchView('settings');click('open-supplier-modal');fill({sName:'Flow supplier',sNote:'test'});saveModal();await saved();assert(state.suppliers.length===1,'supplier create');
 switchView('supplier');click('open-transaction-modal');const supplierField=element('#fSupplier').closest('.field'),actionField=element('#fAction').closest('.field'),debitInput=element('#fDebit'),creditInput=element('#fCredit');if(matchMedia('(min-width:901px)').matches)assert(Math.abs(supplierField.getBoundingClientRect().top-actionField.getBoundingClientRect().top)<2,'supplier and action share the first modal row');assert(debitInput.closest('.supplier-money-field.is-debit')&&creditInput.closest('.supplier-money-field.is-credit'),'supplier amount fields expose debit/credit intent');assert(getComputedStyle(debitInput).color!==getComputedStyle(creditInput).color,'supplier debit and credit inputs use distinct colors');fill({fAction:'Order',fDebit:'100'});saveModal();await saved();assert(state.transactions.length===1&&supplierBalance(state.suppliers[0].id)===-100,'supplier transaction');
 openTransactionModal(state.transactions[0].id);fill({fDebit:'80'});saveModal();await saved();assert(supplierBalance(state.suppliers[0].id)===-80,'transaction edit');
 switchView('customers');click('open-debt-modal');fill({dName:'Flow customer',dAmount:'',dSupplied:'true'});saveModal();await saved();assert(state.customerDebts.length===1&&state.customerDebts[0].amount===0&&state.customerDebts[0].supplied===true,'blank debt create means zero');
 let debtAmountCell=element('[data-customer-bulk-id="'+state.customerDebts[0].id+'"] .customer-debt-amount');assert(debtAmountCell.classList.contains('is-supplied')&&!debtAmountCell.classList.contains('is-paid'),'open supplied debt amount is red state');
 openDebtModal(state.customerDebts[0].id);fill({dAmount:'-35'});saveModal();await saved();assert(state.customerDebts[0].amount===-35,'negative reverse debt edit');
 openDebtModal(state.customerDebts[0].id);fill({dPaid:'true',dInvoice:'true'});saveModal();await saved();assert(!!state.customerDebts[0].closedAt,'debt closed state');
 click('customer-filter-4');debtAmountCell=element('[data-customer-bulk-id="'+state.customerDebts[0].id+'"] .customer-debt-amount');assert(debtAmountCell.classList.contains('is-paid')&&!debtAmountCell.classList.contains('is-supplied'),'paid debt amount overrides supplied state in closed debts view');

 click('customer-filter');
 const addDebt=(name,amount,supplied=false)=>{
   click('open-debt-modal');fill({dName:name,dAmount:String(amount),dSupplied:String(supplied)});saveModal();
   return state.customerDebts.find(debt=>debt.customerName===name).id;
 };
 const regularDebt=addDebt('Regular debt',9000);
 const suppliedDebt=addDebt('Supplied debt',2000,true);
 const urgentDebt=addDebt('Urgent debt',1500);
 const largerUrgentDebt=addDebt('Larger urgent debt',3000);
 click('open-debt-modal');fill({dName:'Partly paid delivery',dAmount:'1750',dSupplied:'true',dPaid:'partial'});
 element('#dPaid').dispatchEvent(new Event('change',{bubbles:true}));fill({dAddPayment:'500'});saveModal();
 const partialDebt=state.customerDebts.find(debt=>debt.customerName==='Partly paid delivery').id;
 const debtRow=id=>element('.customer-table tbody [data-customer-bulk-id="'+id+'"]');
 const urgencyButton=id=>debtRow(id).querySelector('.customer-row-actions [data-action="open-debt-urgency"]');
 const debtOrder=()=>[...document.querySelectorAll('.customer-table tbody [data-customer-bulk-id]')].map(row=>row.dataset.customerBulkId);
 for(const [id,note]of [[urgentDebt,'Call <customer> & confirm'],[largerUrgentDebt,'Call today']]){
   assert(urgencyButton(id).getAttribute('aria-pressed')==='false','Unmarked debt shows an inactive urgency button');
   urgencyButton(id).click();
   assert(!document.querySelector('#modal [data-action="remove-debt-urgency"]'),'New urgency dialog offers confirmation');
   fill({debtUrgencyNote:note});saveModal();
 }
 assert(debtOrder().join(',')===[largerUrgentDebt,suppliedDebt,partialDebt,urgentDebt,regularDebt].join(','),'Urgent and supplied debts with a balance share one descending priority group');
 const urgentAmount=debtRow(urgentDebt).querySelector('.customer-debt-amount');
 const suppliedAmount=debtRow(suppliedDebt).querySelector('.customer-debt-amount');
 const partialAmount=debtRow(partialDebt).querySelector('.customer-debt-amount');
 assert(getComputedStyle(partialAmount).backgroundColor===getComputedStyle(suppliedAmount).backgroundColor&&partialAmount.querySelector('b').textContent.includes('1,250')&&debtRow(partialDebt).querySelector('.debt-partial-chip'),'Partly paid delivery has the supplied debt background and its own remaining balance and partial status');
 assert(urgentAmount.classList.contains('is-urgent')&&getComputedStyle(urgentAmount).backgroundColor===getComputedStyle(suppliedAmount).backgroundColor,'Urgent amount has the supplied unpaid red background');
 ctrlClick(partialAmount);ctrlClick(urgentAmount.querySelector('b'));
 assert(selectedAmount()===2750,'customer selection adds the displayed remaining debt and another amount');
 assert(urgencyButton(urgentDebt).getAttribute('aria-pressed')==='true','Urgency button stays pressed');
 element('.customer-debt-amount [data-action="open-debt-urgency"][data-click-arg0="'+urgentDebt+'"]').click();
 assert(element('#debtUrgencyNote').value==='Call <customer> & confirm','Amount warning opens the original urgency note');
 fill({debtUrgencyNote:'Follow up tomorrow'});saveModal();
 await mainStorageV2.commitPromise;
 assert((await mainStorageV2.recover()).state.customerDebts.find(debt=>debt.id===urgentDebt).urgency.note==='Follow up tomorrow','Edited urgency note survives journal recovery');
 urgencyButton(urgentDebt).click();
 assert(element('#debtUrgencyNote').value==='Follow up tomorrow','Action warning opens the same edited note');
 click('remove-debt-urgency');
 assert(debtOrder().join(',')===[largerUrgentDebt,suppliedDebt,partialDebt,regularDebt,urgentDebt].join(','),'Removing urgency restores the regular amount order');
 assert(urgencyButton(urgentDebt).getAttribute('aria-pressed')==='false'&&!debtRow(urgentDebt).querySelector('.customer-debt-urgent-indicator'),'Removing urgency clears both row indicators');
 await mainStorageV2.commitPromise;
 assert(!(await mainStorageV2.recover()).state.customerDebts.find(debt=>debt.id===urgentDebt).urgency,'Removed urgency stays removed after journal recovery');

 switchView('service');click('open-service-modal');fill({svcName:'Service customer',svcDesc:'Repair',svcOpened:'2026-08-27'});saveModal();await saved();assert(state.serviceCalls.length===1,'service create');
 const flag=element('[data-action="toggle-service-flag"][data-click-arg1="closed"]');flag.click();await saved();assert(state.serviceCalls[0].closed&&state.serviceCalls[0].closedAt,'service close');
 assert(!document.querySelector('[data-service-bulk-id]'),'closed service leaves active queue');
 element('[data-action="service-filter"][data-click-arg0="closed"]').click();element('[data-action="toggle-service-flag"][data-click-arg1="closed"]').click();await saved();assert(!state.serviceCalls[0].closed&&!state.serviceCalls[0].closedAt,'service reopen clears closure date');
 switchView('warehouse');click('open-inventory-item-modal-2');fill({invName:'Chair',invCategory:'Furniture',invOpening:'10'});saveModal();await saved();assert(state.inventoryItems.length===0,'opening requires a real warehouse');fill({invLocation:'מחסן קטן'});saveModal();await saved();const item=state.inventoryItems[0];assert(inventoryStats(item.id).onHand===10,'inventory opening');
 openInventoryEventModal(item.id,'order');fill({evQty:'4',evLocation:''});saveModal();await saved();assert(inventoryStats(item.id).incoming===0,'new order cannot silently enter unknown warehouse');fill({evLocation:'מחסן קטן'});saveModal();await saved();assert(inventoryStats(item.id).incoming===4,'incoming inventory');
 const incoming=state.inventoryEvents.find(x=>x.type==='order');receiveIncoming(incoming.id);fill({receiveQty:'2'});saveModal();await saved();assert(inventoryStats(item.id).onHand===12&&inventoryStats(item.id).incoming===2,'partial receipt');
 openInventoryEventModal(item.id,'reserve');fill({evQty:'3',evCustomer:'Reserved customer'});saveModal();await saved();assert(inventoryStats(item.id).available===9,'reservation');
 // One SKU can be split between warehouses, counted locally and picked up from its reservation location.
 openStockTransfer(item.id);fill({transferFrom:'מחסן קטן',transferTo:'מחסן גדול',transferQty:'5'});saveModal();await saved();
 let balances=inventoryLocationStatsData(state,item.id);assert(balances['מחסן קטן'].onHand===7&&balances['מחסן גדול'].onHand===5&&inventoryStats(item.id).onHand===12,'transfer preserves global stock');
 const wrongWarehouse={id:'WRONG-PICKUP',itemId:item.id,type:'reserve',quantity:6,location:'מחסן גדול',customerName:'Pickup guard'};state.inventoryEvents.push(wrongWarehouse);const originalAlert=window.alert;let pickupWarning='';try{window.alert=message=>{pickupWarning=message};await pickupReservation(wrongWarehouse.id)}finally{window.alert=originalAlert}assert(!!pickupWarning&&!wrongWarehouse.pickedAt,'pickup cannot use another warehouse stock');state.inventoryEvents=state.inventoryEvents.filter(e=>e.id!==wrongWarehouse.id);
 openStockTransfer(item.id,'מחסן קטן');fill({transferTo:'מקלט',transferQty:'5'});saveModal();await saved();assert(state.inventoryEvents.filter(e=>e.type==='transfer').length===1,'transfer cannot consume reserved stock');closeModal();
 openStockAdjustmentModal(item.id,'מחסן גדול');fill({adjQty:'4',adjNote:'Physical count'});assert(element('#adjPreview').textContent.includes('-1'),'count previews delta');saveModal();await saved();
 balances=inventoryLocationStatsData(state,item.id);assert(balances['מחסן גדול'].onHand===4&&balances['מחסן קטן'].onHand===7,'count affects only selected warehouse');
 openStockAdjustmentModal(item.id,'מחסן גדול');fill({adjQty:'3',adjNote:'Concurrent count'});
 state.inventoryEvents.push({id:'COUNT-RACE',itemId:item.id,type:'receive',quantity:1,location:'מחסן גדול'});
 // Model a concurrent edit as a durable operation so later indexes replay correctly.
 const raceWrite=mainStorageV2.persist(state,{operations:[{type:'put',collection:'inventoryEvents',id:'COUNT-RACE',mode:'insert',index:state.inventoryEvents.length-1}],surface:'test.workflow-race'});
 assert(raceWrite.handled,'concurrent inventory edit is journaled');await raceWrite.committed;
 saveModal();await saved();assert(inventoryLocationStatsData(state,item.id)['מחסן גדול'].onHand===5,'stale count requires renewed confirmation');
 saveModal();await saved();assert(inventoryLocationStatsData(state,item.id)['מחסן גדול'].onHand===3,'renewed count applies current delta');
 const reservation=state.inventoryEvents.find(e=>e.type==='reserve');const waitingPickup=pickupReservation(reservation.id);state.inventoryEvents=state.inventoryEvents.map(e=>e.id===reservation.id?{...e,quantity:4}:e);await acceptStyledConfirm();await waitingPickup;assert(!state.inventoryEvents.find(e=>e.id===reservation.id).pickedAt,'remote edit during confirmation must not pick up a stale reservation');state.inventoryEvents.find(e=>e.id===reservation.id).quantity=3;
 pickupReservation(reservation.id);await acceptStyledConfirm();await saved();assert(inventoryLocationStatsData(state,item.id)['מחסן קטן'].onHand===4&&inventoryStats(item.id).reserved===0,'pickup debits reservation warehouse');
 setWarehouseTab('stock');const grouping=element('[data-change="inventory-grouping"]');grouping.value='location';grouping.dispatchEvent(new Event('change',{bubbles:true}));assert(document.querySelectorAll('[data-stock-bulk-id="'+item.id+'"]').length===2,'item appears in each warehouse with its own balance');
 element('[data-change="inventory-location-filter"]').value='מחסן גדול';element('[data-change="inventory-location-filter"]').dispatchEvent(new Event('change',{bubbles:true}));assert(document.querySelectorAll('[data-stock-bulk-id="'+item.id+'"]').length===1&&element('[data-label="במחסן"]').textContent==='3','warehouse filter shows only local quantity');
 click('open-inventory-details');assert(element('#modal').textContent.includes('תנועות אחרונות'),'item detail is wired');click('inventory-item-history');assert(element('#warehouseSearchResults').textContent.includes('העברה בין מחסנים'),'transfer is visible in item audit');
 receiveIncoming(incoming.id);fill({receiveQty:'2',receiveLocation:'מקלט'});saveModal();await saved();assert(inventoryLocationStatsData(state,item.id)['מקלט'].onHand===2&&inventoryStats(item.id).incoming===0,'remaining receipt can go to a different warehouse');
 state.inventoryEvents.push({id:'MULTI-A',itemId:item.id,type:'order',quantity:2,location:'מחסן קטן'},{id:'MULTI-B',itemId:item.id,type:'order',quantity:2,location:'מחסן גדול'});openStockReceive(item.id,'מקלט');element('#modal [data-action="receive-incoming"]').click();assert(element('#receiveLocation').value==='מקלט','multi-order chooser retains selected destination');closeModal();state.inventoryEvents=state.inventoryEvents.filter(e=>!['MULTI-A','MULTI-B'].includes(e.id));
 setWarehouseTab('orders');click('open-warehouse-order-modal');fill({whName:'Warehouse customer',whDetails:'Bed'});saveModal();await saved();assert(state.warehouseOrders.length===1,'warehouse order');
 click('set-warehouse-order-status-2');await saved();assert(state.warehouseOrders[0].status==='ordered','warehouse status');
 switchView('kupa');element('[data-action="set-kupa-section"][data-click-arg0="checks"]').click();click('open-check-modal');fill({fName:'Shared customer'});const row=element('#checkSeriesRows .check-series-row');row.querySelector('[data-series-field="amount"]').value='110';
 for(const [part,value]of [['day','10'],['month','09'],['year','26']]){const e=row.querySelector('[data-date-part="'+part+'"]');e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new FocusEvent('blur'))}saveModal();await saved();assert(state.checks.length===1,'shared check create');
 const auto=state.checks[0];auto.status='הופקד - במעקב';auto.depositDate='2026-09-11';auto.bankMatch={phase:'deposited',eventId:'orders:deposited',transactionId:92,description:'הפק.שיק בסלולר',amount:110,date:'2026-09-11',checkIds:[auto.id],previousStatus:'בקופה',previousDepositDate:null};
 renderChecks();element('[data-action="review-check-bank"][data-click-arg2="accept"]').click();await saved();assert(auto.bankReview==='orders:deposited'&&auto.status==='הופקד - במעקב','Orders confirmation persists without clearing');
 openCheckModal(auto.id);fill({fNote:'preserve bank evidence'});saveModal();await saved();assert(state.checks[0].bankMatch.transactionId===92&&state.checks[0].depositDate==='2026-09-11','Editing a note preserves actual bank deposit date and link');
 openCheckModal(auto.id);fill({fStatus:'נפרע'});saveModal();await saved();assert(state.checks[0].depositDate==='2026-09-11','Orders status edit preserves the actual bank deposit date');
 const quiet=state.checks[0];quiet.bankMatch={...quiet.bankMatch,phase:'cleared',eventId:'orders:cleared',autoConfirmed:true};quiet.bankHistory=[{...auto.bankMatch,autoConfirmed:true,recordedAt:'2026-09-11T12:00:00Z'},{...quiet.bankMatch,recordedAt:'2026-09-16T12:00:00Z'}];

 kupaCloudReadState ||= {};kupaCloudReadState.bank ||= {};const imageBank=kupaCloudReadState.bank;const imageRole=quiet.account==='\u05d1\u05d9\u05ea\u05d9'?'home':'business',imageFeed=imageRole==='home'?'homeFeed':'feed',imageDate=new Date().toLocaleDateString('en-CA');quiet.bankMatch.accountRole=imageRole;quiet.bankMatch.accountKey='image-account';quiet.bankMatch.bankItem={checkNumber:'0007',amount:quiet.amount};imageBank[imageFeed]={accountNumber:'image-account',syncedAt:imageDate,balance:1000,transactions:[{id:String(quiet.bankMatch.transactionId),date:imageDate,amount:quiet.amount,description:'cheque deposit',checkDetails:{checkItems:[{checkNumber:'0007',amount:quiet.amount,imageFrontKey:'a'.repeat(64)}]}}]};
 renderChecks();const activity=element('.check-bank-activity');activity.querySelector('summary').click();assert(activity.open&&activity.querySelectorAll('.check-bank-activity-item').length===1&&activity.querySelectorAll('.check-bank-activity-timeline li').length===2,'Orders groups deposit and settlement history under one cheque');assert(document.querySelector('[data-action="view-orders-bank-cheque-image"]')?.dataset.clickArg1==='a'.repeat(64),'Check activity links the individually matched front image through the bank viewer');
 assert(!document.querySelector('.check-bank-review[role="status"]'),'Orders routine settlement is not an alert');
 quiet.bankHistory.push(...Array.from({length:30},(_,i)=>({...quiet.bankHistory[0],eventId:'older:'+i,phase:'cleared',recordedAt:'2026-08-01T12:00:00Z'})));renderChecks();
 element('.check-bank-activity > summary').click();assert(document.querySelectorAll('.check-bank-activity-item').length===1,'Many bank milestones for one cheque stay in one activity group');
 element('.check-bank-activity-item summary').click();assert(document.querySelectorAll('.check-bank-activity-timeline li').length===32,'Orders grouped cheque keeps its meaningful internal timeline');
 const originalCheckStatus=quiet.status;quiet.status='הופקד - במעקב';ui.checkTab='open';ui.checkSearchValue='';
 state.checks.push({...quiet,id:'future-total',name:'Future total only',amount:4230,status:'בקופה',bankMatch:undefined,bankHistory:[]});renderChecks();
 assert(Number(element('#checksGrandTotal b').textContent.replace(/[^\d.]/g,''))===4230,'All-tab total excludes deposited cheques: '+element('#checksGrandTotal').textContent+' '+JSON.stringify({tab:ui.checkTab,account:ui.checkAccount,year:ui.checkYear,rows:state.checks.map(c=>({id:c.id,status:c.status,amount:c.amount,account:c.account}))}));
 assert(document.querySelectorAll('[data-check-summary-status]').length===2,'Monthly summary separates deposited and future cheques');
 renderChecksSearch('Future total only');assert(Number(element('#checksGrandTotal b').textContent.replace(/[^\d.]/g,''))===4230,'Search preserves future-only total');
 renderChecksSearch('');state.checks=state.checks.filter(c=>c.id!=='future-total');renderChecks();
 const beforeRemoval=quiet.bankHistory.length;element('[data-click-arg2="remove"]').click();await saved();assert(state.checks[0].bankHistory.length<beforeRemoval&&state.checks.length===1,'Grouped notification removal retains the cheque: '+JSON.stringify({beforeRemoval,length:state.checks[0].bankHistory.length,requests:state.checks[0].bankHistoryDismiss}));
 assert(state.checks[0].bankHistoryDismiss.length>=30,'Orders grouped removal persists all visible cheque notification requests');
 quiet.status=originalCheckStatus;renderChecks();



 switchView('notes');click('add-sticky-note');const note=element('textarea');note.value='Workflow note';note.dispatchEvent(new Event('input',{bubbles:true}));await saved();assert(state.notes[0].content==='Workflow note','sticky note input');
 switchView('supplier');openTransactionModal(state.transactions[0].id);click('delete-transaction');await acceptStyledConfirm();await saved();assert(state.transactions.length===0,'delete transaction');
 await Promise.all([mainStorageV2.commitPromise,sharedChecksV2.commitPromise]);
 const savedMain=(await mainStorageV2.recover()).state;
 const savedShared=(await sharedChecksV2.recover()).state;
 assert(savedMain.suppliers.length===1&&savedMain.transactions.length===0,'actual offline Main V2 journal');
 assert(savedShared.checks.length===1,'actual offline Shared Checks V2 journal');
 assert(!localStorage.getItem('orders.management.state.v1'),'no V1 browser snapshot');
 assert(!localStorage.getItem('orders.shared.checks.pending.v1'),'no V1 Shared Checks outbox');
 return {suppliers:true,transactions:true,debts:true,service:true,inventory:true,partialReceipt:true,reservation:true,warehouse:true,checks:true,notes:true,delete:true};
"""
}
for label,flow in flows.items():
    with BrowserSession(ROOT/f'netunim-{label}/site',label+'-workflow') as browser:
        result=browser.evaluate('(async()=>{'+helpers+flow+'})()',timeout=60)
        print(label,json.dumps(result))
        assert result and all(result.values())
        errors=browser.drain_serious_errors()
        assert not errors, errors

notes_workbook_workflow()
shared_workbook_workflow()
service_workflow()
