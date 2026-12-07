import test from 'node:test';
import assert from 'node:assert/strict';
import {createKupaConnectivityRuntime} from '../netunim-kupa/site/assets/js/connectivity.js';
import {createOrdersConnectivityRuntime} from '../netunim-orders/site/assets/js/connectivity.js';
import {createOrdersFinanceAutomation} from '../netunim-orders/site/assets/js/domains/finance/automation.js';
import {createFinanceOperationScope} from '../shared/finance-fence.js';
import {createFinanceBridgeIntegration} from '../netunim-orders/site/assets/js/integrations/bank-bridge.js';

function environment(){
  const listeners=new Map(),jobs=new Map();let next=0;
  const target={
    addEventListener(name,fn){const entries=listeners.get(name)||[];entries.push(fn);listeners.set(name,entries)},
    removeEventListener(name,fn){listeners.set(name,(listeners.get(name)||[]).filter(value=>value!==fn))},
  };
  return {
    environment:{window:{...target},document:{...target,hidden:false},navigator:{onLine:true}},
    timers:{setTimeout(fn,ms){const id=++next;jobs.set(id,{fn,ms});return id},clearTimeout(id){jobs.delete(id)}},
    jobs,
    async flush(){
      for(let i=0;i<20;i++){
        const entry=[...jobs.entries()].find(([,job])=>job.ms===0);
        if(!entry)break;
        jobs.delete(entry[0]);entry[1].fn();
        await Promise.resolve();await Promise.resolve();
      }
    },
    async signal(name){for(const fn of listeners.get(name)||[])fn();await Promise.resolve()},
  };
}

test('Kupa initial online browser arms bank after hydration without requiring an online or visibility event',async()=>{
  const f=environment(),calls=[];
  let ready=false;
  const runtime=createKupaConnectivityRuntime({
    access:{primary:()=>true,blocked:()=>!ready},
    cloud:{connected:()=>ready,resumeAfterReconnect:async()=>{},cloudPoll:async()=>{}},
    bank:{startAutoSync:()=>calls.push('bank'),stopAutoSync:()=>calls.push('bank-stop')},
    credit:{startAutoSync:()=>calls.push('credit'),stopAutoSync:()=>calls.push('credit-stop')},
    status:{setSaveStatus:()=>{},setCloudHeaderStatus:()=>{}},
    environment:f.environment,timers:f.timers,
  });
  runtime.start();
  assert.equal(runtime.resumeStartup(),false);
  await f.flush();assert.deepEqual(calls,[]);
  ready=true;
  assert.equal(runtime.resumeStartup(),true);
  await f.flush();assert.deepEqual(calls,['bank','credit']);
  runtime.dispose();assert.equal(f.jobs.size,0);
});

test('Orders startup recovery arms finance after hydration without waiting for a browser event',async()=>{
  const f=environment(),calls=[];
  let ready=false;
  const runtime=createOrdersConnectivityRuntime({
    access:{primary:()=>true,blocked:()=>!ready,authenticated:()=>ready},
    cloud:{enabled:()=>ready,resumeAfterReconnect:async()=>{}},
    checks:{pollSharedChecks:async()=>{}},
    finance:{startAutoSync:()=>calls.push('start'),resumeAutoSync:()=>calls.push('resume'),stopAutoSync:()=>calls.push('stop')},
    morning:{recoverPendingMorningOperation:async()=>{}},
    status:{startupDomainLocked:()=>!ready,setCloud:()=>{}},
    environment:f.environment,timers:f.timers,
  });
  runtime.start();
  runtime.resumeStartup();await f.flush();assert.deepEqual(calls,[]);
  ready=true;
  runtime.resumeStartup();await f.flush();assert.deepEqual(calls,['resume']);
  runtime.dispose();assert.equal(f.jobs.size,0);
});

test('Orders startup recovery preserves the epoch and pending automatic bank timer',async()=>{
  const f=environment(),calls=[];
  const scheduler=createOrdersFinanceAutomation({
    access:{primary:()=>true,authenticated:()=>true,online:()=>true,busy:()=>false,capture:()=>()=>{}},
    preferences:{getBridgeToken:()=> 'paired',bankAutoEnabled:()=>true,creditAutoEnabled:()=>true,creditAutoMode:()=> 'smart',bankAttemptDelayMs:()=>0,creditAttemptDelayMs:()=>0},
    readLastSyncAt:()=>null,
    commands:{bank:async()=>calls.push('bank'),credit:async()=>calls.push('credit')},
    timers:f.timers,
  });
  scheduler.startAutoSync();
  const epoch=scheduler.currentEpoch(),jobs=[...f.jobs.keys()];
  scheduler.resumeAutoSync();
  assert.equal(scheduler.currentEpoch(),epoch);
  assert.deepEqual([...f.jobs.keys()],jobs);
  scheduler.stopAutoSync();assert.equal(f.jobs.size,0);
});

test('Orders startup recovery re-arms only missing finance wakeups without invalidating another owner',()=>{
  const f=environment();let ready=false;
  const scheduler=createOrdersFinanceAutomation({
    access:{primary:()=>true,authenticated:()=>ready,online:()=>true,busy:()=>false,capture:()=>()=>{}},
    preferences:{getBridgeToken:()=> 'paired',bankAutoEnabled:()=>true,creditAutoEnabled:()=>true,creditAutoMode:()=> 'smart'},
    readLastSyncAt:()=>null,
    commands:{bank:async()=>true,credit:async()=>true},timers:f.timers,
  });
  scheduler.startAutoSync();assert.equal(f.jobs.size,0);
  const epoch=scheduler.currentEpoch();
  ready=true;scheduler.resumeAutoSync();
  assert.equal(scheduler.currentEpoch(),epoch);assert.equal(f.jobs.size,2);
  scheduler.stopAutoSync();assert.equal(f.jobs.size,0);
});

test('Kupa successful new pairing re-arms a stopped bank scheduler without navigation',async()=>{
  const {createKupaBankControllerFixture}=await import('./kupa_bank_controller_fixture.mjs');
  const f=environment(),bankJobs=f.jobs;
  let token='';
  const controller=createKupaBankControllerFixture({
    model:{state:{bank:{bankSyncAt:'2020-01-01T00:00:00Z'},checks:[]}},
    session:{backendReady:true,connectionMode:'supabase'},
    operationScope:{capture:()=>()=>{},captureRead:()=>()=>{}},
    autoScope:()=> 'account:test',
    bridge:{getBridgeToken:()=>token,setBridgeToken:value=>{token=value},autoEnabled:()=>true,
      autoAttemptDelayMs:()=>0,markAutoAttempt:()=>{},status:async()=>({bridgeVersion:74,configured:true})},
    saveState:async()=>true,sharedChecksObservedSequence:()=>0,
    render:()=>{},toast:()=>{},effects:{saveJson:()=>{}},timers:f.timers,
  });
  controller.startAutoSync();assert.equal(bankJobs.size,0);
  assert.equal(await controller.saveBankBridgeToken('paired'),true);
  assert.equal(bankJobs.size,1);
  assert.equal([...bankJobs.values()][0].ms,300);
  controller.stopAutoSync();
  assert.equal(bankJobs.size,0);
  controller.runtime.dispose();
});

// A browser wakeup must only arm missing timers. Restarting the finance owner
// invalidates its epoch and falsely aborts work that already entered the bank.
for(const kind of ['bank','credit'])test(`Orders browser wakeups do not revoke an already-admitted ${kind} refresh`,async()=>{
  const f=environment();
  let admit, release;
  const entered=new Promise(resolve=>{admit=resolve});
  const pending=new Promise(resolve=>{release=resolve});
  let current;
  const scheduler=createOrdersFinanceAutomation({
    access:{primary:()=>true,authenticated:()=>true,online:()=>true,busy:()=>false,capture:()=>()=>{}},
    preferences:{getBridgeToken:()=> 'paired',bankAutoEnabled:()=>kind==='bank',creditAutoEnabled:()=>kind==='credit',creditAutoMode:()=> 'smart'},
    readLastSyncAt:()=>null,
    commands:{[kind]:async({isCurrent})=>{current=isCurrent;admit();await pending;return isCurrent()},[kind==='bank'?'credit':'bank']:async()=>assert.fail('disabled resource')},
    timers:f.timers,
  });
  const connectivity=createOrdersConnectivityRuntime({
    access:{primary:()=>true,blocked:()=>false,authenticated:()=>true},
    cloud:{enabled:()=>false,resumeAfterReconnect:async()=>{}},
    checks:{pollSharedChecks:async()=>{}},
    finance:{resumeAutoSync:()=>scheduler.resumeAutoSync(),stopAutoSync:()=>scheduler.stopAutoSync()},
    morning:{recoverPendingMorningOperation:async()=>{}},
    status:{startupDomainLocked:()=>false,setCloud:()=>{}},
    environment:f.environment,timers:f.timers,
  });
  try{
    connectivity.start();
    scheduler.startAutoSync();
    const timer=[...f.jobs.entries()].find(([,job])=>job.ms>=1000&&job.ms<=1500);
    assert.ok(timer,`automatic ${kind} wakeup scheduled`);
    f.jobs.delete(timer[0]);timer[1].fn();
    await entered;
    const activeEpoch=scheduler.currentEpoch();
    assert.equal(current(),true);
    await f.signal('online');await f.flush();
    assert.equal(scheduler.currentEpoch(),activeEpoch,'online event must not revoke started operation');
    assert.equal(current(),true);
    await f.signal('visibilitychange');await f.flush();
    assert.equal(scheduler.currentEpoch(),activeEpoch,'foreground event must not revoke started operation');
    assert.equal(current(),true);
  }finally{release?.();connectivity.dispose()}
});

test('Orders repeated startup and browser wakeups preserve four-hour bank and daily credit deadlines',async t=>{
  const f=environment(),now=Date.parse('2026-10-21T06:00:00Z'),hour=60*60*1000;
  t.mock.method(Date,'now',()=>now);
  const scheduler=createOrdersFinanceAutomation({
    access:{primary:()=>true,authenticated:()=>true,online:()=>true,busy:()=>false,capture:()=>()=>{}},
    preferences:{getBridgeToken:()=> 'paired',bankAutoEnabled:()=>true,creditAutoEnabled:()=>true,creditAutoMode:()=> 'smart'},
    readLastSyncAt:()=>new Date(now-hour).toISOString(),
    commands:{bank:async()=>assert.fail('bank is still fresh'),credit:async()=>assert.fail('credit is still fresh')},
    timers:f.timers,
  });
  const connectivity=createOrdersConnectivityRuntime({
    access:{primary:()=>true,blocked:()=>false,authenticated:()=>true},
    cloud:{enabled:()=>false,resumeAfterReconnect:async()=>{}},checks:{pollSharedChecks:async()=>{}},
    finance:{resumeAutoSync:()=>scheduler.resumeAutoSync(),stopAutoSync:()=>scheduler.stopAutoSync()},
    morning:{recoverPendingMorningOperation:async()=>{}},status:{startupDomainLocked:()=>false,setCloud:()=>{}},
    environment:f.environment,timers:f.timers,
  });
  try{
    connectivity.start();scheduler.startAutoSync();
    const epoch=scheduler.currentEpoch(),scheduled=[...f.jobs.entries()];
    assert.deepEqual(scheduled.map(([,job])=>job.ms),[60_000,23*hour+250]);
    for(let i=0;i<3;i++){
      connectivity.resumeStartup();await f.flush();
      await f.signal('online');await f.flush();
      await f.signal('visibilitychange');await f.flush();
      assert.equal(scheduler.currentEpoch(),epoch);
      assert.deepEqual([...f.jobs.entries()].filter(([,job])=>job.ms>=1000),scheduled);
    }
  }finally{connectivity.dispose()}
  assert.equal(f.jobs.size,0);
});

test('Orders resumed bank scheduling honors a persisted failure cooldown after reopening',async t=>{
  const f=environment(),now=Date.parse('2026-10-21T06:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const values=new Map([
    ['netunim_kupa_bank_bridge_token_v1','paired'],
    ['netunim_orders_bank_auto_attempt_v1',String(now-15*60*1000)],
    ['netunim_orders_credit_auto_daily_v1','0'],
  ]);
  const preferences=createFinanceBridgeIntegration({platform:{
    preferences:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)},
    clock:{now:()=>now},timers:f.timers,createAbortController:()=>new AbortController(),fetchRequest:()=>assert.fail('cooldown must prevent provider entry'),
  }});
  const scheduler=createOrdersFinanceAutomation({
    access:{primary:()=>true,authenticated:()=>true,online:()=>true,busy:()=>false,capture:()=>()=>{}},
    preferences,readLastSyncAt:()=>null,
    commands:{bank:async()=>assert.fail('bank retry is not due'),credit:async()=>assert.fail('credit is disabled')},timers:f.timers,
  });
  try{
    scheduler.stopAutoSync();scheduler.resumeAutoSync();
    const epoch=scheduler.currentEpoch(),scheduled=[...f.jobs.entries()];
    assert.equal(scheduled.length,1);
    assert.equal(scheduled[0][1].ms,60_000);
    for(let i=0;i<3;i++){
      scheduler.resumeAutoSync();
      assert.equal(scheduler.currentEpoch(),epoch);
      assert.deepEqual([...f.jobs.entries()],scheduled);
    }
    assert.equal(await scheduler.maybeAutoRefreshBank(),false);
    assert.deepEqual([...f.jobs.values()].map(job=>job.ms),[60_000]);
    assert.equal(values.get('netunim_orders_bank_auto_attempt_v1'),String(now-15*60*1000));
  }finally{scheduler.stopAutoSync()}
  assert.equal(f.jobs.size,0);
});

test('Orders bank resumes an overdue shared refresh at 06:37 and never enters on an early or stale timer',async t=>{
  const f=environment();let now=Date.parse('2026-12-06T23:57:00+02:00'),stamp='2026-12-06T22:57:00+02:00',retry=0,calls=0;
  t.mock.method(Date,'now',()=>now);
  const scheduler=createOrdersFinanceAutomation({
    access:{primary:()=>true,authenticated:()=>true,online:()=>true,busy:()=>false,capture:()=>()=>{}},
    preferences:{getBridgeToken:()=> 'paired',bankAutoEnabled:()=>true,creditAutoEnabled:()=>false,creditAutoMode:()=> 'smart',bankAttemptDelayMs:()=>Math.max(0,retry-now)},
    readLastSyncAt:()=>stamp,commands:{bank:async()=>{calls++;return true},credit:async()=>assert.fail('disabled')},timers:f.timers,
  });
  const fire=async()=>{const [id,job]=[...f.jobs.entries()][0];f.jobs.delete(id);job.fn();await Promise.resolve();await Promise.resolve()};
  try{
    scheduler.startAutoSync();assert.equal([...f.jobs.values()][0].ms,60_000);
    now+=60_000;await fire();assert.equal(calls,0);
    const [oldId,oldJob]=[...f.jobs.entries()][0],epoch=scheduler.currentEpoch();
    now=Date.parse('2026-12-07T06:37:00+02:00');scheduler.resumeAutoSync();
    assert.equal(scheduler.currentEpoch(),epoch);assert.equal([...f.jobs.values()][0].ms,1000);assert.ok(!f.jobs.has(oldId));
    oldJob.fn();assert.equal(calls,0);await fire();assert.equal(calls,1);
    // A manual scan on the other computer is adopted before the next wakeup.
    stamp=new Date(now).toISOString();await fire();assert.equal(calls,1);
    now+=4*3600_000;retry=now+45*60_000;await fire();assert.equal(calls,1);
    now=retry;scheduler.resumeAutoSync();await fire();assert.equal(calls,2);
    // A backward correction before delivery cannot trigger an early bank scan.
    stamp=new Date(now-2*3600_000).toISOString();now-=3600_000;
    await fire();assert.equal(calls,2);
  }finally{scheduler.stopAutoSync()}
});

// Real scope receipts: a temporary read-only admission never borrows a
// replacement account, and no provider or persisted attempt starts while waiting.
for(const replacement of [false,true])test(`Orders temporary Finance verification ${replacement?'rejects a replacement account':'recovers without reopening'}`,async t=>{
  const f=environment(),now=Date.parse('2026-12-07T06:37:00+02:00');t.mock.method(Date,'now',()=>now);
  let pending=true,owner='A',calls=0;
  const scope=createFinanceOperationScope({readAccess:()=>({connectionMode:'supabase',storageOwner:owner,account:{owner,epoch:1},readable:true,writable:!pending})});
  const scheduler=createOrdersFinanceAutomation({
    access:{primary:()=>true,authenticated:()=>true,online:()=>true,busy:()=>false,capture:scope.capture,capturePending:()=>pending?scope.captureRead():null},
    preferences:{getBridgeToken:()=> 'paired',bankAutoEnabled:()=>true,creditAutoEnabled:()=>true,creditAutoMode:()=> 'smart'},
    readLastSyncAt:kind=>kind==='bank'?'2026-12-06T22:57:00+02:00':new Date(now).toISOString(),
    commands:{bank:async()=>{calls++;return true},credit:async()=>assert.fail('fresh credit must not start from a waiting timer')},timers:f.timers,
  });
  const fire=async()=>{const batch=[...f.jobs.entries()];for(const [id,job] of batch){if(!f.jobs.delete(id))continue;job.fn();await Promise.resolve();await Promise.resolve()}};
  try{scheduler.startAutoSync();assert.equal(f.jobs.size,2);const epoch=scheduler.currentEpoch();
    assert.equal(scheduler.allowed('bank'),false);await fire();assert.equal(calls,0);assert.equal(f.jobs.size,2);
    pending=false;if(replacement)owner='B';await fire();
    assert.equal(calls,replacement?0:1);assert.equal(f.jobs.size,replacement?0:2);
    if(!replacement)assert.equal(scheduler.currentEpoch(),epoch);
  }finally{scheduler.stopAutoSync()}
});
