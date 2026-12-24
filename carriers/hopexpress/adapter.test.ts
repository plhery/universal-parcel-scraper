import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HOPEXPRESS_PAGE, HopexpressTracker } from './adapter.js';
import { parseHopexpress } from './parser.js';

const FOUND = 'ZZ2026030201';
const UNKNOWN = 'CE9876543210';

type Reply = Record<string, unknown> & { historyStatuses: { statusTime: string; statusValue: string }[] };
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const found = () => JSON.parse(text('found')) as Reply;
const changed = (change: (reply: Reply) => void) => {
  const reply = found();
  change(reply);
  return reply;
};
// The page answers JSON as text/html.
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Hopexpress', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by D Express\'s wording', () => {
    const result = parseHopexpress(found(), ' zz20 2603 0201 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-04T13:20:41', 'Pošiljka je isporučena primaocu', 'delivered'],
      ['2026-03-04T08:12:40', 'Pošiljka zadužena za isporuku', 'out_for_delivery'],
      ['2026-03-03T16:05:31', 'Pošiljka je preuzeta od pošiljaoca', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Pošiljka je isporučena primaocu',
      last_update: null, last_update_local: '2026-03-04T13:20:41', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(result).toMatchObject({ receiver_name: 'Sam********', receiver_address: 'Sam********\nSample Town' });
    expect(viewerText(result)).not.toMatch(/Sam\*/);
    expect(JSON.stringify(result)).not.toMatch(/Primalac|panel/);
    expect(parseHopexpress(changed((body) => { body.htmlTable = ''; }), FOUND)).not.toHaveProperty('receiver_name');
  });

  it('keeps equal clocks in the reply’s order, the later one newer, and reads the year-first clock', () => {
    const tied = parseHopexpress(changed((body) => {
      body.historyStatuses = [{ statusTime: '2026-03-03 16:05', statusValue: 'Prijem' }, { statusTime: '2026-03-03 16:05', statusValue: 'Otprema' }];
    }), FOUND);
    expect(tied.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-03-03T16:05:00', 'Otprema'], ['2026-03-03T16:05:00', 'Prijem']]);
  });

  it('reads the notice as not found, a code without scans as no history, and a refusal or another code as inconclusive', () => {
    expect(() => parseHopexpress(JSON.parse(text('not-found')), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHopexpress({ flag: false, info: 'Pošiljka ne postoji.' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHopexpress({ flag: false, info: 'Neophodno je uneti ID pošiljke.' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHopexpress(changed((body) => { body.historyStatuses = []; }), FOUND)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseHopexpress(found(), 'ZZ2026030202')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of [null, [], { flag: 'yes' }, changed((reply) => { delete reply.shipmentCode; }),
      changed((reply) => { reply.historyStatuses = 'x' as never; }), changed((reply) => { reply.historyStatuses = ['x'] as never; }),
      changed((reply) => { reply.historyStatuses[0]!.statusValue = ''; }), changed((reply) => { reply.historyStatuses[0]!.statusTime = '03/03/2026 16:05'; }),
      changed((reply) => { reply.historyStatuses[0]!.statusTime = '30.02.2026 16:05:31'; }), changed((reply) => { reply.historyStatuses[0]!.statusTime = '03.03.2026 24:05:31'; })]) {
      expect(() => parseHopexpress(body, FOUND), JSON.stringify(body)?.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the code in capitals as the tracking page does, once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('not-found')));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ce98 7654 3210' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(HOPEXPRESS_PAGE);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ ajax: 'yes', task: 'search', 'data[package_tracking_search]': UNKNOWN });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('found')));
    await expect(adapter(environment(answered)).recognize!(FOUND)).resolves.toMatchObject({ known: true });
    for (const number of ['ZZ20260302', 'ZZ20260302011', 'ZZ2026-0302;1', 'ABCDEFGHIJKL']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
  });

  it('reads a rate limit, a refusal, a bot check and a moved route apart from a missing shipment', async () => {
    const answer = (response: () => Response) => new HopexpressTracker({ fetcher: vi.fn<typeof fetch>().mockImplementation(async () => response()) })
      .fetch(FOUND, { budgetMs: 2_000 });
    await expect(answer(() => reply('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer(() => reply('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answer(() => reply('<html><title>Just a moment...</title></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answer(() => reply('<html>maintenance</html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(answer(() => reply('', { status: 302, headers: { Location: '/' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer(() => reply('', { status: 404 }))).rejects.toMatchObject({ kind: 'transport' });
  });
});
