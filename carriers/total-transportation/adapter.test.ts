import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TOTAL_TRANSPORTATION_TRACE, TotalTransportationTracker, totalTransportationTraceUrl } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { normalizeTotalTransportationNumber, parseTotalTransportation } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, and the invented PRO of the not-found reply.
const PRO = numbers.records.find((record) => record.context.assessment === 'confirmed')!.number;
const UNKNOWN = '9999999999';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), 'latin1');
const DELIVERED = fixture('delivered');
const NOT_FOUND = fixture('not-found');
const xml = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/xml', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const failing = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(xml(body, init))).track({ number: PRO });
const rows = (result: ReturnType<typeof parseTotalTransportation>) =>
  result.events!.map((event) => [event.local_time, event.location ?? null, event.description, event.stage ?? null]);
/** The delivered reply with its history rows replaced. */
const withRows = (rows: string, reply = DELIVERED) => reply.replace(/<shiphists>[\s\S]*<\/shiphists>/, `<shiphists>${rows}</shiphists>`);
const row = (code: string, date: string, time: string, remarks: string) =>
  `<shiphist><histcode>${code}</histcode><histdate>${date}</histdate><histtime>${time}</histtime><histremarks>${remarks}</histremarks></shiphist>`;
/** The delivered reply as a shipment still on its way. */
const MOVING = DELIVERED.replace('<prodelivered>Yes</prodelivered>', '<prodelivered>No</prodelivered>')
  .replace('<lifecycle>Delivered</lifecycle>', '<lifecycle></lifecycle>');

describe('Total Transportation numbers', () => {
  it('takes a whole number of up to ten digits as typed', () => {
    expect(normalizeTotalTransportationNumber(` ${PRO.slice(0, 3)} ${PRO.slice(3)} `)).toBe(PRO);
    expect(normalizeTotalTransportationNumber(`${PRO.slice(0, 3)}-${PRO.slice(3)}`)).toBe(PRO);
    expect(normalizeTotalTransportationNumber(UNKNOWN)).toBe(UNKNOWN);
    // The trace answers a number with a leading zero for the number without it.
    for (const other of ['', '0', `0${PRO}`, `${UNKNOWN}9`, `TT${PRO}`, `${PRO},${UNKNOWN}`, '1'.repeat(65)]) {
      expect(() => normalizeTotalTransportationNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Total Transportation tracking adapter', () => {
  it('asks the XML trace once for the whole PRO through the supplied transport and records the step', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(xml(DELIVERED));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TotalTransportationTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${PRO.slice(0, 4)} ${PRO.slice(4)} `, { budgetMs: 1000.5 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${TOTAL_TRANSPORTATION_TRACE}?pronum=${PRO}`);
    expect(totalTransportationTraceUrl(PRO)).toBe(`https://tracking.carrierlogistics.com/scripts/tot.pol/protracexml.htm?pronum=${PRO}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0', Accept: 'text/xml' } });
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'total-transportation', step: 'direct', outcome: 'ok' }));
  });

  it('reads the delivered public sample with its wall clocks, the consignee’s town and who signed, without the references', () => {
    const result = parseTotalTransportation(DELIVERED, PRO);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2023-10-16T11:52:00', weight_kg: 126.099,
      signed_by: 'SIGNER NAME', receiver_address: 'La Puente, CA 91744',
      events: expect.any(Array),
    });
    expect(rows(result)).toEqual([
      ['2023-10-16T11:52:00', 'La Puente, CA', 'Delivered', 'delivered'],
      // "Rancho", "On Local Delivery Truck" and "Delivering Terminal" are no town and state.
      ['2023-10-16T11:33:00', null, 'En-route', null],
      ['2023-10-16T07:06:00', null, 'Out For Delivery', 'out_for_delivery'],
      ['2023-10-10T00:00:00', null, 'Appointment Required For Delivery', null],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(viewerText(result)).not.toMatch(/SIGNER|91744/);
    expect(JSON.stringify(result)).not.toMatch(/SHIPPER|Chino|91710|MLA|764157/);
  });

  it('leads with the newest staged row before a delivery, past the en-route and appointment rows', () => {
    // Synthetic: the sample on its delivery run, after a pickup row without a time and a wording the map lacks.
    const result = parseTotalTransportation(withRows(row('En-route', '2023-10-16', '11:33', 'Rancho')
      + row('Out For Delivery', '2023-10-16', '07:06', 'On Local Delivery Truck')
      + row('Freight Inspected', '2023-10-11', '15:10', 'Rancho')
      + row('Appointment Required For Delivery', '2023-10-10', '00:00', 'Delivering Terminal')
      + row('Picked Up', '2023-10-10', '  :  ', 'Chino, CA')
      + row('Pickup Request Received', '2023-10-09', '14:07', 'Customer Care Center'), MOVING), PRO);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'En-route',
      last_update_local: '2023-10-16T11:33:00' });
    expect(rows(result).slice(2)).toEqual([
      ['2023-10-11T15:10:00', null, 'Freight Inspected', null],
      ['2023-10-10T00:00:00', null, 'Appointment Required For Delivery', null],
      ['2023-10-10', 'Chino, CA', 'Picked Up', 'accepted'],
      ['2023-10-09T14:07:00', null, 'Pickup Request Received', 'registered'],
    ]);
    // An appointment notice alone keeps the pickup's stage.
    expect(parseTotalTransportation(withRows(row('Appointment Required For Delivery', '2023-10-10', '00:00', 'Delivering Terminal')
      + row('Picked Up', '2023-10-10', '  :  ', 'Chino, CA'), MOVING), PRO)).toMatchObject({ current_stage: 'accepted' });
    // Oldest first is turned round, and a repeated row is kept once.
    const reversed = parseTotalTransportation(withRows(row('Picked Up', '2023-10-10', '15:04', 'Chino, CA')
      + row('Out For Delivery', '2023-10-16', '07:06', 'On Local Delivery Truck') + row('Out For Delivery', '2023-10-16', '07:06', 'On Local Delivery Truck'), MOVING), PRO);
    expect(reversed.events!.map((event) => event.description)).toEqual(['Out For Delivery', 'Picked Up']);
  });

  it('reads a listed shipment without rows only from its lifecycle', async () => {
    expect(parseTotalTransportation(withRows(''), PRO)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered', summary_only: true, events: [] });
    await expect(failing(withRows('', MOVING))).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
  });

  it('reads the trace’s answer naming the PRO as not found, and one naming another as inconclusive', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(xml(NOT_FOUND))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'not_found' });
    await expect(failing(NOT_FOUND)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failing(NOT_FOUND.replace(/Invalid pronumber \d+/, 'Invalid user'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('never reads another shipment, a rate quote or a reply that did not run as the PRO’s', async () => {
    // Synthetic: the trace answers a padded number for the number without its zeros.
    await expect(failing(DELIVERED.replace(`<pronumb>${PRO}</pronumb>`, '<pronumb>1</pronumb>'))).rejects.toMatchObject({ kind: 'indeterminate' });
    const quote = withRows('', MOVING).replace('<lifecycle></lifecycle>', '<lifecycle>Quote</lifecycle>');
    await expect(failing(quote)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failing(withRows('', MOVING).replace('</lifecycle>', '</lifecycle><lifecyclestatuscode>0</lifecyclestatuscode>')))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failing('<html><title>WebSpeed error</title></html>')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failing(' ')).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('keeps block pages, refusals, moved routes and changed replies apart from a missing shipment', async () => {
    await expect(failing('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(failing('', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(failing('', { status: 429 })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(failing('', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(failing('', { status: 302, headers: { Location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(failing('<html>Total Transportation</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(DELIVERED.replace('<pronumb>', `<pronumb>${PRO}</pronumb><pronumb>`))).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(withRows(row('Delivered', '10/16/2023', '11:52', 'La Puente, CA')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(withRows(row('Delivered', '2023-10-16', '25:00', 'La Puente, CA')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(withRows(row('', '2023-10-16', '11:52', 'La Puente, CA')))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('sends a lookup that fails to connect once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(xml(DELIVERED));
    await expect(carrier(fetcher).track({ number: PRO })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('maps every wording it lists, and leaves the en-route and appointment rows without a stage on purpose', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'total-transportation', description: entry.wording }), entry.wording)
        .toMatchObject(entry.stage ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap' });
    }
    expect(statusMap.stage(null, 'anything')).toBeUndefined();
  });
});
