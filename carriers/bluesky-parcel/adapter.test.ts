import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, PAGE } from './adapter.js';
import { parseBlueskyReply, readBlueskyPage, readBlueskyPoll } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const pending = fixture('pending.json');
const tracking = JSON.parse(found).tracking;
const withReply = (fields: Record<string, unknown>) => ({ ...tracking, ...fields });
/** The tracking page as the site serves it: the Inertia props in the `data-page` attribute of `#app`. */
const page = (responses: Record<string, unknown>) => {
  const props = { errors: {}, auth: { user: null }, trackingResponses: responses, loading: true, pending: Object.keys(responses) };
  const data = JSON.stringify({ component: 'Tracking', props, url: '/tracking/x', version: 'v' }).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<!DOCTYPE html><html><body><div id="app" data-page="${data}"></div></body></html>`;
};
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BlueSky Parcel', () => {
  it('reads the scans newest first, worded by their own words or the page label, staged by their codes', () => {
    const result = parseBlueskyReply(readBlueskyPoll(found)!, ' bs2026031000001 ');
    expect(result.events!.map(({ time, location, description, provider_code, stage }) => [time, location, description, provider_code, stage])).toEqual([
      ['2026-03-16T08:12:00.000Z', 'Tallinn', 'Parcel is out for delivery to recipient', '5001', 'out_for_delivery'],
      ['2026-03-14T19:40:00.000Z', 'Tallinn', 'Parcel has reached a depot', '3000', 'in_transit'],
      ['2026-03-14T09:05:00.000Z', 'TLL', 'Parcel cleared', '213', 'in_transit'],
      ['2026-03-13T22:15:00.000Z', 'TLL', 'Delivered', 'DLV', 'in_transit'],
      ['2026-03-12T03:30:00.000Z', 'HKG', 'Departed', 'DEP', 'in_transit'],
      ['2026-03-10T13:21:37.000Z', undefined, 'Label has been created', '99', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Parcel is out for delivery to recipient', last_update: '2026-03-16T08:12:00.000Z', expected_delivery: null });
  });

  it('takes a delivery the carrier marks over a scan that does not end the trip, and keeps a wall clock without an offset', () => {
    const marked = parseBlueskyReply(withReply({ carrierInformation: { delivered: true, deliverDate: '2026-03-16' } }), 'BS2026031000001');
    expect(marked).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    const shop = parseBlueskyReply(withReply({ carrierInformation: { delivered: true },
      items: [...tracking.items, { datetime: '2026-03-16T15:00:00.000000Z', location: 'Tallinn', description: null, label: '9002' }] }), 'BS2026031000001');
    expect(shop).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Package is delivered to the parcelshop' });
    const wall = parseBlueskyReply(withReply({ items: [{ datetime: '2026-03-16 10:12:00', location: null, description: 'Paczka doręczona', label: 9000 }] }),
      'BS2026031000001');
    expect(wall).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-03-16T10:12:00' });
    expect(wall.events![0]).toMatchObject({ local_time: '2026-03-16T10:12:00', description: 'Paczka doręczona', provider_code: '9000' });
    // A notice keeps the stage of the scan before it; a scan without a code is read by the shared rules.
    const notice = parseBlueskyReply(withReply({ items: [...tracking.items, { datetime: '2026-03-17T08:00:00Z', location: '', description: '', label: '9653' }] }),
      'BS2026031000001');
    expect(notice).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Parcel is delayed' });
    expect(notice.events![0]).not.toHaveProperty('stage');
    const worded = parseBlueskyReply(withReply({ items: [{ datetime: '2026-03-17T08:00:00Z', description: 'Delivered to recipient' }] }), 'BS2026031000001');
    expect(worded.events![0]).toMatchObject({ stage: 'delivered' });
    expect(worded.events![0]).not.toHaveProperty('provider_code');
  });

  it('reads a parcel sent back as a problem until its return is delivered, whatever the carrier marks', () => {
    const sent = { datetime: '2026-03-17T08:00:00Z', location: 'Tallinn', description: 'Tagastamine saatjale', label: '8000' };
    const reply = (...items: unknown[]) => parseBlueskyReply(withReply({ carrierInformation: { delivered: true }, items: [...tracking.items, ...items] }), 'BS2026031000001');
    const going = reply(sent);
    expect(going).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(going.events![0]).toMatchObject({ stage: 'exception', return_state: 'under_way' });
    const back = reply(sent, { ...sent, datetime: '2026-03-20T08:00:00Z', description: null, label: '9006' });
    expect(back).toMatchObject({ current_stage: 'returned', last_status_text: 'Return delivered' });
  });

  it('answers each code by the stage its statuses.json records, and its notices as gaps', () => {
    expect(statusMap.stage('5001', 'parcel is out for delivery to recipient')).toBe('out_for_delivery');
    expect(statusMap.stage('DLV', 'delivered')).toBe('in_transit');
    expect(statusMap.stage('9653', 'parcel is delayed')).toBeUndefined();
    expect(statusMap.gaps.map(({ code }) => code)).toContain('9653');
  });

  it('reads a reply without the found flag as not found, a found one without scans as no history, and a missing row as inconclusive', () => {
    expect(() => parseBlueskyReply(readBlueskyPoll(missing)!, 'BSZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(readBlueskyPoll(pending)).toBeNull();
    expect(() => parseBlueskyReply(withReply({ items: [] }), 'BS2026031000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBlueskyReply(withReply({ items: [{ datetime: '2026-03-17T08:00:00Z', description: '', label: 'ZZZ' }] }), 'BS2026031000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(readBlueskyPage(page({ BS2026031000001: { state: false, items: [], pending: true } }), 'BS2026031000001')).toBeNull();
    expect(readBlueskyPage(page({ BS2026031000001: tracking }), 'bs2026031000001')).toEqual(tracking);
    expect(() => readBlueskyPage(page({ BS2026031000002: tracking }), 'BS2026031000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => readBlueskyPage('<html><title>Just a moment...</title></html>', 'BS2026031000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', '{"ready":"yes"}', '{"ready":true,"tracking":null}']) {
      expect(() => readBlueskyPoll(body), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const reply of [{ items: [] }, withReply({ items: {} }), withReply({ items: ['x'] }), withReply({ carrierInformation: 'delivered' }),
      withReply({ items: [{ datetime: '16/03/2026 10:12', description: 'Delivered' }] }), withReply({ items: [{ datetime: '2026-02-30 10:12:00', description: 'Delivered' }] })]) {
      expect(() => parseBlueskyReply(reply, 'BS2026031000001'), JSON.stringify(reply).slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const html of ['<html></html>', '<div id="app" data-page="{&quot;component&quot;:&quot;Home&quot;,&quot;props&quot;:{}}"></div>']) {
      expect(() => readBlueskyPage(html, 'BS2026031000001')).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the number alone on the tracking page, polls until ready, and treats another HTTP answer as an unavailable tracker', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    try {
      const replies = [page({ BSZZ0000000001: { state: false, items: [], pending: true } }), pending, missing];
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(replies.shift() ?? missing, { status: 200 }));
      const lookup = adapter(environment(fetcher)).track({ number: 'bszz 0000 0000 01' }, { budgetMs: 30_000 });
      const settled = expect(lookup).rejects.toMatchObject({ kind: 'not_found' });
      await vi.runAllTimersAsync();
      await settled;
      expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${PAGE}BSZZ0000000001`, `${PAGE}BSZZ0000000001/poll`,
        `${PAGE}BSZZ0000000001/poll`]);
      const stuck = vi.fn<typeof fetch>().mockImplementation(async (url) =>
        new Response(String(url).endsWith('/poll') ? pending : page({ BSZZ0000000001: { state: false, items: [], pending: true } }), { status: 200 }));
      const waiting = adapter(environment(stuck)).track({ number: 'BSZZ0000000001' }, { budgetMs: 6_000 });
      const timedOut = expect(waiting).rejects.toMatchObject({ kind: 'budget' });
      await vi.runAllTimersAsync();
      await timedOut;
    } finally {
      vi.useRealTimers();
    }
    const cached = vi.fn<typeof fetch>().mockResolvedValue(new Response(page({ BS2026031000001: tracking }), { status: 200 }));
    await expect(adapter(environment(cached)).recognize!('BS2026031000001')).resolves.toMatchObject({ known: true });
    expect(cached).toHaveBeenCalledTimes(1);
    for (const number of ['BS2026/0001', 'ABCDEFGH', 'BS1']) {
      await expect(adapter(environment(cached)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'BS2026031000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'BS2026031000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
