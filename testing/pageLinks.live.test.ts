import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, type Browser } from 'playwright-core';
import { CARRIERS, localizedCarrierUrl } from '../core/catalog/index.js';
import { parcelTrackingLinks } from '../core/catalog/parcel.js';
import { CARRIER_CATALOG, type CarrierId } from '../generated/catalog.js';
import { requestError, uncheckedHelpPages, type HelpPageSnapshot } from './helpPages.js';
import { landedHome, pageLinkVerdict, uncheckedPageLanguages, type PageLink, type PageLinkSight, type PageLinkVerdict } from './pageLinks.js';
import { firstVisitReloads, trackingLinkCases } from './trackingLinkCases.js';
import { isAlibabaSliderCheck } from './trackingLinkProbe.js';

const REQUEST_TIMEOUT_MS = 25_000;
// A tracker may show its form first and the number later: a page is read until it passes, this often, two seconds apart.
const READS = 6;

interface Check extends PageLink { name: string; carrier: CarrierId; phone?: boolean }

/**
 * What the other link checks leave out: the tracking page in each language the catalog names besides English, one
 * tracking link of each carrier on a phone, and help pages that now open their site's front page. The carrier-canary
 * workflow opens the languages weekly and carrier-phone-links the phone pages monthly, each by its group's title.
 */
const checks: Check[] = [];
const phoned = new Set<CarrierId>();
for (const { carrier, provider, number, forwarding, route, shipmentNotFound: absence } of trackingLinkCases) {
  const [link] = parcelTrackingLinks({ carrier, trackingNumber: number, trackingProvider: provider });
  if (!link) continue;
  const name = carrier + (provider ? '/' + provider : '');
  const carried = forwarding === undefined ? number : undefined;
  const english = localizedCarrierUrl(carrier, link.url, 'en');
  if (!phoned.has(carrier)) checks.push({ name, carrier, url: english, number: carried, tracker: route, absence, phone: true });
  phoned.add(carrier);
  if (provider || uncheckedPageLanguages[carrier] || !('pageLanguages' in CARRIER_CATALOG[carrier])) continue;
  for (const locale of ['de', 'fr', 'it', 'es', 'pt', 'pl']) {
    const url = localizedCarrierUrl(carrier, link.url, locale);
    if (url !== english) checks.push({ name: `${name} in ${locale}`, carrier, url, number: carried, tracker: route, locale });
  }
}
for (const { id, helpUrl } of Object.values(CARRIERS)) {
  if (helpUrl && !uncheckedHelpPages[id]) checks.push({ name: `${id} help page`, carrier: id, url: helpUrl });
}

const REASONS: Partial<Record<PageLinkVerdict, string>> = {
  home: 'opens the front page of the site', lost: 'opens a page without the number', language: 'opens in another language',
  missing: 'opens a missing page', moved: 'leads to another site', gone: 'has a host that no longer resolves', down: 'got no answer',
};

const groups: [title: string, checks: Check[]][] = [
  ['carrier links in another language', checks.filter(check => check.locale)],
  ['carrier links on a phone', checks.filter(check => check.phone)],
  ['carrier help pages that open the front page', checks.filter(check => !check.locale && !check.phone)],
];

describe.each(groups)('%s', (_title, group) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: process.env.TRACKING_CHROMIUM_PATH || chromium.executablePath(), headless: true });
  });
  afterAll(async () => { await browser?.close(); });

  it.for(group)('$name', { timeout: 2 * REQUEST_TIMEOUT_MS + READS * 5000, concurrent: true }, async (check, context) => {
    const system = check.phone ? 'Linux; Android 10; K' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
    const session = await browser.newContext({
      locale: check.locale ?? 'en-US',
      userAgent: `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()}${check.phone ? ' Mobile' : ''} Safari/537.36`,
      ...(check.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}),
    });
    let verdict: PageLinkVerdict = 'down';
    let seen: HelpPageSnapshot = { error: 'no answer' };
    try {
      const page = await session.newPage();
      const sight: PageLinkSight = {};
      let status = 0;
      let slider = false;
      page.on('response', (response) => {
        if (isAlibabaSliderCheck(response.headers())) slider = true;
        if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) status = response.status();
      });
      page.on('request', (request) => {
        if (check.number && ['fetch', 'xhr'].includes(request.resourceType()) && new URL(request.url()).pathname !== new URL(check.url).pathname
          && `${request.url()}\n${request.postData() ?? ''}`.includes(check.number)) sight.numberTaken = true;
      });
      if (firstVisitReloads.has(check.carrier)) {
        await page.goto(check.url, { waitUntil: 'load', timeout: REQUEST_TIMEOUT_MS });
        await page.waitForTimeout(5000);
        await page.goto('about:blank');
      }
      await page.goto(check.url, { waitUntil: 'domcontentloaded', timeout: REQUEST_TIMEOUT_MS });
      for (let read = 0; read < READS; read++) {
        await page.waitForTimeout(2000);
        // Some trackers show their result in a frame, and most keep the number in their field. A hidden frame says nothing.
        const parts = await Promise.all(page.frames().map(frame => frame.evaluate(() => !document.body?.getClientRects().length ? '' : [document.body.innerText,
          ...[...document.querySelectorAll<HTMLInputElement>('input, textarea')].map(field => field.value)].join('\n')).catch(() => '')));
        sight.htmlLang = await page.evaluate(() => document.documentElement.lang).catch(() => '');
        seen = { status, url: page.url(), title: await page.title().catch(() => ''), text: parts.join('\n') };
        verdict = slider ? 'blocked' : pageLinkVerdict(check, seen, sight);
        if (verdict === 'answers' && read > 0) break;
      }
    } catch (error) {
      seen = { error: requestError(error) };
      verdict = pageLinkVerdict(check, seen);
    } finally {
      await session.close().catch(() => undefined);
    }
    if (verdict === 'blocked') context.skip('Carrier bot protection: the page remains unverified');
    if (verdict === 'answers') return;
    // The weekly check of the help pages reports the other faults.
    if (!check.phone && !check.locale && !('url' in seen && landedHome(check.url, seen.url))) return;
    throw new Error(`The link ${REASONS[verdict] ?? verdict} (${'error' in seen ? seen.error : `HTTP ${seen.status} at ${new URL(seen.url).origin}${new URL(seen.url).pathname}`})`);
  });
});
