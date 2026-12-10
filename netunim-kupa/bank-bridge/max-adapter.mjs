// @ts-check
import { providerRecord, safeError, safeSuffix } from './credit-value-codec.mjs';
import {
  MAX_BASE_API_ACTIONS_URL,
  MAX_CATEGORIES_URL,
  MAX_HOME_PAGE_DATA_URL,
  MAX_VISIBLE_HOME_PAGE_DATA_URL,
  MAX_PROVIDER_SCHEMA_VERSION,
} from './credit-adapter-wire.mjs';
import { genericMonthlyAccount } from './credit-monthly-projection.mjs';
import { creditSyncScope } from './credit-sync-scope.mjs';
import { buildCreditMonthPlan } from './credit-month-plan.mjs';
import {
  creditLoginThrownScrapeFailure,
  creditThrownScrapeFailure,
  requireCreditLoginSuccess,
} from './credit-failure-policy.mjs';
import { creditProfilePublic } from './credit-profile-model.mjs';
import {
  extractMaxTransactionCandidates,
  maxCategories,
  maxHomeCards,
  maxResponseEvidence,
  maxRawTransactionTime,
  normalizeMaxRawTransaction,
} from './max-model.mjs';
import { maxGetJsonWithinPage } from './credit-http.mjs';
import { coverageError, monthlyCoverageFailure } from './credit-coverage.mjs';
import { normalizeCreditScrapeAccount } from './credit-transaction-model.mjs';
import { CreditProviderAdapter } from './credit-adapter-base.mjs';
import { createMaxVisibleSession } from './max-visible-session.mjs';
import {maxResponseShape,maxResponseDecision,optionalMaxMonthFailure} from './max-response-diagnostics.mjs';

/**
 * @typedef {import('./credit-model-contracts.js').CreditProfileInput} CreditProfile
 * @typedef {import('./credit-model-contracts.js').CreditProfileResult} CreditProfileResult
 * @typedef {import('./credit-http.mjs').CreditPage} CreditPage
 * @typedef {NonNullable<ReturnType<typeof normalizeMaxRawTransaction>>} MaxTransaction
 * @typedef {{initialize:()=>Promise<unknown>,login:(credentials:CreditProfile['credentials'])=>Promise<unknown>,terminate:(success:boolean)=>Promise<unknown>,page?:CreditPage}} MaxScraper
 * @typedef {{companyId:string,startDate:Date,futureMonthsToScrape:number,combineInstallments:boolean,showBrowser:boolean,executablePath:string|undefined,navigationRetryCount:number,defaultTimeout:number,timeout:number,additionalTransactionInformation:boolean,includeRawTransaction:boolean,outputData:{enableTransactionsFilterByDate:boolean}}} MaxScraperOptions
 * @typedef {import('./credit-adapter-base.mjs').AdapterOptions & {companyId:string,createScraper:(options:MaxScraperOptions)=>MaxScraper,createVisibleSession?:typeof createMaxVisibleSession,createLoginSession?:(options:{browserPath:string,interactive:boolean})=>MaxScraper}} MaxAdapterOptions
 */

/** @param {string} month */
function maxTransactionsUrl(month) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month || ''));
  if (!match)
    throw safeError('חודש MAX שנבנה לסנכרון אינו תקין.', 'CREDIT_PROVIDER_SCHEMA_ERROR', {
      stage: 'MaxMonth',
    });
  const url = new URL(
      `${MAX_BASE_API_ACTIONS_URL}/api/registered/transactionDetails/getTransactionsAndGraphs`
    ),
    date = `${match[1]}-${Number(match[2])}-01`;
  url.searchParams.set(
    'filterData',
    JSON.stringify({
      userIndex: -1,
      cardIndex: -1,
      monthView: true,
      date,
      dates: { startDate: '0', endDate: '0' },
      bankAccount: { bankAccountIndex: -1, cards: null },
    })
  );
  url.searchParams.set('firstCallCardIndex', '-1');
  return url.toString();
}

/** @param {{homeCards:ReturnType<typeof maxHomeCards>,rawByCard:Map<string,MaxTransaction[]>,profile:CreditProfile,startDate:Date,futureMonths:number,now:Date,excludedAccountNumbers:Set<string>,monthFailures:Map<string,Record<string,unknown>>}} input */
function maxMonthlyAccounts({
  homeCards,
  rawByCard,
  profile,
  startDate,
  futureMonths,
  now,
  excludedAccountNumbers,
  monthFailures,
}) {
  const allNumbers = new Set([...homeCards.keys(), ...rawByCard.keys()]),
    accounts = [];
  for (const accountNumber of [...allNumbers].sort()) {
    if (excludedAccountNumbers.has(accountNumber)) {
      continue;
    }
    const card = homeCards.get(accountNumber) || {},
      txns = rawByCard.get(accountNumber) || [];
    const account = genericMonthlyAccount(
        { ...card, accountNumber, txns },
        profile.provider,
        { startDate, futureMonths, now },
        MAX_PROVIDER_SCHEMA_VERSION
      );
    const months = account.months.map(slice => {
      const error = monthFailures.get(slice.month);
      return error
        ? { ...monthlyCoverageFailure(slice, error, now.toISOString()), providerSchemaVersion: MAX_PROVIDER_SCHEMA_VERSION }
        : slice;
    });
    accounts.push(normalizeCreditScrapeAccount({ ...account, months }, profile.provider));
  }
  return accounts;
}

// Only inspect bounded, visible login evidence. Never export URLs, HTML, input
// values or credentials, and never solve or dismiss an issuer challenge.
/** @param {CreditPage | undefined} page */
async function maxLoginState(page) {
  if (!page || typeof page.evaluate !== 'function') return 'unavailable';
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    const observation = page.evaluate(async () => {
      /** @param {Element} element */
      const visible = element => {
        const style = getComputedStyle(element), rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      /** @param {string} selector */
      const hasVisible = selector => Array.from(document.querySelectorAll(selector)).some(visible);
      const loginForm = hasVisible('#user-name') && hasVisible('#password');
      const landing = hasVisible('.personal-area > a.go-to-personal-area');
      const captcha = hasVisible('iframe[src*="hcaptcha.com"], iframe[src*="hcaptcha.net"]');
      // The Radware challenge reported upstream has this query marker. Do not
      // return the URL or query string (which may contain session identifiers).
      const challengeRoute = new URL(location.href).searchParams.get('ssk') === 'botmanager_support';
      if (!loginForm && !landing && (captcha || challengeRoute)) return 'verification-challenge';
      if (loginForm) return 'login-form';
      if (landing) return 'landing-ready';
      return 'unavailable';
    });
    const state = await Promise.race([observation, new Promise(resolve => { timer = setTimeout(() => resolve('unavailable'), 3_000); })]);
    return ['verification-challenge', 'login-form', 'landing-ready'].includes(String(state)) ? String(state) : 'unavailable';
  } catch { return 'unavailable'; }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

/** @param {unknown} error */
function maxLoginStep(error) {
  const message = String(providerRecord(error)?.message || '');
  if (message.includes('.personal-area > a.go-to-personal-area')) return 'landing-readiness';
  if (/#login-password-link|#login-password\.tab-pane|\.login-link#private/.test(message)) return 'open-login-popup';
  if (/#user-name|#password|send-me-code/.test(message)) return 'credentials-submit';
  if (/waiting for redirect/i.test(message)) return 'post-submit-navigation';
  if (/navigation timeout/i.test(message)) return 'navigation';
  return '';
}

/** @param {unknown} error @param {MaxAdapter} adapter @param {CreditPage | undefined} page */
async function maxLoginFailure(error, adapter, page) {
  // The pinned browser base throws this exact error for a rejected navigation.
  // Preserve only the numeric HTTP status, never the URL in the exception.
  const raw = providerRecord(error);
  const statusMatch = /^Failed to navigate to url .*?, status code: (\d{3})$/i.exec(String(raw?.message || ''));
  const status = Number(statusMatch?.[1]);
  if (!String(raw?.code || '').startsWith('CREDIT_') && status >= 400 && status <= 599) {
    const code = status === 403 ? 'CREDIT_AUTOMATION_BLOCKED' : status === 429 ? 'CREDIT_PROVIDER_RATE_LIMITED' : 'CREDIT_PROVIDER_HTTP_ERROR';
    return safeError('MAX דחתה את פתיחת עמוד ההתחברות.', code, { stage: 'LoginPage', httpStatus: status, loginStep: 'navigation' });
  }
  // The released upstream API login throws these exact, bounded errors. Preserve
  // explicit issuer rejections and do not retry or misclassify them as bad passwords.
  if (!String(raw?.code || '').startsWith('CREDIT_')) {
    const message = String(raw?.message || '');
    const apiStatus = Number(/Max API login request failed \((\d{3})\)$/.exec(message)?.[1]);
    if (apiStatus >= 400 && apiStatus <= 599) {
      const code = apiStatus === 403 ? 'CREDIT_AUTOMATION_BLOCKED' : apiStatus === 429 ? 'CREDIT_PROVIDER_RATE_LIMITED' : 'CREDIT_PROVIDER_HTTP_ERROR';
      return safeError('MAX דחתה בקשת התחברות.', code, { stage: 'LoginApi', httpStatus: apiStatus });
    }
    if (message.endsWith('Max API login returned a non-JSON response or challenge'))
      return safeError('MAX החזירה תשובת התחברות שאינה JSON תקין.', 'CREDIT_LOGIN_HTML_RESPONSE', { stage: 'LoginApi' });
    if (message.endsWith('Max API login bootstrap is unavailable or blocked'))
      return safeError('MAX לא החזירה את נתוני האתחול הדרושים להתחברות.', 'CREDIT_LOGIN_UI_UNAVAILABLE', { stage: 'LoginApi' });
  }
  // The visible session already emits safe, explicit codes and bounded evidence.
  if ((adapter.interactive || adapter.createLoginSession) && String(raw?.code || '').startsWith('CREDIT_')) return creditLoginThrownScrapeFailure(error, adapter.profile);
  const failure = creditLoginThrownScrapeFailure(error, adapter.profile);
  const detail = providerRecord(failure);
  // Explicit issuer failures (wrong credentials, HTTP errors, etc.) take priority.
  if (!detail || !['CREDIT_LOGIN_TIMEOUT', 'CREDIT_LOGIN_UI_UNAVAILABLE', 'CREDIT_SCRAPE_FAILED'].includes(String(detail.code))) return failure;
  const loginStep = maxLoginStep(error), loginState = await maxLoginState(page);
  if (loginState === 'verification-challenge') {
    return safeError('MAX מציגה בדיקת אבטחה הדורשת אימות ידני בדפדפן. לא ניתן להשלים סנכרון אוטומטי עד שהאתר מאפשר כניסה.',
      'CREDIT_LOGIN_VERIFICATION_REQUIRED', { stage: 'LoginFlow', loginStep, loginState });
  }
  // A missing selector alone is not evidence of CAPTCHA or wrong credentials.
  detail.loginStep = loginStep;
  detail.loginState = loginState;
  return failure;
}

/** @param {MaxAdapter} adapter @returns {Promise<CreditProfileResult>} */
async function scrapeMaxDirect(adapter) {
  const profile = adapter.profile,
    scope = creditSyncScope({ syncMode: adapter.syncMode, now: adapter.now() }),
    startDate = scope.startDate,
    plan = buildCreditMonthPlan({
      startDate,
      futureMonths: scope.futureMonths,
      now: adapter.now(),
    }),
    scraper = adapter.createLoginSession
      ? adapter.createLoginSession({browserPath:adapter.browserPath || '',interactive:adapter.interactive})
      : adapter.interactive
      ? adapter.createVisibleSession({browserPath:adapter.browserPath || '',label:profile.label})
      : adapter.createScraper({
      companyId: adapter.companyId,
      startDate,
      futureMonthsToScrape: scope.futureMonths,
      combineInstallments: false,
      showBrowser: false,
      executablePath: adapter.browserPath,
      // Upstream retries every non-OK navigation, including 403/429. Do not
      // repeat a rejected issuer request; the provider cooldown owns retries.
      navigationRetryCount: 0,
      // Explicit visible verification has its own page owner and deadline.
      defaultTimeout: 45_000,
      timeout: 90_000,
      additionalTransactionInformation: false,
      includeRawTransaction: true,
      outputData: { enableTransactionsFilterByDate: false },
    }),
    started = Date.now();
  const dataDiagnostics=[];
  let success = false;
  try {
    await scraper.initialize();
    adapter.event({ stage: 'BrowserInit' });
    const loginStarted = Date.now();
    let loginResult;
    try {
      loginResult = await scraper.login(profile.credentials);
      requireCreditLoginSuccess(loginResult, profile);
    } catch (error) {
      const failure = await maxLoginFailure(error, adapter, scraper.page);
      const detail = providerRecord(failure);
      adapter.event({
        stage: detail?.stage || 'LoginFlow',
        durationMs: Date.now() - loginStarted,
        errorClass: failure.code,
        httpStatus: detail?.httpStatus,
        loginStep: detail?.loginStep,
        loginState: detail?.loginState,
      });
      throw failure;
    }
    adapter.event({ stage: 'Login', durationMs: Date.now() - loginStarted });
    const page = scraper?.page;
    if (!page || typeof page.evaluate !== 'function')
      throw safeError(
        'מחבר MAX המותקן אינו חושף page לאחר ההתחברות.',
        'CREDIT_CONNECTOR_COMPATIBILITY_ERROR',
        { stage: 'MaxData' }
      );
    /** @type {Map<number,string>} */
    let categories = new Map();
    try {
      categories = maxCategories(
        await maxGetJsonWithinPage(
          page,
          MAX_CATEGORIES_URL,
          'MaxCategories',
          adapter.now().getTime()
        )
      );
    } catch (error) {
      const detail = providerRecord(error);
      adapter.event({
        stage: 'MaxCategories',
        errorClass: detail?.code || 'CREDIT_PROVIDER_DATA_ERROR',
        httpStatus: detail?.httpStatus || 0,
      });
    }
    const homeData = await maxGetJsonWithinPage(
        page,
        adapter.createLoginSession || adapter.interactive ? MAX_VISIBLE_HOME_PAGE_DATA_URL : MAX_HOME_PAGE_DATA_URL,
        'MaxHomeCards',
        adapter.now().getTime()
      ),
      homeCards = maxHomeCards(homeData);
    /** @type {Map<string,MaxTransaction[]>} */
    const rawByCard = new Map();
    /** @type {Map<string,Record<string,unknown>>} */
    const monthFailures = new Map();
    const errors = [];
    for (const entry of plan) {
      const monthStarted = Date.now(),buffer=[];
      let shape=maxResponseShape(undefined),parsed;
      /** @type {'fetch'|'parse'|'normalize'} */
      let phase='fetch';
      /** @type {unknown} */
      let errorForDiagnostic=null;
      try {
        const data = await maxGetJsonWithinPage(
          page,
          maxTransactionsUrl(entry.month),
          `MaxTransactions ${entry.month}`,
          adapter.now().getTime(),
          reply=>{shape=maxResponseShape('data' in reply ? reply.data : undefined,reply)}
        );
        phase='parse';
        parsed = extractMaxTransactionCandidates(data);
        phase='normalize';
        for(const raw of parsed.transactions){
          const tx=normalizeMaxRawTransaction(raw,categories),accountNumber=safeSuffix(raw?.shortCardNumber);
          if(!tx||!accountNumber)throw safeError('רשומת MAX שזוהתה לא ניתנת לנרמול. הנתונים הקודמים נשמרו.', 'CREDIT_PROVIDER_SCHEMA_ERROR', { stage: `MaxTransactions ${entry.month}` });
          buffer.push({accountNumber,tx});
        }
        for(const {accountNumber,tx} of buffer){
          const rows = rawByCard.get(accountNumber);
          if (rows) rows.push(tx);
          else rawByCard.set(accountNumber,[tx]);
        }
      }
      catch (error) {
        errorForDiagnostic=error;
        if (optionalMaxMonthFailure(error)) {
          error.stage = `MaxTransactions ${entry.month}`;
          if (entry.tier === 'forecast') {
            monthFailures.set(entry.month, error);
            errors.push(coverageError(profile, error, { month: entry.month, tier: entry.tier, at: adapter.now().toISOString() }));
            adapter.event({ stage: error.stage, month: entry.month, errorClass: error.code,httpStatus:error.httpStatus||0 });
            continue;
          }
        }
        throw error;
      } finally {
        const decision=maxResponseDecision(shape,errorForDiagnostic,phase);
        if(!errorForDiagnostic&&parsed?.transactions.length)decision.outcome='verified_rows';
        dataDiagnostics.push({...maxResponseEvidence(profile.profileId,entry.month,parsed?.evidence||{},homeCards.size,adapter.excludedAccountNumbers),
          response:{...shape,...decision,tier:entry.tier}});
      }
      adapter.event({
        stage: 'MaxTransactions',
        month: entry.month,
        durationMs: Date.now() - monthStarted,
      });
    }
    const discoveredNumbers = new Set([...homeCards.keys(), ...rawByCard.keys()]);
    if (!discoveredNumbers.size) {
      // Preserve Last Known Good and, crucially, return the sanitized response-shape
      // evidence to the diagnostic exporter. Throwing here would hide the exact
      // authenticated MAX shape that is needed when their private API changes.
      const attemptedAt = adapter.now().toISOString(),
        schemaFailure = safeError(
          'MAX אישרה את הכניסה אך לא הוחזרה אפילו רשומת כרטיס אחת מנתוני הבית או מפירוט העסקאות. הסנכרון לא יסומן כהצלחה ריקה.',
          'CREDIT_PROVIDER_SCHEMA_ERROR',
          { stage: 'MaxCards' }
        ),
        error = coverageError(profile, schemaFailure, {
          at: attemptedAt,
          component: 'core_transactions',
          severity: 'error',
        });
      adapter.event({
        browserEngine: 'chromium',
        stage: 'MaxCards',
        durationMs: Date.now() - started,
        errorClass: schemaFailure.code,
      });
      return {
        ...creditProfilePublic(profile),
        syncedAt: null,
        attemptedAt,
        coreComplete: false,
        accounts: [],
        errors: [error],
        _dataDiagnostics: dataDiagnostics,
      };
    }
    for (const accountNumber of discoveredNumbers)
      if (adapter.excludedAccountNumbers.has(accountNumber))
        adapter.event({ stage: 'CardExcluded', accountSuffix: safeSuffix(accountNumber) });
    const accounts = maxMonthlyAccounts({
        homeCards,
        rawByCard,
        profile,
        startDate,
        futureMonths: scope.futureMonths,
        now: adapter.now(),
        excludedAccountNumbers: adapter.excludedAccountNumbers,
        monthFailures,
      }),
      rawSamples = [];
    for (const accountNumber of discoveredNumbers) {
      if (adapter.excludedAccountNumbers.has(accountNumber)) continue;
      const rows = rawByCard.get(accountNumber) || [],
        chosen =
          rows.find(
            (tx) => tx?.rawTransaction && maxRawTransactionTime(tx.rawTransaction).candidates.length
          ) || rows.find((tx) => tx?.rawTransaction);
      if (chosen?.rawTransaction)
        rawSamples.push({
          profileId: profile.profileId,
          accountNumber,
          rawTransaction: chosen.rawTransaction,
        });
    }
    dataDiagnostics.push(...rawSamples);
    const syncedAt = adapter.now().toISOString();
    success = true;
    adapter.event({ stage: 'Complete', durationMs: Date.now() - started });
    return {
      ...creditProfilePublic(profile),
      syncedAt,
      attemptedAt: syncedAt,
      coreComplete: true,
      accounts,
      errors,
      _dataDiagnostics: dataDiagnostics,
    };
  } catch (error) {
    const failure = creditThrownScrapeFailure(error, profile);
    const detail = providerRecord(failure);
    Object.defineProperty(failure,'_dataDiagnostics',{value:dataDiagnostics,enumerable:false});
    if (detail && !detail.browserEngine) detail.browserEngine = 'chromium';
    adapter.event({
      browserEngine: 'chromium',
      stage: detail?.stage || 'Scrape',
      durationMs: Date.now() - started,
      errorClass: failure?.code,
      httpStatus: detail?.httpStatus,
      providerStatus: detail?.providerStatus,
      providerReturnCode: detail?.providerReturnCode,
      loginStep: detail?.loginStep,
      loginState: detail?.loginState,
    });
    throw failure;
  } finally {
    // Upstream registers browser cleanup before initialization fully completes.
    try {
      await scraper.terminate(success);
    } catch {
      adapter.event({stage:'BrowserCleanup',errorClass:'CREDIT_CONNECTOR_COMPATIBILITY_ERROR'});
    }
  }
}

export class MaxAdapter extends CreditProviderAdapter {
  /** @param {MaxAdapterOptions} options */
  constructor(options) {
    super(options);
    this.createLoginSession = options.createLoginSession;
    this.connectorVersion = this.createLoginSession ? MAX_PROVIDER_SCHEMA_VERSION.replace('upstream-login-6.13.2','native-page-v2') : options.interactive ? `${MAX_PROVIDER_SCHEMA_VERSION}+visible-page-v1` : MAX_PROVIDER_SCHEMA_VERSION;
    this.createScraper = options.createScraper;
    this.createVisibleSession = options.createVisibleSession || createMaxVisibleSession;
    this.companyId = options.companyId;
    this.browserPath = options.browserPath;
    this.interactive = !!options.interactive;
  }
  async scrape() {
    return scrapeMaxDirect(this);
  }
}
