import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ADEX_LOOKUP, ADEX_PAGE } from './adapter.js';
import { parseAdexHistory, readAdexCheck, readAdexNonce } from './parser.js';

const FOUND = 'AX2026030201';
const UNKNOWN = '98765432101234';

type Row = Record<string, unknown>;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = () => JSON.parse(fixture('found.json')) as { success: boolean; data: Row[] };
const withRows = (change: (rows: Row[]) => Row[]) => {
  const reply = found();
  reply.data = change(reply.data);
  return reply;
};
const page = fixture('page.html');
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The page, then the check and the history, as the site answers them. */
const site = (history: string, check = fixture('check.json')) => vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
  if (String(url) === ADEX_PAGE) return new Response(page, { status: 200, headers: { 'Content-Type': 'text/html' } });
  const job = new URLSearchParams(String(init!.body)).get('job');
  return new Response(job === 'adex_verify_pod_ids' ? check : history, { status: 200, headers: { 'Content-Type': 'application/json' } });
});

describe('ADEx', () => {
  it('reads the steps newest first at their wall clocks, once each, staged by their status code', () => {
    const result = parseAdexHistory(found(), ' ax2026 030201 ');
    expect(result.events!.map(({ local_time, location, description, provider_code, stage }) => [local_time, location, description, provider_code, stage])).toEqual([
      ['2026-03-05T14:21:09', 'Agjencia Shembull', 'Porosia u dorëzua', 'DELIVERED', 'delivered'],
      ['2026-03-05T08:02:44', 'Agjencia Shembull', 'Porosia është tek korrieri', 'IN_COURIER', 'out_for_delivery'],
      ['2026-03-04T19:40:00', 'Agjencia Qendrore', 'Porosia u nis drejt agjencisë', 'IN_TRANSIT', 'in_transit'],
      ['2026-03-04T11:15:30', 'Agjencia Qendrore', 'Porosia u pranua në agjenci', 'ACCEPTED_IN_AGENCY', 'accepted'],
      ['2026-03-03T16:48:12', 'Agjencia Qendrore', 'Porosia u krijua', 'CREATED', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Porosia u dorëzua', last_update: null, last_update_local: '2026-03-05T14:21:09', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).not.toHaveProperty('delivered_at');
    expect(result).not.toHaveProperty('unread_estimates');
  });

  it('names the estimate of a parcel under way', () => {
    const result = parseAdexHistory(withRows((rows) => rows.map((row) => ({ ...row, estimatedDeliveryFrom: '2026-03-05' })).slice(1)), FOUND);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: null, unread_estimates: ['estimatedDeliveryFrom'] });
  });

  it('reads a stated offset as an instant, a payment as moving nothing, and an unknown code by its wording', () => {
    const paid = parseAdexHistory(withRows((rows) => [{ ...rows[0], dateCreated: '2026-03-05T15:00:00+01:00', statusName: 'PAID', description: 'Pagesa u krye' }, rows[0]!]), FOUND);
    expect(paid).toMatchObject({ current_stage: 'delivered', last_update: '2026-03-05T14:00:00.000Z', last_status_text: 'Pagesa u krye' });
    expect(paid.events![0]).not.toHaveProperty('stage');
    const worded = parseAdexHistory(withRows((rows) => [{ ...rows[0], statusName: 'ARCHIVED', description: 'Delivered to recipient' }]), FOUND);
    expect(worded.events![0]).toMatchObject({ provider_code: 'ARCHIVED', stage: 'delivered' });
    const bare = parseAdexHistory(withRows((rows) => [{ ...rows[0], statusName: null, agencyName: null }]), FOUND);
    expect(bare.events![0]).not.toHaveProperty('location');
    expect(bare.events![0]).not.toHaveProperty('provider_code');
  });

  it('reads no rows as not found, and a refusal, a failed check or only another code’s rows as inconclusive', () => {
    expect(() => parseAdexHistory(JSON.parse(fixture('not-found.json')), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAdexHistory(found(), 'AX2026030202')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAdexHistory({ success: false, message: 'Gabim' }, FOUND)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => readAdexCheck(JSON.parse(fixture('check.json')))).not.toThrow();
    expect(() => readAdexCheck({ success: false, message: 'Verifikoni email-in', show_form: true })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of [null, [], { success: 'yes' }, { success: true, data: {} }, withRows(() => ['x'] as never),
      withRows((rows) => [{ ...rows[0], description: '', statusName: '' }]), withRows((rows) => [{ ...rows[0], dateCreated: '05/03/2026 14:21' }]),
      withRows((rows) => [{ ...rows[0], dateCreated: '2026-02-30 14:21:09' }])]) {
      expect(() => parseAdexHistory(body, FOUND), JSON.stringify(body)?.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => readAdexNonce('<html></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(readAdexNonce(page)).toBe('0a1b2c3d4e');
  });

  it('reads the page’s nonce, then checks the code and asks its history as the page’s script does', async () => {
    const fetcher = site(fixture('not-found.json'));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9876 5432 101234' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([ADEX_PAGE, ADEX_LOOKUP, ADEX_LOOKUP]);
    expect(fetcher.mock.calls.slice(1).map(([, init]) => Object.fromEntries(new URLSearchParams(String(init!.body))))).toEqual(
      ['adex_verify_pod_ids', 'adex_get_order_history'].map((job) => ({ action: 'adex_backend_call', job, 'pod_codes[]': UNKNOWN, security: '0a1b2c3d4e' })));
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(adapter(environment(site(fixture('found.json')))).recognize!(FOUND)).resolves.toMatchObject({ known: true });
    for (const number of ['AB1', 'ABCDEFGH', 'AX2026;0302']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
  });

  it('reads a stale nonce, a rate limit, a refusal and a moved route apart from a missing parcel', async () => {
    const answer = (status: number, body: string) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async (url) => String(url) === ADEX_PAGE
      ? new Response(page, { status: 200 }) : new Response(body, { status })))).track({ number: FOUND }, { budgetMs: 2_000 });
    await expect(answer(403, '-1')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answer(403, '<html>Forbidden</html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answer(429, '')).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer(400, '0')).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer(200, '<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    const moved = adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 301, headers: { Location: '/' } }))));
    await expect(moved.track({ number: FOUND }, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });
});
