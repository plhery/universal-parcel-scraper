import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, MACAU_PAGE, macauLookup, MacauPostTracker, normalizeMacauNumber, parseMacauReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.txt');
const missing = fixture('not-found.txt');
const NUMBER = 'RR123456785MO';
const script = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/javascript' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (reply: unknown) => `cttTrack(${JSON.stringify(reply)});`;
const row = { EventDescription: 'Final delivery', EventDate: '/Date(1772759400000)/', Office: 'MACAU' };

describe('Macao Post replies', () => {
  it('reads the item’s rows newest first as instants, staged by their wording', () => {
    const result = parseMacauReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location ?? null, stage])).toEqual([
      ['2026-03-06T01:10:00Z', 'Final delivery', null, 'delivered'],
      ['2026-03-05T06:20:00Z', 'Arrival at inward office of exchange', 'LISBOA', 'in_transit'],
      ['2026-03-03T02:40:00Z', 'Departure from outward office of exchange', 'MACAU', 'in_transit'],
      ['2026-03-02T07:05:00Z', 'Arrival at outward office of exchange', 'MACAU', 'in_transit'],
      ['2026-03-02T01:30:00Z', 'Posting/Collection', 'MACAU CENTRAL POST OFFICE', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Final delivery',
      last_update: '2026-03-06T01:10:00Z', expected_delivery: null });
    expect(result.events!.some((event) => 'local_time' in event || 'provider_code' in event)).toBe(false);
  });

  it('reads the unknown-item message as not found, other messages, empty answers and other numbers as inconclusive', () => {
    expect(() => parseMacauReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [answer({ message: 'Expired' }), answer({ message: '', result: [] }),
      answer({ message: '', result: [{ item: 'RR123456794MO', events: [row] }] }),
      answer({ message: '', result: [{ item: { ItemNo: 'RR123456794MO' }, events: [row] }] })]) {
      expect(() => parseMacauReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(parseMacauReply(answer({ message: '', result: [{ item: { ItemNo: NUMBER }, events: [row] }] }), NUMBER))
      .toMatchObject({ status: 'delivered', events: [{ location: 'MACAU' }] });
  });

  it('reads an item without rows as without history, and other replies as schema errors', () => {
    expect(() => parseMacauReply(answer({ message: '', result: [{ events: [] }] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{"message":""}', 'other({"message":""});', 'cttTrack({"message":"",});', answer({}),
      answer({ message: '', result: {} }), answer({ message: '', result: [{ events: {} }] }), answer({ message: '', result: [{ events: ['x'] }] }),
      answer({ message: '', result: [{ events: [{ ...row, EventDate: '2026-03-06 09:10' }] }] }),
      answer({ message: '', result: [{ events: [{ ...row, EventDate: '/Date(-1)/' }] }] })]) {
      expect(() => parseMacauReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes UPU item numbers starting as the page’s script asks them', () => {
    expect(normalizeMacauNumber(' rr 123 456 785 mo ')).toBe(NUMBER);
    for (const other of ['RR12345678MO', 'AB123456785MO', 'UA123456785MO', `${NUMBER}1`, '123456785']) {
      expect(() => normalizeMacauNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the post’s names; recognition asks it for S10 numbers ending MO', () => {
    for (const name of ['Macao Post', 'Macau Post', 'Correios de Macau', '澳門郵政']) expect(carrierIdFromName(name), name).toBe('macau-post');
    // The suffix suggests Macao Post without naming it: the postal entry stays selected until the post confirms.
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'intl-post' });
    expect(recognitionAskedCarriers(NUMBER)).toContain('macau-post');
    expect(recognitionAskedCarriers('RR123456785CN')).not.toContain('macau-post');
  });
});

describe('Macao Post tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([macauLookup(NUMBER), MACAU_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new MacauPostTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(macauLookup(NUMBER)).toBe(`https://www.ctt.gov.mo/CTTServices/Service.asmx/GetRMTrace2JSON?callback=cttTrack&itemno=${NUMBER}&opt=en-us`);
    await expect(tracker(script(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(script(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(script(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(script('<html><title>Request Rejected</title></html>')).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(script('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(script('<html></html>', 500)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
