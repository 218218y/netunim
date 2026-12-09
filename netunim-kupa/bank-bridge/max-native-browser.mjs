// @ts-nocheck
// Windows process boundary. The browser owns the initial navigation; CDP is
// attached only after the login document is visible in local target metadata.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeError } from './credit-value-codec.mjs';

const LOGIN_URL = 'https://www.max.co.il/login';
const LOGIN_ORIGIN = new URL(LOGIN_URL).origin;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const run = promisify(execFile);

function startupFailure() {
  return safeError('לא ניתן לפתוח חלון MAX מבודד או להתחבר אליו בבטחה.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR', {stage:'BrowserInit'});
}
function verificationFailure() {
  return safeError('MAX דורשת בדיקת אבטחה. יש להשלים אותה ידנית אם האתר מאפשר זאת.', 'CREDIT_LOGIN_VERIFICATION_REQUIRED', {stage:'LoginFlow',loginStep:'landing-readiness',loginState:'verification-challenge'});
}
function timeoutFailure() {
  return safeError('עמוד ההתחברות של MAX לא נטען בזמן.', 'CREDIT_LOGIN_TIMEOUT', {stage:'LoginFlow',loginStep:'landing-readiness',loginState:'unavailable'});
}

// Allocate a nonzero local port without a fixed public debugging address.
// The short release/spawn race is guarded by checking the actual listener PID.
async function allocatePort() {
  const server = createServer();
  try {
    await new Promise((resolve,reject) => {server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    return server.address().port;
  } finally { if(server.listening) await new Promise(resolve=>server.close(resolve)); }
}

// netstat output columns, not localized state labels, establish ownership.
// No non-loopback listener and no other process may own this port.
export function maxDebugListenerOwned(output,port,pid) {
  const listeners = String(output).split(/\r?\n/).map(line=>line.trim().split(/\s+/)).filter(parts=>
    parts[0]?.toUpperCase()==='TCP' && parts[1]?.endsWith(`:${port}`) && /^(?:0\.0\.0\.0|\[::\]):0$/.test(parts[2]||''));
  if(!listeners.length) return false;
  if(listeners.some(parts=>!['127.0.0.1','[::1]'].some(host=>parts[1]===`${host}:${port}`)||Number(parts.at(-1))!==pid)) throw startupFailure();
  return listeners.some(parts=>parts[1]===`127.0.0.1:${port}`);
}
async function ownsPort(port,pid) {
  const {stdout}=await run('netstat.exe',['-ano','-p','tcp'],{windowsHide:true,timeout:5000,maxBuffer:4*1024*1024});
  return maxDebugListenerOwned(stdout,port,pid);
}

function isLoginUrl(value) {
  try { const url=new URL(value);return url.origin===LOGIN_ORIGIN&&url.pathname.replace(/\/$/,'')==='/login'&&!url.searchParams.has('ssk'); }
  catch{return false;}
}
export function classifyMaxStartupTargets(targets) {
  if(!Array.isArray(targets)) return {state:'waiting'};
  const pages=targets.filter(target=>target?.type==='page');
  if(pages.length!==1) return {state:'waiting'};
  const target=pages[0];
  try {
    const url=new URL(target.url);
    if(url.origin!==LOGIN_ORIGIN) return {state:'waiting'};
    if(url.searchParams.get('ssk')==='botmanager_support') return {state:'challenge'};
    if(isLoginUrl(target.url)&&typeof target.id==='string'&&target.id&&typeof target.title==='string'&&target.title.trim()&&!/^(about:blank|(?:www\.)?max\.co\.il|https:\/\/www\.max\.co\.il\/login)$/i.test(target.title.trim()))
      return {state:'ready',id:target.id};
  }catch{/* Untrusted target metadata is not returned to diagnostics. */}
  return {state:'waiting'};
}

async function readDebug(port,resource) {
  const response=await fetch(`http://127.0.0.1:${port}/${resource}`,{redirect:'error',signal:AbortSignal.timeout(2000)});
  if(!response.ok) throw startupFailure();
  return response.json();
}
async function connectInstalled(endpoint) {
  const dependency='puppeteer', imported=await import(dependency);
  return (imported.default||imported).connect({browserWSEndpoint:endpoint,defaultViewport:null,protocolTimeout:10000});
}
function browserEndpoint(value,port) {
  try {
    const url=new URL(value?.webSocketDebuggerUrl);
    if(url.protocol==='ws:'&&url.hostname==='127.0.0.1'&&Number(url.port)===port&&!url.username&&!url.password&&!url.search&&!url.hash&&/^\/devtools\/browser\/[a-z0-9-]+$/i.test(url.pathname)) return url.href;
  }catch{}
  throw startupFailure();
}

// A per-attempt disposable browser, never the operator's everyday profile.
// Only the process we launched may own the debugger. No credential on CLI,
// no fingerprint overrides and no navigation/retry through CDP.
export async function openMaxNativeBrowser({browserPath,interactive=false,timeoutMs=interactive?120000:45000,clock=()=>performance.now(),sleep=delay,ports={}}) {
  const allocate=ports.allocatePort||allocatePort, makeProfile=ports.makeProfile||(()=>mkdtemp(join(tmpdir(),'netunim-max-'))),
    removeProfile=ports.removeProfile||(dir=>rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250})),
    start=ports.spawn||spawn, owns=ports.ownsPort||ownsPort, read=ports.readDebug||readDebug, connect=ports.connect||connectInstalled;
  let dir,child,browser,exited=false,closePromise;
  async function cleanup() {
    if(browser) {try {await browser.close();}catch{/* process ownership below remains authoritative */}}
    if(child&&!exited) {
      try {child.kill();}catch{}
      const deadline=clock()+5000;
      while(!exited&&clock()<deadline) await sleep(100);
      if(!exited) throw startupFailure();
    }
    if(dir) await removeProfile(dir);
  }
  const close=()=>closePromise||=cleanup();
  try {
    if(!browserPath) throw startupFailure();
    dir=await makeProfile();
    const port=await allocate();
    if(!Number.isInteger(port)||port<1024||port>65535) throw startupFailure();
    // Chromium's supported unified headless mode creates no visible window.
    // Only an explicitly requested manual verification may use a visible UI.
    child=start(browserPath,[`--remote-debugging-port=${port}`,'--remote-debugging-address=127.0.0.1',`--user-data-dir=${dir}`,'--no-first-run','--no-default-browser-check',...(!interactive?['--headless']:[]),LOGIN_URL],{stdio:'ignore',windowsHide:!interactive,shell:false});
    child.once('error',()=>{exited=true;});child.once('exit',()=>{exited=true;});
    const deadline=clock()+timeoutMs;
    let readyId='',readyAt=0,challenge=false;
    while(clock()<deadline) {
      if(exited||!child.pid) throw startupFailure();
      if(await owns(port,child.pid)) {
        let targets;
        try {targets=await read(port,'json/list');} catch { /* a local target can still be starting */ }
        const state=classifyMaxStartupTargets(targets);
        challenge=state.state==='challenge';
        if(challenge&&!interactive) throw verificationFailure();
        if(state.state==='ready') {
          if(readyId!==state.id) {readyId=state.id;readyAt=clock();}
          else if(clock()-readyAt>=3000) {
            if(exited||!await owns(port,child.pid)) throw startupFailure();
            const endpoint=browserEndpoint(await read(port,'json/version'),port);
            if(exited||!await owns(port,child.pid)) throw startupFailure();
            // Metadata polling did not start a DevTools session. Attach once.
            browser=await connect(endpoint);
            const pages=await browser.pages();
            if(pages.length!==1||!isLoginUrl(pages[0].url())) throw startupFailure();
            return {page:pages[0],close};
          }
        } else {readyId='';readyAt=0;}
      }
      await sleep(500);
    }
    if(challenge) throw verificationFailure();
    throw timeoutFailure();
  } catch(error) {
    try{await close();}catch{/* never export local paths or process output */}
    if(String(error?.code||'').startsWith('CREDIT_')) throw error;
    throw startupFailure();
  }
}
