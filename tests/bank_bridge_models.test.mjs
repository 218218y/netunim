import {createFinanceBrowserEffects} from '../shared/finance-browser-effects.js';
import assert from 'node:assert/strict';
import {bankAutoRefreshDue,BANK_AUTO_INTERVAL_MS} from '../netunim-kupa/site/assets/js/shared/finance-refresh-policy.js';
import {bankDiagnosticExportPayload,createBankDiagnosticRun,finishBankDiagnosticRun,recordBankAccountDiagnostic,recordBankTransactionDiagnostic,sanitizeBankDiagnosticValue} from '../netunim-kupa/bank-bridge/bank-diagnostics.mjs';
import {createKupaBankControllerFixture as createDomainsBankController} from './kupa_bank_controller_fixture.mjs';
import {normalizeBankFeed,BANK_FEED_TRANSACTION_LIMIT} from '../netunim-kupa/site/assets/js/domains/bank/feed.js';
import {
  buildCreditMonths,
  classifyCamoufoxProviderResponse,
  camoufoxLaunchOptions,
  isCamoufoxRetryableNativeFailure,
  normalizeIsracardFamilyTransaction,
  parseIsracardDate,
  transactionInBillingWindow,
} from '../netunim-kupa/bank-bridge/isracard-camoufox.mjs';
import {
  HAPOALIM_POST_LOGIN_TIMEOUT_MS,
  HAPOALIM_NAVIGATION_STABLE_MS,
  HAPOALIM_DATA_RETRY_LIMIT,
  HAPOALIM_TRANSACTION_LOOKBACK_DAYS,
  HAPOALIM_TRANSACTION_LIMIT,
  INTERACTIVE_AUTH_TIMEOUT_MS,
  SILENT_AUTH_TIMEOUT_MS,
} from '../netunim-kupa/bank-bridge/hapoalim-policy.mjs';
import {
  hapoalimTransactionPageState,
  normalizeHapoalimTransaction,
  normalizeRecentTransactions,
} from '../netunim-kupa/bank-bridge/hapoalim-transaction-model.mjs';
import {
  buildHapoalimAdditionalDetailsUrl,
  normalizeHapoalimAdditionalDetails,
  mergeHapoalimAdditionalDetails,
} from '../netunim-kupa/bank-bridge/hapoalim-additional-details-model.mjs';
import {
  hapoalimCreditSettlementProvider,
  isHapoalimCompletedCreditSettlement,
  isHapoalimCreditPermissionDetails,
  normalizeHapoalimCreditPermissionDetails,
  mergeHapoalimCreditPermissionDetails,
} from '../netunim-kupa/bank-bridge/hapoalim-credit-settlement-model.mjs';
import {
  hapoalimChequeTransactionKind,
} from '../netunim-kupa/bank-bridge/hapoalim-cheque-model.mjs';
import {
  isTransientNavigationError,
  retryTransientNavigation,
} from '../netunim-kupa/bank-bridge/hapoalim-navigation-policy.mjs';
import { parseAccountSelector } from '../netunim-kupa/bank-bridge/hapoalim-account-selector.mjs';
import {
  publicAccountDescriptors,
  selectAccountDescriptor,
} from '../netunim-kupa/bank-bridge/hapoalim-account-model.mjs';
import { scraperFailureMessage } from '../netunim-kupa/bank-bridge/hapoalim-failure-policy.mjs';
import { waitForTerminalLoginResult } from '../netunim-kupa/bank-bridge/hapoalim-login-runtime.mjs';
import { ymdDate } from '../netunim-kupa/bank-bridge/hapoalim-date-codec.mjs';
import {
  creditScrapeFailure,
  creditThrownScrapeFailure,
  creditAutomaticRetryAfterAt,
  deferredCreditProfileError,
  deferredCamoufoxProfileError,
  expiredCamoufoxLoginPageBlock,
  CREDIT_AUTOMATION_BLOCK_COOLDOWN_MS,
} from '../netunim-kupa/bank-bridge/credit-failure-policy.mjs';

const bankDiagnostic=createBankDiagnosticRun({bridgeVersion:52});
recordBankTransactionDiagnostic(bankDiagnostic,{role:'business',chequeKind:'',transaction:{eventActivityTypeCode:1,activityTypeCode:999,textCode:77,activityDescription:'העברה נכנסת',englishActionDesc:'INCOMING TRANSFER',referenceNumber:123456789,referenceCatenatedNumber:4321,contraBankNumber:10,contraBranchNumber:123,contraAccountNumber:456789,beneficiaryDetailsData:{partyName:'לקוח בדיקה',messageDetail:'זיכוי'},pfmDetails:'/ServerServices/pfm/transactions?referenceNumber=123456789&accountId=12-613-678542',password:'do-not-export'},normalizedTransaction:{description:'העברה נכנסת',amount:2500,bankReference:'123456789',memo:'לקוח בדיקה · זיכוי'},detailSources:[],mergedAdditionalDetails:null});
recordBankTransactionDiagnostic(bankDiagnostic,{role:'business',chequeKind:'deposit',transaction:{eventActivityTypeCode:1,activityDescription:'הפק.שיק בסלולר',referenceNumber:855252329256,details:'/ServerServices/current-account/cheques/10168?accountId=12-613-678542&chequeAmount=550'},normalizedTransaction:{description:'הפק.שיק בסלולר',amount:550,bankReference:'855252329256',cheque:true,checkDetails:{kind:'deposit',checkNumbers:['4463454'],checkItems:[{bankNumber:'52',branchNumber:'183',accountNumber:'105012322',checkNumber:'4463454',amount:550,hasDocumentReference:true}]}},detailSources:[{source:'פירוט שיקים',request:'https://login.bankhapoalim.co.il/ServerServices/current-account/cheques/10168?accountId=12-613-678542&chequeAmount=550&XSRF-TOKEN=secret',response:{list:[{bank:52,branch:183,account:105012322,number:4463454,imageId:'document-1',imageFrontLink:'/ServerServices/current-account/cheques/image/front?id=abc&session=secret',imageBackLink:'/ServerServices/current-account/cheques/image/back?id=def&token=secret'}],cookie:'session-secret',html:'<!doctype html><html>secret challenge</html>',checkImage:'A'.repeat(1200)},normalized:{checkNumbers:['4463454']}}],mergedAdditionalDetails:{checkNumbers:['4463454']}});
recordBankAccountDiagnostic(bankDiagnostic,{role:'business',branchNumber:'613',accountNumber:'634063',balance:10000,availableBalance:9000,transactionCoverage:{complete:true,from:'2026-08-16',to:'2026-09-14',days:30},normalizedTransactionCount:2});
finishBankDiagnosticRun(bankDiagnostic);
const bankDiagnosticPayload=bankDiagnosticExportPayload(bankDiagnostic),bankDiagnosticText=JSON.stringify(bankDiagnosticPayload,null,2);
assert.equal(bankDiagnosticPayload.schemaVersion,5,'bank diagnostics use the structured all-transaction JSON schema with credit-settlement detail coverage');
assert.equal(bankDiagnosticPayload.accounts.business.captured,2,'bank diagnostics retain non-cheque and cheque transactions from the same sync');
assert.equal(bankDiagnosticPayload.accounts.business.activitySummary.every(row=>row.sampleReferences.length===0),true,'structural diagnostics exclude references');
assert.equal(bankDiagnosticPayload.accounts.business.fieldInventory.rawTransactionFields.includes('referenceCatenatedNumber'),true,'bank diagnostics inventory raw fields that are intentionally not part of the normal feed');
assert.equal(bankDiagnosticPayload.accounts.business.fieldInventory.beneficiaryDetailsFields.includes('messageDetail'),true,'bank diagnostics inventory nested beneficiary fields for transfer diagnosis');
assert.doesNotMatch(bankDiagnosticText,/4463454/,'diagnostics redact cheque identifiers');
assert.doesNotMatch(bankDiagnosticText,/105012322/,'diagnostics redact account numbers');
assert.doesNotMatch(bankDiagnosticText,/current-account\/cheques\/image\/front/,'diagnostics exclude URLs with opaque or personal path segments');
assert.equal(bankDiagnosticText.includes('12-613-678542'),false,'bank diagnostics redact source accountId query values');
assert.equal(bankDiagnosticText.includes('do-not-export'),false,'bank diagnostics redact credential-shaped keys');
assert.equal(bankDiagnosticText.includes('session-secret'),false,'bank diagnostics redact cookie/session-shaped keys');
assert.equal(bankDiagnosticText.includes('secret challenge'),false,'bank diagnostics never retain issuer HTML');
assert.equal(bankDiagnosticText.includes('A'.repeat(300)),false,'bank diagnostics never retain cheque images or binary payloads');
assert.equal(bankDiagnosticText.includes('session=secret'),false,'bank diagnostics strip session query values from document links');
assert.equal(bankDiagnosticText.includes('token=secret'),false,'bank diagnostics strip token query values from document links');
assert.equal(sanitizeBankDiagnosticValue({Authorization:'Bearer abc',referenceNumber:4463454}).referenceNumber,'[REDACTED_NUMBER]','diagnostics retain field names without personal financial values');
const sanitizedCardDiagnostic=sanitizeBankDiagnosticValue({cardNumber:'4580123412345678',rows:[{label:'מספר כרטיס',value:'4580 1234 1234 9876'}]});
assert.equal(sanitizedCardDiagnostic.cardNumber,'•••• 5678','explicit card-number keys retain only last four digits in local diagnostics');
assert.equal(sanitizedCardDiagnostic.rows[0].value,'•••• 9876','card-like PAN values are masked even when the semantic label and value are stored in separate fields');
assert.equal(JSON.stringify(sanitizedCardDiagnostic).includes('4580123412345678'),false,'bank diagnostics never persist a full payment-card number');

const amexInstallment=normalizeIsracardFamilyTransaction({dealSumType:'0',voucherNumberRatz:'123456',voucherNumberRatzOutbound:'777777',dealSumOutbound:'0',fullPurchaseDate:'12/06/2026',fullPaymentDate:'02/07/2026',dealSum:'100.50',paymentSum:'100.50',currencyId:'ש"ח',fullSupplierNameHeb:'  חנות בדיקה  ',moreInfo:'תשלום 2 מתוך 3'},null);
assert.equal(parseIsracardDate('31/08/2026'),'2026-08-31T00:00:00.000Z','Camoufox adapter parses issuer DD/MM/YYYY dates deterministically');
assert.equal(amexInstallment.originalAmount,-100.5,'Camoufox adapter explicitly coerces Amex string amount fields instead of relying on JS/Python truthiness quirks');
assert.equal(amexInstallment.date,'2026-07-12T00:00:00.000Z','Camoufox adapter preserves upstream installment date-fixing semantics');
assert.equal(amexInstallment.transactionDate,'2026-06-12T00:00:00.000Z','Camoufox keeps the exact issuer purchase date separately from the installment/billing timeline');
assert.equal(amexInstallment.originalCurrency,'ILS','Camoufox adapter normalizes NIS/shekel issuer currency to ILS');
const priorPurchaseCurrentBill=normalizeIsracardFamilyTransaction({dealSumType:'0',voucherNumberRatz:'billing-window',voucherNumberRatzOutbound:'0',dealSumOutbound:'0',fullPurchaseDate:'28/08/2026',fullPaymentDate:'10/09/2026',dealSum:'100',paymentSum:'100',currencyId:'ש"ח',fullSupplierNameHeb:'חיוב ספטמבר',moreInfo:''},null);
assert.equal(transactionInBillingWindow(priorPurchaseCurrentBill,new Date('2026-09-01T00:00:00Z')),true,'Camoufox fast sync filters by payment/billing date, not purchase date');
const endOfMonthInstallment=normalizeIsracardFamilyTransaction({dealSumType:'0',voucherNumberRatz:'654321',voucherNumberRatzOutbound:'000000001',dealSumOutbound:'0',fullPurchaseDate:'31/01/2026',fullPaymentDate:'15/02/2026',dealSum:'50',paymentSum:'50',currencyId:'ש"ח',fullSupplierNameHeb:'בדיקת סוף חודש',moreInfo:'תשלום 2 מתוך 2'},null);
assert.equal(endOfMonthInstallment.date,'2026-02-28T00:00:00.000Z','installment month shifting clamps to the target month end, matching moment.add semantics instead of overflowing into March');
const loginHtml=classifyCamoufoxProviderResponse({stage:'ValidateIdData',status:200,text:'<!DOCTYPE html><html><body>challenge</body></html>'});
assert.equal(loginHtml.code,'CREDIT_LOGIN_HTML_RESPONSE','Camoufox login HTML keeps the canonical safe credit error code used by Kupa');
assert.equal(loginHtml.message.includes('<html'),false,'Camoufox safe errors never retain raw provider HTML');
assert.equal(classifyCamoufoxProviderResponse({stage:'CardsTransactionsList 2026-08',status:200,text:'<html>maintenance</html>'}).code,'CREDIT_DATA_HTML_RESPONSE','post-login HTML is distinguished from login failure');
assert.equal(classifyCamoufoxProviderResponse({stage:'ValidateIdData',status:403,text:'Access denied'}).code,'CREDIT_AUTOMATION_BLOCKED','403/WAF responses use the canonical automation-blocked code');
assert.equal(classifyCamoufoxProviderResponse({stage:'LoginPage',status:429,text:'Too Many Requests'}).code,'CREDIT_PROVIDER_RATE_LIMITED','429 is classified as provider rate limiting instead of being misdiagnosed as a fingerprint/WAF block');
const camoufoxOptions=camoufoxLaunchOptions({interactive:false,enableCache:true});
assert.equal(camoufoxOptions.os,'windows','Camoufox constrains its own BrowserForge generator to Windows instead of rewriting a generated fingerprint');
assert.deepEqual(camoufoxOptions.screen,{minWidth:1280,maxWidth:1920,minHeight:720,maxHeight:1200},'Camoufox receives bounded screen constraints through its supported launch API');
assert.equal(camoufoxOptions.fingerprint,undefined,'Bank Bridge does not inject or sanitize a custom fingerprint; Camoufox owns fingerprint generation and mapping');
assert.equal(camoufoxOptions.enable_cache,true,'qualified issuer sessions may reuse the browser cache setting without changing fingerprint ownership');
assert.deepEqual(buildCreditMonths(new Date('2026-05-03T00:00:00Z'),2,new Date('2026-08-31T00:00:00Z')).map(x=>x.toISOString().slice(0,7)),['2026-05','2026-06','2026-07','2026-08','2026-09','2026-10'],'Camoufox adapter requests every billing month from the lookback through the configured future horizon');
assert.equal(isCamoufoxRetryableNativeFailure({code:'CREDIT_LOGIN_HTML_RESPONSE'}),true,'Isracard native HTML/WAF failures are eligible for one Camoufox fallback');
assert.equal(isCamoufoxRetryableNativeFailure({code:'CREDIT_AUTOMATION_BLOCKED',stage:'LoginPage',httpStatus:403}),false,'an explicit LoginPage automation block enters cooldown without an immediate second-engine login request');
assert.equal(isCamoufoxRetryableNativeFailure({code:'CREDIT_AUTOMATION_BLOCKED',stage:'Transactions 2026-09',httpStatus:403}),true,'a later-stage automation failure remains eligible for the existing bounded fallback policy');
assert.equal(isCamoufoxRetryableNativeFailure({code:'CREDIT_INVALID_PASSWORD'}),false,'invalid credentials never trigger a second browser engine attempt');
assert.equal(isCamoufoxRetryableNativeFailure({code:'CREDIT_LOGIN_REJECTED'}),false,'an ambiguous Amex issuer rejection never triggers a duplicate credential attempt in another browser engine');

const calProfile={profileId:'cal-a',provider:'visaCal',label:'כאל-9715'};
const calMonthlyFailure=creditThrownScrapeFailure(new Error('failed to fetch transactions for card 9715. Message: service temporarily unavailable'),calProfile);
assert.equal(calMonthlyFailure.code,'CREDIT_PROVIDER_DATA_ERROR','Cal monthly API failures retain a provider-data classification instead of collapsing to generic scrape failure');
assert.equal(calMonthlyFailure.stage,'Transactions','Cal monthly API failures identify the proven transactions stage');
assert.match(calMonthlyFailure.message,/9715/,'Cal diagnostics retain only the safe card suffix from the upstream error');
const calSchemaFailure=creditThrownScrapeFailure(new Error('monthData is not of type CardTransactionDetails'),calProfile);
assert.equal(calSchemaFailure.code,'CREDIT_PROVIDER_SCHEMA_ERROR','Cal month schema drift is distinguished from an unknown scrape failure');
assert.equal(calSchemaFailure.stage,'Transactions','Cal month schema drift is pinned to the upstream monthly-transactions stage');
const calUnknownFailure=creditThrownScrapeFailure(new Error('new provider failure 123456789 with endpoint https://api.cal-online.co.il/path?secret=x'),calProfile);
assert.equal(calUnknownFailure.code,'CREDIT_SCRAPE_FAILED','truly unknown Cal failures remain generic instead of being guessed into a known stage');
assert.match(calUnknownFailure.message,/אבחון טכני בטוח:/,'unknown Cal failures retain a bounded safe diagnostic so the next occurrence is actionable');
assert.equal(calUnknownFailure.message.includes('123456789'),false,'safe Cal diagnostics redact long numeric identifiers');
assert.equal(calUnknownFailure.message.includes('?secret=x'),false,'safe Cal diagnostics strip URL query strings');
const calLoginTimeout=creditThrownScrapeFailure(new Error('Timeout while waiting for #ccLoginDesktopBtn in login iframe'),calProfile);
assert.equal(calLoginTimeout.code,'CREDIT_LOGIN_UI_UNAVAILABLE','Cal selector/iframe failures are classified from the proven upstream UI marker even when BaseScraper reports GENERIC');
assert.equal(calLoginTimeout.stage,'LoginFlow','Cal selector/iframe generic failures retain the exact login stage');
const reportedCalLoginTimeout=creditScrapeFailure({errorType:'TIMEOUT',errorMessage:'Timeout while waiting for #ccLoginDesktopBtn in login iframe'},calProfile);
assert.equal(reportedCalLoginTimeout.code,'CREDIT_LOGIN_TIMEOUT','the official scraper TIMEOUT class maps to the v2 login-timeout taxonomy');
assert.equal(reportedCalLoginTimeout.stage,'LoginFlow','a TIMEOUT is assigned to LoginFlow only when the upstream message explicitly proves a login/iframe wait');
const blockedAt=Date.parse('2026-09-03T05:05:00+03:00'),blockedError={profileId:'amex-a',provider:'amex',code:'CREDIT_AUTOMATION_BLOCKED',at:new Date(blockedAt).toISOString()};
const retryAfterAt=creditAutomaticRetryAfterAt(blockedError,blockedAt);
assert.equal(Date.parse(retryAfterAt)-blockedAt,CREDIT_AUTOMATION_BLOCK_COOLDOWN_MS,'automation blocks receive exactly one 24-hour automatic retry cooldown');
const legacyCamoufoxBlock={...blockedError,stage:'LoginPage',httpStatus:403,retryAfterAt};
assert.equal(deferredCreditProfileError([legacyCamoufoxBlock],{profileId:'amex-a',provider:'amex'},blockedAt+60*60*1000),null,'legacy v37 Amex LoginPage/403 no longer suppresses the newly eligible Chromium primary path');
const camoufoxDeferred=deferredCamoufoxProfileError([legacyCamoufoxBlock],{profileId:'amex-a',provider:'amex'},blockedAt+60*60*1000);
assert.equal(camoufoxDeferred?.deferred,true,'legacy v37 Amex LoginPage/403 is migrated narrowly into an engine-scoped Camoufox cooldown');
assert.equal(camoufoxDeferred?.browserEngine,'camoufox','the migrated cooldown records the browser engine explicitly');
assert.equal(camoufoxDeferred?.at,blockedError.at,'an engine-scoped defer check never stamps an old 403 as a new attempt');
assert.equal(camoufoxDeferred?.originalFailureAt,blockedError.at,'the original issuer failure time remains explicit');
assert.match(camoufoxDeferred?.message,/Camoufox מושהה .* Chromium הראשי נשאר זכאי/);
const explicitCamoufox={...legacyCamoufoxBlock,browserEngine:'camoufox'};
assert.equal(deferredCreditProfileError([explicitCamoufox],{profileId:'amex-a',provider:'amex'},blockedAt+1000),null,'an explicit Camoufox 403 never gates Chromium');
assert.equal(deferredCamoufoxProfileError([explicitCamoufox],{profileId:'amex-a',provider:'amex'},blockedAt+1000)?.browserEngine,'camoufox','an explicit Camoufox 403 still gates the fallback itself');
const chromiumBlock={...legacyCamoufoxBlock,browserEngine:'chromium'};
const chromiumDeferred=deferredCreditProfileError([chromiumBlock],{profileId:'amex-a',provider:'amex'},blockedAt+1000);
assert.equal(chromiumDeferred?.deferred,true,'a proven Chromium 403 remains a whole-profile hard not-before instead of being mislabelled as Camoufox');
assert.equal(deferredCamoufoxProfileError([chromiumBlock],{profileId:'amex-a',provider:'amex'},blockedAt+1000),null,'a Chromium 403 never creates or rotates Camoufox identity state');
const rateFailure={profileId:'amex-a',provider:'amex',code:'CREDIT_PROVIDER_RATE_LIMITED',at:blockedError.at,retryAfterAt:new Date(blockedAt+2*60*60*1000).toISOString()},rateDeferred=deferredCreditProfileError([rateFailure],{profileId:'amex-a',provider:'amex'},blockedAt+1000);
assert.equal(rateDeferred?.severity,'deferred');assert.equal(rateDeferred?.at,rateFailure.at,'Retry-After hard not-before remains issuer-wide and has no manual/interactive bypass');assert.match(rateDeferred?.message,/עקב 429 קודם/);
assert.equal(deferredCamoufoxProfileError([legacyCamoufoxBlock],{profileId:'cal-a',provider:'visaCal'},blockedAt+60*60*1000),null,'engine cooldown is profile-specific and never suppresses another issuer/profile');
assert.equal(deferredCamoufoxProfileError([legacyCamoufoxBlock],{profileId:'amex-a',provider:'amex'},blockedAt+CREDIT_AUTOMATION_BLOCK_COOLDOWN_MS),null,'Camoufox fallback becomes eligible exactly when its cooldown expires');
assert.equal(expiredCamoufoxLoginPageBlock([legacyCamoufoxBlock],{profileId:'amex-a',provider:'amex'},blockedAt+CREDIT_AUTOMATION_BLOCK_COOLDOWN_MS-1),null,'Camoufox identity recovery cannot run before its own 403 cooldown expires');
assert.equal(expiredCamoufoxLoginPageBlock([legacyCamoufoxBlock],{profileId:'amex-a',provider:'amex'},blockedAt+CREDIT_AUTOMATION_BLOCK_COOLDOWN_MS)?.at,blockedError.at,'the rejected persistent Camoufox identity becomes eligible for one recovery only after its exact not-before time');
assert.equal(expiredCamoufoxLoginPageBlock([{...legacyCamoufoxBlock,stage:'ValidateIdData'}],{profileId:'amex-a',provider:'amex'},blockedAt+CREDIT_AUTOMATION_BLOCK_COOLDOWN_MS),null,'authenticated-stage blocks never trigger browser-identity replacement');
assert.equal(expiredCamoufoxLoginPageBlock([{...legacyCamoufoxBlock,browserEngine:'chromium'}],{profileId:'amex-a',provider:'amex'},blockedAt+CREDIT_AUTOMATION_BLOCK_COOLDOWN_MS),null,'a Chromium LoginPage/403 never retires a Camoufox identity');

const now=Date.parse('2026-08-30T06:00:00+03:00');
assert.equal(bankAutoRefreshDue(null,now),true,'missing successful bank sync is due');
assert.equal(BANK_AUTO_INTERVAL_MS,4*60*60*1000,'bank auto refresh cadence is four hours');
assert.equal(bankAutoRefreshDue(new Date(now-BANK_AUTO_INTERVAL_MS+1).toISOString(),now),false,'sync younger than 4h is not due');
assert.equal(bankAutoRefreshDue(new Date(now-BANK_AUTO_INTERVAL_MS).toISOString(),now),true,'sync at 4h is due');
assert.equal(bankAutoRefreshDue('not-a-date',now),true,'invalid historical sync timestamp fails open to a fresh bank check');

assert.deepEqual(parseAccountSelector('345-678901'),{bankNumber:'12',branchNumber:'345',accountNumber:'678901'},'branch-account selector is normalized with Hapoalim bank 12');
assert.deepEqual(parseAccountSelector('12-345-678901'),{bankNumber:'12',branchNumber:'345',accountNumber:'678901'},'full bank-branch-account selector stays exact');

const accountDescriptors=[
  {bankNumber:12,branchNumber:345,accountNumber:678901,accountClosingReasonCode:0},
  {bankNumber:12,branchNumber:345,accountNumber:234567,accountClosingReasonCode:0},
  {bankNumber:12,branchNumber:789,accountNumber:678901,accountClosingReasonCode:0},
];
assert.equal(selectAccountDescriptor([accountDescriptors[0]]).accountId,'12-345-678901','single open account descriptor is selected before any bank-data fetch');
assert.equal(selectAccountDescriptor(accountDescriptors,{branchNumber:'345',accountNumber:'234567'}).accountId,'12-345-234567','separate branch/account selector builds the exact Hapoalim accountId');
assert.equal(selectAccountDescriptor(accountDescriptors,'345-678901').accountId,'12-345-678901','legacy branch-account text selects the exact descriptor');
assert.throws(()=>selectAccountDescriptor(accountDescriptors,'678901'),e=>e?.code==='AMBIGUOUS_ACCOUNT'&&e.availableAccounts?.length===3,'account number alone fails closed when the same number exists in another branch');
assert.throws(()=>selectAccountDescriptor(accountDescriptors),e=>e?.code==='MULTIPLE_ACCOUNTS'&&e.availableAccounts?.length===3,'multiple account descriptors return safe choices before bank APIs are queried');
assert.throws(()=>selectAccountDescriptor(accountDescriptors,{branchNumber:'345',accountNumber:'999999'}),e=>e?.code==='ACCOUNT_NOT_FOUND'&&e.availableAccounts?.some(x=>x.accountId==='12-345-678901'),'unknown exact account returns the bank-provided account choices');
assert.deepEqual(publicAccountDescriptors([accountDescriptors[0]])[0],{bankNumber:'12',branchNumber:'345',accountNumber:'678901',accountId:'12-345-678901'},'public account choices contain identifiers only, without balance or transaction data');

assert.equal(HAPOALIM_POST_LOGIN_TIMEOUT_MS,60*1000,'post-login bank SPA/API readiness may settle for up to sixty seconds');
assert.equal(HAPOALIM_NAVIGATION_STABLE_MS,1500,'bank data reads require a bounded stable navigation window instead of a fixed blind delay');
assert.equal(HAPOALIM_DATA_RETRY_LIMIT,3,'transient navigation recovery is bounded to three attempts');
assert.equal(isTransientNavigationError(new Error('Execution context was destroyed, most likely because of a navigation.')),true,'Puppeteer destroyed execution contexts are classified as transient navigation races');
assert.equal(isTransientNavigationError(new Error('HTTP 500')),false,'ordinary bank/API failures are not misclassified as navigation races');
let navAttempts=0,navRecoveries=0;
const navRecovered=await retryTransientNavigation(async()=>{navAttempts++;if(navAttempts<3)throw new Error('Execution context was destroyed, most likely because of a navigation.');return 'ok'},{attempts:3,onRetry:async()=>{navRecoveries++}});
assert.equal(navRecovered,'ok','transient page navigation is retried until a fresh execution context succeeds');
assert.equal(navAttempts,3,'navigation retry preserves a strict attempt bound');
assert.equal(navRecoveries,2,'navigation recovery callback runs only between transient attempts');
await assert.rejects(()=>retryTransientNavigation(async()=>{throw new Error('bank rejected request')},{attempts:3}),/bank rejected request/,'non-navigation failures are never retried as if they were transient');
assert.equal(HAPOALIM_TRANSACTION_LOOKBACK_DAYS,30,'recent transaction fetch is intentionally bounded to thirty days');
assert.equal(HAPOALIM_TRANSACTION_LIMIT,1000,'bridge requests the full thirty-day window with a 1000-row bank page size');
const fullServerPage=hapoalimTransactionPageState({numItemsPerPage:'150',transactions:Array.from({length:150},(_,index)=>({index}))});
assert.deepEqual({reportedPageSize:fullServerPage.reportedPageSize,effectivePageSize:fullServerPage.effectivePageSize,isFull:fullServerPage.isFull},{reportedPageSize:150,effectivePageSize:150,isFull:true},'Hapoalim paging trusts the page size the server actually applied, so the current 150-row cap triggers recursive date splitting even though the request asks for 1000');
assert.equal(hapoalimTransactionPageState({numItemsPerPage:'150',transactions:Array.from({length:149})}).isFull,false,'a partial server page is treated as complete without unnecessary splitting');
assert.equal(hapoalimTransactionPageState({transactions:Array.from({length:1000})}).isFull,true,'if the bank omits numItemsPerPage, the previous local 1000-row safeguard remains active instead of regressing');
assert.equal(BANK_FEED_TRANSACTION_LIMIT,20000,'shared Kupa bank feed preserves complete multi-page bank snapshots without silently trimming them');
assert.equal(ymdDate(new Date(2026,7,30,12,0,0)),'20260830','Hapoalim request dates use local YYYYMMDD');

const pfmDetailPayload=[{transactionNumber:855252329256,transactionStatusCode:0,transactionSum:0,check:false,multiCheck:false}];
const chequeEndpointPayload={metadata:null,list:[
  {bank:52,branch:183,account:105012322,number:4463454,transactionDate:0,amount:830,imageId:'document-1',imageFrontLink:'front-1',imageBackLink:'back-1',formattedAmountForMobile:'₪ 830.00',formattedTransactionDate:null},
  {bank:17,branch:732,account:105323448,number:80000071,transactionDate:0,amount:1000,imageId:'document-2',imageFrontLink:'front-2',imageBackLink:'back-2',formattedAmountForMobile:'₪ 1,000.00',formattedTransactionDate:null},
]};
const pfmChequeDetails=normalizeHapoalimAdditionalDetails(pfmDetailPayload);
const dedicatedChequeDetails=normalizeHapoalimAdditionalDetails(chequeEndpointPayload);
const capturedReturnedCreditDetails=normalizeHapoalimAdditionalDetails({metadata:null,list:[{bank:52,branch:183,account:105012322,number:4463454,transactionDate:0,amount:830,imageId:'document-returned',imageFrontLink:'front-returned',imageBackLink:'back-returned',formattedAmountForMobile:'₪ 830.00',formattedTransactionDate:null}]});
assert.deepEqual(dedicatedChequeDetails.checkItems.map(x=>[x.bankNumber,x.branchNumber,x.accountNumber,x.checkNumber,x.amount]),[['52','183','105012322','4463454',830],['17','732','105323448','80000071',1000]],'captured Hapoalim details.list rows map their native `number` field directly to the cheque number for multi-cheque deposits');
assert.deepEqual(dedicatedChequeDetails.checkNumbers,['4463454','80000071'],'native Hapoalim details.list number fields become the authoritative per-cheque identifier list');
assert.equal(capturedReturnedCreditDetails.checkItems[0]?.checkNumber,'4463454','returned-cheque credit uses details.list[].number directly instead of the unrelated transaction reference');
const chequeDetails=mergeHapoalimAdditionalDetails(pfmChequeDetails,dedicatedChequeDetails);
const nestedChequeCells=normalizeHapoalimAdditionalDetails({rows:[
  {bankNumber:52,branchNumber:183,accountNumber:'105012322',chequeAmount:830,referenceCell:{label:"אסמכתא (מס' צ'ק)",value:'4463454'}},
  {bankNumber:17,branchNumber:732,accountNumber:'105323448',chequeAmount:1000,referenceCell:{label:'מספר שיק',value:'80000071'}},
]});
assert.deepEqual(nestedChequeCells.checkItems.map(x=>x.checkNumber),['4463454','80000071'],'nested Hapoalim label/value cells stay attached to the same cheque row instead of becoming detached top-level numbers');
const semanticChequeRow=normalizeHapoalimAdditionalDetails({rows:[[
  {label:'בנק',value:'12'},{label:'מספר סניף',value:'613'},{label:'מספר חשבון',value:'678542'},{label:"אסמכתא (מס' צ'ק)",value:'10168'},{label:'סכום',value:'550'},
]]});
assert.deepEqual(semanticChequeRow.checkItems.map(x=>[x.bankNumber,x.branchNumber,x.accountNumber,x.checkNumber,x.amount]),[['12','613','678542','10168',550]],'a row encoded as semantic table cells is reconstructed only within that row and preserves its cheque number');
const alternateSemanticChequeRow=normalizeHapoalimAdditionalDetails({rows:[
  {bankNumber:52,branchNumber:183,accountNumber:'105012322',chequeAmount:830,referenceCell:{fieldDesc:"אסמכתא (מס' צ'ק)",formattedValue:'4463454'}},
  {bankNumber:17,branchNumber:732,accountNumber:'105323448',chequeAmount:1000,referenceCell:{displayLabel:'מספר שיק',displayText:'80000071'}},
]});
assert.deepEqual(alternateSemanticChequeRow.checkItems.map(x=>x.checkNumber),['4463454','80000071'],'semantic wrapper aliases keep explicitly labelled cheque identifiers attached to their own rows');
const nestedSemanticCellArrays=normalizeHapoalimAdditionalDetails({rows:[
  {bankNumber:52,branchNumber:183,accountNumber:'105012322',chequeAmount:830,cells:[{fieldDesc:"אסמכתא (מס' צ'ק)",formattedValue:'4463454'}]},
  {bankNumber:17,branchNumber:732,accountNumber:'105323448',chequeAmount:1000,cells:[{displayLabel:'מספר שיק',displayText:'80000071'}]},
]});
assert.deepEqual(nestedSemanticCellArrays.checkItems.map(x=>x.checkNumber),['4463454','80000071'],'nested semantic cell arrays remain row-scoped instead of producing detached multi-cheque identifiers');
const separateHeaderChequeTable=normalizeHapoalimAdditionalDetails({columns:[{fieldDesc:'בנק'},{fieldDesc:'מספר סניף'},{fieldDesc:'מספר חשבון'},{fieldDesc:"אסמכתא (מס' צ'ק)"},{fieldDesc:'סכום'}],rows:[[52,183,'105012322','4463454',830],[17,732,'105323448','80000071',1000]]});
assert.deepEqual(separateHeaderChequeTable.checkItems.map(x=>[x.bankNumber,x.branchNumber,x.accountNumber,x.checkNumber,x.amount]),[['52','183','105012322','4463454',830],['17','732','105323448','80000071',1000]],'a bank-supplied cheque table with separate explicit headers is mapped by those headers, never by guessed column order');
const explicitChequeText=normalizeHapoalimAdditionalDetails({rows:[{bank:'52',branch:'183',account:'105012322',amount:830,note:"אסמכתא (מס' צ'ק): 4463454"}]});
assert.equal(explicitChequeText.checkItems[0]?.checkNumber,'4463454','an explicitly labelled cheque number embedded in display text is accepted without treating arbitrary numbers as cheque identifiers');
assert.equal(chequeDetails.referenceNumber,'855252329256','PFM keeps the aggregate Hapoalim deposit reference while the dedicated cheque source is merged separately');
assert.deepEqual(chequeDetails.checkNumbers,['4463454','80000071'],'explicit per-cheque identifiers are preserved exactly as returned by the bank');
assert.equal(chequeDetails.checkCount,2,'explicit bank-provided cheque count is preserved');
assert.deepEqual(chequeDetails.checkItems.map(x=>[x.bankNumber,x.branchNumber,x.accountNumber,x.checkNumber,x.amount]),[['52','183','105012322','4463454',830],['17','732','105323448','80000071',1000]],'structured bank/branch/account/check-number/amount rows become a deterministic cheque table, including the bank UI row reference shown as אסמכתא (מס׳ צ׳ק)');
assert.equal(chequeDetails.hasDocumentReference,true,'scan/document presence can be indicated without persisting its URL');
assert.equal(JSON.stringify(chequeDetails).includes('secret'),false,'document/session values are never persisted into the shared bank feed');
assert.equal(buildHapoalimAdditionalDetailsUrl('https://login.bankhapoalim.co.il','/details?id=7','12-345-678901'),'https://login.bankhapoalim.co.il/details?id=7&accountId=12-345-678901&lang=he','pfm detail requests stay on Hapoalim origin and add exact account/language parameters');
assert.equal(buildHapoalimAdditionalDetailsUrl('https://login.bankhapoalim.co.il','/ServerServices/current-account/cheques/10126?view=paying&originalEventDate=20190613&chequeAmount=12840.0','12-345-678901'),'https://login.bankhapoalim.co.il/ServerServices/current-account/cheques/10126?view=paying&originalEventDate=20190613&chequeAmount=12840.0&accountId=12-345-678901&lang=he','the bank-provided dedicated cheque details path is fetched on the authenticated Hapoalim origin without rewriting its cheque parameters');
assert.throws(()=>buildHapoalimAdditionalDetailsUrl('https://login.bankhapoalim.co.il','https://example.com/details','12-345-678901'),e=>e?.code==='UNSAFE_DETAIL_URL','foreign pfm detail URLs fail closed');

assert.equal(hapoalimChequeTransactionKind({activityDescription:'הפק.שיק בסלולר'}),'deposit','bank-provided mobile cheque deposit description is recognized for targeted detail enrichment');
assert.equal(hapoalimChequeTransactionKind({activityDescription:'הפק שיק-ע.ישיר'}),'deposit','direct-channel cheque deposit remains eligible for targeted enrichment');
assert.equal(hapoalimChequeTransactionKind({activityDescription:'שיק'}),'','ordinary cheque debits are not misclassified as cheque deposits');
assert.equal(hapoalimChequeTransactionKind({activityDescription:'זיכוי מדיסקונט',beneficiaryDetailsData:{partyName:'זרצקי פרידה'}}),'','beneficiary names containing the Hebrew letters צק cannot trigger cheque-deposit enrichment');
assert.equal(hapoalimChequeTransactionKind({activityDescription:'העברה נכנסת'}),'','ordinary transfers do not trigger extra cheque-detail requests');
assert.equal(hapoalimChequeTransactionKind({activityDescription:'החזרת שיק'}),'returned','returned cheque is classified for identity enrichment without becoming a deposit');
assert.equal(hapoalimChequeTransactionKind({activityDescription:'הצ שיק חוזר-נט'}),'returned_credit','Hapoalim returned-cheque credit is classified separately from deposits');
for(const description of ['הפקדת שיק חוזר','הפקדת שיקים חוזרים','הפק.צ׳ק חוזר','הצ. שיק חוזר – נט'])assert.equal(hapoalimChequeTransactionKind({activityDescription:description}),'returned_credit',description);
assert.equal(hapoalimChequeTransactionKind({activityDescription:'הפקדת שיק'}),'deposit');
assert.notEqual(hapoalimChequeTransactionKind({activityDescription:'עמלת הפקדת שיק חוזר'}),'returned_credit','a fee is not a new deposit cycle');

const calPermissionTxn={
  eventActivityTypeCode:2,activityTypeCode:515,textCode:803,activityDescription:'כרטיסי אשראי ל',englishActionDesc:'VISA',
  referenceNumber:8547994,referenceCatenatedNumber:80664,eventDate:'20260910',valueDate:'20260910',eventAmount:1363.17,serialNumber:4,
  details:'/ServerServices/current-account/permissions/8547994?referenceCatenatedNumber=80664&eventAmount=1363.17&originalEventDate=20260910',
};
assert.equal(hapoalimCreditSettlementProvider(calPermissionTxn),'visaCal','the Hapoalim-truncated Cal legal name is issuer proof even though VISA alone is only a network name');
assert.equal(hapoalimCreditSettlementProvider({...calPermissionTxn,activityDescription:'חיוב כרטיס',englishActionDesc:'VISA'}),'','a generic VISA label never guesses that a debit belongs to Cal');
assert.equal(isHapoalimCreditPermissionDetails(calPermissionTxn),true,'credit settlement enrichment is restricted to the bank-provided current-account permission endpoint');
assert.equal(isHapoalimCreditPermissionDetails({...calPermissionTxn,details:'/ServerServices/pfm/transactions?id=1'}),false,'PFM detail alone is not mistaken for a permission/card identity endpoint');
assert.equal(isHapoalimCompletedCreditSettlement(calPermissionTxn),true,'a posted credit settlement with a real bank serial is eligible for supplemental bank detail enrichment');
const pendingAmexTodayTxn={eventActivityTypeCode:2,activityTypeCode:491,textCode:40,activityDescription:'אמריקן אקספרס',referenceNumber:6774,referenceCatenatedNumber:352,eventDate:20260915,valueDate:20260915,eventAmount:2122,serialNumber:0,transactionType:'TODAY',currentBalance:83615.92,pfmDetails:'/ServerServices/pfm/transactions?originalEventCreateDate=0&eventSerialNumber=0&dataOrigenCode=1&referenceNumber=6774&referenceCatenatedNumber=352&eventAmount=2122.0'};
assert.equal(isHapoalimCompletedCreditSettlement(pendingAmexTodayTxn),false,'a TODAY/serial-zero credit debit is pending and must not probe a supplemental detail endpoint that is not available yet');
const normalizedPendingAmexToday=normalizeHapoalimTransaction(pendingAmexTodayTxn);
assert.equal(normalizedPendingAmexToday.status,'pending');assert.equal(normalizedPendingAmexToday.amount,-2122,'the primary bank row already carries the authoritative debit amount without supplemental detail');
assert.equal(normalizedPendingAmexToday.creditSettlementDetails.issuerReference,'6774');assert.equal(normalizedPendingAmexToday.creditSettlementDetails.warning,'','skipping unavailable pending detail must not manufacture an operator warning');
const explicitCreditCards=normalizeHapoalimCreditPermissionDetails({cards:[
  {cardNumber:'4580-1234-1234-1234'},
  {cells:[{label:'4 ספרות אחרונות של הכרטיס',value:'5678'}]},
]});
assert.deepEqual(explicitCreditCards.cardLast4s,['1234','5678'],'one or several cards are accepted only from bank fields explicitly labelled as card identity');
const unlabelledCreditNumbers=normalizeHapoalimCreditPermissionDetails({referenceNumber:'7248',referenceCatenatedNumber:'26326',identifier:'319095360',rows:[{label:'מזהה',value:'6774'}]});
assert.deepEqual(unlabelledCreditNumbers.cardLast4s,[],'issuer references, permission references and other four-digit values are never promoted to a card number without an explicit card label');
assert.deepEqual(mergeHapoalimCreditPermissionDetails(explicitCreditCards,{cardLast4s:['5678','9012']}),{cardLast4s:['1234','5678','9012']},'card suffixes from multiple explicit bank detail sources merge deterministically');
const normalizedCalPermission=normalizeHapoalimTransaction({...calPermissionTxn,netunimCreditSettlementDetails:{...explicitCreditCards,detailFetched:true}});
assert.deepEqual(normalizedCalPermission.creditSettlementDetails.cardLast4s,['1234','5678'],'verified bank-provided card suffixes survive transaction normalization');
assert.equal(normalizedCalPermission.creditSettlementDetails.permissionReference,'80664','referenceCatenatedNumber is preserved separately as the bank permission identity');
assert.equal(normalizedCalPermission.creditSettlementDetails.issuerReference,'8547994','referenceNumber remains a separate issuer/bank reference instead of being relabelled as a card number');
const legacyAmexSettlement=normalizeHapoalimTransaction({eventActivityTypeCode:2,activityTypeCode:491,textCode:40,activityDescription:'אמריקן אקספרס',referenceNumber:6774,referenceCatenatedNumber:352,eventDate:'20260816',valueDate:'20260816',eventAmount:2122,serialNumber:4});
assert.equal(legacyAmexSettlement.creditSettlementDetails.provider,'amex','legacy Amex bank activity is recognized as an issuer settlement');
assert.equal(legacyAmexSettlement.creditSettlementDetails.issuerReference,'6774','the observed legacy Amex four-digit reference remains a bank/issuer reference');
assert.equal(legacyAmexSettlement.creditSettlementDetails.permissionReference,'','a legacy debit without the permission endpoint does not invent a permission identity');
assert.deepEqual(legacyAmexSettlement.creditSettlementDetails.cardLast4s,[],'a four-digit legacy reference is not called a card number unless the bank explicitly proves that meaning');

const genericPfm=normalizeHapoalimAdditionalDetails([{transactionNumber:7826069983,transactionStatusCode:0,transactionSum:0,check:false,multiCheck:false,checkNumber:0}]);
assert.equal(genericPfm.referenceNumber,'7826069983','generic PFM payload may still provide a useful aggregate bank transaction reference');
assert.deepEqual(genericPfm.checkNumbers,[],'zero/check flags are never converted into fake cheque identifiers');
assert.equal(genericPfm.checkCount,null,'generic false/zero PFM flags never invent a one-cheque count');
assert.deepEqual(genericPfm.checkItems,[],'generic PFM status objects do not become a cheque-detail table');

const hebrewChequeId=normalizeHapoalimAdditionalDetails([{label:'מספר שיק',value:'778899'},{label:'מספר שיקים',value:'4'}]);
assert.deepEqual(hebrewChequeId.checkNumbers,['778899'],'singular Hebrew cheque-number labels remain identifiers, not counts');
assert.equal(hebrewChequeId.checkCount,4,'plural Hebrew number-of-cheques labels are classified as counts');
const labelledCheque=normalizeHapoalimAdditionalDetails([{bank:'10',branch:'856',account:'4244721',label:'מספר צ׳ק',value:'5000243',amount:'755.00',image:'https://bank.example/secret'}]);
assert.equal(labelledCheque.hasDocumentReference,true,'label/value scan references are detected without persisting the sensitive target');
assert.equal(JSON.stringify(labelledCheque).includes('bank.example'),false,'label/value document targets never enter the normalized feed');
const chequeArray=normalizeHapoalimAdditionalDetails({chequeNumbers:['1001','0','1002','1003']});
assert.deepEqual(chequeArray.checkNumbers,['1001','1002','1003'],'arrays explicitly named as cheque numbers preserve non-zero identifiers and discard sentinel zero');
assert.equal(chequeArray.checkCount,3,'explicit cheque-number arrays provide a deterministic count when no separate count is returned');

const rawInbound={referenceNumber:101,eventDate:'20260830',valueDate:'20260830',eventAmount:250,eventActivityTypeCode:1,activityDescription:'העברה נכנסת',serialNumber:9,currentBalance:4321.5,beneficiaryDetailsData:{partyName:'לקוח'}};
const rawOutbound={referenceNumber:102,eventDate:'20260829',valueDate:'20260829',eventAmount:80,eventActivityTypeCode:2,activityDescription:'הוראת קבע',serialNumber:0,currentBalance:4071.5,beneficiaryDetailsData:{messageDetail:'בדיקה'}};
const rawCheque={referenceNumber:555,eventDate:'20260828',valueDate:'20260828',eventAmount:1900,eventActivityTypeCode:1,activityDescription:'הפק.שיק בסלולר',serialNumber:77,currentBalance:5971.5,netunimAdditionalDetails:chequeDetails};
const singleCheque=normalizeHapoalimTransaction({referenceNumber:10168,eventDate:'20260901',valueDate:'20260901',eventAmount:550,eventActivityTypeCode:1,activityDescription:'הפק.שיק בסלולר',serialNumber:78,currentBalance:6521.5,netunimAdditionalDetails:normalizeHapoalimAdditionalDetails({metadata:null,list:[{bank:12,branch:613,account:678542,number:10168,transactionDate:0,amount:550,imageId:'document-single'}]})});
assert.equal(singleCheque.checkDetails.checkItems[0].checkNumber,'10168','single-cheque deposits use the dedicated bank details.list[].number field directly');
assert.deepEqual(singleCheque.checkDetails.checkNumbers,['10168'],'direct single-cheque identifiers remain searchable after transaction normalization');
const singleChequeWithoutDirectNumber=normalizeHapoalimTransaction({referenceNumber:10168,eventDate:'20260901',valueDate:'20260901',eventAmount:550,eventActivityTypeCode:1,activityDescription:'הפק.שיק בסלולר',serialNumber:78,currentBalance:6521.5,netunimAdditionalDetails:{referenceNumber:'10168',checkCount:1,checkNumbers:[],checkItems:[{bankNumber:'12',branchNumber:'613',accountNumber:'678542',checkNumber:'',amount:550}],hasDocumentReference:false}});
assert.equal(singleChequeWithoutDirectNumber.checkDetails.checkItems[0].checkNumber,'','a transaction/deposit reference is never promoted to cheque number when the dedicated bank field is missing');
const multiChequeWithoutNumbers=normalizeHapoalimTransaction({referenceNumber:855252329256,eventDate:'20260820',valueDate:'20260820',eventAmount:1830,eventActivityTypeCode:1,activityDescription:'הפק.שיק בסלולר',serialNumber:79,currentBalance:101432.34,netunimAdditionalDetails:{referenceNumber:'855252329256',checkCount:2,checkNumbers:[],checkItems:[{bankNumber:'52',branchNumber:'183',accountNumber:'105012322',checkNumber:'',amount:830},{bankNumber:'17',branchNumber:'732',accountNumber:'105323448',checkNumber:'',amount:1000}]}});
assert.deepEqual(multiChequeWithoutNumbers.checkDetails.checkItems.map(x=>x.checkNumber),['',''],'aggregate multi-cheque deposit reference is never copied into individual cheque rows');
const authoritativeReturnedDetails=normalizeHapoalimAdditionalDetails({metadata:null,list:[{bank:52,branch:183,account:105012322,number:4463454,transactionDate:0,amount:830,imageId:'document-returned',originalEventDate:'20260821',formattedOriginalEventDate:'21/08/26'}]});
const returnedCheque=normalizeHapoalimTransaction({referenceNumber:4463454,eventDate:'20260912',valueDate:'20260912',eventAmount:830,eventActivityTypeCode:2,activityDescription:'החזרת שיק',serialNumber:81,currentBalance:100602.34,contraBankNumber:52,contraBranchNumber:183,contraAccountNumber:5012322,beneficiaryDetailsData:{messageHeadline:'סיבת החזרה:',messageDetail:'אין כיסוי מספיק'},netunimAdditionalDetails:authoritativeReturnedDetails});
const returnedChequeCredit=normalizeHapoalimTransaction({referenceNumber:286020666,eventDate:'20260913',valueDate:'20260913',eventAmount:830,eventActivityTypeCode:1,activityDescription:'הצ שיק חוזר-נט',serialNumber:82,currentBalance:101432.34,contraBankNumber:52,contraBranchNumber:183,contraAccountNumber:5012322,netunimAdditionalDetails:authoritativeReturnedDetails});
assert.equal(returnedCheque.cheque,false,'returned cheque identity never turns the debit into a cheque deposit');
assert.equal(returnedCheque.checkDetails.kind,'returned','returned cheque keeps a typed non-deposit cheque context');
assert.deepEqual(returnedCheque.checkDetails.checkItems.map(x=>[x.bankNumber,x.branchNumber,x.accountNumber,x.checkNumber,x.amount]),[['52','183','105012322','4463454',830]],'returned cheque keeps exactly the authoritative expanded-detail row; top-level contra account data cannot synthesize a duplicate or overwrite the printed cheque account');
assert.equal(returnedChequeCredit.cheque,false,'returned-cheque credit is not misclassified as a new cheque deposit');
assert.equal(returnedChequeCredit.checkDetails.kind,'returned_credit','returned-cheque credit keeps its own typed context');
assert.equal(returnedChequeCredit.bankReference,'286020666','returned-cheque credit preserves its transaction reference without relabeling it as a cheque number');
assert.deepEqual(returnedChequeCredit.checkDetails.checkItems.map(x=>[x.bankNumber,x.branchNumber,x.accountNumber,x.checkNumber,x.amount]),[['52','183','105012322','4463454',830]],'returned-cheque credit takes cheque identity from the dedicated bank details response, not from the unrelated top-level transaction reference or contra account');
const returnedCreditWithoutDetailReference=normalizeHapoalimTransaction({referenceNumber:286020666,eventDate:'20260913',valueDate:'20260913',eventAmount:830,eventActivityTypeCode:1,activityDescription:'הצ שיק חוזר-נט',serialNumber:83,currentBalance:101432.34,netunimAdditionalDetails:{checkCount:1,checkNumbers:[],checkItems:[{bankNumber:'52',branchNumber:'183',accountNumber:'105012322',checkNumber:'',amount:830}]}});
assert.equal(returnedCreditWithoutDetailReference.checkDetails.checkItems[0].checkNumber,'','returned-cheque credit never copies its top-level transaction reference into the cheque-number field when the bank detail response did not prove the cheque reference');
const redepositWording=normalizeHapoalimTransaction({referenceNumber:9000001,eventDate:'20261214',valueDate:'20261214',eventAmount:1000,eventActivityTypeCode:1,activityTypeCode:272,textCode:637,activityDescription:'הפקדת שיק חוזר',serialNumber:84,netunimAdditionalDetails:{checkCount:1,checkNumbers:['700001'],checkItems:[{bankNumber:'12',branchNumber:'100',accountNumber:'654321',checkNumber:'700001',amount:1000}]}});
assert.equal(redepositWording.checkDetails.kind,'returned_credit');
assert.equal(redepositWording.cheque,false,'a redeposit is not a new payment');
assert.equal(redepositWording.bankReference,'9000001');
assert.equal(redepositWording.amount,1000);
assert.equal(redepositWording.checkDetails.checkItems[0].checkNumber,'700001');
const inbound=normalizeHapoalimTransaction(rawInbound),outbound=normalizeHapoalimTransaction(rawOutbound),cheque=normalizeHapoalimTransaction(rawCheque);
assert.equal(inbound.amount,250,'incoming Hapoalim transaction is positive');
assert.equal(outbound.amount,-80,'outgoing Hapoalim transaction is negative');
assert.equal(outbound.status,'pending','serial number zero maps to pending like the pinned scraper');
const pendingTransfer=normalizeHapoalimTransaction({referenceNumber:0,eventDate:'20260902',valueDate:'20260902',eventAmount:20000,eventActivityTypeCode:2,activityDescription:'העברה',serialNumber:0,currentBalance:121212.34,beneficiaryDetailsData:{}});
const settledTransfer=normalizeHapoalimTransaction({referenceNumber:0,eventDate:'20260902',valueDate:'20260902',eventAmount:20000,eventActivityTypeCode:2,activityDescription:'העברה',serialNumber:481,currentBalance:121212.34,beneficiaryDetailsData:{partyName:'ויס חנה',partyHeadline:'המבצע:'}});
assert.equal(pendingTransfer.status,'pending','the transfer is exposed as pending while Hapoalim serial is zero');
assert.equal(settledTransfer.status,'completed','the same transfer becomes completed once Hapoalim assigns a real serial');
assert.equal(pendingTransfer.memo,'','pending transfer may legitimately have no beneficiary text');
assert.match(settledTransfer.memo,/ויס חנה/,'settled transfer may gain beneficiary text that did not exist on the pending placeholder');
assert.deepEqual([pendingTransfer.amount,pendingTransfer.description,pendingTransfer.balanceAfter,pendingTransfer.activityTypeCode],[settledTransfer.amount,settledTransfer.description,settledTransfer.balanceAfter,settledTransfer.activityTypeCode],'pending-to-completed reconciliation has connector-preserved bank facts even when serial and beneficiary text change');
const pendingInstantCredit=normalizeHapoalimTransaction({referenceNumber:0,eventDate:'20260910',valueDate:'20260910',eventAmount:6800,eventActivityTypeCode:1,activityDescription:'זיכוי מיידי',serialNumber:0,beneficiaryDetailsData:{partyHeadline:'המבצע:',partyName:'יס יונתן פרץ סורקיס פסיה',messageHeadline:'עבור:',messageDetail:'017-663-087113599'}});
const settledInstantCredit=normalizeHapoalimTransaction({referenceNumber:0,eventDate:'20260911',valueDate:'20260911',eventAmount:6800,eventActivityTypeCode:1,activityDescription:'זיכוי ממרכנתיל',serialNumber:912,beneficiaryDetailsData:{partyHeadline:'המבצע:',partyName:'פרץ סורקיס פסיה',messageHeadline:'עבור:',messageDetail:'תשלום מח-ן:087113599'}});
assert.equal(pendingInstantCredit.status,'pending','instant credit starts as pending while its bank serial is zero');
assert.equal(settledInstantCredit.status,'completed','instant credit settles when the bank assigns a real serial');
assert.deepEqual([pendingInstantCredit.amount,pendingInstantCredit.activityTypeCode],[settledInstantCredit.amount,settledInstantCredit.activityTypeCode],'instant-credit amount and direction survive settlement even when the activity label changes');
assert.notEqual(pendingInstantCredit.description,settledInstantCredit.description,'the real instant-credit regression changes the bank activity description across settlement');
assert.equal(pendingInstantCredit.partyName,'יס יונתן פרץ סורקיס פסיה','pending instant credit preserves the full beneficiary/initiator name separately from memo');
assert.equal(settledInstantCredit.partyName,'פרץ סורקיס פסיה','settled instant credit preserves the shortened bank party name separately from memo');
assert.equal(pendingInstantCredit.messageDetail,'017-663-087113599','pending instant credit preserves the long account detail needed for conservative reconciliation');
assert.equal(settledInstantCredit.messageDetail,'תשלום מח-ן:087113599','settled instant credit preserves the shortened account suffix needed for conservative reconciliation');
assert.match(inbound.memo,/לקוח/,'beneficiary details are normalized into a compact memo');
assert.equal(inbound.balanceAfter,4321.5,'raw Hapoalim currentBalance is preserved as the authoritative balance after the transaction');
assert.equal(normalizeHapoalimTransaction({...rawInbound,currentBalance:null}).balanceAfter,null,'missing bank row balance stays unknown instead of being coerced to zero');
assert.equal(cheque.cheque,true,'cheque deposits remain explicitly marked after normalization');
assert.equal(cheque.bankReference,'555','main transaction reference is preserved as a stable bank identifier');
assert.equal(cheque.bankSerial,'77','bank serial is preserved separately instead of being mislabeled as a cheque number');
assert.deepEqual(cheque.checkDetails.checkNumbers,['4463454','80000071'],'additional cheque identifiers survive transaction normalization');
assert.equal(cheque.checkDetails.checkItems.length,2,'structured cheque rows survive transaction normalization');
assert.equal(cheque.checkDetails.hasDocumentReference,true,'only the fact that a scan/document reference exists survives normalization');
const repeated=normalizeRecentTransactions([rawOutbound,rawInbound,rawInbound],20);
assert.equal(repeated.length,3,'bank normalization preserves repeated source rows instead of guessing that equal-looking transactions are duplicates');
assert.equal(repeated[0].id,'101','recent transactions are sorted newest first');
const manyRaw=Array.from({length:1505},(_,i)=>({...rawInbound,referenceNumber:100000+i,serialNumber:i+1,eventDate:i<1000?'20260830':'20260829'}));
assert.equal(normalizeRecentTransactions(manyRaw,manyRaw.length).length,1505,'bank normalization can preserve more than the bank page size after safe window splitting');

const feed=normalizeBankFeed({
  provider:'hapoalim',accountNumber:'12-345-678901',balance:4321.5,syncedAt:'2026-08-30T06:15:00.000Z',
  transactions:[inbound,outbound,cheque,returnedCheque,returnedChequeCredit],transactionWarning:'',
});
assert.equal(feed.balance,4321.5,'shared bank feed preserves the authoritative bank balance');
assert.equal(feed.transactions.length,5,'shared bank feed carries the complete fetched rolling-window transaction set');
assert.equal(feed.transactions.find(x=>x.bankReference==='101').balanceAfter,4321.5,'shared bank feed preserves the bank-provided per-transaction balance');
assert.equal(feed.version,5,'shared feed schema is upgraded to v5 for bank-presence reconciliation and direct snapshots');
assert.deepEqual(feed.transactions.find(x=>x.cheque).checkDetails.checkItems.map(x=>x.checkNumber),['4463454','80000071'],'shared feed v5 preserves structured verified cheque rows across cloud/local normalization');
assert.equal(feed.transactions.find(x=>x.description==='החזרת שיק').checkDetails?.checkItems?.[0]?.checkNumber,'4463454','shared feed preserves returned-cheque identity even though cheque=false');
assert.equal(feed.accountNumber,'12-345-678901','shared bank feed carries the selected account identity');
assert.equal(feed.syncedAt,'2026-08-30T06:15:00.000Z','shared bank feed carries the successful bank-sync timestamp');
assert.equal(normalizeBankFeed({balance:4,syncedAt:'bad'}),null,'invalid feed timestamps are rejected instead of becoming shared success markers');

const dualStamp='2026-08-30T06:20:00.000Z';
const controllerModel={state:{bank:{currentBalance:900,updatedAt:null,asOfDate:null,adjustments:[],feed:null,homeFeed:null}}};
let controllerSaves=0;
let dualBridgeResult={fetchedAt:dualStamp,accounts:{business:{balance:5100,branchNumber:'345',accountNumber:'111222',accountId:'12-345-111222',transactions:[]},home:{balance:2600,branchNumber:'345',accountNumber:'333444',accountId:'12-345-333444',transactions:[]}}};
const dualController=createDomainsBankController({effects:createFinanceBrowserEffects(),autoScope:()=> 'test-owner',operationScope:{capture:()=>()=>{},captureRead:()=>()=>{}},
  model:controllerModel,session:{connectionMode:'local',backendReady:true},checksSession:{},sharedChecksHaveLocalWork:()=>false,
  saveState:async()=>{controllerSaves++;return true},syncSharedChecksFromCloud:async()=>true,sharedChecksObservedSequence:()=>17,toast:()=>{},render:()=>{},
  bridge:{getBridgeToken:()=> 'paired',fetchBalance:async()=>dualBridgeResult,autoEnabled:()=>false,markAutoAttempt:()=>{},autoAttemptDelayMs:()=>0},
});
assert.equal(await dualController.refreshBankBalance({interactive:false,auto:false}),true,'dual-account controller accepts one bridge refresh containing both roles');
assert.equal(controllerModel.state.bank.currentBalance,5100,'only the business balance becomes the Kupa currentBalance');
assert.equal(controllerModel.state.bank.sourceAccount,'12-345-111222','business account identity remains the bank snapshot source');
assert.equal(controllerModel.state.bank.feed.balance,5100,'business feed remains the canonical bank feed');
assert.equal(controllerModel.state.bank.homeFeed.balance,2600,'home balance is stored only in the separate view feed');
assert.equal(controllerModel.state.bank.homeFeed.accountNumber,'12-345-333444','home feed preserves its own account identity');
dualBridgeResult={fetchedAt:'2026-08-30T07:20:00.000Z',accounts:{business:{balance:5150,branchNumber:'345',accountNumber:'111222',accountId:'12-345-111222',transactions:[]},home:null},accountFailures:{home:{code:'ACCOUNT_NOT_FOUND',stage:'account',message:'החשבון הביתי לא נמצא',availableAccounts:[{bankNumber:'12',branchNumber:'345',accountNumber:'555666'}],accountRole:'home'}}};
assert.equal(await dualController.refreshBankBalance({interactive:false,auto:false}),true,'a home-account failure does not block the business balance refresh');
assert.equal(controllerModel.state.bank.currentBalance,5150,'business balance still advances when only the home account fails');
assert.equal(controllerModel.state.bank.homeFeed.balance,2600,'last successful home feed is preserved when a later home refresh fails');
assert.equal(dualController.bankBridgeUiState().accountSelectionRole,'home','home failure is attributed to the home selector for corrective UI');
assert.equal(dualController.bankBridgeUiState().availableAccounts[0].accountNumber,'555666','home account choices survive partial refresh diagnostics');
assert.equal(dualController.bankBridgeUiState().lastWarningCode,'ACCOUNT_NOT_FOUND','partial home failure keeps its safe diagnostic code separate from a full refresh error');
assert.equal(dualController.bankBridgeUiState().lastWarningStage,'account','partial home failure keeps its failing bank stage for corrective UI');

const earlyHomeFeed=normalizeBankFeed({provider:'hapoalim',accountNumber:'12-345-777888',balance:1800,syncedAt:'2026-08-29T06:20:00.000Z',transactions:[]});
const earlyModel={state:{bank:{currentBalance:4900,updatedAt:null,asOfDate:null,adjustments:[],feed:null,homeFeed:earlyHomeFeed}}};
const earlyController=createDomainsBankController({effects:createFinanceBrowserEffects(),autoScope:()=> 'test-owner',operationScope:{capture:()=>()=>{},captureRead:()=>()=>{}},
  model:earlyModel,session:{connectionMode:'local',backendReady:true},checksSession:{},sharedChecksHaveLocalWork:()=>false,saveState:async()=>true,syncSharedChecksFromCloud:async()=>true,sharedChecksObservedSequence:()=>18,toast:()=>{},render:()=>{},
  bridge:{getBridgeToken:()=> 'paired',fetchBalance:async()=>({fetchedAt:'2026-08-30T08:20:00.000Z',accounts:{business:{balance:5250,branchNumber:'345',accountNumber:'111222',accountId:'12-345-111222',transactions:[]},home:null},accountFailures:{home:{code:'ACCOUNT_NOT_FOUND',stage:'account',message:'החשבון הביתי לא נמצא',availableAccounts:[],accountRole:'home'}}}),autoEnabled:()=>false,markAutoAttempt:()=>{},autoAttemptDelayMs:()=>0},
});
assert.equal(await earlyController.refreshBankBalance({interactive:false,auto:false}),true,'home failure may occur before the initial bridge status request has populated local account fields');
assert.equal(earlyModel.state.bank.homeFeed.accountNumber,'12-345-777888','a pre-status home failure preserves the prior home feed instead of treating missing local status as an account removal');

await dualController.commitBankSnapshot(5200,{source:'manual'});
assert.equal(controllerModel.state.bank.currentBalance,5200,'manual business snapshot can still replace Kupa currentBalance');
assert.equal(controllerModel.state.bank.homeFeed.balance,2600,'manual business snapshot never destroys the last synchronized home feed');
assert.equal(controllerSaves,3,'successful dual refresh, partial-home refresh and manual snapshot all follow the normal persistence path');

assert.deepEqual(scraperFailureMessage({errorType:'INVALID_PASSWORD'}),['פרטי ההתחברות לבנק הפועלים אינם נכונים','INVALID_PASSWORD']);
assert.equal(INTERACTIVE_AUTH_TIMEOUT_MS,10*60*1000,'interactive Hapoalim authentication window is ten minutes');
let urlIndex=0;
const authUrls=['https://login.bankhapoalim.co.il/mfa/verify','https://login.bankhapoalim.co.il/mfa/verify','https://login.bankhapoalim.co.il/ng-portals/rb/he/homepage'];
const fakePage={
  isClosed:()=>false,
  evaluate:async()=>authUrls[Math.min(urlIndex++,authUrls.length-1)],
  url:()=>authUrls[Math.min(urlIndex,authUrls.length-1)],
};
const terminal=await waitForTerminalLoginResult(fakePage,{SUCCESS:['https://login.bankhapoalim.co.il/ng-portals/rb/he/homepage'],INVALID:['https://login.bankhapoalim.co.il/invalid']},{timeoutMs:100,pollMs:10});
assert.equal(terminal.resultKey,'SUCCESS','interactive auth wait preserves the terminal login category after MFA');
assert.match(terminal.value,/homepage$/,'interactive auth wait ignores MFA intermediate pages and returns as soon as a terminal login URL is reached');
await assert.rejects(()=>waitForTerminalLoginResult({isClosed:()=>true,evaluate:async()=>''},{SUCCESS:['ok']},{timeoutMs:50,pollMs:10}),e=>e?.code==='INTERACTIVE_BROWSER_CLOSED','closing the visible bank browser is reported deterministically');
assert.deepEqual(scraperFailureMessage({errorType:'GENERIC',errorMessage:'NETUNIM_INTERACTIVE_AUTH_TIMEOUT'}),['זמן האימות בבנק הסתיים. פתח שוב אימות בבנק והשלם את הקוד בתוך 10 דקות','INTERACTIVE_AUTH_TIMEOUT']);
assert.equal(SILENT_AUTH_TIMEOUT_MS,90*1000,'silent Hapoalim login gets a bounded ninety-second session/login window');
let authenticatedChecks=0;
const unknownSuccessUrl='https://login.bankhapoalim.co.il/new-bank-shell/dashboard';
const sessionAwarePage={isClosed:()=>false,evaluate:async()=>unknownSuccessUrl,url:()=>unknownSuccessUrl};
const sessionTerminal=await waitForTerminalLoginResult(sessionAwarePage,{SUCCESS:[async()=>++authenticatedChecks>=3],INVALID:['https://login.bankhapoalim.co.il/invalid']},{timeoutMs:120,pollMs:10});
assert.equal(sessionTerminal.resultKey,'SUCCESS','an authenticated bank-session predicate can prove login success even when Hapoalim changes the post-login URL');
assert.equal(sessionTerminal.value,unknownSuccessUrl,'session-aware login does not rewrite or depend on the current Hapoalim route');
await assert.rejects(()=>waitForTerminalLoginResult(sessionAwarePage,{SUCCESS:[async()=>false]},{timeoutMs:25,pollMs:10,timeoutCode:'SILENT_AUTH_TIMEOUT',timeoutMarker:'NETUNIM_SILENT_AUTH_TIMEOUT'}),e=>e?.code==='SILENT_AUTH_TIMEOUT'&&e?.message==='NETUNIM_SILENT_AUTH_TIMEOUT','silent login timeout has its own deterministic code instead of masquerading as interactive MFA');
assert.deepEqual(scraperFailureMessage({errorType:'GENERIC',errorMessage:'NETUNIM_SILENT_AUTH_TIMEOUT'}),['לא נמצא סשן בנק פעיל ברענון השקט. לחץ „פתח אימות בבנק” פעם אחת כדי לחדש את ההזדהות.','AUTH_REQUIRED']);

console.log('PASS bank bridge models: shared four-hour bank schedule, staged account selection, cheque detail enrichment, transaction feed and session-aware MFA behavior are deterministic');
