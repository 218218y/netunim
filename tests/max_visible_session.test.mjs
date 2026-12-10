import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createMaxVisibleSession, createMaxNativeSession, loginMaxVisiblePage, observeMaxVisiblePage, MAX_VISIBLE_LOGIN_TIMEOUT_MS } from '../netunim-kupa/bank-bridge/max-visible-session.mjs';
import { MaxAdapter } from '../netunim-kupa/bank-bridge/max-adapter.mjs';
import { createCreditProviderAdapter } from '../netunim-kupa/bank-bridge/credit-adapter-factory.mjs';
import { creditProviderFixture, creditProfile } from './bank_provider_fixture.mjs';
import { sanitizeCreditDiagnosticEvent } from '../netunim-kupa/bank-bridge/credit-diagnostic-model.mjs';

const issuer = 'https://www.max.co.il';
const formSelector = '#login-password.tab-pane.active app-user-login-form';
const landingSelector = '.personal-area > a.go-to-personal-area';
const captchaSelector = 'iframe[src*="hcaptcha.com"], iframe[src*="hcaptcha.net"]';
const credentials = {username:'synthetic-user', password:' synthetic secret '};

// Execute the actual in-page functions against a small DOM boundary. No real
// issuer, credentials, browser fingerprint modifications, or CAPTCHA service.
function fixture({start='instructions', afterSubmit='authenticated', onSleep=()=>{}, onClick, initialUrl='about:blank', launchError, setupError, initialStatus=200}={}) {
  let state = start, elapsed = 0, sleeps = 0, responseListener, closed = false, launchOptions, instructions;
  const calls = {launch:0,close:0,fill:0,click:0,reads:[],setup:0,newPage:0,controls:[]};
  const frame = {};
  class HTMLElement {
    disabled = false;
    getBoundingClientRect(){return {width:100,height:20};}
    matches(){return this.disabled;}
    click(){calls.click++;if(onClick)onClick();state=afterSubmit;}
  }
  class HTMLInputElement extends HTMLElement {
    readOnly = false;
    #value = '';
    constructor(type){super();this.type=type;}
    get value(){return this.#value;}
    set value(v){calls.fill++;this.#value=v;}
    dispatchEvent(){return true;}
  }
  const user = new HTMLInputElement('text'), pass = new HTMLInputElement('password'), button = new HTMLElement(), form = new HTMLElement();
  form.querySelector = selector => ({'#user-name':user,'#password':pass,'.general-button.send-me-code':button})[selector] || null;
  const loginControls = Object.fromEntries([['landing',landingSelector,'private'],['private','.login-link#private','password-tab'],['password-tab','#login-password-link','form']].map(([from,selector,to])=>{
    const element=new HTMLElement();element.click=()=>{calls.controls.push(selector);state=to;};return [from,{selector,element}];
  }));
  const document = {
    querySelectorAll(selector){
      if ((state==='form'||state==='foreign-form') && [formSelector,'#user-name','#password'].includes(selector)) return [form];
      if(state==='landing' && selector===landingSelector) return [form];
      if(state==='challenge' && selector===captchaSelector) return [form];
      if(state==='invalid' && selector==='#popupWrongDetails') return [form];
      if(state==='provider-error' && selector==='#popupCardHoldersLoginError') return [form];
      return [];
    },
    querySelector(selector){return (state==='form'||state==='foreign-form') && selector===formSelector ? form : loginControls[state]?.selector===selector?loginControls[state].element:null;}
  };
  const urls={instructions:initialUrl,landing:`${issuer}/login`,form:`${issuer}/login`,challenge:`${issuer}/7f7c01e221604f25/?ssk=botmanager_support&secret=private`,authenticated:`${issuer}/homepage/personal`,insurance:`${issuer}/insurance/personal`,invalid:`${issuer}/login`,expired:`${issuer}/renew-password`,'provider-error':`${issuer}/login`,'foreign-form':'https://example.invalid/login','foreign-auth':'https://example.invalid/homepage/personal',challengeWithForm:`${issuer}/login?ssk=botmanager_support`};
  const page={
    url:()=>urls[state]||`${issuer}/login`,
    isClosed:()=>closed,
    mainFrame:()=>frame,
    on(event,listener){assert.equal(event,'response');responseListener=listener;},
    async setContent(html){calls.setup++;instructions=html;if(setupError)throw setupError;},
    async evaluate(fn,...args){
      if(args.length===1 && typeof args[0]==='string'){
        assert.ok(state==='authenticated'||state==='insurance','data requests are permitted only after authentication');
        calls.reads.push(args[0]);
        let data={result:[]};
        if(args[0].includes('getHomePageData'))data={Result:{UserCards:{Cards:[{Last4Digits:'0042',CreditLimit:5000,OpenToBuy:4500}]}}};
        if(args[0].includes('getTransactionsAndGraphs'))data={result:{transactions:[]}};
        return {status:200,body:JSON.stringify(data),retryAfter:''};
      }
      return runInNewContext(`(${fn.toString()})(...args)`,{args,URL,location:new URL(page.url()),document,HTMLElement,HTMLInputElement,Event,performance:{getEntriesByType:()=>[{responseStatus:initialStatus}]},getComputedStyle:()=>({display:'block',visibility:'visible'})});
    },
  };
  const browser={pages:async()=>[page],newPage:async()=>{calls.newPage++;return page;},close:async()=>{calls.close++;closed=true;}};
  const options={browserPath:'synthetic-browser.exe',label:'<profile & label>',clock:()=>elapsed,sleep:async ms=>{elapsed+=ms;onSleep(++sleeps,controls);},timeoutMs:4000,launchBrowser:async given=>{calls.launch++;launchOptions=given;if(launchError)throw launchError;return browser;}};
  const controls={page,browser,calls,options,user,pass,button,setState:value=>{state=value;},close:()=>{closed=true;},emitResponse:(status,{url=`${issuer}/login?private=secret`,navigation=true,sameFrame=true,retryAfter=''}={})=>responseListener?.({status:()=>status,url:()=>url,request:()=>({isNavigationRequest:()=>navigation}),frame:()=>sameFrame?frame:{},headers:()=>({'retry-after':retryAfter})}),instructions:()=>instructions,launchOptions:()=>launchOptions};
  return controls;
}
const open = async f => {const session=createMaxVisibleSession(f.options);await session.initialize();return session;};

test('visible MAX waits for user navigation and verification, then submits the configured identity once on the same page',async()=>{
  const f=fixture({onSleep:(n,c)=>{if(n===1)c.setState('challenge');if(n===3)c.setState('landing');if(n===4)c.setState('form');}});
  const session=await open(f);
  try {
    assert.equal(session.page,f.page);
    assert.match(f.instructions(),/https:\/\/www\.max\.co\.il\/login/);
    assert.match(f.instructions(),/&lt;profile &amp; label&gt;/);
    assert.doesNotMatch(f.instructions(),/synthetic-user|synthetic secret|<profile/);
    assert.equal(f.launchOptions().headless,false);
    assert.equal(f.launchOptions().pipe,true);
    assert.equal(f.launchOptions().args.some(arg=>/remote-debugging|user-data-dir|disable-web-security|AutomationControlled/.test(arg)),false);
    assert.equal(MAX_VISIBLE_LOGIN_TIMEOUT_MS,120_000);
    assert.deepEqual(await session.login(credentials),{success:true});
    assert.equal(f.calls.fill,2);assert.equal(f.calls.click,1);
    assert.equal(f.user.value,credentials.username);assert.equal(f.pass.value,credentials.password);
    assert.deepEqual(f.calls.reads,[]);
    assert.equal(f.calls.close,0,'the data adapter still owns the authenticated page');
  } finally {await session.terminate();await session.terminate();}
  assert.equal(f.calls.close,1);
});

test('uncompleted challenge is reported without credentials or data requests',async()=>{
  const f=fixture({start:'challenge'}),session=await open(f);
  try {await assert.rejects(session.login(credentials),e=>e.code==='CREDIT_LOGIN_VERIFICATION_REQUIRED'&&e.loginState==='verification-challenge'&&!/secret|https:/.test(e.message));}
  finally {await session.terminate();}
  assert.equal(f.calls.fill,0);assert.equal(f.calls.click,0);assert.deepEqual(f.calls.reads,[]);
});

test('foreign origin cannot be treated as MAX or receive credentials',async()=>{
  const f=fixture({start:'foreign-form'});
  assert.equal(await observeMaxVisiblePage(f.page),'unavailable');
  await assert.rejects(loginMaxVisiblePage(f.page,credentials,f.options),{code:'CREDIT_LOGIN_TIMEOUT'});
  assert.equal(f.calls.fill,0);assert.equal(f.calls.click,0);
});

test('a personal area reached before submission is not accepted as the configured account',async()=>{
  const f=fixture({start:'authenticated'});
  await assert.rejects(loginMaxVisiblePage(f.page,credentials,f.options),e=>e.code==='CREDIT_LOGIN_UI_UNAVAILABLE'&&e.loginState==='authenticated-session');
  assert.equal(f.calls.click,0);
});

test('challenge, wrong password, password change, and provider error remain distinct',async()=>{
  for(const [afterSubmit,errorType] of [['invalid','INVALID_PASSWORD'],['expired','CHANGE_PASSWORD'],['provider-error','GENERAL_ERROR']]){
    const f=fixture({start:'form',afterSubmit});
    assert.deepEqual(await loginMaxVisiblePage(f.page,credentials,f.options),{success:false,errorType});
    assert.equal(f.calls.click,1);
  }
  const f=fixture({start:'form',afterSubmit:'challenge',onSleep:(n,c)=>{if(n===4)c.setState('insurance');}});
  assert.deepEqual(await loginMaxVisiblePage(f.page,credentials,f.options),{success:true});
  assert.equal(f.calls.click,1);
});

test('a pending or disabled form never sends credentials repeatedly',async()=>{
  const f=fixture({start:'form',afterSubmit:'form'});
  await assert.rejects(loginMaxVisiblePage(f.page,credentials,f.options),e=>e.code==='CREDIT_LOGIN_TIMEOUT'&&e.loginStep==='post-submit-navigation');
  assert.equal(f.calls.click,1);assert.equal(f.calls.fill,2);
  const g=fixture({start:'form'});g.button.disabled=true;
  await assert.rejects(loginMaxVisiblePage(g.page,credentials,g.options),{code:'CREDIT_LOGIN_TIMEOUT'});
  assert.equal(g.calls.click,0);assert.equal(g.calls.fill,2);
});

test('ambiguous submission is never retried or accepted as success',async()=>{
  const f=fixture({start:'form',onClick:()=>{throw Error('Execution context was destroyed');}});
  await assert.rejects(loginMaxVisiblePage(f.page,credentials,f.options),{code:'CREDIT_LOGIN_UI_UNAVAILABLE'});
  assert.equal(f.calls.click,1);
});

test('closed window and startup failure clean up only their own browser',async()=>{
  const f=fixture({onSleep:(_n,c)=>c.close()}),session=await open(f);
  try {await assert.rejects(session.login(credentials),{code:'CREDIT_LOGIN_TIMEOUT'});}finally{await session.terminate();}
  assert.equal(f.calls.close,1);
  const g=fixture({setupError:Error('sensitive startup details')}),failed=createMaxVisibleSession(g.options);
  await assert.rejects(failed.initialize(),e=>e.code==='CREDIT_CONNECTOR_COMPATIBILITY_ERROR'&&!e.message.includes('sensitive'));
  await failed.terminate();assert.equal(g.calls.close,1);assert.equal(failed.page,undefined);
});

test('explicit main-frame issuer HTTP failures stop the attempt, and unrelated responses do not',async()=>{
  for(const [status,code] of [[403,'CREDIT_AUTOMATION_BLOCKED'],[429,'CREDIT_PROVIDER_RATE_LIMITED'],[503,'CREDIT_PROVIDER_HTTP_ERROR']]){
    const f=fixture({start:'form'}),session=await open(f);
    try {
      f.emitResponse(status,{url:'https://other.invalid/login'});f.emitResponse(status,{sameFrame:false});f.emitResponse(status,{navigation:false});
      f.emitResponse(status,{retryAfter:'120'});
      await assert.rejects(session.login(credentials),e=>e.code===code&&e.httpStatus===status&&e.stage==='LoginPage'&&!/private|secret/.test(e.message));
      assert.equal(f.calls.fill,0);assert.equal(f.calls.click,0);
    }finally{await session.terminate();}
  }
  const g=fixture({start:'form'}),session=await open(g);
  try{g.emitResponse(429,{sameFrame:false});g.emitResponse(403,{navigation:false});g.emitResponse(403,{url:'https://other.invalid'});assert.deepEqual(await session.login(credentials),{success:true});}finally{await session.terminate();}
});

test('actual adapter hands the authenticated page to the unchanged data owner and closes each profile separately',async()=>{
  const windows=[],events=[];
  const profiles=[creditProfile('max-one'),creditProfile('max-two')];
  const provider=creditProviderFixture({sessions:{scrape:(profile,opts)=>{
    assert.equal(opts.interactive,true);
    const f=fixture({onSleep:(n,c)=>{if(n===1)c.setState('form');}});windows.push(f);
    return new MaxAdapter({profile,interactive:true,companyId:'max',browserPath:'synthetic-browser.exe',now:()=>new Date('2026-12-09T11:00:00Z'),
      createScraper:()=>{throw Error('silent scraper must not be constructed in visible mode');},createVisibleSession:options=>createMaxVisibleSession({...f.options,...options}),onDiagnostic:event=>events.push(event)}).scrape();
  }}});
  const result=await provider.scrape(profiles,{interactive:true});
  assert.equal(result.coreSuccessCount,2);assert.equal(result.errors.length,0);assert.equal(windows.length,2);
  assert.ok(windows.every(f=>f.calls.click===1&&f.calls.close===1&&f.calls.reads.length>2));
  assert.equal(windows[0].user.value,'max-one');assert.equal(windows[1].user.value,'max-two');
  assert.ok(events.some(e=>String(e.connectorVersion).endsWith('+visible-page-v1')));
  assert.doesNotMatch(JSON.stringify(events.map(sanitizeCreditDiagnosticEvent)),/exact synthetic credit secret/);
});


test('an explicitly injected native MAX session retains the caller-owned page and ordinary controls',async()=>{
  const f=fixture({start:'landing'}), events=[];
  let optionsSeen;
  const adapter=createCreditProviderAdapter({profile:creditProfile('native-max'),CompanyTypes:{max:'max'},browserPath:'chrome.exe',now:()=>new Date('2026-12-09T11:00:00Z'),
    createScraper:()=>{throw Error('upstream browser must not be constructed');},maxLoginSession:options=>{optionsSeen=options;return createMaxNativeSession({...options,clock:f.options.clock,sleep:f.options.sleep,timeoutMs:4000,openBrowser:async()=>({page:f.page,close:()=>f.browser.close()})});},onDiagnostic:event=>events.push(event)});
  const result=await adapter.scrape();assert.equal(result.coreComplete,true);assert.equal(optionsSeen.interactive,false);
  assert.deepEqual(f.calls.controls,[landingSelector,'.login-link#private','#login-password-link']);
  assert.equal(f.calls.click,1);assert.equal(f.calls.close,1);assert.equal(f.calls.setup,0);assert.equal(f.calls.launch,0);assert.ok(f.calls.reads.length>2);
  assert.ok(events.some(e=>e.browserMode==='headless'&&sanitizeCreditDiagnosticEvent(e).connectorVersion.endsWith('native-page-v2')));
  assert.ok(events.every(e=>e.browserMode==='headless'));
});

test('an explicitly injected native MAX session preserves the requested presentation for every sync scope',async()=>{
  for(const syncMode of ['quick','forecast','recovery']){
    for(const interactive of [false,true]){
      const f=fixture({start:'form'}),events=[];
      let optionsSeen;
      const adapter=createCreditProviderAdapter({profile:creditProfile('native-max'),CompanyTypes:{max:'max'},browserPath:'chrome.exe',syncMode,interactive,now:()=>new Date('2026-12-09T11:00:00Z'),
        createScraper:()=>{throw Error('unexpected fallback browser');},maxLoginSession:options=>{optionsSeen=options;return createMaxNativeSession({...options,clock:f.options.clock,sleep:f.options.sleep,timeoutMs:4000,openBrowser:async()=>({page:f.page,close:()=>f.browser.close()})});},onDiagnostic:event=>events.push(event)});
      const result=await adapter.scrape();
      assert.equal(result.coreComplete,true);
      assert.equal(optionsSeen.interactive,interactive);
      assert.ok(events.length>0);
      assert.ok(events.every(event=>event.browserMode===(interactive?'headed':'headless')));
      assert.equal(f.calls.click,1);
      assert.equal(f.calls.close,1);
    }
  }
});

test('native initial HTTP rejection is retained, and no credentials or data are read',async()=>{
  for(const [initialStatus,code] of [[403,'CREDIT_AUTOMATION_BLOCKED'],[429,'CREDIT_PROVIDER_RATE_LIMITED'],[503,'CREDIT_PROVIDER_HTTP_ERROR']]){
    const f=fixture({start:'form',initialStatus}),session=createMaxNativeSession({browserPath:'chrome.exe',interactive:false,openBrowser:async()=>({page:f.page,close:()=>f.browser.close()})});
    await assert.rejects(session.initialize(),e=>e.code===code&&e.httpStatus===initialStatus);await session.terminate();
    assert.equal(f.calls.click,0);assert.equal(f.calls.fill,0);assert.equal(f.calls.close,1);assert.deepEqual(f.calls.reads,[]);
  }
});

test('native automatic login stops at a post-attachment challenge; diagnostic waits for user',async()=>{
  const f=fixture({start:'challenge'}),g=fixture({start:'challenge',onSleep:(n,c)=>{if(n===2)c.setState('form');}});
  for(const [item,interactive] of [[f,false],[g,true]]){
    const session=createMaxNativeSession({browserPath:'chrome.exe',interactive,clock:item.options.clock,sleep:item.options.sleep,timeoutMs:4000,openBrowser:async()=>({page:item.page,close:()=>item.browser.close()})});
    await session.initialize();
    try {if(interactive)assert.deepEqual(await session.login(credentials),{success:true});else await assert.rejects(session.login(credentials),{code:'CREDIT_LOGIN_VERIFICATION_REQUIRED'});}finally{await session.terminate();}
    assert.equal(item.calls.click,interactive?1:0);assert.equal(item.calls.close,1);
  }
});

test('production MAX automatic scopes use exactly one upstream headless session and authenticated API reads',async()=>{
  for(const syncMode of ['quick','forecast','recovery']){
    const f=fixture({start:'instructions'}),events=[],calls=[];
    const adapter=createCreditProviderAdapter({profile:creditProfile('upstream-max','max'),CompanyTypes:{max:'max'},browserPath:'chrome.exe',syncMode,now:()=>new Date('2026-12-09T11:00:00Z'),
      createScraper:options=>{
        calls.push('create');
        assert.equal(options.companyId,'max');assert.equal(options.showBrowser,false);
        assert.equal(options.navigationRetryCount,0);assert.equal(options.executablePath,'chrome.exe');
        return {page:f.page,initialize:async()=>{calls.push('initialize');},login:async()=>{calls.push('login');f.setState('authenticated');return {success:true};},terminate:async success=>{calls.push(['terminate',success]);await f.browser.close();}};
      },onDiagnostic:event=>events.push(event)});
    const result=await adapter.scrape();
    assert.equal(result.coreComplete,true);assert.equal(result.accounts[0].accountNumber,'0042');
    assert.deepEqual(calls,['create','initialize','login',['terminate',true]]);
    assert.equal(f.calls.close,1);assert.equal(f.calls.click,0);assert.equal(f.calls.fill,0);
    assert.ok(f.calls.reads.length>2);
    assert.ok(f.calls.reads.every(url=>new URL(url).origin==='https://onlinelcapi.max.co.il'));
    assert.ok(events.every(event=>event.browserMode==='headless'&&event.connectorVersion.endsWith('upstream-login-6.13.2')));
  }
});

test('production MAX automatic failure cannot open the manual verification window or publish data',async()=>{
  let created=0,terminated=0;
  const adapter=createCreditProviderAdapter({profile:creditProfile('upstream-max','max'),CompanyTypes:{max:'max'},browserPath:'chrome.exe',
    createScraper:options=>{
      created++;assert.equal(options.showBrowser,false);
      return {initialize:async()=>{},login:async()=>{throw new Error('Max API login request failed (403)');},page:{evaluate:async()=>{assert.fail('unexpected page inspection or data request');}},terminate:async success=>{assert.equal(success,false);terminated++;}};
    }});
  await assert.rejects(adapter.scrape(),{code:'CREDIT_AUTOMATION_BLOCKED',httpStatus:403});
  assert.equal(created,1);assert.equal(terminated,1);
});
