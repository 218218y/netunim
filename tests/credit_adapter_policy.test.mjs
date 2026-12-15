import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { creditAdapterPolicyHashes } from './credit_adapter_policy_fixture.mjs';
import {restoreRetryAfterRangeGuard} from './credit_cooldown_policy_fixture.mjs';
import {typedFinancialPolicies} from './typed_financial_policy_fixture.mjs';
const read = (name) =>
  fs.readFileSync(new URL('../netunim-kupa/bank-bridge/' + name + '.mjs', import.meta.url), 'utf8').replaceAll('\r\n','\n');
const modules = [
  'credit-value-codec',
  'credit-month-plan',
  'credit-sync-scope',
  'credit-http-policy',
  'credit-http',
  'credit-scheduler',
  'visa-cal-model',
  'credit-coverage',
  'visa-cal-session',
  'credit-adapter-base',
  'visa-cal-adapter',
  'max-model',
  'credit-monthly-projection',
  'max-adapter',
  'max-visible-session',
  'max-native-browser',
  'isracard-group-adapter',
  'credit-adapter-factory',
  'credit-adapter-wire',
];
// Only the plan's retired alias is mapped to its former name. The call stays in
// the same default initializer; all branches, arguments and returned data remain
// covered by the immutable pre-refactor digests and behavior tests.
const sources = () =>
  modules.map((name) => {
    const source = restoreRetryAfterRangeGuard(read(name));
    return name === 'credit-month-plan'
      ? source.replace('startDate = creditRecoveryStartDate(),', 'startDate = creditStartDate(),')
      : source;
  });
const fixture = JSON.parse(
  fs.readFileSync(new URL('./fixtures/credit-adapter-policy.json', import.meta.url), 'utf8')
);
const httpReceiptPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/credit-http-receipt-policies.json',import.meta.url),'utf8'));
const providerUpdatePolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/credit-provider-updates-policies.json',import.meta.url),'utf8'));
const observationPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/credit-provider-observation-policies.json',import.meta.url),'utf8'));
const maxCandidatePolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-candidate-policies.json',import.meta.url),'utf8'));
const maxResponsePolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-response-policies.json',import.meta.url),'utf8'));
const maxForecastPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-forecast-policies.json',import.meta.url),'utf8'));
const maxEmptyPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-empty-policies.json',import.meta.url),'utf8'));
const monthIntegrityPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/credit-month-integrity-policies.json',import.meta.url),'utf8'));
const providerDecoderPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/credit-provider-decoder-policies.json',import.meta.url),'utf8'));
const maxNativeLoginPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-native-login-policies.json',import.meta.url),'utf8'));
const maxVisibleLoginPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-visible-login-policies.json',import.meta.url),'utf8'));
const reviewedBoundaries=JSON.parse(fs.readFileSync(new URL('./fixtures/bank-bridge-checked-boundary-policies.json',import.meta.url),'utf8')).credit;

test('credit provider methods, normalization, wire constants and fallback policy match the reviewed baseline', () => {
  const active = { ...fixture.policies };
  for (const name of ['creditStartDate', 'GenericScraperAdapter', 'maxRawDiagnosticSamples'])
    delete active[name];
  const reviewed=typedFinancialPolicies(active,'coveragePolicies');
  // These individually reviewed changes validate unknown page receipts and
  // retain bounded typed error metadata. The historical baseline stays intact.
  for(const [name,{before,after}] of Object.entries(httpReceiptPolicies)){
    assert.equal(reviewed[name]??null,before,name);
    reviewed[name]=after;
  }
  // Only the debit classifier, promotion memo and their versioned wire metadata
  // change. Keep every other reviewed adapter/login policy under its old digest.
  assert.deepEqual(Object.keys(providerUpdatePolicies).sort(),[
    'CAL_TRANSACTION_TYPES','CREDIT_PROVIDER_SCHEMA_VERSION','MAX_PROVIDER_SCHEMA_VERSION','VISA_CAL_PROVIDER_SCHEMA_VERSION',
    'maxMemo','normalizeVisaCalTransaction',
  ].sort());
  for(const [name,{before,after}] of Object.entries(providerUpdatePolicies)){
    assert.equal(reviewed[name],before,name);
    reviewed[name]=after;
  }
  // Reviewed correction: daily/recovery scopes cover complete billing months,
  // and generic projections must not silently truncate their first month.
  assert.deepEqual(Object.keys(monthIntegrityPolicies).sort(),[
    'creditRecoveryStartDate','creditRecentStartDate','genericMonthlyAccount',
  ].sort());
  for(const [name,{before,after}] of Object.entries(monthIntegrityPolicies)){
    assert.equal(reviewed[name],before,name);
    reviewed[name]=after;
  }
  // Match the same retained observations used by both feeds and the billing engine.
  assert.deepEqual(Object.keys(observationPolicies).sort(),['genericMonthlyAccount','parseVisaCalMonthData'].sort());
  for(const [name,{before,after}] of Object.entries(observationPolicies)){assert.equal(reviewed[name],before,name);reviewed[name]=after}
  assert.deepEqual(Object.keys(maxCandidatePolicies).sort(),['MAX_PROVIDER_SCHEMA_VERSION','maxCandidateKey','extractMaxTransactionCandidates'].sort());
  for(const [name,{before,after}] of Object.entries(maxCandidatePolicies)){assert.equal(reviewed[name],before,name);reviewed[name]=after}
  assert.deepEqual(Object.keys(maxResponsePolicies).sort(),['MAX_PROVIDER_SCHEMA_VERSION','maxProviderDate','maxMetadataArray','maxWalkTransactionCandidates','extractMaxTransactionCandidates','normalizeMaxRawTransaction','maxMonthlyAccounts','scrapeMaxDirect'].sort());
  for(const [name,{before,after}] of Object.entries(maxResponsePolicies)){assert.equal(reviewed[name]??null,before,name);reviewed[name]=after}
  assert.deepEqual(Object.keys(maxForecastPolicies).sort(),['MAX_PROVIDER_SCHEMA_VERSION','maxWalkTransactionCandidates','extractMaxTransactionCandidates','normalizeMaxRawTransaction','maxGetJsonWithinPage','scrapeMaxDirect'].sort());
  for(const [name,{before,after}] of Object.entries(maxForecastPolicies)){assert.equal(reviewed[name],before,name);reviewed[name]=after}
  assert.deepEqual(Object.keys(maxEmptyPolicies).sort(),['MAX_PROVIDER_SCHEMA_VERSION','maxProviderReply','extractMaxTransactionCandidates'].sort());
  for(const [name,{before,after}] of Object.entries(maxEmptyPolicies)){assert.equal(reviewed[name]??null,before,name);reviewed[name]=after}
  // CAL now requires explicit coverage, and both issuer models decode unknown inputs.
  for (const [name, {before, after}] of Object.entries(providerDecoderPolicies)) {
    assert.equal(reviewed[name] ?? null, before, name);
    if (after === null) delete reviewed[name];
    else reviewed[name] = after;
  }
  for (const [name, {before, after}] of Object.entries(reviewedBoundaries)) {
    assert.equal(reviewed[name] ?? null, before, name);
    reviewed[name] = after;
  }
  // v94's diagnostic helpers were not included in the historical ledger.
  // Review those helpers together with the narrowly scoped visible MAX page owner;
  // all other financial policy hashes and original baselines remain unchanged.
  for(const [name,{before,after}] of Object.entries(maxVisibleLoginPolicies)){
    assert.equal(reviewed[name]??null,before,name);reviewed[name]=after;
  }
  // The native MAX login owns browser startup and its one attachment, not
  // transaction decoding. Keep all unrelated historical hashes unchanged.
  for(const [name,{before,after}] of Object.entries(maxNativeLoginPolicies)){
    assert.equal(reviewed[name]??null,before,name);reviewed[name]=after;
  }
  // v97 changes only native browser presentation and its reported mode/version.
  const headlessPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-headless-login-policies.json',import.meta.url),'utf8'));
  assert.deepEqual(Object.keys(headlessPolicies).sort(),['MaxAdapter','openMaxNativeBrowser']);
  for(const [name,{before,after}] of Object.entries(headlessPolicies)){
    assert.equal(reviewed[name],before,name);reviewed[name]=after;
  }
  // v98 routes the normal MAX login through the released upstream package,
  // retains explicit manual verification, and recognizes the new bounded errors.
  const upstreamPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-upstream-login-policies.json',import.meta.url),'utf8'));
  assert.deepEqual(Object.keys(upstreamPolicies).sort(),['CREDIT_PROVIDER_SCHEMA_VERSION','MAX_PROVIDER_SCHEMA_VERSION','MAX_HOME_PAGE_DATA_URL','MAX_VISIBLE_HOME_PAGE_DATA_URL','maxLoginFailure','scrapeMaxDirect','MaxAdapter','createCreditProviderAdapter'].sort());
  for(const [name,{before,after}] of Object.entries(upstreamPolicies)){
    assert.equal(reviewed[name]??null,before,name);reviewed[name]=after;
  }
  // Pending MAX plan evidence and bounded diagnostic observations are the only
  // newly reviewed declarations. Do not change the historical baseline.
  const pendingPolicies=JSON.parse(fs.readFileSync(new URL('./fixtures/max-pending-installment-policies.json',import.meta.url),'utf8'));
  assert.deepEqual(Object.keys(pendingPolicies).sort(),['extractMaxTransactionCandidates','maxCandidateAudit','maxDiagnosticNumber','maxInstallmentPlan','maxInstallments','normalizeMaxRawTransaction'].sort());
  for(const [name,{before,after}] of Object.entries(pendingPolicies)){
    assert.equal(reviewed[name]??null,before,name);reviewed[name]=after;
  }
  assert.deepEqual(creditAdapterPolicyHashes(sources()).policies,reviewed);
  assert.equal(Object.keys(fixture.policies).length, 118);
});

test('retired Credit facades and uninstantiated generic scraper have no current files or exports', async () => {
  for (const name of ['credit-adapters', 'credit-diagnostics', 'credit-generic-adapter'])
    assert.equal(
      fs.existsSync(new URL('../netunim-kupa/bank-bridge/' + name + '.mjs', import.meta.url)),
      false,
      name
    );
  const plan = await import('../netunim-kupa/bank-bridge/credit-month-plan.mjs');
  assert.equal(Object.hasOwn(plan, 'creditStartDate'), false);
  assert.ok(read('credit-month-plan').includes('startDate = creditRecoveryStartDate(),'));
  const max = await import('../netunim-kupa/bank-bridge/max-model.mjs');
  assert.equal(Object.hasOwn(max, 'maxRawDiagnosticSamples'), false);
});

test('policy fixtures detect changed terminal cleanup, fallback, month horizon and account exclusion', () => {
  for (const [module, before, after, name] of [
    [
      'visa-cal-adapter',
      /scraper\.terminate\(success\)/,
      'scraper.terminate(false)',
      'VisaCalAdapter',
    ],
    [
      'isracard-group-adapter',
      /!this\.allowCamoufoxFallback/,
      'false',
      'IsracardGroupDigitalV3Adapter',
    ],
    [
      'credit-sync-scope',
      /futureMonths:\s*CREDIT_CORE_FUTURE_MONTHS/,
      'futureMonths:12',
      'creditSyncScope',
    ],
    [
      'credit-adapter-base',
      /this\.excludedAccountNumbers\s*=\s*excludedAccountSet\(excludedAccountNumbers\)/,
      'this.excludedAccountNumbers=new Set()',
      'CreditProviderAdapter',
    ],
    ['credit-http', /if\s*\(!inPageError\)/, 'if(false)', 'postVisaCalJson'],
  ]) {
    const all = sources(),
      original = read(module),
      changed = original.replace(before, after);
    assert.notEqual(changed, original, module);
    all[all.indexOf(original)] = changed;
    assert.notEqual(creditAdapterPolicyHashes(all).policies[name], fixture.policies[name], name);
  }
});
