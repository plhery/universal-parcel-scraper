import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, bluecareTrackingUrl } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };
import { BLUECARE_REFERENCE, normalizeBluecareNumber, parseBluecare } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const sample = (number: string) => numbers.records.find((record) => record.number === number)!.number;
const GB = sample('BCECV6699904312YQ');
const UPS = sample('BCEBY4908029800YQ');
const CANCELLED = sample('BCELD7570110904YQ');
const UNKNOWN = 'BCEZZ9988776655YQ';
// The day the fixtures were read.
const READ_AT = Date.parse('2026-11-29T21:00:00Z');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** A fixture as another reference's page. */
const asNumber = (page: string, from: string, to: string) => page.split(from).join(to);

describe('Bluecare Express references', () => {
  it('takes BCE, two letters, ten digits and YQ, in either case and with spaces', () => {
    expect(normalizeBluecareNumber(` ${GB.toLowerCase()} `)).toBe(GB);
    expect(normalizeBluecareNumber('BCECV 6699904312 YQ')).toBe(GB);
    for (const other of ['', 'hello', 'BCECV6699904312', 'BCECV6699904312ZR', 'BCEC16699904312YQ', 'BCECV669990431YQ', 'XBCECV6699904312YQ', 'TBA314681629810']) {
      expect(() => normalizeBluecareNumber(other), other).toThrow('BCE, two letters, ten digits and YQ');
    }
    expect(bluecareTrackingUrl(GB)).toBe(`https://www.bluecare.express/Tracking?trackingReference=${GB}`);
    // Detection offers the carrier for exactly the references the adapter takes.
    expect(carrier.detection.map((rule) => rule.pattern)).toEqual([BLUECARE_REFERENCE.source]);
  });
});

describe('Bluecare Express parser', () => {
  it('reads a delivered parcel: the state, scans on their wall clock, the town without its postcode and the delivering number', () => {
    const result = parseBluecare(fixture('delivered-gb'), GB, READ_AT);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2024-08-25T17:53:00', destination_country: 'GB', delivery_tracking_number: 'QB0924398247',
      receiver_address: 'TOWN, POSTCODE', delivery_note: 'Parcel was left in letterbox',
    });
    expect(result.events).toEqual([
      { local_time: '2024-08-25T17:53:00', description: 'Delivered. Parcel was left in letterbox', location: 'TOWN, GB', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2024-08-25T10:45:00', description: 'Out for delivery', location: 'Town, GB', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2024-08-25T07:46:00', description: 'Package arrived at the final delivery station', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2024-08-25T03:04:00', description: 'Package left the courier facility', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(JSON.stringify(result.events)).not.toContain('POSTCODE');
    expect(viewerText(result)).not.toContain('POSTCODE');
    expect(result).not.toHaveProperty('service_name');
  });

  it('leaves out an address and a note the page leaves empty', () => {
    const page = fixture('delivered-gb').replace('TOWN, POSTCODE                        </span>', '</span>')
      .replace(/(<span class="summary-text">)[^<]*/, '$1');
    const result = parseBluecare(page, GB, READ_AT);
    for (const name of ['receiver_address', 'delivery_note']) expect(result).not.toHaveProperty(name);
  });

  it('takes the latest year whose calendar gives the weekday, no later than the day after the lookup', () => {
    expect(parseBluecare(fixture('delivered-gb'), GB, Date.parse('2024-08-24T23:00:00Z')).last_update_local).toBe('2024-08-25T17:53:00');
    // Before that Sunday, the one before it with the same date: 25 August 2019.
    expect(parseBluecare(fixture('delivered-gb'), GB, Date.parse('2024-08-20T12:00:00Z')).last_update_local).toBe('2019-08-25T17:53:00');
  });

  it('follows the newest scan over the progress bar\'s plain "on the way", and hands off to UPS', () => {
    const result = parseBluecare(fixture('returning-ups'), UPS, READ_AT);
    expect(result).toMatchObject({
      status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map', last_update_local: '2021-10-22T18:04:00',
      delivery_tracking_number: '1Z112F171363234381', service_name: 'UPS 3 Day Select®', receiver_address: 'TOWN ST, POSTCODE',
    });
    expect(result).not.toHaveProperty('delivery_note');
    expect(result.last_status_text).toBe('The apartment number is either missing or incorrect. This may delay delivery. We\'re attempting to update the address. / The package will be returned to the sender');
    expect(result.destination_country).toBeUndefined();
    expect(result.events).toHaveLength(12);
    expect(result.events![1]).toMatchObject({ local_time: '2021-10-15T15:02:00', stage: 'exception', location: 'Town, ST, United States' });
    expect(result.events!.at(-1)).toEqual({ local_time: '2021-10-14T15:58:00', description: 'Shipper created a label, UPS has not received the package yet', stage: 'registered', stage_source: 'carrier_map' });
    expect(deliveryHandoff('bluecare-express', UPS, result)).toEqual({ carrier: 'ups', number: '1Z112F171363234381', basis: 'reference' });
  });

  it('reads the progress bar\'s return over a refusal, without a delivering number', () => {
    const result = parseBluecare(fixture('cancelled'), CANCELLED, READ_AT);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map', last_status_text: 'Being Returned' });
    expect(result.delivery_tracking_number).toBeUndefined();
    expect(result.events!.map((event) => event.local_time)).toEqual(['2021-11-01T23:36:00', '2021-10-25T13:14:00', '2021-10-24T03:46:00']);
  });

  it('keeps the town a delivery line puts in brackets without its postcode', () => {
    const page = fixture('delivered-gb').replace('[GB] TOWN, POSTCODE', '[DULUTH GA] , 30097');
    const result = parseBluecare(page, GB, READ_AT);
    expect(result.events![0]!.location).toBe('DULUTH GA');
    expect(result.destination_country).toBeUndefined();
  });

  it('reads a page without dated scans as a listed parcel', () => {
    const page = fixture('cancelled').replace(/<div class="a-box-group ship-track-latest-event-wrapper">[\s\S]*<\/div>\s*<div class="a-row">\s*<a href="javascript:void\(0\)"/, '<div class="a-row"><a href="javascript:void(0)"');
    expect(page).not.toContain('ship-track-time-grid');
    expect(() => parseBluecare(page, CANCELLED, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('reads only the tracker\'s own notice for that reference as not found', () => {
    expect(() => parseBluecare(fixture('not-found'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The notice for another reference, or a page for another reference, is not an answer for this one.
    expect(() => parseBluecare(fixture('not-found'), 'BCEZZ9988776656YQ', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBluecare(fixture('delivered-gb'), 'BCECV6699904313YQ', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps challenges and malformed pages apart from a missing parcel', () => {
    expect(() => parseBluecare('<html><title>Just a moment...</title><div id="cf-chl-widget"></div></html>', GB, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseBluecare('<html><body>Maintenance</body></html>', GB, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBluecare(fixture('delivered-gb').replace('Latest update: Sunday, Aug 25', 'Latest update: Sunday, Aug 32'), GB, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBluecare(fixture('delivered-gb').replace('Latest update: Sunday, Aug 25', 'Latest update: Today'), GB, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBluecare(fixture('delivered-gb').replace('10:45 AM', '13:45 PM'), GB, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBluecare(fixture('delivered-gb').replace('class="shipTrackPageHeading"', 'class="other"'), GB, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Bluecare Express adapter', () => {
  it('asks the tracking page for the whole reference', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(fixture('delivered-gb')));
    await expect(tracker(fetcher).track({ number: GB.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://www.bluecare.express/Tracking?trackingReference=${GB}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(tracker(fetcher)).toMatchObject({ id: 'bluecare-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('refuses another reference shape before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(tracker(fetcher).track({ number: 'TBA314681629810' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads the not-found page, and keeps refusals and redirects apart from it', async () => {
    const answer = async (response: () => Response, number = UNKNOWN) => tracker(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => html(fixture('not-found')))).toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html('', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => html('<title>Attention Required!</title>', { status: 403 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://www.bluecare.express/' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => html(asNumber(fixture('cancelled'), CANCELLED, UNKNOWN)))).toMatchObject({ current_stage: 'returned' });
  });
});

describe('Bluecare Express status map', () => {
  it('maps every recorded wording', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'bluecare-express', description: entry.wording }), entry.wording).toMatchObject({ stage: entry.stage });
      expect(statusMap.stage(null, entry.wording)).toBe(entry.stage);
    }
  });
});
