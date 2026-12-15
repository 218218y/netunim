import test from 'node:test';
import assert from 'node:assert/strict';
import {bankWarningItems} from '../netunim-orders/site/assets/js/domains/bank/alerts.js';
import {normalizeBankFeed} from '../netunim-orders/site/assets/js/domains/finance/bank-feed.js';
import {createUiAlertCenter} from '../netunim-orders/site/assets/js/ui/alert-center.js';
import {normalizeHapoalimTransaction} from '../netunim-kupa/bank-bridge/hapoalim-transaction-model.mjs';
import {createOrdersBankArchiveReadout} from '../netunim-orders/site/assets/js/domains/finance/bank-archive-readout.js';
import {bankArchiveTargets,bankArchiveSourceRows,projectBankArchiveFeed} from '../netunim-orders/site/assets/js/domains/finance/bank-archive-model.js';

// Synthetic bank data with the reported event/ value-date ordering and changed
// movement reference. No real account or cheque identifiers are needed.
const item={bankNumber:'20',branchNumber:'123',accountNumber:'456789',checkNumber:'1000001',amount:1000};
const other={...item,checkNumber:'1000002'};
const base={currency:'ILS',status:'completed',presenceState:'present',alertAcknowledgements:{}};
function movement(archiveId,day,description,kind,items=[item],extra={}){
  const debit=kind==='returned';
  return {...base,archiveId,date:`2026-12-${day}T12:00:00.000Z`,processedDate:'2026-12-11T12:00:00.000Z',
    description,bankReference:String(archiveId+9000),amount:items.reduce((sum,x)=>sum+x.amount,0)*(debit?-1:1),
    cheque:kind==='deposit',checkDetails:{kind,checkCount:items.length,checkNumbers:items.map(x=>x.checkNumber),checkItems:items,warning:''},...extra};
}
const deposit=movement(1,'11','הפק.שיק בסלולר','deposit');
const returned=movement(2,'13','החזרת שיק','returned',[item],{messageHeadline:'סיבת החזרה:',messageDetail:'· ההיסב אינו תקין'});
const redeposit=movement(3,'14','הפקדת שיק חוזר','returned_credit');
function feed(transactions){return normalizeBankFeed({accountNumber:'fixture-account',balance:1000,syncedAt:'2026-12-15T12:00:00Z',transactions})}
function warningIds(rows,home=[]){return bankWarningItems({feed:feed(rows),homeFeed:feed(home)}).map(x=>x.id)}

test('completed redeposit closes the old active warning regardless of changed reference or value date',()=>{
  assert.deepEqual(warningIds([returned,deposit]),['bank_returned_cheque:2']);
  assert.deepEqual(warningIds([redeposit,returned,deposit]),[]);
  const bank={feed:feed([redeposit,returned,deposit])};
  const center=createUiAlertCenter({model:{state:{checks:[]}},financeSnapshot:()=>({bank,bankAlertsReady:true})});
  assert.equal(center.currentAlerts().length,0);
  assert.equal(bank.feed.transactions.length,3,'history is not deleted');
  assert.deepEqual(bank.feed.transactions.find(x=>x.archiveId===2).alertAcknowledgements,{},'no fake acknowledgement');
});

test('legacy archived kind and zero padding do not prevent a verified redeposit',()=>{
  const padded={...item,bankNumber:'020',branchNumber:'00123',accountNumber:'000456789',checkNumber:'01000001'};
  const legacy=movement(3,'14','הפקדת שיק חוזר','deposit',[padded]);
  assert.deepEqual(warningIds([returned,legacy]),[]);
  for(const description of ['הצ. שיק חוזר-נט','הפקדת צ׳ק חוזר','הפקדת שיקים חוזרים']){
    assert.deepEqual(warningIds([returned,{...redeposit,description}]),[]);
  }
});

test('a later return opens a new warning; every redeposit is consumed only once',()=>{
  const returnedAgain=movement(4,'15','החזרת שיק','returned');
  const redepositAgain=movement(5,'16','הפקדת שיק חוזר','returned_credit');
  assert.deepEqual(warningIds([returnedAgain,redeposit,returned]),['bank_returned_cheque:4']);
  assert.deepEqual(warningIds([redepositAgain,returned,returnedAgain,redeposit]),[]);
  assert.deepEqual(warningIds([returnedAgain,returned,redepositAgain]),['bank_returned_cheque:4','bank_returned_cheque:2']);
  assert.deepEqual(warningIds([{...returned,alertAcknowledgements:{returned_cheque:'2026-12-13T13:00:00Z'}},redeposit,returnedAgain]),['bank_returned_cheque:4']);
});

test('no automatic resolution from a different account, amount, cheque, date or uncertain bank evidence',()=>{
  const cases=[
    {...redeposit,presenceState:'missing'}, {...redeposit,presenceState:'unknown'}, {...redeposit,status:'pending'},
    {...redeposit,date:'2026-12-12T12:00:00Z'}, {...redeposit,date:returned.date}, {...redeposit,date:null},
    {...redeposit,currency:'USD'}, {...redeposit,amount:-1000}, {...redeposit,archiveId:null},
    {...redeposit,description:'העברה',memo:'הפקדת שיק חוזר'}, {...redeposit,description:'הפקדת שיק רגילה'},
    {...redeposit,checkDetails:null}, {...redeposit,checkDetails:{...redeposit.checkDetails,warning:'פרטים חלקיים'}},
    {...redeposit,checkDetails:{...redeposit.checkDetails,checkCount:2}},
    {...redeposit,checkDetails:{...redeposit.checkDetails,checkNumbers:['999']}},
    {...redeposit,checkDetails:{...redeposit.checkDetails,kind:'returned'}},
    {...redeposit,amount:2000},
    ...['bankNumber','branchNumber','accountNumber','checkNumber'].flatMap(key=>[
      movement(3,'14','הפקדת שיק חוזר','returned_credit',[{...item,[key]:'999'}]),
      movement(3,'14','הפקדת שיק חוזר','returned_credit',[{...item,[key]:''}]),
    ]),
    movement(3,'14','הפקדת שיק חוזר','returned_credit',[{...item,amount:1000.01}]),
    movement(3,'14','הפקדת שיק חוזר','returned_credit',[item,item]),
  ];
  for(const candidate of cases){assert.ok(warningIds([returned,candidate]).includes('bank_returned_cheque:2'),JSON.stringify(candidate));}
  assert.deepEqual(warningIds([returned],[redeposit]),['bank_returned_cheque:2']);
  assert.deepEqual(warningIds([{...returned,presenceState:'missing'},redeposit]),['bank_returned_cheque:2','bank_missing:2']);
});

test('batch returns require every cheque to be resolved, and independent warnings survive',()=>{
  const batch=movement(6,'13','החזרת שיקים','returned',[item,other]);
  const second=movement(7,'15','הפקדת שיק חוזר','returned_credit',[other]);
  const unrelated=movement(8,'13','החזרת שיק','returned',[{...item,accountNumber:'99999'}]);
  const missing={...deposit,archiveId:9,presenceState:'missing'};
  assert.deepEqual(warningIds([batch,redeposit]),['bank_returned_cheque:6']);
  assert.deepEqual(warningIds([batch,redeposit,second,unrelated,missing]),['bank_returned_cheque:8','bank_missing:9']);
});

test('a correction to the current archive reopens a previously resolved alert',()=>{
  const bank={feed:feed([returned,redeposit])};
  assert.deepEqual(bankWarningItems(bank),[]);
  bank.feed=feed([returned,{...redeposit,presenceState:'missing'}]);
  assert.deepEqual(bankWarningItems(bank).map(x=>x.id),['bank_returned_cheque:2','bank_missing:3']);
});


test('Bridge event-date, structured details and direction survive authoritative archive hydration and refresh the cached alert center',async()=>{
  const fromBridge=(row,direction,eventDate,serial)=>({
    ...normalizeHapoalimTransaction({eventActivityTypeCode:direction,eventAmount:Math.abs(row.amount),eventDate,valueDate:20261211,
      serialNumber:serial,referenceNumber:row.bankReference,activityDescription:row.description,
      netunimAdditionalDetails:row.checkDetails}),archiveId:row.archiveId,presenceState:'present',alertAcknowledgements:{},
  });
  const initial=fromBridge(deposit,1,20261211,101),debit=fromBridge(returned,2,20261213,102),credit=fromBridge(redeposit,1,20261214,103);
  assert.equal(credit.checkDetails.kind,'returned_credit');
  assert.equal(credit.cheque,false,'the bridge deliberately distinguishes redeposit from an ordinary cheque credit');
  let bank={feed:feed([initial,debit])},archiveRows=[initial,debit],revision=0;
  const archive=createOrdersBankArchiveReadout({authority:{captureRead:()=>()=>{}},
    sources:{targets:()=>bankArchiveTargets(bank),rows:()=>bankArchiveSourceRows(bank)},
    reads:{transactions:async()=>archiveRows,snapshot:async()=>null},
    access:{authenticated:()=>true,online:()=>true},revision:{touch:()=>revision++},report:(_role,error)=>{throw error}});
  const center=createUiAlertCenter({model:{state:{checks:[]}},alertsRevision:()=>revision,
    financeSnapshot:()=>({bank:{feed:projectBankArchiveFeed(archive,'business',bank.feed)},bankAlertsReady:archive.queries.ready()})});
  assert.equal(center.currentAlerts().length,0,'inline data is not authoritative');
  await archive.runtime.ensure();
  assert.deepEqual(center.currentAlerts().map(x=>x.id),['bank_returned_cheque:2']);
  archiveRows=[credit,debit,initial];
  bank={feed:{...bank.feed,syncedAt:'2026-12-15T12:05:00Z'}};revision++;
  await archive.runtime.ensure();
  assert.equal(center.currentAlerts().length,0,'the newer bank archive invalidates the old warning');
  assert.equal(projectBankArchiveFeed(archive,'business',bank.feed).transactions.length,3);
});


test('an incomplete intervening return cannot make a different debit silently disappear',()=>{
  const incomplete=movement(10,'14','החזרת שיק','returned',[{...item,accountNumber:''}]);
  const later={...redeposit,date:'2026-12-15T12:00:00Z'};
  assert.deepEqual(warningIds([returned,incomplete,later]),['bank_returned_cheque:10','bank_returned_cheque:2']);
  const unrelated=movement(10,'14','החזרת שיק','returned',[{...other,accountNumber:''}]);
  assert.deepEqual(warningIds([returned,unrelated,later]),['bank_returned_cheque:10']);
  const noDetails={...incomplete,checkDetails:null};
  assert.deepEqual(warningIds([returned,noDetails,later]),['bank_returned_cheque:10','bank_returned_cheque:2']);
});
