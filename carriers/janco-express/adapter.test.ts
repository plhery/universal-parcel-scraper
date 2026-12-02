import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseJancoReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const order = JSON.parse(found)[0];
const withOrder = (fields: Record<string, unknown>) => JSON.stringify([{ ...order, ...fields }]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

// Synthetic milestones, as rows with child elements and as attribute rows.
const elements = '<root><row><status_descp>Shipment booked</status_descp><status_date>2026-03-02T09:05:00</status_date><remark /></row>'
  + '<row><status_descp>Delivered</status_descp><status_date>2026-03-05T14:20:31.5</status_date><remark>Example remark</remark></row>'
  + '<row><status_descp>Departed from Hong Kong</status_descp><status_date>2026-03-03 22:10</status_date></row>'
  + '<row><status_descp>Departed from Hong Kong</status_descp><status_date>2026-03-03 22:10</status_date></row></root>';
const attributes = '<root><row status_descp="Arrived at destination" status_date="2026-03-04T06:00:00" /></root>';

describe('JANCO Express', () => {
  it('reads the milestones newest first at their wall clocks, staged by their wording', () => {
    const result = parseJancoReply(withOrder({ milestone: elements }), ' jeau17030132 ');
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-05T14:20:31', 'Delivered'],
      ['2026-03-03T22:10:00', 'Departed from Hong Kong'],
      ['2026-03-02T09:05:00', 'Shipment booked'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-03-05T14:20:31', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(parseJancoReply(withOrder({ milestone: attributes }), 'JEAU17030132').events).toEqual([
      expect.objectContaining({ local_time: '2026-03-04T06:00:00', description: 'Arrived at destination' }),
    ]);
  });

  it('reads an empty list as not found, an order without milestones as no history and another order as inconclusive', () => {
    expect(() => parseJancoReply(missing, 'JEZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJancoReply(found, 'JEAU17030132')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseJancoReply(withOrder({ milestone: '<root />' }), 'JEAU17030132')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseJancoReply(found, 'JEAU17030133')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify([order, order]), withOrder({ milestone: '<root><row>' }),
      withOrder({ milestone: 7 }), withOrder({ milestone: '<root><row><status_descp>Delivered</status_descp><status_date>05/03/2026</status_date></row></root>' }),
      withOrder({ milestone: '<!DOCTYPE x [<!ENTITY a "b">]><root />' })]) {
      expect(() => parseJancoReply(body, 'JEAU17030132'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the stored query for the order alone, as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'jezz-00000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('JEZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({
      query_name: 'iteleo_sql\\d_sp_iteleo_single_cargo_track',
      query_json: '{"as_tracking_type":"XPORDER","as_tracking_no":"JEZZ00000001"}',
    });
    await expect(tracker.track({ number: 'JEAU17030132;JEZZ00000001' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'JEAU17030132' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const failing = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"Message":"An error has occurred."}', { status: 500 }));
    await expect(adapter(environment(failing)).track({ number: 'JEAU17030132' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
