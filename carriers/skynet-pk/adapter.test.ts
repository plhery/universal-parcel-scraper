import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeSkynetPkNumber, PAGE, parseSkynetPkPage, SkynetPkTracker } from './adapter.js';

// The tracking page's data line for two public samples, cut from the page around it: a delivered parcel
// (ParcelPanel's sample) and the empty answer for an archived link's number. The rest of the page is boilerplate.
// In the TrackDetails1 notes, the recipient's phone numbers, the shipper's name and the courier's name
// are replaced by placeholders.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DELIVERED = '000349325410';
const EMPTY = '173011266985';
const page = (line: string) => `<html><script>\n            ${line}\r\n            if (data.ShipmentNumber != null) {}\n</script></html>`;
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const data = (fields: Record<string, unknown>) => `var data=${JSON.stringify({ ShipmentNumber: EMPTY, Reference: '', Service: '', Destination: '',
  ThirdpartyCarrier: null, EstimatedTransitTime: null, IsPODAvailable: null, tracksHistory: [], ...fields })};`;

describe('SkyNet Pakistan', () => {
  it('takes the courier’s names', () => {
    for (const name of ['SkyNet Pakistan', 'Skynet(PK)']) expect(carrierIdFromName(name), name).toBe('skynet-pk');
  });

  it('reads the events newest first as wall clocks, with the page’s details and places, and no free-text notes', () => {
    const result = parseSkynetPkPage(page(fixture('delivered.txt')), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-10-16T11:32:40', service_name: 'International Export Economy', destination_country_name: 'Canada' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2026-10-16T11:32:40', 'Delivered', 'VAUGHAN, Canada', 'delivered'],
      ['2026-10-16T09:08:39', 'Out for Delivery', 'VAUGHAN, Canada', 'out_for_delivery'],
      ['2026-10-14T17:51:59', 'Released from Customs', 'Toronto, Canada', 'in_transit'],
      ['2026-10-14T15:58:00', 'On Hold - Customs - Awaiting Clearance', 'Toronto, Canada', 'customs'],
      ['2026-10-14T14:18:00', 'Arrived Hub', 'Toronto, Canada', 'in_transit'],
      ['2026-10-13T12:27:28', 'Message Sent to Recipient', 'Toronto, Canada', undefined],
      ['2026-10-12T23:08:38', 'In Transit to Destination', 'Karachi, Pakistan', 'in_transit'],
      ['2026-10-12T23:07:54', 'Sorted to Destination', 'Karachi, Pakistan', 'in_transit'],
      ['2026-10-08T22:02:00', 'Held in Branch', 'Karachi, Pakistan', 'exception'],
      ['2026-10-07T22:28:00', 'Held in Branch', 'Karachi, Pakistan', 'exception'],
      ['2026-10-07T22:11:43', 'Collection', 'Karachi, Pakistan', 'accepted'],
      ['2026-10-06T22:20:30', 'Shipment Information Received', 'Karachi, Pakistan', 'registered'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/SMS|collected by|ILACE/);
  });

  it('reads the destination’s town, and the shipper and the duties the message to the recipient names', () => {
    const line = fixture('delivered.txt');
    const result = parseSkynetPkPage(page(line), DELIVERED);
    expect(result).toMatchObject({ receiver_address: 'MISSISSAUGA', sender_name: 'THE SHIPPER', import_charges: { currency: 'CAD', customs: 15.28 } });
    expect(viewerText(result)).not.toContain('MISSISSAUGA');
    // A town a scan names is left to the scan, and a destination may be its country alone.
    for (const destination of ['VAUGHAN,Canada', 'Canada', '']) {
      expect(parseSkynetPkPage(page(line.replace('MISSISSAUGA,Canada', destination)), DELIVERED), destination).not.toHaveProperty('receiver_address');
    }
    const silent = parseSkynetPkPage(page(line.replace('from THE SHIPPER is', 'is').replace('CAD 15.28', 'CAD 0.00')), DELIVERED);
    for (const field of ['sender_name', 'import_charges']) expect(silent, field).not.toHaveProperty(field);
    // A message about another shipment names nobody of this one.
    expect(parseSkynetPkPage(page(line.replace(`Your Shipment No. ${DELIVERED}`, `Your Shipment No. ${EMPTY}`)), DELIVERED)).not.toHaveProperty('sender_name');
  });

  it('asks the tracking page for the number, and reads its empty answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(page(fixture('empty.txt'))));
    await expect(adapter(environment(fetcher)).track({ number: ` ${EMPTY} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${PAGE}${EMPTY}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    await expect(adapter(environment(fetcher)).recognize!(EMPTY)).resolves.toEqual({ known: false });
  });

  it('reads a waybill with a service but no events as listed without a history, and a new event name by its wording', () => {
    expect(() => parseSkynetPkPage(page(data({ Service: 'Domestic' })), EMPTY))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const row = { TracksEventName: 'Departed Facility', TracksEventTypeCode: 'Case 2.1', TrackDateTime: '/Date(1792150360000)/',
      TrackDetails: 'Departed Facility', TrackDetails1: '', CountryName: 'Pakistan', TrackCityName: 'Lahore' };
    const result = parseSkynetPkPage(page(data({ tracksHistory: [row] })), EMPTY);
    expect(result.events![0]).toMatchObject({ provider_code: 'Departed Facility', location: 'Lahore, Pakistan' });
  });

  it('never reads another waybill, a malformed page or a block page as not found', () => {
    const read = (body: string) => () => parseSkynetPkPage(body, EMPTY);
    expect(read(page(data({ ShipmentNumber: '173011266986' })))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(page(data({ ShipmentNumber: null })))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(page(data({ tracksHistory: [{ TracksEventName: 'Collection', TrackDateTime: '2026-10-07 22:11' }] }))))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(page('var data={"ShipmentNumber":'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the tracker being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new SkynetPkTracker({ fetcher: limited }).fetch(EMPTY, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new SkynetPkTracker({ fetcher: gone }).fetch(EMPTY, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the page cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'ABCDEFGH', '12345', `${EMPTY},${EMPTY}`, '1'.repeat(31), `${EMPTY}&x=1`, `${EMPTY}/x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSkynetPkNumber('jdg 8000241216')).toBe('JDG8000241216');
  });
});
