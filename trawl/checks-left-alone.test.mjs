import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { leaveChecksAlone } from './checks-left-alone.mjs';

// TRAWL 2.1's sources, reduced to how each check is found and answered. The lines
// the patches change are kept as upstream writes them. Every answer is a stand-in
// that notes its name in `ran`.
const upstream = {
  detect: `
export function hasCaptchaFox(html: string): boolean {
  if (!/captchafox/i.test(html)) return false
  return true
}
export function hasTcaptcha(html: string): boolean {
  if (!/tcaptcha_|TencentCaptcha/i.test(html)) return false
  return true
}
export function hasFunCaptcha(html: string): boolean {
  if (!/arkoselabs|funcaptcha|ArkoseEnforcement/i.test(html)) return false
  return true
}
export function needsJs(html: string): boolean {
  return hasShumei(html) || hasCaptchaFox(html) || hasTcaptcha(html) || hasFunCaptcha(html)
}
`,
  solvers: `
export async function solvePageCaptchas(page: Page, awaitTypes?: CaptchaType[]): Promise<SolveResult> {
  const attempted: string[] = []
  let mightHaveShumei: boolean
  let mightHaveBaxiaNc: boolean
  let mightHaveCaptchaFox: boolean
  let mightHaveTcaptcha: boolean
  if (awaitTypes && awaitTypes.length > 0) {
    mightHaveShumei = awaitTypes.includes("shumei")
    mightHaveBaxiaNc = awaitTypes.includes("baxia-nc")
    mightHaveCaptchaFox = awaitTypes.includes("captchafox")
    mightHaveTcaptcha = awaitTypes.includes("tcaptcha")
  } else {
    const html = await page.content()
    mightHaveShumei = hasShumei(html)
    mightHaveBaxiaNc = hasBaxiaPunish(html)
    mightHaveCaptchaFox = hasCaptchaFoxMarkup(html)
    mightHaveTcaptcha = hasTcaptchaMarkup(html)
  }
  if (mightHaveShumei) { attempted.push("shumei"); await answer("shumei") }
  if (mightHaveBaxiaNc && (await hasBaxiaNcWidget(page))) { attempted.push("baxia-nc"); await solveBaxiaNc(page) }
  if (mightHaveCaptchaFox) { attempted.push("captchafox"); await answer("captchafox") }
  if (mightHaveTcaptcha) { attempted.push("tcaptcha"); await answer("tcaptcha") }
  return { attempted }
}
`,
  baxia: `
export async function hasBaxiaNcWidget(page: Page): Promise<boolean> {
  for (let look = 0; look < 2; look++) {
    if ((await ncSlider(page)) || (await findBaxiaPuzzle(page))) return true
  }
  return false
}
export async function solveBaxiaNc(page: Page): Promise<boolean> {
  let widgetFrame: Frame | undefined
  {
    const first = await ncSlider(page)
    if (!first) {
      widgetFrame = await findBaxiaPuzzle(page)
      if (!widgetFrame) return false
      return answer("baxia-puzzle")
    }
    return answer("baxia-slider")
  }
}
`,
  challengeRouter: `
const defaultWaiters: ChallengeWaiters = {
  ddosGuard: () => answer("ddos-guard-wait").then(() => "ok"),
  kasada: (page, timeoutMs, originalUrl, signal) => waitForKasadaResolution(page, timeoutMs, originalUrl, 300, signal),
}
export async function routeChallengeWait(page: Page, html: string, waiters: ChallengeWaiters = defaultWaiters): Promise<string> {
  if (/ddos-guard/.test(html)) return waiters.ddosGuard(page, 1000)
  return /KPSDK/.test(html) ? await waiters.kasada(page, 1000, undefined, undefined) : "ok"
}
`,
  tier2: `
export async function runTier2Task(page: Page, budget: RequestBudget, capture: CaptureOptions = {}): Promise<string> {
  let html = await page.content()
    if (
      capture.anubisDetected &&
      hasAnubisChallenge(html) &&
      (await solveAnubis(page, budget.remaining(), budget.signal))
    )
      html = await page.content()
  return hasAnubisChallenge(html) ? "anubis-session-expired" : "ok"
}
`,
  browser: `
export async function runBrowserTierTask(page: Page, budget: RequestBudget, capture: CaptureOptions = {}): Promise<string> {
    let peekHtml = await page.content().catch(() => "")
    if (
      capture.anubisDetected &&
      hasAnubisChallenge(peekHtml) &&
      (await solveAnubis(page, budget.remaining(), budget.signal))
    )
      peekHtml = await page.content().catch(() => "")
  return hasAnubisChallenge(peekHtml) ? await answer("anubis-page-wait").then(() => "waited") : "ok"
}
`,
};

const prelude = `export const ran = []
const answer = async name => { ran.push(name); return true }
const hasShumei = html => html.includes("shumei")
const hasBaxiaPunish = html => html.includes("_____tmd_____")
const hasCaptchaFoxMarkup = html => hasCaptchaFox(html), hasTcaptchaMarkup = html => hasTcaptcha(html)
const ncSlider = async page => (await page.content()).includes("nc_1_n1z") ? {} : undefined
const findBaxiaPuzzle = async page => (await page.content()).includes("captchacappuzzle") ? {} : undefined
const waitForKasadaResolution = () => answer("kasada-wait").then(() => "ok")
const hasAnubisChallenge = html => html.includes("anubis_challenge")
const solveAnubis = () => answer("anubis-proof")
`;

let loads = 0;
async function load(sources) {
  const body = Object.values(sources).map(source => stripTypeScriptTypes(source, { mode: 'strip' })).join('\n');
  return import(`data:text/javascript;base64,${Buffer.from(`${prelude}${body}\n// ${loads += 1}`).toString('base64')}`);
}

// Made-up pages, one for each check.
const pages = {
  captchafox: '<div class="captchafox" data-sitekey="made-up"></div>',
  tcaptcha: '<div id="tcaptcha_iframe"></div><script>new TencentCaptcha("made-up")</script>',
  funcaptcha: '<script src="https://client-api.arkoselabs.com/v2/made-up/api.js"></script>',
  puzzle: '<form action="/_____tmd_____/punish?action=captchacappuzzle"></form>',
  kasada: '<script>window.KPSDK={}</script><script src="/made-up/ips.js"></script>',
  anubis: '<script id="anubis_challenge" type="application/json">{}</script>',
  slider: '<form action="/_____tmd_____/punish"><span id="nc_1_n1z"></span></form>',
  shumei: '<div class="shumei"></div>',
};
const budget = { remaining: () => 1000, signal: undefined };

/** What ran on each page, and what each page ended as. */
async function visit(sources) {
  const trawl = await load(sources);
  const seen = {};
  const during = async (name, task) => { trawl.ran.length = 0; const outcome = await task(); seen[name] = { outcome, ran: [...trawl.ran] }; };
  const page = html => ({ content: async () => html });
  const attempted = async (...args) => (await trawl.solvePageCaptchas(...args)).attempted.join();
  for (const name of ['captchafox', 'tcaptcha', 'puzzle', 'slider', 'shumei']) await during(name, () => attempted(page(pages[name])));
  for (const name of ['captchafox', 'tcaptcha']) {
    await during(`${name} awaited`, () => attempted(page(''), [name]));
    await during(`${name} over HTTP`, async () => trawl.needsJs(pages[name]));
  }
  await during('funcaptcha over HTTP', async () => trawl.needsJs(pages.funcaptcha));
  await during('puzzle alone', () => trawl.solveBaxiaNc(page(pages.puzzle)));
  await during('kasada', () => trawl.routeChallengeWait(page(pages.kasada), pages.kasada));
  await during('ddos-guard', () => trawl.routeChallengeWait(page('ddos-guard'), 'ddos-guard'));
  await during('anubis replayed', () => trawl.runTier2Task(page(pages.anubis), budget, { anubisDetected: true }));
  await during('anubis', () => trawl.runBrowserTierTask(page(pages.anubis), budget, { anubisDetected: true }));
  return seen;
}

test('none of the checks TRAWL 2.1 added an answer for is answered', async () => {
  const seen = await visit(leaveChecksAlone(upstream));
  for (const name of ['captchafox', 'tcaptcha', 'puzzle', 'captchafox awaited', 'tcaptcha awaited']) {
    assert.deepEqual(seen[name], { outcome: '', ran: [] }, name);
  }
  assert.deepEqual(seen['puzzle alone'], { outcome: false, ran: [] });
  // Their scripts alone do not send a page from HTTP to a browser.
  assert.equal(seen['captchafox over HTTP'].outcome, false);
  assert.equal(seen['tcaptcha over HTTP'].outcome, false);
  assert.equal(seen['funcaptcha over HTTP'].outcome, false);
  // Kasada's page ends as blocked without a wait.
  assert.deepEqual(seen.kasada, { outcome: 'captcha-required', ran: [] });
  // No proof comes from TRAWL: a browser waits for the page's own script, a replayed session ends.
  assert.deepEqual(seen['anubis replayed'], { outcome: 'anubis-session-expired', ran: [] });
  assert.deepEqual(seen.anubis, { outcome: 'waited', ran: ['anubis-page-wait'] });
});

test('what TRAWL answered before is answered still', async () => {
  const seen = await visit(leaveChecksAlone(upstream));
  assert.deepEqual(seen.slider, { outcome: 'baxia-nc', ran: ['baxia-slider'] });
  assert.deepEqual(seen.shumei, { outcome: 'shumei', ran: ['shumei'] });
  assert.deepEqual(seen['ddos-guard'], { outcome: 'ok', ran: ['ddos-guard-wait'] });
});

test('each of them runs without the patches', async () => {
  const seen = await visit(upstream);
  for (const [name, ran] of Object.entries({ captchafox: 'captchafox', tcaptcha: 'tcaptcha', puzzle: 'baxia-puzzle', 'captchafox awaited': 'captchafox',
    'tcaptcha awaited': 'tcaptcha', 'puzzle alone': 'baxia-puzzle', kasada: 'kasada-wait', 'anubis replayed': 'anubis-proof' })) {
    assert.deepEqual(seen[name].ran, [ran], name);
  }
  assert.equal(seen.anubis.ran[0], 'anubis-proof');
  assert.equal(seen['funcaptcha over HTTP'].outcome, true);
});

test('the patches stop when TRAWL\'s code has moved', () => {
  for (const [file, line] of [['detect', 'export function hasCaptchaFox(html: string): boolean {'], ['detect', 'export function hasTcaptcha(html: string): boolean {'],
    ['detect', 'export function hasFunCaptcha(html: string): boolean {'],
    ['solvers', 'awaitTypes.includes("captchafox")'], ['solvers', 'awaitTypes.includes("tcaptcha")'], ['solvers', 'hasCaptchaFoxMarkup(html)'],
    ['solvers', 'hasTcaptchaMarkup(html)'], ['baxia', '(await ncSlider(page)) || (await findBaxiaPuzzle(page))'], ['baxia', 'widgetFrame = await findBaxiaPuzzle(page)'],
    ['challengeRouter', 'waitForKasadaResolution(page, timeoutMs, originalUrl, 300, signal)'], ['tier2', 'solveAnubis('], ['browser', 'solveAnubis(']]) {
    assert.ok(upstream[file].includes(line), line);
    assert.throws(() => leaveChecksAlone({ ...upstream, [file]: upstream[file].replace(line, 'moved') }), new RegExp(`TRAWL ${file} changed`), line);
  }
});
