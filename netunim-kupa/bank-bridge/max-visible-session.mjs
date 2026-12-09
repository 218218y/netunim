// @ts-check
import { safeError, text } from './credit-value-codec.mjs';
import { classifyCreditHttpResponse } from './credit-http-policy.mjs';
import { openMaxNativeBrowser } from './max-native-browser.mjs';

const MAX_ORIGIN = 'https://www.max.co.il';
const MAX_LOGIN_URL = `${MAX_ORIGIN}/login`;
export const MAX_VISIBLE_LOGIN_TIMEOUT_MS = 120_000;

/**
 * @typedef {{url:()=>string,status:()=>number,headers:()=>Record<string,string>,frame:()=>unknown,request:()=>{isNavigationRequest:()=>boolean}}} NavigationResponse
 * @typedef {import('./credit-http.mjs').CreditPage & {setContent:(html:string)=>Promise<unknown>,isClosed:()=>boolean,url:()=>string,mainFrame:()=>unknown,on:(event:'response',listener:(response:NavigationResponse)=>void)=>unknown}} VisiblePage
 * @typedef {{pages:()=>Promise<VisiblePage[]>,newPage:()=>Promise<VisiblePage>,close:()=>Promise<unknown>}} VisibleBrowser
 * @typedef {{headless:false,pipe:true,executablePath:string,timeout:number,protocolTimeout:number,args:string[]}} LaunchOptions
 * @typedef {(options:LaunchOptions)=>Promise<VisibleBrowser>} LaunchBrowser
 * @typedef {{browserPath?:string,label?:string,launchBrowser?:LaunchBrowser,clock?:()=>number,sleep?:(ms:number)=>Promise<void>,timeoutMs?:number}} VisibleOptions
 * @typedef {'unavailable'|'verification-challenge'|'landing-ready'|'login-form'|'authenticated-session'|'invalid-password-route'|'change-password-route'|'provider-error'} LoginState
 */

/** @param {LaunchOptions} options @returns {Promise<VisibleBrowser>} */
async function launchInstalledBrowser(options) {
  // Load the pinned runtime lazily so unattended and other provider flows are unchanged.
  const dependency = 'puppeteer';
  const imported = await import(dependency);
  return (imported.default || imported).launch(options);
}

/** @param {string} value */
function escapeHtml(value) {
  return value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c] || c));
}

/** @param {string} label */
function instructions(label) {
  return `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>Netunim — אימות MAX</title><style>body{font:18px system-ui,sans-serif;max-width:660px;margin:64px auto;padding:24px;line-height:1.7}a{display:inline-block;padding:12px 22px;background:#124b92;color:white;border-radius:8px}h1{font-size:26px}</style><h1>אימות MAX — ${escapeHtml(label)}</h1><p>יש לפתוח את אתר MAX בחלון זה, להשלים בדיקת אבטחה אם תוצג ולבחור כניסה באמצעות סיסמה. אין צורך להקליד את הפרטים השמורים: המחבר ימלא אותם כשהטופס הרשמי יהיה זמין.</p><p>אין לעבור לחשבון אחר או לפתוח כרטיסייה חדשה במהלך הסנכרון.</p><p><a href="${MAX_LOGIN_URL}">פתיחת אתר MAX הרשמי</a></p><p>אם האתר אינו מאפשר כניסה, הסנכרון ייפסק והמידע הקודם יישמר.</p></html>`;
}

/** @param {VisiblePage} page @returns {Promise<LoginState>} */
export async function observeMaxVisiblePage(page) {
  const state = await page.evaluate(async () => {
    if (location.origin !== 'https://www.max.co.il') return 'unavailable';
    /** @param {string} selector */
    function visible(selector) {
      return Array.from(document.querySelectorAll(selector)).some(el => {
        const style = getComputedStyle(el), box = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0;
      });
    }
    const form = visible('#login-password.tab-pane.active app-user-login-form') && visible('#user-name') && visible('#password');
    const landing = visible('.personal-area > a.go-to-personal-area');
    const challengeRoute = new URL(location.href).searchParams.get('ssk') === 'botmanager_support';
    const captcha = visible('iframe[src*="hcaptcha.com"], iframe[src*="hcaptcha.net"]');
    if (challengeRoute || (captcha && !form && !landing)) return 'verification-challenge';
    if (visible('#popupWrongDetails')) return 'invalid-password-route';
    if (visible('#popupCardHoldersLoginError')) return 'provider-error';
    const path = location.pathname.replace(/\/$/, '');
    if (path === '/renew-password') return 'change-password-route';
    if (path === '/homepage/personal' || path === '/insurance/personal') return 'authenticated-session';
    if (form) return 'login-form';
    if (landing) return 'landing-ready';
    return 'unavailable';
  });
  switch (state) {
    case 'verification-challenge': case 'landing-ready': case 'login-form': case 'authenticated-session':
    case 'invalid-password-route': case 'change-password-route': case 'provider-error': return state;
    default: return 'unavailable';
  }
}

/** @param {VisiblePage} page @param {Record<string,unknown>} credentials */
async function fillSavedCredentials(page, credentials) {
  return page.evaluate(async (username, password) => {
    // Credentials may only be written to the known password form on the issuer origin.
    if (location.origin !== 'https://www.max.co.il' || new URL(location.href).searchParams.get('ssk') === 'botmanager_support') return false;
    const form = document.querySelector('#login-password.tab-pane.active app-user-login-form');
    const user = form?.querySelector('#user-name'), pass = form?.querySelector('#password');
    if (!(user instanceof HTMLInputElement) || !(pass instanceof HTMLInputElement) || pass.type !== 'password') return false;
    /** @param {HTMLInputElement} el */
    const usable = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return !el.disabled && !el.readOnly && r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
    if (!usable(user) || !usable(pass)) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return false;
    for (const [el, value] of /** @type {[HTMLInputElement,string][]} */ ([[user, username], [pass, password]])) {
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return user.value === username && pass.value === password;
  }, String(credentials.username || ''), String(credentials.password || ''));
}

/** @param {VisiblePage} page @param {Record<string,unknown>} credentials */
async function submitSavedCredentials(page, credentials) {
  return page.evaluate(async (username, password) => {
    if (location.origin !== 'https://www.max.co.il' || new URL(location.href).searchParams.get('ssk') === 'botmanager_support') return false;
    const form = document.querySelector('#login-password.tab-pane.active app-user-login-form');
    const user = form?.querySelector('#user-name'), pass = form?.querySelector('#password'), button = form?.querySelector('.general-button.send-me-code');
    if (!(user instanceof HTMLInputElement) || !(pass instanceof HTMLInputElement) || pass.type !== 'password' || !(button instanceof HTMLElement)) return false;
    if (user.value !== username || pass.value !== password || button.matches(':disabled,[disabled],[aria-disabled="true"]')) return false;
    const rect = button.getBoundingClientRect(), style = getComputedStyle(button);
    if (rect.width <= 0 || rect.height <= 0 || style.visibility === 'hidden' || style.display === 'none') return false;
    button.click();
    return true;
  }, String(credentials.username || ''), String(credentials.password || ''));
}

/** @param {unknown} error */
function navigationContextLost(error) {
  return error instanceof Error && /execution context was destroyed|cannot find context with specified id|execution context is not available/i.test(error.message);
}

/** @param {VisiblePage} page @param {string[]} completed */
async function advanceMaxLogin(page, completed) {
  return page.evaluate(async (done) => {
    if (location.origin !== 'https://www.max.co.il' || new URL(location.href).searchParams.has('ssk')) return '';
    if (location.pathname.replace(/\/$/, '') !== '/login') return '';
    const controls = ['#closePopup', '.personal-area > a.go-to-personal-area', '.login-link#private', '#login-password-link'];
    // These are the ordinary login controls used by upstream 6.13.0. No
    // challenge controls are clicked and each action is attempted only once.
    for (const selector of controls) {
      if (done.includes(selector)) continue;
      const element = document.querySelector(selector);
      if (!(element instanceof HTMLElement) || element.matches(':disabled,[disabled],[aria-disabled="true"]')) continue;
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      if (rect.width <= 0 || rect.height <= 0 || style.display === 'none' || style.visibility === 'hidden') continue;
      element.click();
      return selector;
    }
    return '';
  }, completed);
}

/** @param {VisiblePage} page @param {Record<string,unknown>} credentials @param {{clock:()=>number,sleep:(ms:number)=>Promise<void>,timeoutMs:number,assertNavigationAllowed?:()=>void,autoOpen?:boolean,allowVerification?:boolean}} options */
export async function loginMaxVisiblePage(page, credentials, { clock, sleep, timeoutMs, assertNavigationAllowed = () => {}, autoOpen = false, allowVerification = true }) {
  if (!String(credentials.username || '').trim() || !String(credentials.password || '')) return {success:false,errorType:'INVALID_PASSWORD'};
  const deadline = clock() + timeoutMs;
  /** @type {LoginState} */
  let state = 'unavailable';
  let filled = false, submitted = false;
  /** @type {string[]} */
  const completed = [];
  while (clock() < deadline) {
    assertNavigationAllowed();
    if (page.isClosed()) throw safeError('חלון האימות של MAX נסגר לפני השלמת ההתחברות.', 'CREDIT_LOGIN_TIMEOUT', {stage:'LoginFlow', loginStep:'result-detection', loginState:state});
    try { state = await observeMaxVisiblePage(page); }
    catch (error) {
      if (!navigationContextLost(error)) throw safeError('לא ניתן לקרוא את מצב חלון ההתחברות של MAX.', 'CREDIT_LOGIN_UI_UNAVAILABLE', {stage:'LoginFlow',loginStep:'result-detection',loginState:'unavailable'});
      await sleep(500);
      continue;
    }
    assertNavigationAllowed();
    if (state === 'authenticated-session') {
      // A fresh window must authenticate the configured identity, not an account
      // the operator opened manually before our single credential submission.
      if (!submitted) throw safeError('נפתח חשבון MAX שלא אומת באמצעות פרטי הפרופיל השמורים. לא נקראו נתונים.', 'CREDIT_LOGIN_UI_UNAVAILABLE', {stage:'LoginFlow',loginStep:'result-detection',loginState:state});
      return {success:true};
    }
    if (state === 'invalid-password-route') return {success:false,errorType:'INVALID_PASSWORD'};
    if (state === 'change-password-route') return {success:false,errorType:'CHANGE_PASSWORD'};
    if (state === 'provider-error') return {success:false,errorType:'GENERAL_ERROR'};
    if (state === 'verification-challenge' && !allowVerification)
      throw safeError('MAX דורשת בדיקת אבטחה ידנית. הסנכרון נעצר ללא ניסיון חוזר.', 'CREDIT_LOGIN_VERIFICATION_REQUIRED', {stage:'LoginFlow',loginStep:submitted?'post-submit-navigation':'landing-readiness',loginState:state});
    if (autoOpen && !submitted && !filled && (state === 'landing-ready' || state === 'unavailable')) {
      try {
        const action = await advanceMaxLogin(page, completed);
        if (typeof action === 'string' && action) completed.push(action);
      } catch {
        // A navigation may have happened after the click. Do not repeat an
        // ambiguous click or proceed with an unverified form.
        throw safeError('לא ניתן לאמת את פתיחת טופס ההתחברות של MAX.', 'CREDIT_LOGIN_UI_UNAVAILABLE', {stage:'LoginFlow',loginStep:'open-login-popup',loginState:state});
      }
    }
    if (state === 'login-form' && !submitted) {
      if (!filled) {
        try { filled = (await fillSavedCredentials(page, credentials)) === true; }
        catch { throw safeError('לא ניתן למלא את טופס MAX הרשמי.', 'CREDIT_LOGIN_UI_UNAVAILABLE', {stage:'LoginFlow',loginStep:'credentials-submit',loginState:state}); }
      } else {
        // If the click outcome is ambiguous, fail closed and never submit again.
        try { submitted = (await submitSavedCredentials(page, credentials)) === true; }
        catch (error) {
          throw safeError('לא ניתן לאמת ששליחת טופס MAX הושלמה. לא בוצע ניסיון חוזר.', 'CREDIT_LOGIN_UI_UNAVAILABLE', {stage:'LoginFlow',loginStep:'credentials-submit',loginState:state});
        }
      }
    }
    await sleep(500);
  }
  throw safeError(state === 'verification-challenge' ? 'בדיקת האבטחה של MAX לא הושלמה בחלון הגלוי.' : 'חלון האימות של MAX לא הגיע לשלב הבא בזמן.',
    state === 'verification-challenge' ? 'CREDIT_LOGIN_VERIFICATION_REQUIRED' : 'CREDIT_LOGIN_TIMEOUT',
    {stage:'LoginFlow',loginStep:submitted?'post-submit-navigation':filled?'credentials-submit':'landing-readiness',loginState:state});
}

/**
 * A MAX-only external-page owner inspired by fork PR #3. The user opens the
 * official site in an isolated visible window; the data adapter receives that
 * same page after normal authentication. No second login navigation, browser
 * fingerprint overrides, CAPTCHA solving, or attachment to an existing profile.
 * @param {VisibleOptions} options
 */
export function createMaxVisibleSession({browserPath='',label='MAX',launchBrowser=launchInstalledBrowser,clock=()=>performance.now(),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),timeoutMs=MAX_VISIBLE_LOGIN_TIMEOUT_MS} = {}) {
  /** @type {VisibleBrowser | undefined} */
  let browser;
  /** @type {VisiblePage | undefined} */
  let page;
  let opened = false;
  /** @type {ReturnType<typeof classifyCreditHttpResponse>} */
  let navigationFailure = null;
  function assertNavigationAllowed() {
    if (navigationFailure) throw navigationFailure;
  }
  async function terminate() {
    const owned = browser;
    browser = undefined;
    page = undefined;
    if (owned) await owned.close();
  }
  return {
    get page() { return page; },
    async initialize() {
      if (opened) throw safeError('חלון אימות MAX כבר הופעל.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR', {stage:'BrowserInit'});
      opened = true;
      if (!browserPath) throw safeError('לא נמצא דפדפן מותקן עבור MAX.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR', {stage:'BrowserInit'});
      try {
        browser = await launchBrowser({headless:false,pipe:true,executablePath:browserPath,timeout:90_000,protocolTimeout:10_000,args:['--no-first-run','--no-default-browser-check']});
        const initialPage = (await browser.pages())[0];
        page = initialPage?.url() === 'about:blank' ? initialPage : await browser.newPage();
        const ownedPage = page;
        ownedPage.on('response', response => {
          if (navigationFailure || !response.request().isNavigationRequest() || response.frame() !== ownedPage.mainFrame()) return;
          try {
            if (new URL(response.url()).origin !== MAX_ORIGIN || response.status() < 400) return;
            navigationFailure = classifyCreditHttpResponse({status:response.status(),stage:'LoginPage',retryAfter:response.headers()['retry-after'] || ''});
          } catch { /* Response metadata is observational; do not expose it. */ }
        });
        await page.setContent(instructions(text(label,100)));
      } catch {
        try { await terminate(); } catch { /* preserve startup failure */ }
        throw safeError('פתיחת חלון האימות של MAX נכשלה.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR', {stage:'BrowserInit'});
      }
    },
    /** @param {Record<string,unknown>} credentials */
    async login(credentials) {
      if (!page) throw safeError('חלון אימות MAX אינו פעיל.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR', {stage:'BrowserInit'});
      return loginMaxVisiblePage(page, credentials, {clock,sleep,timeoutMs,assertNavigationAllowed});
    },
    terminate,
  };
}

/**
 * @param {{browserPath:string,interactive:boolean,openBrowser?: (options:{browserPath:string,interactive:boolean,timeoutMs:number})=>Promise<{page:VisiblePage,close:()=>Promise<void>}>,clock?:()=>number,sleep?:(ms:number)=>Promise<void>,timeoutMs?:number}} options
 */
export function createMaxNativeSession({browserPath,interactive,openBrowser=openMaxNativeBrowser,clock=()=>performance.now(),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),timeoutMs=interactive?MAX_VISIBLE_LOGIN_TIMEOUT_MS:45_000}) {
  /** @type {{page:VisiblePage,close:()=>Promise<void>}|undefined} */
  let owned;
  let opened=false;
  /** @type {ReturnType<typeof classifyCreditHttpResponse>} */
  let navigationFailure=null;
  const assertNavigationAllowed=()=>{if(navigationFailure) throw navigationFailure;};
  async function terminate() {
    const session=owned;owned=undefined;
    if(session) await session.close();
  }
  return {
    get page(){return owned?.page;},
    async initialize(){
      if(opened) throw safeError('חלון MAX כבר הופעל.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR',{stage:'BrowserInit'});
      opened=true;
      try {
        owned=await openBrowser({browserPath,interactive,timeoutMs});
        const page=owned.page;
        page.on('response',response=>{
          if(navigationFailure||!response.request().isNavigationRequest()||response.frame()!==page.mainFrame()) return;
          try {
            if(new URL(response.url()).origin!==MAX_ORIGIN||response.status()<400) return;
            navigationFailure=classifyCreditHttpResponse({status:response.status(),stage:'LoginPage',retryAfter:response.headers()['retry-after']||''});
          }catch{/* Never export response URLs or headers. */}
        });
        // The initial navigation predates CDP. Where supported, the standard
        // Navigation Timing receipt recovers its status without a new request.
        const initialStatus=await page.evaluate(async()=>{
          if(location.origin!=='https://www.max.co.il') return 0;
          const entry=performance.getEntriesByType('navigation')[0];
          const status=entry&&'responseStatus' in entry?entry.responseStatus:0;
          return typeof status==='number'?status:0;
        });
        if(typeof initialStatus==='number'&&initialStatus>=400&&initialStatus<=599)
          navigationFailure=classifyCreditHttpResponse({status:initialStatus,stage:'LoginPage'});
        assertNavigationAllowed();
      }catch(error){
        try{await terminate();}catch{/* preserve the safe primary failure */}
        if(error&&typeof error==='object'&&'code' in error&&String(error.code).startsWith('CREDIT_')) throw error;
        throw safeError('לא ניתן לאמת את חלון ההתחברות של MAX.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR',{stage:'BrowserInit'});
      }
    },
    /** @param {Record<string,unknown>} credentials */
    async login(credentials){
      if(!owned) throw safeError('חלון MAX אינו פעיל.', 'CREDIT_CONNECTOR_COMPATIBILITY_ERROR',{stage:'BrowserInit'});
      return loginMaxVisiblePage(owned.page,credentials,{clock,sleep,timeoutMs,assertNavigationAllowed,autoOpen:true,allowVerification:interactive});
    },
    terminate,
  };
}
