import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { parseGlobalExpressRefusal, parseGlobalExpressReply } from './parser.js';

// The synthetic reply's number.
const SAMPLE = 'GEL-2099-000017';

type Row = { status: string; label: string | null; note: string; location: string | null; timestamp: string | null };
type Parcel = Record<string, unknown> & { trackingNumber: string; status: string; statusLabel: string; history: Row[] };

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const changed = (change: (parcel: Parcel) => void): string => {
  const reply = JSON.parse(raw('found')) as { parcel: Parcel };
  change(reply.parcel);
  return JSON.stringify(reply);
};
// The number the not-found reply names: a public China Post sample, which the tracker reads in any form.
const notFoundMessage = (JSON.parse(raw('not-found')) as { message: string }).message;
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Global Express Logistics HTTP adapter', () => {
  it('asks for the number in the tracker’s form and reads the parcel’s history newest first, without the couriers’ notes', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(raw('found')));
    const result = await carrier(fetcher).track({ number: ' gel 2099000017 ' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}${SAMPLE}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(new Headers(init!.headers).get('referer')).toBe(PAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2024-03-14T10:55:36Z' });
    expect(result.events!.map((event) => [event.time, event.description, event.location, event.provider_code, event.stage])).toEqual([
      ['2024-03-14T10:55:36Z', 'Confirmed', 'Example Avenue', 'confirmed', 'delivered'],
      ['2024-03-14T10:53:34Z', 'Delivered', 'Example Avenue', 'delivered', 'delivered'],
      ['2024-03-14T09:51:52Z', 'In Transit', 'Example Road', 'in_transit', 'in_transit'],
      ['2024-03-14T08:36:42Z', 'Picked Up', 'Example Street', 'picked_up', 'accepted'],
      ['2024-03-14T08:33:15Z', 'Courier Assigned', 'Example Street', 'assigned', 'registered'],
      ['2024-03-14T08:28:04Z', 'Order Created', 'Example Street', 'pending', 'registered'],
    ]);
    expect(result).toMatchObject({ receiver_address: 'Example Avenue', courier_name: 'Example Driver', courier_phone: '0000000000', signed_by: 'Example Recipient' });
    expect(result).not.toHaveProperty('delivery_note');
    // Whose the customer and the company are is not said, and the couriers' notes are free text.
    expect(JSON.stringify(result)).not.toMatch(/Example (?:note|Customer|Company)/);
    expect(viewerText(result)).not.toMatch(/Example (?:Driver|Recipient)|0000000000/);
  });

  it('names the courier once one has the parcel, and who took it with their note once it is delivered', () => {
    const confirmation = { receivedBy: 'Sample Neighbour', note: 'Left at the sample desk' };
    expect(parseGlobalExpressReply(changed((parcel) => { parcel.confirmation = confirmation; }), SAMPLE))
      .toMatchObject({ signed_by: 'Sample Neighbour', delivery_note: 'Left at the sample desk' });
    expect(parseGlobalExpressReply(changed((parcel) => { parcel.confirmation = { receivedBy: '-' }; }), SAMPLE)).not.toHaveProperty('signed_by');
    const moving = parseGlobalExpressReply(changed((parcel) => { parcel.status = 'in_transit'; parcel.confirmation = confirmation; }), SAMPLE);
    expect(moving).toMatchObject({ current_stage: 'in_transit', courier_name: 'Example Driver', receiver_address: 'Example Avenue' });
    expect(moving).not.toHaveProperty('signed_by');
    expect(moving).not.toHaveProperty('delivery_note');
    const created = parseGlobalExpressReply(changed((parcel) => { parcel.status = 'assigned'; }), SAMPLE);
    expect(created).not.toHaveProperty('courier_name');
    const cancelled = parseGlobalExpressReply(changed((parcel) => { parcel.status = 'cancelled'; }), SAMPLE);
    expect(cancelled).toMatchObject({ current_stage: 'exception' });
    expect(cancelled).not.toHaveProperty('courier_name');
    expect(cancelled).not.toHaveProperty('courier_phone');
  });

  it('stages the parcel by its status code, then by its newest staged row, and reads a parcel listed without history', () => {
    const failed = changed((parcel) => { parcel.status = 'failed'; parcel.statusLabel = 'Delivery Failed'; });
    expect(parseGlobalExpressReply(failed, SAMPLE)).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Delivery Failed' });
    const unnamed = changed((parcel) => { parcel.status = 'on_hold'; parcel.statusLabel = ''; });
    expect(parseGlobalExpressReply(unnamed, SAMPLE)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Confirmed' });
    const created = changed((parcel) => { parcel.status = 'pending'; parcel.statusLabel = 'Order Created'; parcel.history = []; });
    expect(parseGlobalExpressReply(created, SAMPLE)).toMatchObject({ current_stage: 'registered', summary_only: true, events: [] });
    const nothing = changed((parcel) => { parcel.status = 'on_hold'; parcel.history = []; });
    expect(() => parseGlobalExpressReply(nothing, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('reads the tracker’s unknown-number answer as not found, and anything else as inconclusive, a challenge or unreadable', async () => {
    const unknown = 'GEL-2099-000025';
    const refusal = JSON.stringify({ message: notFoundMessage.replace(/tracking number \S+?\./, `tracking number ${unknown}.`) });
    expect(() => parseGlobalExpressRefusal(refusal, unknown)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // An answer for another number says nothing of this one.
    expect(() => parseGlobalExpressRefusal(refusal, SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGlobalExpressRefusal(raw('not-found'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGlobalExpressReply(raw('found'), unknown)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGlobalExpressReply('<html>Verify you are human</html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseGlobalExpressReply('<html></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGlobalExpressReply('{"ok":true}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGlobalExpressReply(changed((parcel) => { parcel.history[0]!.timestamp = '2024-03-14 08:28:04'; }), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json(refusal, 404))).recognize!(unknown)).resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'GEL-26-000001' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(vi.fn<typeof fetch>()).track({ number: 'AB000000000CN' })).rejects.toMatchObject({ kind: 'invalid_input' });
    for (const [status, body, kind] of [[404, '<html>Not found</html>', 'transport'], [302, '', 'transport'], [403, '', 'challenge'],
      [429, '', 'rate_limited'], [500, '{}', 'transport']] as const) {
      await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(json(body, status))).track({ number: SAMPLE })).rejects.toMatchObject({ kind });
    }
  });
});
