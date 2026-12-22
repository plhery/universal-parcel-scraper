import { readFileSync } from 'node:fs';
import { Agent } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fetchTrusting } from '../../core/transport/https.js';
import { adapter, FOREX_CARGO_AU_PAGE, ForexCargoAuTracker } from './adapter.js';
import { GLOBALSIGN_R46_ALPHASSL } from './certificate.js';
import { normalizeForexCargoAuNumber, parseForexCargoAu, wallClock } from './parser.js';

const trusting = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('../../core/transport/https.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../core/transport/https.js')>(), fetchTrusting: vi.fn(() => trusting),
}));

const SAMPLE = 'AUS000000';
const TOKEN = 'synthetic-form-token';
const VERSION = '1502c1a2ee3b7d8110fb8b2796510d5d';

type Page = { component: string; props: { errors: object; flash: Record<string, string | null>; boxDetails: Record<string, unknown> | null } };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Page;
const found = (change: (box: Record<string, unknown>) => void = () => {}): Page => {
  const page = fixture('found');
  change(page.props.boxDetails!);
  return page;
};
const history = (box: Record<string, unknown>) => box.history as Record<string, unknown>[];
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

const cookies = (...set: string[]) => {
  const headers = new Headers({ 'Content-Type': 'text/html; charset=UTF-8' });
  for (const cookie of set) headers.append('Set-Cookie', cookie);
  return headers;
};
/** The tracking page as served before a search: its page data names the form token and the build. */
const html = (data: unknown = { component: 'box-tracking', props: { csrfToken: TOKEN, boxDetails: null }, url: '/box-tracking', version: VERSION }) =>
  new Response(`<!doctype html><html><body><script data-page="app" type="application/json">${JSON.stringify(data)}</script></body></html>`,
    { headers: cookies('XSRF-TOKEN=xsrf-1; path=/', 'forex_cargo_australia_session=session-1; path=/; httponly') });
const redirect = () => new Response(null, { status: 302, headers: { Location: FOREX_CARGO_AU_PAGE, 'Set-Cookie': 'forex_cargo_australia_session=session-2; path=/; httponly' } });
const inertia = (page: unknown) => new Response(JSON.stringify(page), { headers: { 'Content-Type': 'application/json', 'X-Inertia': 'true' } });
type Call = [string, RequestInit];
const flow = (...responses: (() => Response)[]) => {
  const fetcher = vi.fn<typeof fetch>();
  for (const response of responses) fetcher.mockImplementationOnce(async () => response());
  return fetcher;
};

describe('Forex Cargo Australia numbers', () => {
  it('takes AUS and six to eight digits, the prefix optional', () => {
    expect(normalizeForexCargoAuNumber(' aus000000 ')).toBe(SAMPLE);
    expect(normalizeForexCargoAuNumber('AUS-123456')).toBe('AUS123456');
    expect(normalizeForexCargoAuNumber('12345678')).toBe('AUS12345678');
    for (const other of ['', 'AUS12345', 'AUS123456789', 'PHL123456', 'AUS12345A', 'YT2621200705470145']) {
      expect(() => normalizeForexCargoAuNumber(other), other).toThrow('Enter a Forex Cargo Australia reference');
    }
  });

  it('reads a row’s date and twelve-hour time as a wall clock', () => {
    expect(wallClock('Oct 06, 2020', '10:52AM')).toBe('2020-10-06T10:52');
    expect(wallClock('Jan 1, 2026', '12:05 AM')).toBe('2026-01-01T00:05');
    expect(wallClock('Jan 1, 2026', '12:05PM')).toBe('2026-01-01T12:05');
    expect(wallClock('Feb 30, 2026', '1:00PM')).toBeUndefined();
    expect(wallClock('2026-01-01', '1:00PM')).toBeUndefined();
    expect(wallClock('Jan 1, 2026', '13:00')).toBeUndefined();
  });
});

describe('Forex Cargo Australia tracking adapter', () => {
  it('opens the page, posts the digits with its form token and session, and reads the page it redirects to', async () => {
    const fetcher = flow(() => html(), redirect, () => inertia(fixture('found')));
    await expect(adapter(environment(fetcher)).track({ number: SAMPLE })).resolves.toMatchObject({ current_stage: 'accepted' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    const [[opened, openInit], [posted, postInit], [shown, showInit]] = fetcher.mock.calls as unknown as [Call, Call, Call];
    expect([opened, posted, shown].map(String)).toEqual([FOREX_CARGO_AU_PAGE, FOREX_CARGO_AU_PAGE, FOREX_CARGO_AU_PAGE]);
    expect(openInit).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(postInit).toMatchObject({ method: 'POST', body: `_token=${TOKEN}&reference_number=000000`, redirect: 'manual',
      headers: expect.objectContaining({ Cookie: 'XSRF-TOKEN=xsrf-1; forex_cargo_australia_session=session-1' }) });
    expect(showInit).toMatchObject({ method: 'GET', headers: expect.objectContaining({ 'X-Inertia': 'true', 'X-Inertia-Version': VERSION,
      Cookie: 'XSRF-TOKEN=xsrf-1; forex_cargo_australia_session=session-2' }) });
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'forex-cargo-au', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('trusts the intermediate its chain leaves out, over the global fetch and through a host’s own fetcher', async () => {
    trusting.mockImplementation(flow(() => html(), redirect, () => inertia(fixture('found'))));
    await expect(new ForexCargoAuTracker().fetch(SAMPLE)).resolves.toMatchObject({ events: expect.any(Array) });
    expect(fetchTrusting).toHaveBeenCalledWith([GLOBALSIGN_R46_ALPHASSL]);
    expect(trusting).toHaveBeenCalledTimes(3);
    const own = flow(() => html(), redirect, () => inertia(fixture('found')));
    await expect(adapter(environment(own)).track({ number: SAMPLE })).resolves.toMatchObject({ events: expect.any(Array) });
    expect((own.mock.calls[0]![1] as { dispatcher?: unknown }).dispatcher).toBeInstanceOf(Agent);
    expect(trusting).toHaveBeenCalledTimes(3);
  });

  it('reads the flash for a reference it holds no box under as not found', async () => {
    const fetcher = flow(() => html(), redirect, () => inertia(fixture('unknown-reference')));
    await expect(adapter(environment(fetcher)).track({ number: 'AUS123456' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, browser checks, expired forms and moved pages apart from a missing box', async () => {
    const answer = async (...responses: (() => Response)[]) => adapter(environment(flow(...responses, ...responses, ...responses)))
      .track({ number: SAMPLE }, { budgetMs: 2000 }).catch((error: unknown) => error);
    const page = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
    expect(await answer(page('', 429))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(page('<title>Just a moment...</title>', 403))).toMatchObject({ kind: 'challenge' });
    expect(await answer(page('<title>Just a moment...</title>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(page('<html><body>Forex Cargo</body></html>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => html({ component: 'box-tracking', props: {}, version: VERSION }))).toMatchObject({ kind: 'schema' });
    expect(await answer(page('', 503))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html(), page('Page Expired', 419))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => html(), () => new Response(null, { status: 302, headers: { Location: 'https://forexcargo.com.au/' } })))
      .toMatchObject({ kind: 'transport' });
    expect(await answer(() => html(), redirect, () => new Response('', { status: 409, headers: { 'X-Inertia-Location': FOREX_CARGO_AU_PAGE } })))
      .toMatchObject({ kind: 'transport' });
    expect(await answer(() => html(), redirect, page('<html></html>'))).toMatchObject({ kind: 'transport' });
  });
});

describe('Forex Cargo Australia pages', () => {
  it('reads the page’s example box on the office’s clock', () => {
    expect(parseForexCargoAu(fixture('found'), SAMPLE)).toEqual({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'wording:language',
      last_status_text: 'ACCEPTED AT FOREX WORLD PTY LTD (AUSTRALIA) OFFICE', last_update: null, last_update_local: '2020-10-06T10:52',
      expected_delivery: null,
      events: [{ local_time: '2020-10-06T10:52', description: 'ACCEPTED AT FOREX WORLD PTY LTD (AUSTRALIA) OFFICE', stage: 'accepted', stage_source: 'wording:language' }],
    });
  });

  it('orders the history newest first, drops repeated rows and leads with the latest staged one', () => {
    const page = found((box) => {
      const first = history(box)[0]!;
      box.status = 'DELIVERED';
      box.history = [first, { date: 'Nov 20, 2020', time: '3:15PM', status: 'DELIVERED' }, { ...first },
        { date: 'Oct 20, 2020', time: '9:00AM', status: 'LOADED IN CONTAINER' }];
    });
    const result = parseForexCargoAu(page, SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED', last_update_local: '2020-11-20T15:15' });
    expect(result.events!.map((event) => event.local_time)).toEqual(['2020-11-20T15:15', '2020-10-20T09:00', '2020-10-06T10:52']);
  });

  it('reads a box listed without history as known, and an answer about another box as indeterminate', () => {
    expect(() => parseForexCargoAu(found((box) => { box.history = []; }), SAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseForexCargoAu(fixture('found'), 'AUS123456')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads only its own flash for an unknown reference as not found', () => {
    expect(() => parseForexCargoAu(fixture('unknown-reference'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const other = fixture('unknown-reference');
    other.props.flash.error = 'Something went wrong.';
    expect(() => parseForexCargoAu(other, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    other.props.flash.error = null;
    expect(() => parseForexCargoAu(other, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a changed page', () => {
    for (const page of [null, {}, { component: 'home', props: {} }, { component: 'box-tracking', props: null },
      { component: 'box-tracking', props: { boxDetails: 'AUS000000' } }, found((box) => { box.invoiceNumber = null; }),
      found((box) => { box.history = {}; }), found((box) => { history(box)[0]!.date = '2020-10-06'; }),
      found((box) => { history(box)[0]!.status = ''; }), found((box) => { history(box)[0]!.time = 1052; }),
      found((box) => { box.history = []; box.status = null; })]) {
      expect(() => parseForexCargoAu(page, SAMPLE), JSON.stringify(page)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Forex Cargo Australia statuses', () => {
  it('stages the statuses by the shared English rules', () => {
    expect(statusMapAnswer({ carrier: 'forex-cargo-au', providerCode: null, description: 'ACCEPTED AT FOREX WORLD PTY LTD (AUSTRALIA) OFFICE' }))
      .toMatchObject({ kind: 'mapped', stage: 'accepted' });
  });
});
