import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeTapuzNumber, parseTapuzReply, TAPUZ_LOOKUP, TAPUZ_PAGE, TAPUZ_SITE, tapuzRequest, TapuzTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = '1000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (deliveries: string[], log: unknown = { LogData: [], SmsMessages: [] }) =>
  JSON.stringify({ d: `${deliveries.map((fields) => `${fields};`).join('')}^~^${log === '' ? '' : JSON.stringify(log)}` });
const row = (DateAdded: string, TimeAdded: string, Comments: string | null) => ({ DateAdded, TimeAdded, Comments });

describe('Tapuz Delivery replies', () => {
  it('reads the delivery’s history newest first on its wall clocks, with the page’s status column', () => {
    const result = parseTapuzReply(found, ` ${NUMBER} `);
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-03T12:20:00', 'נמסר'],
      ['2026-03-03T08:45:00', 'יצא לחלוקה'],
      ['2026-03-02T14:10:00', 'נאסף מהשולח'],
      ['2026-03-02T09:30:00', 'נקלט במערכת'],
    ]);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'נמסר', last_update: null, last_update_local: '2026-03-03T12:20:00',
      expected_delivery: null });
    expect(result).not.toHaveProperty('current_stage');
    expect(JSON.stringify(result)).not.toMatch(/0500000000|השליח/);
  });

  it('reads the receiver of the delivery asked, for the owner alone', () => {
    const result = parseTapuzReply(found, NUMBER);
    expect(result.receiver_name).toBe('ישראל ישראלי');
    expect(viewerText(result)).not.toContain('ישראל ישראלי');
    for (const fields of [`${NUMBER}|0|x|נמסר|`, `${NUMBER}|0|x|נמסר`]) {
      expect(parseTapuzReply(answer([fields]), NUMBER)).not.toHaveProperty('receiver_name');
    }
  });

  it('reads the clock formats a Baldar page may write, and stages wording the shared rules know', () => {
    const result = parseTapuzReply(answer([`${NUMBER}|0|x|Delivered|x`], { LogData: [row('2026-03-04T00:00:00', '07:05:00.1234567', 'Picked up'),
      row('4.3.26', '9:15', 'Out for delivery'), row('04/03/2026 00:00:00', '13:40:10', 'Delivered'), row('04/03/2026', '13:50', '  ')] }), NUMBER);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-04T13:40:10', 'Delivered', 'delivered'],
      ['2026-03-04T09:15:00', 'Out for delivery', 'out_for_delivery'],
      ['2026-03-04T07:05:00', 'Picked up', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
  });

  it('reads only the delivery under the number asked, and its history only when the page lists it alone', () => {
    const log = { LogData: [row('04/03/2026', '09:15', 'Out for delivery')] };
    expect(parseTapuzReply(answer([`${NUMBER}|0|x|בדרך|x`], log), NUMBER).events).toHaveLength(1);
    expect(parseTapuzReply(answer(['1000002|0|x|נמסר|x', `${NUMBER}|0|x|בדרך|x`], log), NUMBER))
      .toMatchObject({ status: 'unknown', last_status_text: 'בדרך', summary_only: true, events: [] });
    expect(() => parseTapuzReply(answer(['1000002|0|x|נמסר|x', '10000011|0|x|נמסר|x'], log), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the empty answer as not found, the page’s errors and other deliveries as inconclusive', () => {
    expect(() => parseTapuzReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of ['{"d":null}', '{"d":"ERROR"}', answer(['1000002|0|x|נמסר|x']), JSON.stringify({ d: '^~^{"LogData":[]}' })]) {
      expect(() => parseTapuzReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a delivery without status or history as without history, and other replies as schema errors', () => {
    expect(() => parseTapuzReply(answer([`${NUMBER}|0|x||x`]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '{"d":5}', answer([`${NUMBER}|0`]), answer([`${NUMBER}|0|x|בדרך|x`], { LogData: {} }),
      JSON.stringify({ d: `${NUMBER}|0|x|בדרך|x;^~^<html>` }), answer([`${NUMBER}|0|x|בדרך|x`], { LogData: ['x'] }),
      answer([`${NUMBER}|0|x|בדרך|x`], { LogData: [row('31/02/2026', '10:00', 'בדרך')] }),
      answer([`${NUMBER}|0|x|בדרך|x`], { LogData: [row('03/03/2026', '', 'בדרך')] })]) {
      expect(() => parseTapuzReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 12 digits', () => {
    expect(normalizeTapuzNumber(' 100 0001 ')).toBe(NUMBER);
    for (const other of ['1234', 'TZ1000001', `${NUMBER},${NUMBER}`, '1'.repeat(13), 'ישראל']) {
      expect(() => normalizeTapuzNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Tapuz Delivery', 'Tapuz', 'Tapuz Delivery Israel', 'תפוז שליחויות', 'תפוז']) {
      expect(carrierIdFromName(name), name).toBe('tapuz-delivery');
    }
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('tapuz-delivery');
  });
});

describe('Tapuz Delivery tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('content-type'), headers.get('origin'), headers.get('referer')])
        .toEqual([TAPUZ_LOOKUP, 'POST', `{"deliveryNumber":"${NUMBER}","customerCode":-1}`, 'application/json; charset=utf-8', TAPUZ_SITE, TAPUZ_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new TapuzTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    expect(TAPUZ_LOOKUP).toBe('https://crm.tapuzdelivery.co.il/Baldar/DeliveryStatus.aspx/GetStatus');
    expect(tapuzRequest(NUMBER)).toBe(`{"deliveryNumber":"${NUMBER}","customerCode":-1}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ last_status_text: 'נמסר' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and failed answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('{"Message":"There was an error processing the request."}', 500)).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
