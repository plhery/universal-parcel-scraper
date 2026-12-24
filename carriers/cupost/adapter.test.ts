import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, CUPOST_TRACKER, CupostTracker } from './adapter.js';
import { normalizeCupostNumber, parseCupostPage } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample whose archived and live replies are `in-transit.html` and `delivered.html`.
const SAMPLE = '364776877291';
// A public sample of an archived older page: `not-found.html` is the live tracker's answer for it.
const EXPIRED = '6409909085';
// Invented: another number of the same shape.
const OTHER = '364700000006';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const reply = (body: string | null, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch, userAgent?: string) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent });
const failure = (run: () => unknown) => { try { run(); } catch (error) { return error; } return undefined; };
/** The live reply's scan list with these rows, each `[day, time, step, place?]`. */
const withScans = (...rows: [string, string, string, string?][]) => fixture('delivered').replace(/<ul class="tracking-result-detail[^"]*">[\s\S]*?<\/ul>/,
  `<ul class="tracking-result-detail mt-30">${rows.map(([day, time, step, place]) => `<li class="tracking-result-detail-item">
  <span class="tracking-result-detail-date fsize-14">${day}<br>${time}</span>
  <div class="tracking-result-detail-right"><span class="tracking-result-detail-title">${step}</span>
  ${place === undefined ? '' : `<div class="tracking-result-detail-bottom"><span class="tracking-result-detail-name">${place}</span><span class="tracking-result-detail-phone">010-0000-0000</span></div>`}</div></li>`).join('')}</ul>`);

describe('CUpost numbers', () => {
  it('takes ten to thirteen digits, as printed', () => {
    expect(normalizeCupostNumber(` ${SAMPLE.slice(0, 4)}-${SAMPLE.slice(4, 8)}-${SAMPLE.slice(8)} `)).toBe(SAMPLE);
    expect(normalizeCupostNumber(EXPIRED)).toBe(EXPIRED);
    expect(normalizeCupostNumber('3647000000061')).toBe('3647000000061');
    for (const other of ['', '364700000', '36470000000612', '36470000A006', 'X'.repeat(70)]) {
      expect(() => normalizeCupostNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('CUpost tracking adapter', () => {
  it('opens the result page for the number with the supplied transport, signal and User-Agent', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    await expect(carrier(fetcher, 'SyntheticHost/1.0').track({ number: ` ${SAMPLE} ` })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${CUPOST_TRACKER}?invoice_no=${SAMPLE}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ 'User-Agent': 'SyntheticHost/1.0', 'Accept-Language': 'ko-KR,ko;q=0.9' }) });
    expect(carrier(fetcher)).toMatchObject({ id: 'cupost', recordsSteps: true, steps: ['direct'] });
  });

  it('refuses a number CUpost does not issue without asking', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).track({ number: '36470' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(new CupostTracker({ fetcher }).fetch(SAMPLE, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes only a parcel the page shows', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')))).recognize!(SAMPLE))
      .resolves.toMatchObject({ known: true });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('not-found')))).recognize!(EXPIRED))
      .resolves.toEqual({ known: false });
  });

  it('keeps refusals, verification pages, error pages, moved routes and other replies apart from a missing parcel', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: SAMPLE }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => reply(fixture('not-found')))).toMatchObject({ kind: 'not_found' });
    expect(await answer(() => reply('', { status: 429, headers: { 'Retry-After': '30' } }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => reply('<title>Access Denied</title>', { status: 403 }))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => reply('<title>Just a moment...</title><script>window._cf_chl_opt={}</script>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => reply('<title>Error</title>', { status: 500 }))).toMatchObject({ kind: 'indeterminate' });
    for (const status of [404, 410]) expect(await answer(() => reply('<h1>Not Found</h1>', { status }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => reply(null, { status: 302, headers: { Location: 'https://www.cupost.co.kr/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => reply(''))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => reply('<title>CU포스트</title><div class="tracking-wrap"></div>'))).toMatchObject({ kind: 'schema' });
  });

  it('ends with the budget when the host does not answer', async () => {
    const hanging = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    const started = performance.now();
    const ended = await carrier(hanging).track({ number: SAMPLE }, { budgetMs: 50 }).catch((error: unknown) => error);
    expect(ended).toMatchObject({ kind: expect.stringMatching(/^(?:budget|transport)$/) });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('CUpost result pages', () => {
  it('reads the archived reply: relayed scans oldest first turned newest first, and the store’s acceptance', () => {
    const result = parseCupostPage(fixture('in-transit'), SAMPLE);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'SM입고', last_update: null, last_update_local: '2024-06-20T18:44:14', expected_delivery: null, service_name: '국내택배' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2024-06-20T18:44:14', 'SM입고', '동탄MP', 'in_transit'],
      ['2024-06-20T12:00:52', '집화처리', '경기화성남동탄', 'accepted'],
      // The archived page masks the store.
      ['2024-06-19T21:05:00', '접수완료', undefined, 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
  });

  it('reads the live reply: CUpost’s summary newest first, to the minute, and the store', () => {
    const result = parseCupostPage(fixture('delivered'), SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '배송완료', last_update_local: '2024-06-21T11:15:00' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2024-06-21T11:15:00', '배송완료', undefined, 'delivered'],
      ['2024-06-21T10:53:00', '배송중', undefined, 'in_transit'],
      ['2024-06-20T12:00:00', '택배집하', undefined, 'accepted'],
      ['2024-06-19T21:05:00', '접수완료', 'CU동탄방교점', 'accepted'],
    ]);
  });

  it('reads the recipient’s and the sender’s masked names, and keeps the goods, the payment and phones out of the result', () => {
    const names = ['이*한', '샘*샵'];
    const named = (page: string) => names.reduce((html, name) => html.replace(/(<span class="tracking-name[^"]*">)(<\/span>)/, `$1${name}$2`), page);
    const result = parseCupostPage(named(withScans(['2026-03-02', '09:10:11', '집화처리', '샘플지점 010-0000-0000'], ['2026-03-02', '10:00:00', 'SM입고', '김*수 기사'])), SAMPLE);
    expect(result).toMatchObject({ receiver_name: '이*한', sender_name: '샘*샵' });
    for (const value of ['디지털', '선불', '010', '기사']) expect(JSON.stringify(result)).not.toContain(value);
    expect(viewerText(result)).not.toContain('이*한');
    expect(JSON.stringify(result)).toContain('샘플지점');
    for (const field of ['receiver_name', 'sender_name']) expect(parseCupostPage(fixture('delivered'), SAMPLE)).not.toHaveProperty(field);
  });

  it('binds the page to the whole number asked', () => {
    expect(failure(() => parseCupostPage(fixture('delivered'), OTHER))).toMatchObject({ kind: 'indeterminate' });
    expect(failure(() => parseCupostPage(fixture('delivered').replace(`>${SAMPLE}<`, `>${SAMPLE}0<`), SAMPLE))).toMatchObject({ kind: 'indeterminate' });
    expect(failure(() => parseCupostPage(fixture('delivered').replace(`>${SAMPLE}<`, '><'), SAMPLE))).toMatchObject({ kind: 'schema' });
    expect(parseCupostPage(fixture('delivered').replace(`>${SAMPLE}<`, `>${SAMPLE.slice(0, 4)}-${SAMPLE.slice(4, 8)}-${SAMPLE.slice(8)}<`), SAMPLE).events).toHaveLength(4);
  });

  it('reads only the page’s own empty answer as not found', () => {
    expect(failure(() => parseCupostPage(fixture('not-found'), EXPIRED))).toMatchObject({ kind: 'not_found' });
    expect(failure(() => parseCupostPage(fixture('not-found').replace('결과가 없습니다', '결과를 불러오지 못했습니다'), EXPIRED))).toMatchObject({ kind: 'schema' });
    expect(failure(() => parseCupostPage(fixture('not-found').replace('<ul class="tracking-list">', `<span class="box-row"><span>${OTHER}</span></span><ul class="tracking-list">`), EXPIRED)))
      .toMatchObject({ kind: 'indeterminate' });
  });

  it('refuses a changed scan rather than dropping it', () => {
    for (const page of [withScans(['2026-02-30', '09:10', '배송중']), withScans(['2026-03-02', '24:10', '배송중']), withScans(['2026-03-02', '09:10', ''])]) {
      expect(failure(() => parseCupostPage(page, SAMPLE))).toMatchObject({ kind: 'schema' });
    }
  });

  it('sorts by clock whatever the page’s order, and keeps one copy of a repeated scan', () => {
    const result = parseCupostPage(withScans(['2026-03-02', '09:10:11', '집화처리', 'A'], ['2026-03-03', '07:00:00', 'SM입고', 'B'],
      ['2026-03-03', '07:00:00', 'SM입고', 'B'], ['2026-03-02', '22:00:00', 'Synthetic unmapped step', 'C']), SAMPLE);
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-03-03T07:00:00', 'SM입고', 'in_transit'],
      ['2026-03-02T22:00:00', 'Synthetic unmapped step', undefined],
      ['2026-03-02T09:10:11', '집화처리', 'accepted'],
      ['2024-06-19T21:05:00', '접수완료', 'accepted'],
    ]);
  });

  it('takes CUpost’s own status when the newest scan has no stage', () => {
    const page = withScans(['2026-03-02', '09:10:11', '집화처리'], ['2026-03-03', '07:00:00', 'Synthetic unmapped step']);
    expect(parseCupostPage(page, SAMPLE)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Synthetic unmapped step' });
    expect(parseCupostPage(page.replace('>배송완료</span>\n\t\t\t\t\t\t\t</div>', '>Synthetic status</span>\n\t\t\t\t\t\t\t</div>'), SAMPLE))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
  });

  it('reads a parcel without scans as its acceptance at the store, else as no history', () => {
    expect(parseCupostPage(withScans(), SAMPLE).events).toEqual([
      { local_time: '2024-06-19T21:05:00', description: '접수완료', location: 'CU동탄방교점', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    const bare = fixture('delivered').replace(/<ul class="tracking-result-detail[^"]*">[\s\S]*?<\/ul>/, '').replace('2024-06-19 21:05', '');
    expect(failure(() => parseCupostPage(bare, SAMPLE))).toMatchObject({ kind: 'indeterminate', reason: 'listed' });
  });

  it('answers each step statuses.json records by its stage', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    }
  });
});
