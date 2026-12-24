import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, PUROLATOR_FREIGHT_TRACE, PurolatorFreightTracker, purolatorFreightTraceUrl } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { normalizePurolatorFreightNumber, parsePurolatorFreight } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Public samples in numbers.json: the replies in delivered.xml and delivered-local.xml.
const PRO = numbers.records[0]!.number;
const LOCAL = numbers.records[1]!.number;

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), 'latin1');
const DELIVERED = fixture('delivered');
const DELIVERED_LOCAL = fixture('delivered-local');
const NOT_FOUND = fixture('not-found');
const xml = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/xml', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const failing = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(xml(body, init))).track({ number: PRO });
const rows = (result: ReturnType<typeof parsePurolatorFreight>) =>
  result.events!.map((event) => [event.local_time, event.location ?? null, event.description, event.stage ?? null]);
/** The delivered reply with its history rows replaced. */
const withRows = (rows: string, reply = DELIVERED) => reply.replace(/<shiphists>[\s\S]*<\/shiphists>/, `<shiphists>${rows}</shiphists>`);
const row = (code: string, date: string, time: string, remarks: string) =>
  `<shiphist><histcode>${code}</histcode><histdate>${date}</histdate><histtime>${time}</histtime><histremarks>${remarks}</histremarks></shiphist>`;
/** The delivered reply as a shipment still on its way. */
const MOVING = DELIVERED.replace('<prodelivered>Yes</prodelivered>', '<prodelivered>No</prodelivered>')
  .replace('<lifecycle>Delivered</lifecycle>', '<lifecycle></lifecycle>');

describe('Purolator Freight numbers', () => {
  it('takes ten digits as typed', () => {
    expect(normalizePurolatorFreightNumber(` ${PRO.slice(0, 5)} ${PRO.slice(5)} `)).toBe(PRO);
    expect(normalizePurolatorFreightNumber(`${PRO.slice(0, 3)}-${PRO.slice(3)}`)).toBe(PRO);
    for (const other of ['', PRO.slice(1), `${PRO}0`, `0${PRO.slice(1)}`, `PF${PRO}`, `${PRO},${LOCAL}`, '1'.repeat(65)]) {
      expect(() => normalizePurolatorFreightNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Purolator Freight tracking adapter', () => {
  it('asks the XML trace once for the whole PRO through the supplied transport and records the step', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(xml(DELIVERED));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new PurolatorFreightTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${PRO.slice(0, 4)} ${PRO.slice(4)} `, { budgetMs: 1000.5 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${PUROLATOR_FREIGHT_TRACE}?pronum=${PRO}`);
    expect(purolatorFreightTraceUrl(PRO)).toBe(`https://freight.purolator.com/scripts/cgiip.exe/protracexml.htm?pronum=${PRO}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0', Accept: 'text/xml' } });
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'purolator-freight', step: 'direct', outcome: 'ok' }));
  });

  it('reads the delivered public sample with its wall clocks and terminals, with the consignee’s town and who signed, without the references', () => {
    const result = parsePurolatorFreight(DELIVERED, PRO);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2023-07-17T15:23:00', weight_kg: 129.274,
      signed_by: 'SIGNER NAME', receiver_address: 'Saskatoon, SK',
    });
    expect(rows(result)).toEqual([
      ['2023-07-17T15:23:00', 'Saskatoon, SK', 'Delivered', 'delivered'],
      ['2023-07-17T09:51:00', 'Saskatoon', 'Out For Delivery', 'out_for_delivery'],
      ['2023-07-17T07:51:00', 'Saskatoon', 'Manifested', null],
      // "In Transit" and "Customer Care Center" name no place.
      ['2023-07-17T06:00:00', null, 'Trailer Arrived', null],
      ['2023-07-15T01:04:00', 'Toronto Vulcan Hub', 'Trailer Departed For Saskatoon From', 'in_transit'],
      ['2023-07-15T00:55:00', 'Toronto Vulcan Hub', 'Manifested', null],
      ['2023-07-14T22:47:00', null, 'In Transit', 'in_transit'],
      ['2023-07-14T17:14:00', null, 'Picked Up', 'accepted'],
      ['2023-07-14T00:31:00', null, 'Pickup Request Received', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(viewerText(result)).not.toMatch(/SIGNER/);
    expect(JSON.stringify(result)).not.toMatch(/SHIPPER|Brampton|TOR|SAS|CLEAR/);
  });

  it('keeps a delivery under a trailer row the trace lists after it', () => {
    const result = parsePurolatorFreight(DELIVERED_LOCAL, LOCAL);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update_local: '2024-01-17T16:13:00' });
    expect(rows(result)).toEqual([
      ['2024-01-17T16:13:00', null, 'Trailer Arrived', null],
      ['2024-01-17T12:44:00', 'Toronto, ON', 'Delivered', 'delivered'],
      ['2024-01-17T07:08:00', 'Toronto Vulcan Hub', 'Out For Delivery', 'out_for_delivery'],
      ['2024-01-17T07:08:00', 'Toronto Vulcan Hub', 'Loaded On Trailer', 'in_transit'],
      ['2024-01-17T06:07:00', null, 'In Transit', 'in_transit'],
      ['2024-01-16T18:30:00', 'Woodstock Freight', 'Trailer Departed For Toronto Vulcan Hub From', 'in_transit'],
      ['2024-01-16T18:28:00', 'Woodstock Freight', 'Loaded On Trailer', 'in_transit'],
      ['2024-01-15T15:15:00', 'Toronto Vulcan Hub', 'Trailer Departed For Woodstock Freight From', 'in_transit'],
      ['2024-01-12T19:00:00', null, 'Appointment Required For Delivery', null],
    ]);
  });

  it('leads with the newest staged row before a delivery, past the trailer and manifest rows', () => {
    // Synthetic: the sample on its delivery run, with a manifest and a trailer elsewhere after it, and a row without a time.
    const result = parsePurolatorFreight(withRows(row('Manifested', '2023-07-17', '14:20', 'Regina')
      + row('Trailer Arrived', '2023-07-17', '12:10', 'In Transit') + row('Out For Delivery', '2023-07-17', '09:51', 'Saskatoon')
      + row('Freight Inspected', '2023-07-16', '15:10', 'Winnipeg') + row('Picked Up', '2023-07-14', '  :  ', 'In Transit'), MOVING), PRO);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Manifested',
      last_update_local: '2023-07-17T14:20:00' });
    expect(rows(result).slice(3)).toEqual([
      ['2023-07-16T15:10:00', 'Winnipeg', 'Freight Inspected', null],
      ['2023-07-14', null, 'Picked Up', 'accepted'],
    ]);
    // Oldest first is turned round, and a repeated row is kept once.
    const reversed = parsePurolatorFreight(withRows(row('In Transit', '2023-07-14', '22:47', 'In Transit')
      + row('Out For Delivery', '2023-07-17', '09:51', 'Saskatoon') + row('Out For Delivery', '2023-07-17', '09:51', 'Saskatoon'), MOVING), PRO);
    expect(reversed.events!.map((event) => event.description)).toEqual(['Out For Delivery', 'In Transit']);
  });

  it('reads a listed shipment without rows only from its lifecycle', async () => {
    expect(parsePurolatorFreight(withRows(''), PRO)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered', summary_only: true, events: [] });
    await expect(failing(withRows('', MOVING))).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
  });

  it('reads the trace’s answer naming the PRO as not found, and one naming another as inconclusive', async () => {
    await expect(failing(NOT_FOUND)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(xml(NOT_FOUND))).track({ number: LOCAL }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failing(NOT_FOUND.replace(/Invalid pronumber \d+/, 'Invalid user'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('never reads another shipment, a rate quote or a reply that did not run as the PRO’s', async () => {
    await expect(failing(DELIVERED_LOCAL)).rejects.toMatchObject({ kind: 'indeterminate' });
    const quote = withRows('', MOVING).replace('<lifecycle></lifecycle>', '<lifecycle>Quote</lifecycle>');
    await expect(failing(quote)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failing('<html><title>WebSpeed error</title></html>')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(failing(' ')).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('keeps block pages, refusals, moved routes and changed replies apart from a missing shipment', async () => {
    await expect(failing('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(failing('<HTML><HEAD><TITLE>ERROR: The request could not be satisfied</TITLE></HEAD><BODY>Request blocked.</BODY></HTML>'))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(failing('', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(failing('', { status: 429 })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(failing('', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(failing('', { status: 302, headers: { Location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(failing('<html>Purolator</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(DELIVERED.replace('<pronumb>', `<pronumb>${PRO}</pronumb><pronumb>`))).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(withRows(row('Delivered', '07/17/2023', '15:23', 'Saskatoon, SK')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(withRows(row('Delivered', '2023-07-17', '25:00', 'Saskatoon, SK')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(failing(withRows(row('', '2023-07-17', '15:23', 'Saskatoon, SK')))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('sends a lookup that fails to connect once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(xml(DELIVERED));
    await expect(carrier(fetcher).track({ number: PRO })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('maps every wording it lists, and leaves the trailer, manifest and billing rows without a stage on purpose', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'purolator-freight', description: entry.wording }), entry.wording)
        .toMatchObject(entry.stage ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap' });
    }
    expect(statusMap.stage(null, 'trailer departed for winnipeg from')).toBe('in_transit');
    expect(statusMap.stage(null, 'anything')).toBeUndefined();
  });
});
