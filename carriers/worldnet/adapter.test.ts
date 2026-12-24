import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, normalizeWorldnetNumber, parseWorldnetShipment, parseWorldnetSteps, worldnetResult, WorldnetTracker } from './adapter.js';
import { viewerText } from '../../testing/viewerText.js';

// A made-up number, and the lookup's answer for a number the firm holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"error":"No entries found.","result":false}';
// Synthetic replies in the shape the tracking page reads: the shipment's row, then its steps.
const row = (fields: Record<string, unknown> = {}) => ({ pp_id: UNKNOWN, pieces_count: 1, charge_weight: 2.5, status: 'In Transit',
  destination_city: 'Milan', destination_country: 'IT', progress: 50, recipient: '', error: '', ...fields });
const shipment = (rows: unknown[]) => JSON.stringify({ trackings: rows, result: true });
const task = (completed_date: string | null, completed_time: string | null, name: string, sequence: number) => ({ completed_date, completed_time, name, sequence });
const STEPS = JSON.stringify({ result: true, tasks: [
  task('2026-11-27', '16:00:00', 'Picked up', 1),
  task('2026-11-29', '08:15:00', 'Departed origin', 2),
  task('2026-12-02', '09:30', 'Delivered', 3),
  task(null, null, 'Proof of delivery', 4),
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Worldnet International', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Worldnet International', 'Worldnet', 'Worldnet Logistics']) expect(carrierIdFromName(name), name).toBe('worldnet');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('worldnet');
  });

  it('asks the lookup as its tracking page does, and reads "No entries found." as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(LOOKUP);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"shipment_numbers":["${UNKNOWN}"]}`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json', Referer: 'https://tracking.lightening.co/' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('asks the steps of the row named by the number, and reads them newest first as wall clocks', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => reply(shipment([row({ pp_id: 'OTHER123' }), row({ status: 'Delivered', progress: 100 })])))
      .mockImplementationOnce(async () => reply(STEPS));
    const result = await new WorldnetTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${LOOKUP}/${UNKNOWN}`);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'GET' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-12-02T09:30:00', expected_delivery: null, destination_country: 'IT' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.time])).toEqual([
      ['2026-12-02T09:30:00', 'Delivered', undefined],
      ['2026-11-29T08:15:00', 'Departed origin', undefined],
      ['2026-11-27T16:00:00', 'Picked up', undefined],
    ]);
  });

  it('reads the destination city, who signed once delivered, and when the page estimates the delivery before that', () => {
    const read = (fields: Record<string, unknown>) => worldnetResult(parseWorldnetShipment(shipment([row(fields)]), UNKNOWN), []);
    const estimate = { actual_delivery_date: '2026-12-04', actual_delivery_time: '12:00:00' };
    const estimated = read(estimate);
    expect(estimated).toMatchObject({ receiver_address: 'Milan', expected_delivery: '2026-12-04 12:00' });
    for (const actual_delivery_time of [null, '00:00:00', 'noon']) expect(read({ ...estimate, actual_delivery_time }).expected_delivery).toBe('2026-12-04');
    for (const status of ['On Hold', 'Refused', 'Ready for pickup']) expect(read({ ...estimate, status }).expected_delivery, status).toBeNull();
    expect(viewerText(estimated)).not.toMatch(/Milan/);
    expect(read(estimate)).not.toHaveProperty('signed_by');
    const delivered = read({ ...estimate, status: 'Delivered', recipient: 'J EXAMPLE' });
    expect(delivered).toMatchObject({ signed_by: 'J EXAMPLE', expected_delivery: null });
    expect(viewerText(delivered)).not.toMatch(/J EXAMPLE/);
    expect(read({ ...estimate, actual_delivery_date: '2026-02-30' }).expected_delivery).toBeNull();
  });

  it('keeps a shipment listed without steps as its status alone', () => {
    expect(worldnetResult(parseWorldnetShipment(shipment([row()]), UNKNOWN), parseWorldnetSteps('{"tasks":[],"result":true}')))
      .toMatchObject({ status: 'in_transit', last_status_text: 'In Transit', summary_only: true, events: [] });
    expect(() => worldnetResult(parseWorldnetShipment(shipment([row({ status: '' })]), UNKNOWN), []))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('never reads another error, another number, a malformed reply or a block page as not found', () => {
    const read = (body: string) => () => parseWorldnetShipment(body, UNKNOWN);
    expect(read('{"errors":"Parameter `shipment_numbers` is required.","result":false}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(shipment([row({ pp_id: 'OTHER123' })]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(shipment([row({ error: 'Service unavailable' })]))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(shipment([row({ error: 'Shipment not found' })]))).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(read('{"result":true}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWorldnetSteps('{"result":false}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseWorldnetSteps(JSON.stringify({ tasks: [task('2026-02-30', '10:00:00', 'x', 1)] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWorldnetSteps(JSON.stringify({ tasks: [task('2026-02-03', null, 'x', 1)] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new WorldnetTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new WorldnetTracker({ fetcher: gone }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'ABC', 'ABCDEFG', `${UNKNOWN}-1`, '1'.repeat(31), `${UNKNOWN},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeWorldnetNumber('wn 123 456')).toBe('WN123456');
  });
});
