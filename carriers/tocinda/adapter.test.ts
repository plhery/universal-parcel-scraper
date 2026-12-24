import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TOCINDA_API, TocindaTracker, tocindaToken } from './adapter.js';
import { parseTocinda } from './parser.js';

// The synthetic reply's number, and the invented number of the live not-found reply.
const SAMPLE = 'ZXD2026030200001';
const UNKNOWN = 'ZXZZ00000001';

type Row = Record<string, unknown>;
type Shipment = Row & { track_detail_list: Row[] };
type Entry = { ask: number; code: string; message: string; data: Shipment };
type Reply = { code: number; message: string; data: { detail: Record<string, Entry[]> } };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (change: (shipment: Shipment, entry: Entry) => void): Reply => {
  const reply = fixture('found');
  const entry = reply.data.detail['']![0]!;
  change(entry.data, entry);
  return reply;
};
const json = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tocinda HTTP adapter', () => {
  it('posts the whole number as a string, signed as the page’s script signs a guest’s request', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('found')));
    await expect(new TocindaTracker({ fetcher, userAgent: 'SyntheticHost/1.0' }).fetch(` ${SAMPLE.toLowerCase()} `))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(TOCINDA_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    const body = JSON.parse(String(init.body)) as { timestamp: number; token: string };
    expect(body).toEqual({ method: 'getTrackInfoOutside', param: { codes: SAMPLE, noUserCode: '1' },
      lang: 'en_US', token: tocindaToken(body.timestamp), timestamp: expect.any(Number) });
    // The page's script leaves the login key a guest lacks out of the signed text.
    expect(tocindaToken(1_700_000_000_000)).toBe('fba6cb6ee3c3f27590f5');
  });

  it('keeps each scan’s wall clock and place, newest first, staged by the platform’s codes or the wording', () => {
    const result = parseTocinda(fixture('found'), SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, in or at mailbox', last_update: null, last_update_local: '2026-03-14T10:32:05', destination_country: 'GB' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.stage, event.location])).toEqual([
      ['2026-03-14T10:32:05', 'CC', 'delivered', 'Example Delivery Office, Example City'],
      ['2026-03-13T07:15:00', 'ND', 'out_for_delivery', 'Example Delivery Office, Example City'],
      ['2026-03-08T21:40:12', 'ND', 'in_transit', undefined],
      ['2026-03-03T16:02:44', 'AF', 'in_transit', 'Shenzhen'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('names the recipient and their town, not the customer’s reference, and the line’s number only for a carrier that claims it', () => {
    const result = parseTocinda(fixture('found'), SAMPLE);
    const text = JSON.stringify(result);
    for (const field of ['REF000001', '9400100000000000000001']) expect(text).not.toContain(field);
    expect(result).toMatchObject({ receiver_name: 'Example Recipient', receiver_address: 'Example City' });
    expect(viewerText(result)).not.toContain('Example Recipient');
    expect(parseTocinda(changed((shipment) => { shipment.server_hawbcode = 'ZS00000000501'; }), SAMPLE))
      .toMatchObject({ delivery_carrier: 'china-post', delivery_tracking_number: 'ZS00000000501' });
    // The line's number, asked and echoed by the tracker, names the shipment too.
    expect(parseTocinda(changed((_shipment, entry) => { entry.code = '9400100000000000000001'; }), '9400100000000000000001'))
      .toMatchObject({ current_stage: 'delivered' });
  });

  it('reads the tracker’s answer for an unknown number as not found, and anything else as inconclusive or unreadable', async () => {
    expect(() => parseTocinda(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const busy = fixture('not-found');
    busy.data.detail['']![0]!.message = '系统繁忙';
    expect(() => parseTocinda(busy, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTocinda(fixture('found'), 'HY2026030200002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTocinda({ code: 200, data: {} }, SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json(fixture('not-found')))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'ABCDEF' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }))).track({ number: SAMPLE }))
      .rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }))).track({ number: SAMPLE }))
      .rejects.toMatchObject({ kind: 'challenge' });
  });
});
