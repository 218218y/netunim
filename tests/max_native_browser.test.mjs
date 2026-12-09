import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {classifyMaxStartupTargets,maxDebugListenerOwned,openMaxNativeBrowser} from '../netunim-kupa/bank-bridge/max-native-browser.mjs';

const url='https://www.max.co.il/login', target={type:'page',id:'target-one',url,title:'כניסה לאזור האישי'};
const challenge={...target,url:'https://www.max.co.il/verification?ssk=botmanager_support&private=secret'};
const port=49152,pid=1234,endpoint=`ws://127.0.0.1:${port}/devtools/browser/browser-id`;
function fixture({targets=()=>[target],owns=()=>true,version=endpoint,pageUrl=url,connectError=false,interactive=false}={}) {
  let now=0;
  const calls=[],child=new EventEmitter();child.pid=pid;
  child.kill=()=>{calls.push(['kill']);child.emit('exit',0);return true;};
  const page={url:()=>pageUrl};
  const browser={pages:async()=>[page],close:async()=>{calls.push(['close']);child.emit('exit',0);}};
  const options={browserPath:'chrome.exe',interactive,timeoutMs:7000,clock:()=>now,sleep:async ms=>{now+=ms;},ports:{
    allocatePort:async()=>port,makeProfile:async()=>{calls.push(['profile']);return 'isolated-profile';},
    removeProfile:async dir=>{calls.push(['remove',dir]);},spawn:(exe,args,opts)=>{calls.push(['spawn',exe,args,opts]);return child;},
    ownsPort:async(p,id)=>{assert.equal(p,port);assert.equal(id,pid);return owns(now);},
    readDebug:async(p,resource)=>{assert.equal(p,port);calls.push([resource,now]);return resource==='json/list'?targets(now):{webSocketDebuggerUrl:version};},
    connect:async value=>{calls.push(['connect',now,value]);if(connectError)throw Error('private endpoint');return browser;}
  }};
  return {calls,options,page};
}

test('only a unique official MAX login target with a rendered title qualifies; challenge is separate',()=>{
  assert.deepEqual(classifyMaxStartupTargets([target]),{state:'ready',id:target.id});
  assert.deepEqual(classifyMaxStartupTargets([challenge]),{state:'challenge'});
  for(const pages of [null,[],[target,target],[{...target,title:'www.max.co.il'}],[{...target,title:''}],[{...target,url:'https://www.max.co.il.evil.invalid/login'}],[{...target,url:'https://www.max.co.il/login-other'}],[{...target,url:'https://www.max.co.il/homepage/personal'}]]) assert.deepEqual(classifyMaxStartupTargets(pages),{state:'waiting'});
});
test('debug listener must be loopback and belong to the exact browser PID',()=>{
  assert.equal(maxDebugListenerOwned(`TCP 127.0.0.1:${port} 0.0.0.0:0 LISTENING ${pid}`,port,pid),true);
  assert.equal(maxDebugListenerOwned(`TCP 127.0.0.1:${port} 127.0.0.1:59999 ESTABLISHED ${pid}`,port,pid),false);
  assert.equal(maxDebugListenerOwned('',port,pid),false);
  for(const row of [`TCP 0.0.0.0:${port} 0.0.0.0:0 LISTENING ${pid}`,`TCP 127.0.0.1:${port} 0.0.0.0:0 LISTENING 9999`]) assert.throws(()=>maxDebugListenerOwned(row,port,pid),{code:'CREDIT_CONNECTOR_COMPATIBILITY_ERROR'});
});
test('browser loads the official URL before the only attachment and cleans up its own profile exactly once',async()=>{
  const f=fixture({targets:now=>now<1000?[{...target,title:'www.max.co.il'}]:[target]});
  const session=await openMaxNativeBrowser(f.options);
  assert.equal(session.page,f.page);
  const [,exe,args,opts]=f.calls.find(row=>row[0]==='spawn');
  assert.equal(exe,'chrome.exe');assert.equal(args.at(-1),url);assert.ok(args.includes('--user-data-dir=isolated-profile'));assert.ok(args.includes(`--remote-debugging-port=${port}`));assert.ok(args.includes('--remote-debugging-address=127.0.0.1'));
  assert.equal(opts.shell,false);assert.equal(opts.windowsHide,true);assert.equal(args.filter(arg=>arg==='--headless').length,1);assert.ok(!args.some(arg=>/AutomationControlled|disable-web-security/.test(arg)));
  assert.deepEqual(f.calls.filter(row=>row[0]==='connect'),[['connect',4000,endpoint]]);
  await session.close();await session.close();
  assert.deepEqual(f.calls.filter(row=>['close','kill','remove'].includes(row[0])),[['close'],['remove','isolated-profile']]);
});
test('unattended challenge never attaches or retries; diagnostic can wait for user-completed verification',async()=>{
  const automatic=fixture({targets:()=>[challenge]});
  await assert.rejects(openMaxNativeBrowser(automatic.options),e=>e.code==='CREDIT_LOGIN_VERIFICATION_REQUIRED'&&e.loginState==='verification-challenge'&&!e.message.includes('secret'));
  assert.equal(automatic.calls.filter(row=>row[0]==='connect').length,0);
  assert.equal(automatic.calls.filter(row=>row[0]==='spawn').length,1);
  assert.deepEqual(automatic.calls.slice(-2),[['kill'],['remove','isolated-profile']]);
  const diagnostic=fixture({interactive:true,targets:now=>now<1500?[challenge]:[target]});
  const session=await openMaxNativeBrowser(diagnostic.options);
  const [,,args,opts]=diagnostic.calls.find(row=>row[0]==='spawn');
  assert.equal(opts.windowsHide,false);assert.ok(!args.some(arg=>arg.startsWith('--headless')));
  assert.deepEqual(diagnostic.calls.filter(row=>row[0]==='connect'),[['connect',4500,endpoint]]);await session.close();
  const unresolved=fixture({interactive:true,targets:()=>[challenge]});
  await assert.rejects(openMaxNativeBrowser(unresolved.options),{code:'CREDIT_LOGIN_VERIFICATION_REQUIRED'});
  assert.equal(unresolved.calls.filter(row=>row[0]==='connect').length,0);
});
test('metadata changes reset the readiness timer; no target means a bounded timeout and cleanup',async()=>{
  const changed=fixture({targets:now=>now<2500?[target]:[{...target,id:'different'}]});
  const session=await openMaxNativeBrowser(changed.options);assert.deepEqual(changed.calls.filter(row=>row[0]==='connect'),[['connect',5500,endpoint]]);await session.close();
  const missing=fixture({targets:()=>[]});await assert.rejects(openMaxNativeBrowser(missing.options),{code:'CREDIT_LOGIN_TIMEOUT'});assert.deepEqual(missing.calls.slice(-2),[['kill'],['remove','isolated-profile']]);
});
test('an unsafe websocket URL, failed attachment, or foreign page fails closed and cleans up',async()=>{
  for(const options of [{version:'ws://example.invalid:49152/devtools/browser/a'},{connectError:true},{pageUrl:'https://example.invalid/login'}]) {
    const f=fixture(options);await assert.rejects(openMaxNativeBrowser(f.options),e=>e.code==='CREDIT_CONNECTOR_COMPATIBILITY_ERROR'&&!e.message.includes('private'));
    assert.deepEqual(f.calls.at(-1),['remove','isolated-profile']);
    assert.equal(f.calls.filter(row=>row[0]==='spawn').length,1);
  }
});
