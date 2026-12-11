import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeCreditSyncResult as kupa,normalizeCreditSync as normalizeKupa} from '../netunim-kupa/site/assets/js/domains/credit/sync-feed.js';
import {mergeCreditSyncResult as orders,normalizeCreditSync as normalizeOrders} from '../netunim-orders/site/assets/js/domains/finance/credit-feed.js';

const oldAt='2026-12-09T08:00:00Z',newAt='2026-12-11T08:00:00Z';
const row={id:'private-issuer-id',type:'normal',status:'completed',date:'2026-12-08T00:00:00Z',transactionDate:'2026-12-08T00:00:00Z',transactionTime:'13:24',description:'private-merchant-name',originalAmount:-157.5,originalCurrency:'ILS',chargedAmount:-157.5,chargedCurrency:'ILS',processedDate:'2027-01-10T00:00:00Z'};
const month=(month,transactions,at=newAt)=>({month,tier:'core',fetchStatus:'success',fetchedAt:at,transactions});
const installment={...row,id:'installment',description:'Synthetic installment',type:'installments',installments:{number:2,total:3},originalAmount:-60,chargedAmount:-20};
const input=(months,pending=[],at=newAt,correlationId='current')=>({syncedAt:at,correlationId,profiles:[{profileId:'P',provider:'max',syncedAt:at,attemptedAt:at,coreComplete:true,accounts:[{accountNumber:'0042',months,pendingStatus:'success',pendingTransactions:pending}]}]});
for(const [name,merge,normalize] of [['kupa',kupa,normalizeKupa],['orders',orders,normalizeOrders]]){
  const start=(rows=[row,installment])=>merge({cardMappings:{'P:0042':{included:true}}},input([month('2027-01',rows,oldAt)],[],oldAt,'original'));
  const check=(before,after,expected)=>{
    assert.equal(after.profiles[0].coreComplete,false);
    assert.equal(after.profiles[0].syncedAt,before.profiles[0].syncedAt);
    assert.deepEqual(after.profiles[0].accounts[0].months[0].transactions,before.profiles[0].accounts[0].months[0].transactions);
    assert.equal(after.errors[0].code,'CREDIT_HISTORICAL_MONTH_REGRESSION');
    const msg=after.errors[0].message;
    for(const fragment of expected)assert.ok(msg.includes(fragment),msg);
    for(const value of ['private-issuer-id','private-merchant-name','157.5'])assert.ok(!msg.includes(value),msg);
    assert.equal(normalize(JSON.parse(JSON.stringify(after))).errors[0].message,msg);
  };
  test(`${name}: distinguishes an apparent transfer across the December/January boundary without authorizing it`,()=>{
    const before=start();
    const after=merge(before,input([month('2026-12',[{...row,processedDate:'2026-12-10T00:00:00Z'}]),month('2027-01',[installment])]));
    check(before,after,['מוגנות: 2','התקבלו: 1','ללא התאמה: 1','בחודש אחר: 1','תאריך חיוב']);
    assert.equal(after.profiles[0].accounts[0].months.length,1);
  });
  test(`${name}: identifies a pending candidate rather than treating the approval as proof of a deletion`,()=>{
    const before=start(),after=merge(before,input([month('2027-01',[installment])],[{...row,id:'',status:'pending',processedDate:null,chargedAmount:null}]));
    check(before,after,['ממתינות: 1','מצב/סוג','מזהה']);
  });
  test(`${name}: distinguishes source-field changes, true absence and ambiguity`,()=>{
    const before=start();
    check(before,merge(before,input([month('2027-01',[installment,{...row,transactionTime:'14:24'}])])),['באותו חודש: 1','שעת רכישה']);
    check(before,merge(before,input([month('2027-01',[installment])])),['לא נמצאו: 1']);
    check(before,merge(before,input([month('2027-01',[installment,{...row,transactionTime:'14:24'},{...row,transactionTime:'15:24'}])])),['עמומות: 1']);
  });
  test(`${name}: exact retained matches cannot also count as candidates for another occurrence`,()=>{
    const before=start([row,{...row,transactionTime:'14:24'}]);
    check(before,merge(before,input([month('2027-01',[row])])),['מוגנות: 2','לא נמצאו: 1']);
  });
  test(`${name}: an unrelated refresh retains the previous diagnostic and its correlation`,()=>{
    const before=start(),blocked=merge(before,input([month('2027-01',[installment])]));
    const after=merge(blocked,{syncedAt:newAt,correlationId:'unrelated',profiles:[],errors:[]});
    assert.equal(after.errors[0].message,blocked.errors[0].message);
    assert.equal(after.errors[0].correlationId,'current');
    const recovered=merge(after,input([month('2027-01',[row,installment])]));
    assert.equal(recovered.errors.length,0);
    assert.equal(recovered.profiles[0].coreComplete,true);
  });
}
