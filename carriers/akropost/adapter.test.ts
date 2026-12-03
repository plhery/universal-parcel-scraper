import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { UpstreamNetworkError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { HISPAPOST_TRACKING } from '../hispapost/adapter.js';
import { adapter, AKROPOST_TRACKING, AkropostTracker } from './adapter.js';

const DELIVERED = 'AKZZ9000000017';
const UNKNOWN = 'AKZZ0000000001';
const TOKEN = 'SyntheticFormToken-0000000000000000000000000000000000000000000000000000000000000000000000';
// Akropost's host sets the session cookie under Hispapost's name.
const SESSION = '_hispapost_session=Synthetic%2BSession%3D%3D--0000000000--1111111111%3D%3D';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const page = () => html(fixture('page'), { headers: { 'Set-Cookie': `${SESSION}; path=/; httponly; samesite=lax` } });
/** The page, then the given answer to the form. */
const flow = (answer: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (_url, init) => (init?.method === 'POST' ? answer() : page()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Akropost HTTP adapter', () => {
  it('reads the page’s token and session on Akropost’s host, then posts the barcode there', async () => {
    const fetcher = flow(() => html(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new AkropostTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' akzz9000000017 ', { budgetMs: 1000 }))
      .resolves.toEqual({
        status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Entregado',
        last_update: '2026-03-14T12:05:00+01:00', expected_delivery: null, delivered_at: '2026-03-14T12:05:00+01:00',
        timezone: 'Europe/Madrid', summary_only: true,
        events: [{ time: '2026-03-14T12:05:00+01:00', description: 'Entregado', stage: 'delivered', stage_source: 'carrier_map' }],
      });
    const [[pageUrl, pageInit], [formUrl, formInit]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect([String(pageUrl), String(formUrl)]).toEqual([AKROPOST_TRACKING, AKROPOST_TRACKING]);
    expect(AKROPOST_TRACKING).not.toBe(HISPAPOST_TRACKING);
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(formInit).toMatchObject({ method: 'POST', redirect: 'manual', headers: { Cookie: SESSION, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(formInit.body)))).toEqual({ authenticity_token: TOKEN, barcode: DELIVERED });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'akropost', step: 'direct', outcome: 'ok' }));
  });

  it('reads the tracker’s message for the barcode asked as not found, under Akropost’s name', async () => {
    await expect(carrier(flow(() => html(fixture('not-found'), { status: 422 }))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found', provider: 'Akropost' });
    await expect(carrier(flow(() => html(fixture('not-found'), { status: 422 }))).track({ number: DELIVERED }))
      .rejects.toMatchObject({ kind: 'schema', provider: 'Akropost' });
  });

  it('refuses an answer for another barcode, and keeps blocks, rate limits and a refused token apart from a missing parcel', async () => {
    const lookup = (answer: () => Response, number = DELIVERED) => carrier(flow(answer)).track({ number });
    await expect(lookup(() => html(fixture('delivered')), 'AKZZ9000000025')).rejects.toMatchObject({ kind: 'schema', provider: 'Akropost' });
    await expect(lookup(() => html('Forbidden', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html('Too many requests', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(() => html('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(() => html('', { status: 302, headers: { Location: 'https://intranet.akropost.com/users/sign_in' } })))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(() => html('<html><body>Error</body></html>', { status: 422 }))).rejects.toMatchObject({ kind: 'schema' });
    const noSession = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('page')));
    await expect(carrier(noSession).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'schema', provider: 'Akropost' });
    expect(noSession).toHaveBeenCalledTimes(1);
  });

  it('starts again with a new page once when Akropost cannot be reached', async () => {
    let calls = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return init?.method === 'POST' ? html(fixture('delivered')) : page();
    });
    await expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET', 'POST']);
    const failing = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(carrier(failing).track({ number: DELIVERED }, { budgetMs: 2000 })).rejects.toBeInstanceOf(UpstreamNetworkError);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('rejects what is not a barcode without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'ABCDEFGH', 'AB12', `AK${'0'.repeat(40)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input', provider: 'Akropost' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('is never asked to recognize a number, since the tracker answers Hispapost’s barcodes too', () => {
    expect(carrier(vi.fn<typeof fetch>())).not.toHaveProperty('recognize');
    for (const number of [DELIVERED, 'CNES90000000025', 'BAE90000H900000001']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('akropost');
      expect(recognitionCandidates(number).map(({ carrier: id }) => id), number).not.toContain('akropost');
    }
  });
});
