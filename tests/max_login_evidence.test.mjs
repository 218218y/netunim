import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { MaxAdapter } from '../netunim-kupa/bank-bridge/max-adapter.mjs';
import { sanitizeCreditDiagnosticEvent } from '../netunim-kupa/bank-bridge/credit-diagnostic-model.mjs';
import { bankBridgeCreditErrors } from '../netunim-kupa/bank-bridge/wire-errors.mjs';
import { creditProviderFixture, creditProfile } from './bank_provider_fixture.mjs';

const landing = '.personal-area > a.go-to-personal-area';
const captcha = 'iframe[src*="hcaptcha.com"], iframe[src*="hcaptcha.net"]';
const selectorTimeout = selector => Object.assign(new Error(`Waiting for selector \`${selector}\` failed: fixture-private`), { name: 'TimeoutError' });
function fixture({ nodes = {}, href = 'https://www.max.co.il/login?private=secret', error = selectorTimeout(landing), interactive = false, result, evaluateError = false } = {}) {
  const events = [], calls = { login: 0, terminate: [], readState: 0 };
  let options;
  const page = { evaluate: async (fn, ...args) => {
    assert.equal(args.length, 0, 'a failed login must never proceed to data API requests');
    calls.readState++;
    if (evaluateError) throw Error('private browser information');
    const document = { querySelectorAll: selector => (nodes[selector] || []).map(visible => ({ visible, getBoundingClientRect: () => ({ width: visible ? 100 : 0, height: visible ? 100 : 0 }) })) };
    return runInNewContext(`(${fn.toString()})()`, { document, location: { href }, URL, getComputedStyle: element => ({ display: element.visible ? 'block' : 'none', visibility: 'visible' }) });
  } };
  const adapter = new MaxAdapter({ profile: { profileId: 'fixture-max', provider: 'max', label: 'MAX', credentials: { username: 'private-user', password: 'private-password' } }, companyId: 'max', interactive, createScraper: given => { options = given; return { page, initialize: async () => {}, login: async () => { calls.login++; if (result) return result; throw error; }, terminate: async success => { calls.terminate.push(success); } }; }, onDiagnostic: event => events.push(event) });
  return { adapter, calls, events, options: () => options };
}

for (const setup of [ { nodes: { [captcha]: [true] } }, { href: 'https://www.max.co.il/7f7c01e221604f25/?ssk=botmanager_support&secret=private' } ]) {
  test('MAX identifies a visible verification challenge or documented Radware route without leaking page information', async () => {
    const f = fixture(setup);
    await assert.rejects(f.adapter.scrape(), error => {
      assert.equal(error.code, 'CREDIT_LOGIN_VERIFICATION_REQUIRED');
      assert.equal(error.stage, 'LoginFlow');
      assert.equal(error.loginStep, 'landing-readiness');
      assert.equal(error.loginState, 'verification-challenge');
      assert.doesNotMatch(error.message, /private|hcaptcha|https:/);
      const publicError = bankBridgeCreditErrors([error])[0];
      assert.equal(publicError.code, error.code);
      assert.equal(publicError.loginState, error.loginState);
      return true;
    });
    assert.equal(f.calls.login, 1);
    assert.deepEqual(f.calls.terminate, [false]);
    for (const event of f.events.filter(event => event.errorClass)) {
      const safe = sanitizeCreditDiagnosticEvent(event);
      assert.equal(safe.loginState, 'verification-challenge');
      assert.equal(safe.loginStep, 'landing-readiness');
      assert.doesNotMatch(JSON.stringify(safe), /private|secret/);
    }
  });
}

for (const [setup, expectedState, step] of [
  [{ nodes: { [captcha]: [false] } }, 'unavailable', 'landing-readiness'],
  [{ nodes: { [captcha]: [true], '#user-name': [true], '#password': [true] } }, 'login-form', 'landing-readiness'],
  [{ nodes: { [landing]: [true] }, error: selectorTimeout('#login-password-link') }, 'landing-ready', 'open-login-popup'],
  [{ evaluateError: true }, 'unavailable', 'landing-readiness'],
  [{ error: Object.assign(new Error('Navigation timeout of 45000 ms exceeded'), { name: 'TimeoutError' }) }, 'unavailable', 'navigation'],
]) {
  test(`MAX timeout is not misreported as verification: ${expectedState}/${step}`, async () => {
    const f = fixture(setup);
    await assert.rejects(f.adapter.scrape(), error => error.code === 'CREDIT_LOGIN_TIMEOUT' && error.loginState === expectedState && error.loginStep === step);
    assert.deepEqual(f.calls.terminate, [false]);
  });
}

test('explicit bad password remains authoritative and does not inspect the page', async () => {
  const f = fixture({ result: { success: false, errorType: 'INVALID_PASSWORD' }, nodes: { [captcha]: [true] } });
  await assert.rejects(f.adapter.scrape(), { code: 'CREDIT_INVALID_PASSWORD' });
  assert.equal(f.calls.readState, 0);
  assert.deepEqual(f.calls.terminate, [false]);
});

test('unattended MAX keeps the original pinned scraper and bounded readiness wait', async () => {
  const f = fixture();
  await assert.rejects(f.adapter.scrape(), { code: 'CREDIT_LOGIN_TIMEOUT' });
  assert.equal(f.options().showBrowser, false);
  assert.equal(f.options().defaultTimeout, 45_000);
  assert.equal(f.options().navigationRetryCount, 0);
  assert.equal(f.calls.login, 1);
});

test('MAX verification evidence survives the profile orchestration and public boundary', async () => {
  const f = fixture({ nodes: { [captcha]: [true] } });
  const provider = creditProviderFixture({ sessions: { scrape: () => f.adapter.scrape() } });
  const result = await provider.scrape([creditProfile('fixture-max', 'max')]);
  assert.equal(result.coreSuccessCount, 0);
  assert.equal(result.syncedAt, null);
  assert.deepEqual(result.profiles, []);
  const error = result.errors[0];
  assert.equal(error.loginState, 'verification-challenge');
  assert.equal(error.loginStep, 'landing-readiness');
  assert.equal(bankBridgeCreditErrors([error])[0].code, 'CREDIT_LOGIN_VERIFICATION_REQUIRED');
  assert.equal(bankBridgeCreditErrors([error])[0].loginState, 'verification-challenge');
});

for (const [status, code] of [[403, 'CREDIT_AUTOMATION_BLOCKED'], [429, 'CREDIT_PROVIDER_RATE_LIMITED'], [503, 'CREDIT_PROVIDER_HTTP_ERROR']]) {
  test(`MAX explicit login HTTP ${status} is retained without automatic navigation retry or leaking URL`, async () => {
    const f = fixture({ error: new Error(`Failed to navigate to url https://www.max.co.il/login?secret=private, status code: ${status}`) });
    await assert.rejects(f.adapter.scrape(), error => error.code === code && error.stage === 'LoginPage' && error.httpStatus === status && error.loginStep === 'navigation' && !error.message.includes('secret'));
    assert.equal(f.options().navigationRetryCount, 0);
    assert.equal(f.calls.readState, 0);
    assert.equal(f.calls.login, 1);
    assert.ok(f.events.filter(event => event.errorClass).every(event => event.httpStatus === status));
    assert.deepEqual(f.calls.terminate, [false]);
  });
}

for (const [message, code, httpStatus] of [
  ['Max API login request failed (403)', 'CREDIT_AUTOMATION_BLOCKED', 403],
  ['Max API login request failed (429)', 'CREDIT_PROVIDER_RATE_LIMITED', 429],
  ['Max API login request failed (503)', 'CREDIT_PROVIDER_HTTP_ERROR', 503],
  ['Max API login returned a non-JSON response or challenge', 'CREDIT_LOGIN_HTML_RESPONSE', undefined],
  ['Max API login bootstrap is unavailable or blocked', 'CREDIT_LOGIN_UI_UNAVAILABLE', undefined],
]) {
  test(`MAX upstream login failure retains safe classification: ${code}`, async () => {
    const f = fixture({ error: new Error(message) });
    await assert.rejects(f.adapter.scrape(), error => error.code === code && error.stage === 'LoginApi' && error.httpStatus === httpStatus);
    assert.equal(f.calls.login, 1);
    assert.equal(f.calls.readState, 0);
    assert.deepEqual(f.calls.terminate, [false]);
    assert.ok(f.events.filter(event => event.errorClass).every(event => event.httpStatus === httpStatus));
  });
}

test('MAX always releases upstream resources when browser initialization fails partway through', async () => {
  const calls = [];
  const adapter = new MaxAdapter({ profile: creditProfile('fixture-max', 'max'), companyId: 'max', createScraper: () => ({
    initialize: async () => { calls.push('initialize'); throw new Error('synthetic initialization failure'); },
    login: async () => { assert.fail('login after initialization failure'); },
    terminate: async success => { calls.push(['terminate', success]); },
  }) });
  await assert.rejects(adapter.scrape());
  assert.deepEqual(calls, ['initialize', ['terminate', false]]);
});
