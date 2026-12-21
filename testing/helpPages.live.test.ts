import { afterAll, beforeAll, describe, it } from 'vitest';
import { chromium, type Browser } from 'playwright-core';
import { CARRIERS } from '../core/catalog/index.js';
import type { CarrierId } from '../generated/catalog.js';
import { brokenHelpPage, helpPageFailure, helpPageVerdict, requestError, uncheckedHelpPages, type HelpPageSnapshot } from './helpPages.js';

const REQUEST_TIMEOUT_MS = 25_000;
// Time for a page's own script to send it elsewhere after it loads.
const SETTLE_MS = 3000;

// Several carriers share one page; each page is opened once.
const helpPages = [...Object.values(CARRIERS).reduce((pages, carrier) => {
  if (carrier.helpUrl && !uncheckedHelpPages[carrier.id]) {
    pages.set(carrier.helpUrl, [...pages.get(carrier.helpUrl) ?? [], carrier.id]);
  }
  return pages;
}, new Map<string, CarrierId[]>())].map(([url, carriers]) => ({ url, name: carriers.join(', ') }));

// A browser's headers. A bare `en` language gets some Chinese forwarders' sites an error page.
const HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
};

async function plainRequest(url: string): Promise<HelpPageSnapshot> {
  try {
    const response = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    // The start of the page names a challenge; a help page can be large. Its scripts are no wording.
    const html = (await response.text().catch(() => '')).slice(0, 200_000);
    const title = /<title[^>]*>([^<]*)/i.exec(html)?.[1]?.trim() ?? '';
    const text = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
    return { status: response.status, url: response.url, title, text };
  } catch (error) {
    return { error: requestError(error) };
  }
}

describe('carrier help pages (a plain request, then a browser)', () => {
  let browser: Browser;
  let userAgent: string;
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: process.env.TRACKING_CHROMIUM_PATH || chromium.executablePath(),
      headless: true,
    });
    // A desktop Chrome agent that matches the browser, as for the tracking links: DHL's and
    // PostNL's sites reset HTTP/2 streams for the default HeadlessChrome agent.
    const platform = process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
    userAgent = `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`;
  });
  afterAll(async () => { await browser?.close(); });

  // The parcel's page links the carrier's help page once the parcel stops moving. A link counts as
  // broken only when a plain request and a browser both find it dead or sent to another site; a bot
  // wall leaves it unverified, and the canary issue asks about it only when the next week's run fails too.
  it.for(helpPages)('$name links a help page that answers', { timeout: 2 * REQUEST_TIMEOUT_MS + SETTLE_MS + 15_000, concurrent: true }, async ({ url }, context) => {
    const plain = await plainRequest(url);
    const first = helpPageVerdict(url, plain);
    if (first === 'answers') return;
    if (first === 'blocked') context.skip('Carrier bot protection: help page remains unverified');
    const page = await browser.newPage({ locale: 'en-US', userAgent });
    let rendered: HelpPageSnapshot;
    try {
      let status: number | undefined;
      page.on('response', (response) => {
        if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) status = response.status();
      });
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: REQUEST_TIMEOUT_MS });
      await page.waitForTimeout(SETTLE_MS);
      rendered = {
        status: status ?? response?.status() ?? 0, url: page.url(), title: await page.title().catch(() => ''),
        text: await page.locator('body').innerText({ timeout: 3000 }).catch(() => ''),
      };
    } catch (error) {
      rendered = { error: requestError(error) };
    } finally {
      await page.close().catch(() => undefined);
    }
    const second = helpPageVerdict(url, rendered);
    if (second === 'blocked') context.skip('Carrier bot protection in the browser: help page remains unverified');
    // Address and status only, like the tracking links: failure lines are published.
    context.expect(brokenHelpPage(second) ? second : 'answers', helpPageFailure(second, plain, rendered)).toBe('answers');
  });
});
