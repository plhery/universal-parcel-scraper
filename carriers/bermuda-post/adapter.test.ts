import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, BermudaPostTracker } from './adapter.js';
import { BERMUDA_POST_TRACK, bermudaPostItemUrl, normalizeBermudaPostNumber, parseBermudaPost } from './parser.js';
import { bermudaPostEventStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'EE000000005US';
const ACCEPTED = 'RR000000005BM';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const PUBLIC = /track-and-trace-number-style">\s*([A-Z]{2}\d{9}[A-Z]{2})\s*</.exec(page('not-found'))![1]!;
const response = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Bermuda Post Office tracking adapter', () => {
  it('opens the page the Track your item form opens for one item code, with no session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(page('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const result = await new BermudaPostTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ee 000 000 005 us ', { budgetMs: 5000 });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${BERMUDA_POST_TRACK}?trackNumber=${DELIVERED}`);
    expect(bermudaPostItemUrl(ACCEPTED)).toBe('https://www.bermudapost.bm/track-your-item/?trackNumber=RR000000005BM');
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'bermuda-post', step: 'direct', outcome: 'ok' }));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Deliver item (Inb)', last_update: null, last_update_local: '2026-03-12T14:41:00', expected_delivery: null });
  });

  it('reads the scans newest first as wall clocks, with their offices, and keeps a repeated scan once', () => {
    const result = parseBermudaPost(page('delivered'), DELIVERED);
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2026-03-12T14:41:00', 'HAMILTON PARCEL POST', 'Deliver item (Inb)', 'delivered'],
      ['2026-03-12T09:05:00', 'HAMILTON PARCEL POST', 'Receive item at delivery office (Inb)', 'in_transit'],
      ['2026-03-11T16:30:00', 'GPO Parcel Post', 'Return item from customs (Inb)', 'in_transit'],
      ['2026-03-10T11:12:00', 'GPO Parcel Post', 'Send item to customs (Inb)', 'customs'],
      ['2026-03-10T10:58:00', 'GPO Parcel Post', 'Receive item at office of exchange (Inb)', 'in_transit'],
      ['2026-03-06T19:15:00', 'SAMPLE EXCHANGE OFFICE', 'Send item abroad (EDI-received)', 'in_transit'],
      ['2026-03-05T00:02:00', 'SAMPLE OFFICE', 'Receive item from customer (Otb)', 'accepted'],
    ]);
    expect(result.events!.every((event) => !event.time && event.stage_source === 'carrier_map')).toBe(true);
    // The next office under a scan is a plan, not a scan.
    expect(JSON.stringify(result.events)).not.toMatch(/Next Office/);
    expect(result.events!.filter((event) => event.location === 'HAMILTON PARCEL POST')).toHaveLength(2);
  });

  it('reads the live layout of a found item, its one scan the current one', () => {
    expect(parseBermudaPost(page('accepted'), ACCEPTED)).toEqual({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: 'Receive item from customer (Otb)', last_update: null, last_update_local: '2019-08-27T01:57:00', expected_delivery: null,
      events: [{ local_time: '2019-08-27T01:57:00', location: 'GPO Parcel Post', description: 'Receive item from customer (Otb)', stage: 'accepted', stage_source: 'carrier_map' }],
    });
    // Scans listed oldest first come out newest first.
    const html = page('delivered');
    const groups = html.match(/<div>\s*<i class="fa fa-plus"[\s\S]*?<hr>/g)!;
    expect(groups).toHaveLength(8);
    const reversed = html.replace(groups.join('\n            '), [...groups].reverse().join('\n            '));
    expect(reversed).not.toBe(html);
    expect(parseBermudaPost(reversed, DELIVERED).events).toEqual(parseBermudaPost(html, DELIVERED).events);
  });

  it('reads the page’s “No results found” as not found, and binds every page to its code', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(response(page('not-found')))).track({ number: PUBLIC }))
      .rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseBermudaPost(page('delivered'), ACCEPTED)).toThrow(expect.objectContaining({ name: 'SchemaError', message: expect.stringMatching(/different item/) }));
    expect(() => parseBermudaPost(page('not-found').replace('No results found', 'Please try again later'), PUBLIC)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    const broken = [
      '<html><body>Maintenance</body></html>',
      page('accepted').replace('27 August 2019 01:57 AM', '2019-08-27 01:57'),
      page('accepted').replace('27 August 2019 01:57 AM', '31 February 2019 01:57 AM'),
      page('accepted').replace('<b>Receive item from customer (Otb)</b>', ''),
      page('accepted').replace('<span>GPO Parcel Post</span>', ''),
      page('accepted').replace('</ul>', '</ul><div class="track-and-trace-message"><span>No results found</span></div>'),
    ];
    for (const html of broken) expect(() => parseBermudaPost(html, ACCEPTED)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
  });

  it('reads a bot check, a rate limit, a moved route and a hang as their kinds', async () => {
    const track = (body: string, status = 200) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response(body, status))).track({ number: ACCEPTED });
    await expect(track('<html><head><title>Just a moment...</title></head><body></body></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track('', 429)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track('', 404)).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 301, headers: { Location: '/' } }))).track({ number: ACCEPTED }))
      .rejects.toMatchObject({ kind: 'transport' });
    await expect(track('<html>error</html>', 500)).rejects.toMatchObject({ status: 500 });
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(response(page('accepted')));
    await expect(new BermudaPostTracker({ fetcher }).fetch(ACCEPTED, { budgetMs: 2000 })).resolves.toMatchObject({ current_stage: 'accepted' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks only about S10 item codes with a right check digit, and recognizes an item it holds', async () => {
    expect(normalizeBermudaPostNumber(' rr 000 000 005 bm ')).toBe(ACCEPTED);
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['RR000000004BM', 'RR00000005BM', '1234567890123', 'X'.repeat(80)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number, {})).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(response(page('accepted')))).recognize!(ACCEPTED, { budgetMs: 3000 }))
      .resolves.toMatchObject({ known: true, lastActivityAt: null });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(response(page('not-found')))).recognize!(PUBLIC, { budgetMs: 3000 }))
      .resolves.toEqual({ known: false });
  });

  it('maps every event name it recorded to the stage recorded for it', () => {
    for (const entry of statuses.entries) {
      expect(bermudaPostEventStage(entry.wording), entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'bermuda-post', providerCode: null, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'bermuda-post', providerCode: 'X', description: 'Deliver item (Inb)' })).not.toMatchObject({ kind: 'mapped' });
  });
});
