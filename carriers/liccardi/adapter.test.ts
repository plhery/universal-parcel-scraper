import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient, type TrawlCapturedResponse } from '../../core/transport/trawl.js';
import { createTracker } from '../../facade/index.js';
import { adapter, LICCARDI_API, LiccardiTracker, parseLiccardiCapture } from './adapter.js';
import { normalizeLiccardiNumber, parseLiccardi } from './parser.js';
import { liccardiStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

// The shipment numbers of the fixtures, and their labels' thirteen digits.
const DELIVERED = '90000001';
const DELIVERED_LABEL = '6609000000100';
const IN_TRANSIT = '90000002';
const IN_TRANSIT_LABEL = '6609000000200';
const UNKNOWN = '90000009';

type Row = Record<string, unknown>;
type Parcel = Row & { esiti: Row[] };
type Tracking = Row & { colli: Parcel[] };
type Reply = Row & { tracking: Tracking };

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string) => JSON.parse(text(name)) as Reply;
const changed = (name: string, change: (tracking: Tracking, reply: Reply) => void) => {
  const body = fixture(name);
  change(body.tracking, body);
  return body;
};
const reply = (body: unknown, status = 200, type = 'application/json') =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': type } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The page the SafeLine firewall serves while it checks a browser, trimmed.
const SAFELINE = '<!DOCTYPE html><html lang="it"><head><title>Controllo di Sicurezza</title></head><body><p>Attendere prego, controlli di sicurezza in corso...</p></body></html>'
  + '<script>install("/.safeline/challenge/v2/challenge.js");</script>';

describe('Liccardi HTTP adapter', () => {
  it('asks the tracking page’s lookup for the whole number once, as the page, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new LiccardiTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 9000-0002 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LICCARDI_API}${IN_TRANSIT}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', Referer: 'https://my.liccarditrasporti.com/', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'liccardi', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('merges the parcels’ scans, keeps a repeated scan once and returns each instant at Italy’s offset', () => {
    const result = parseLiccardi(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'SPEDIZIONE CONSEGNATA (Firmato Sample Recipient)', last_update: '2026-03-30T13:12:54+02:00',
      delivered_at: '2026-03-30T13:12:54+02:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.time, event.provider_code, event.stage ?? null, event.location])).toEqual([
      ['2026-03-30T13:12:54+02:00', '1', 'delivered', 'SAMPLE CITY'],
      ['2026-03-30T07:37:58+02:00', '52', 'out_for_delivery', 'SAMPLE CITY'],
      ['2026-03-27T06:20:00+01:00', '49', 'in_transit', 'SAMPLE CITY'],
      ['2026-03-25T14:35:21+01:00', '28', 'failed_attempt', 'SAMPLE CITY'],
      ['2026-03-25T07:39:21+01:00', '52', 'out_for_delivery', 'SAMPLE CITY'],
      ['2026-03-25T06:15:17+01:00', '49', 'in_transit', 'SAMPLE CITY'],
      // The second parcel reached the branch later, so its arrival stays.
      ['2026-03-25T04:14:00+01:00', '72', 'in_transit', 'SAMPLE CITY'],
      ['2026-03-25T03:55:23+01:00', '72', 'in_transit', 'SAMPLE CITY'],
      ['2026-03-24T17:43:10+01:00', '91', 'in_transit', 'SAMPLE ORIGIN'],
      ['2026-03-24T17:42:52+01:00', '48', 'in_transit', 'SAMPLE ORIGIN'],
      ['2026-03-24T16:10:42+01:00', '23', 'in_transit', 'SAMPLE ORIGIN'],
      ['2026-03-24T16:10:41+01:00', '4', 'accepted', 'SAMPLE ORIGIN'],
      ['2026-03-23T21:30:59+01:00', '50', 'registered', 'SAMPLE ORIGIN'],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && event.description)).toBe(true);
    // References, the pickup and the proof of delivery stay out.
    expect(JSON.stringify(result)).not.toMatch(/SAMPLE PARCEL|SAMPLE-REF|Ritiro|podId|101|102/);
    expect(result.sender_name).toBe('SAMPLE SENDER');
    expect(parseLiccardi(changed('delivered', (tracking) => Object.assign(tracking, { rsm: null })), DELIVERED)).not.toHaveProperty('sender_name');
    expect(result).not.toHaveProperty('local_time');
  });

  it('keeps a driver’s note beside the scan, whichever parcel has it, and the recipient’s address', () => {
    const result = parseLiccardi(fixture('delivered'), DELIVERED);
    expect(result.events!.filter((event) => event.description!.includes('(')).map((event) => event.description))
      .toEqual(['SPEDIZIONE CONSEGNATA (Firmato Sample Recipient)', 'ASSENTE (Avvisato Sample Neighbour 000 0000000)']);
    expect(result).toMatchObject({ receiver_address: '00000 Sample Town, SC' });
    expect(result).not.toHaveProperty('receiver_name');
    expect(parseLiccardi(changed('delivered', (tracking) => { Object.assign(tracking, { rsd: 'Jane Example', indirizzoDest: 'Via Esempio 1' }); }), DELIVERED))
      .toMatchObject({ receiver_name: 'Jane Example', receiver_address: 'Via Esempio 1\n00000 Sample Town, SC' });
    // A repeated scan is kept once, with the note of the parcel that has one.
    const second = parseLiccardi(changed('delivered', (tracking) => {
      for (const parcel of tracking.colli) parcel.esiti.at(-1)!.note = '';
      tracking.colli[1]!.esiti.at(-1)!.note = 'Lasciato in portineria';
    }), DELIVERED);
    expect(second.events![0]).toMatchObject({ description: 'SPEDIZIONE CONSEGNATA (Lasciato in portineria)', stage: 'delivered' });
    // A note gives no stage to a scan without one.
    const forecast = parseLiccardi(changed('in-transit', (tracking) => {
      for (const row of tracking.colli[0]!.esiti) if (row.codEsito === 71) row.note = 'Consegnato al vicino';
    }), IN_TRANSIT).events!.find((event) => event.provider_code === '71')!;
    expect(forecast.description).not.toContain('(');
    expect(forecast.original_description).toBe(`${forecast.description} (Consegnato al vicino)`);
    expect(forecast).not.toHaveProperty('stage');
  });

  it('names who signed, where the parcel was left and the newest scan’s driver', () => {
    const noted = (note: string) => parseLiccardi(changed('delivered', (tracking) => {
      Object.assign(tracking, { rsd: 'Jane Example', indirizzoDest: 'Via Esempio 1' });
      for (const parcel of tracking.colli) parcel.esiti.at(-1)!.note = note;
    }), DELIVERED);
    const signed = noted('Firmato Sample Recipient');
    expect(signed).toMatchObject({ signed_by: 'Sample Recipient', courier_name: 'SAMPLE DRIVER TWO' });
    expect(signed).not.toHaveProperty('delivery_note');
    const left = noted('Lasciato in portineria');
    expect(left).toMatchObject({ delivery_note: 'Lasciato in portineria' });
    expect(left).not.toHaveProperty('signed_by');
    for (const result of [signed, left]) {
      for (const kept of ['Sample Recipient', 'SAMPLE DRIVER', 'portineria', 'Jane Example', 'Via Esempio 1']) expect(viewerText(result)).not.toContain(kept);
    }
    for (const note of ['', 'Firmato -', 'Firmato Sample Recipient 000 0000000', 'Lasciato al vicino 000 0000000', 'Avvisato Sample Neighbour']) {
      expect(noted(note), note).not.toHaveProperty('signed_by');
      expect(noted(note), note).not.toHaveProperty('delivery_note');
    }
    const unnamed = parseLiccardi(changed('delivered', (tracking) => { for (const parcel of tracking.colli) for (const row of parcel.esiti) row.autista = ' '; }), DELIVERED);
    expect(unnamed).not.toHaveProperty('courier_name');
  });

  it('finds the shipment by its label’s thirteen digits as by its own number', () => {
    expect(parseLiccardi(fixture('delivered'), DELIVERED_LABEL)).toEqual(parseLiccardi(fixture('delivered'), DELIVERED));
    expect(parseLiccardi(fixture('in-transit'), IN_TRANSIT_LABEL)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('follows a parcel out for delivery again, leaves a forecast without a stage and gives the planned day', () => {
    const result = parseLiccardi(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'IN CONSEGNA', last_update: '2026-05-23T08:37:47+02:00', expected_delivery: '2026-05-23' });
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events!.map((event) => [event.provider_code, event.stage ?? null, event.location])).toEqual([
      ['52', 'out_for_delivery', 'Sample City'],
      // A delivery planned for the next day is no scan.
      ['71', null, 'Sample City'],
      ['49', 'in_transit', 'Sample City'],
      ['101', 'failed_attempt', 'Sample City'],
      ['52', 'out_for_delivery', 'Sample City'],
      ['47', 'in_transit', 'Sample City'],
      ['72', 'in_transit', 'Sample City'],
      ['91', 'in_transit', 'SAMPLE HUB'],
      ['48', 'in_transit', 'SAMPLE HUB'],
      ['18', 'in_transit', 'SAMPLE HUB'],
      // The arrival scanned twice within a minute is kept once.
      ['47', 'in_transit', 'SAMPLE HUB'],
      ['4', 'accepted', 'SAMPLE HUB'],
      ['50', 'registered', 'SAMPLE ORIGIN'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/latitude|currentPosition/);
    // The day the page shows over the history comes first, then the first planned day.
    expect(parseLiccardi(changed('in-transit', (tracking) => { tracking.estimatedArrivalDate = '2026-05-24'; }), IN_TRANSIT))
      .toMatchObject({ expected_delivery: '2026-05-24' });
    expect(parseLiccardi(changed('in-transit', (tracking) => { tracking.dataPrevistaConsegnaAggiornata = null; }), IN_TRANSIT))
      .toMatchObject({ expected_delivery: '2026-05-21' });
    expect(parseLiccardi(changed('in-transit', (tracking) => {
      tracking.dataPrevistaConsegnaAggiornata = '2026-02-30';
      tracking.dataPrevistaConsegnaTeorica = null;
    }), IN_TRANSIT)).toMatchObject({ expected_delivery: null });
  });

  it('names the slot on the delivery day, which the adapter does not read yet, when the reply fills it', () => {
    expect(parseLiccardi(fixture('in-transit'), IN_TRANSIT)).not.toHaveProperty('unread_estimates');
    expect(parseLiccardi(fixture('delivered'), DELIVERED)).not.toHaveProperty('unread_estimates');
    const slot = (tracking: Tracking) => Object.assign(tracking,
      { estimatedArrivalDate: '2026-05-24', estimatedArrivalTimeStart: '09:00', estimatedArrivalTimeFinish: '12:00' });
    expect(parseLiccardi(changed('in-transit', slot), IN_TRANSIT)).toMatchObject({ expected_delivery: '2026-05-24',
      unread_estimates: ['estimatedArrivalTimeStart', 'estimatedArrivalTimeFinish'] });
    // A delivered shipment still shows the slot's shape.
    expect(parseLiccardi(changed('delivered', slot), DELIVERED)).toMatchObject({ expected_delivery: null,
      unread_estimates: ['estimatedArrivalTimeStart', 'estimatedArrivalTimeFinish'] });
  });

  it('does not deliver a shipment while one of its parcels is still on its way', () => {
    const partial = parseLiccardi(changed('delivered', (tracking) => { tracking.colli[1]!.esiti.pop(); }), DELIVERED);
    expect(partial).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'SPEDIZIONE CONSEGNATA (Firmato Sample Recipient)', expected_delivery: '2026-03-30' });
    expect(partial).not.toHaveProperty('delivered_at');
    const returning = parseLiccardi(changed('delivered', (tracking) => {
      Object.assign(tracking.colli[1]!.esiti.at(-1)!, { codEsito: 31, descEsito: 'RIENTRO AL MITTENTE' });
    }), DELIVERED);
    expect(returning).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    expect(returning.events!.find((event) => event.provider_code === '31')).toMatchObject({ stage: 'exception', return_state: 'under_way' });
    const returned = parseLiccardi(changed('delivered', (tracking) => {
      for (const parcel of tracking.colli) Object.assign(parcel.esiti.at(-1)!, { codEsito: 8, descEsito: 'RESO A MITTENTE' });
    }), DELIVERED);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
  });

  it('gives the summary’s event for a shipment whose parcels have no scan yet', () => {
    const registered = parseLiccardi(changed('in-transit', (tracking) => {
      tracking.colli[0]!.esiti = [];
      Object.assign(tracking, { codEvento: 50, descEvento: 'DATI SPEDIZIONE TRASMESSI A LICCARDI', dateTimeEv: '2026-05-18T07:39:51Z' });
    }), IN_TRANSIT);
    expect(registered).toEqual({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'DATI SPEDIZIONE TRASMESSI A LICCARDI', provider_code: '50', last_update: '2026-05-18T09:39:51+02:00',
      expected_delivery: '2026-05-23', sender_name: 'SAMPLE SENDER', receiver_address: '00000 Sample Town, SC', summary_only: true, events: [] });
    expect(() => parseLiccardi(changed('in-transit', (tracking) => {
      tracking.colli = [];
      Object.assign(tracking, { codEvento: null, descEvento: null, dateTimeEv: null });
    }), IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('passes on another courier’s waybill, which the page shows, for a hand-off', () => {
    const handed = parseLiccardi(changed('in-transit', (tracking) => {
      Object.assign(tracking, { externalCourierCode: 'SAMPLE', externalCourierLdv: ' sa 0000 0000 1 ' });
    }), IN_TRANSIT);
    expect(handed).toMatchObject({ delivery_tracking_number: 'SA000000001' });
    expect(handed).not.toHaveProperty('delivery_carrier');
    for (const change of [{ externalCourierCode: null, externalCourierLdv: 'SA000000001' }, { externalCourierCode: 'SAMPLE', externalCourierLdv: IN_TRANSIT_LABEL },
      { externalCourierCode: 'SAMPLE', externalCourierLdv: 'SA-1' }]) {
      expect(parseLiccardi(changed('in-transit', (tracking) => { Object.assign(tracking, change); }), IN_TRANSIT)).not.toHaveProperty('delivery_tracking_number');
    }
    // Only a number another carrier's rules claim is worth asking that carrier about.
    expect(deliveryHandoff('liccardi', IN_TRANSIT, handed)).toBeNull();
  });

  it('counts a shipment only when it gives back the number asked', () => {
    expect(() => parseLiccardi(fixture('in-transit'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Liccardi answered for another shipment' }));
    expect(() => parseLiccardi(fixture('in-transit'), DELIVERED_LABEL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // A shorter or longer number that only starts the same is another shipment.
    expect(() => parseLiccardi(fixture('in-transit'), '9000000')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLiccardi(changed('in-transit', (tracking) => { tracking.courierLdv = null; }), IN_TRANSIT_LABEL))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseLiccardi(changed('in-transit', (tracking) => { tracking.ldv = 9000002; }), '09000002').events).toHaveLength(13);
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (_tracking: Tracking, body: Reply) => { delete (body as Row).status; },
      (_tracking: Tracking, body: Reply) => { delete (body as Row).tracking; },
      (tracking: Tracking) => { tracking.ldv = String(IN_TRANSIT); },
      (tracking: Tracking) => { tracking.ldv = 90000002.5; },
      (tracking: Tracking) => { tracking.courierLdv = 6609000000200; },
      (tracking: Tracking) => { tracking.colli = 'parcels' as never; },
      (tracking: Tracking) => { tracking.colli = Array.from({ length: 201 }, () => tracking.colli[0]!); },
      (tracking: Tracking) => { tracking.colli[0] = 'parcel' as never; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti = 'scans' as never; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti = Array.from({ length: 1001 }, () => tracking.colli[0]!.esiti[0]!); },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0] = 'scan' as never; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.eventDateTime = '2026-05-18 07:39:51'; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.eventDateTime = '2026-02-30T07:39:51Z'; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.eventDateTime = null; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.codEsito = '50'; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.codEsito = null; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.descEsito = ' '; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.descEsito = ['IN CONSEGNA']; },
      (tracking: Tracking) => { tracking.colli[0]!.esiti[0]!.descFiliale = 7; },
      (tracking: Tracking) => { tracking.dataPrevistaConsegnaAggiornata = 20260523; },
    ]) {
      expect(() => parseLiccardi(changed('in-transit', change), IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseLiccardi({ status: { code: 500, message: 'Error' }, tracking: null }, IN_TRANSIT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps an unknown number, a moved route, the firewall’s check and a broken reply apart', async () => {
    const lookup = (body: unknown, status?: number, type?: string) =>
      carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, status, type))).track({ number: UNKNOWN });
    await expect(lookup(text('not-found'), 404)).rejects.toMatchObject({ kind: 'not_found' });
    // A 404 without the service's own answer, a 410 or a redirect is a moved route.
    await expect(lookup({ error: 'RESTEASY003210: Could not find resource for full path' }, 404)).rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(lookup('<html><body>Not Found</body></html>', 404, 'text/html')).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', 410)).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', 302)).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(SAFELINE, 468, 'text/html')).rejects.toMatchObject({ kind: 'challenge', status: 468 });
    await expect(lookup(SAFELINE, 200, 'text/html')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>Liccardi</title></html>', 200, 'text/html')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(text('not-found'), 200)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('keeps a rate limit with its retry window', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([[403, 'challenge'], [500, 'indeterminate'], [502, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('', status));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('tries once more after a failed connection, inside the caller’s budget', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(text('delivered')));
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('takes seven or eight digits, or thirteen starting with 66, and nothing else, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['900000', '900000012', '6509000000100', '660900000010', '66090000001000', 'SAMPLETRACKING', `${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeLiccardiNumber(' 660 9000 0001 00 ')).toBe(DELIVERED_LABEL);
    expect(normalizeLiccardiNumber('9000000')).toBe('9000000');
  });

  it('offers Liccardi for its labels’ thirteen digits starting with 660, and asks it first', () => {
    for (const number of [DELIVERED_LABEL, IN_TRANSIT_LABEL, '6600000000017']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', candidates: expect.arrayContaining(['liccardi']) });
      expect(recognitionCandidates(number)[0]?.carrier, number).toBe('liccardi');
    }
    for (const number of ['6610000000017', '6700000000017', '660000000001', '66000000000017', 'A660000000001']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('liccardi');
    }
  });

  it('recognizes a shipment the service returns, even before its parcels’ first scan, and its own 404 as unknown', async () => {
    const recognize = (body: unknown, status = 200, type?: string) =>
      carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, status, type))).recognize!(IN_TRANSIT);
    await expect(recognize(text('in-transit'))).resolves.toMatchObject({ known: true, lastActivityAt: expect.any(String) });
    await expect(recognize(changed('in-transit', (tracking) => {
      tracking.colli[0]!.esiti = [];
      Object.assign(tracking, { codEvento: 50, descEvento: 'DATI SPEDIZIONE TRASMESSI A LICCARDI', dateTimeEv: '2026-05-18T07:39:51Z' });
    }))).resolves.toEqual({ known: true, lastActivityAt: '2026-05-18T07:39:51.000Z' });
    await expect(recognize(changed('in-transit', (tracking) => {
      tracking.colli = [];
      Object.assign(tracking, { codEvento: null, descEvento: null, dateTimeEv: null });
    }))).resolves.toEqual({ known: true, lastActivityAt: null });
    await expect(recognize(text('not-found'), 404)).resolves.toEqual({ known: false });
    await expect(recognize(SAFELINE, 468, 'text/html')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(vi.fn<typeof fetch>()).recognize!('SAMPLETRACKING')).resolves.toEqual({ known: false });
  });

  it('is asked when the number is filed under Liccardi or comes in its tracker’s link', async () => {
    for (const number of [DELIVERED, DELIVERED_LABEL]) expect(detectCarrierMatch(number).carrier, number).not.toBe('liccardi');
    expect(parseTrackingInput(`https://my.liccarditrasporti.com/segui?ldv=${DELIVERED_LABEL}`))
      .toMatchObject({ trackingNumber: DELIVERED_LABEL, carrier: 'liccardi' });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => reply(String(url).endsWith(DELIVERED) ? text('delivered') : text('not-found'),
      String(url).endsWith(DELIVERED) ? 200 : 404));
    await expect(createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'liccardi' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'liccardi', source: 'liccardi', result: { current_stage: 'delivered' } });
  });
});

describe('Liccardi through the browser service', () => {
  let services = 0;
  const captured = (fields: Partial<TrawlCapturedResponse> = {}): TrawlCapturedResponse => ({ url: LICCARDI_API, status: 200,
    headers: {}, body: text('in-transit'), truncated: false, base64Encoded: false, error: null, trackingNumberSubmitted: IN_TRANSIT, ...fields });
  const setup = (entries: TrawlCapturedResponse[], statusCode = 200) => {
    const trawl = new TrawlClient(`http://browser.test/liccardi-${services += 1}`);
    const scrape = vi.spyOn(trawl, 'scrape').mockResolvedValue({ url: '', html: '', cookies: [], userAgent: null,
      tier: 3, statusCode, capturedResponses: entries, raw: {} });
    return { trawl, scrape };
  };
  const refused = () => vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Forbidden</html>', { status: 403 }));

  it('reads the tracking page’s own lookup once the direct lookup is refused, then rests the direct step', async () => {
    const { trawl, scrape } = setup([captured()]);
    const first = refused();
    await expect(new LiccardiTracker({ fetcher: first, trawl }).fetch(IN_TRANSIT)).resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(scrape.mock.calls[0]![0]).toMatchObject({ url: `https://my.liccarditrasporti.com/segui?ldv=${IN_TRANSIT}`, skipHttp: true, maxTier: 3,
      captureResponses: [LICCARDI_API] });
    expect(scrape.mock.calls[0]![0]).not.toHaveProperty('proxy');
    expect(scrape.mock.calls[0]![1]).toMatchObject({ allowHttpStatuses: [468], requireSolved: false });
    const later = refused();
    await new LiccardiTracker({ fetcher: later, trawl }).fetch(IN_TRANSIT);
    expect(later).not.toHaveBeenCalled();
    expect(scrape).toHaveBeenCalledTimes(2);
  });

  it('answers not found, a check, a refusal and an unreadable reply by their kinds', async () => {
    const notFound = captured({ status: 404, body: JSON.stringify({ status: 404, message: 'Shipment not found' }) });
    expect(() => parseLiccardiCapture([notFound], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLiccardiCapture([captured({ status: 404, body: JSON.stringify({ status: 404, message: 'No route' }) })], IN_TRANSIT))
      .toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseLiccardiCapture([], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseLiccardiCapture([captured({ trackingNumberSubmitted: UNKNOWN })], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const status of [403, 468]) {
      expect(() => parseLiccardiCapture([captured({ status, body: null })], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    }
    expect(() => parseLiccardiCapture([captured({ body: null, error: 'challenge-html' })], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseLiccardiCapture([captured({ status: 429, body: null })], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseLiccardiCapture([captured({ status: 502, body: null })], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const fields of [{ body: null, error: 'invalid-json' }, { body: null, truncated: true }, { body: '{' }]) {
      expect(() => parseLiccardiCapture([captured(fields)], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseLiccardiCapture([captured({ body: null, error: 'capture-incomplete' })], IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'transport' }));
    const { trawl } = setup([], 468);
    await expect(new LiccardiTracker({ fetcher: refused(), trawl }).fetch(IN_TRANSIT)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('does not ask the browser service for a number the lookup does not know, nor for HTTP recognition', async () => {
    const { trawl, scrape } = setup([captured()]);
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(reply(text('not-found'), 404));
    await expect(new LiccardiTracker({ fetcher: unknown, trawl }).fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const make = (fetcher: typeof fetch) => adapter({ env: {}, fetcher, trawl, browserExecutablePath: null, recorder: NOOP_RECORDER });
    await expect(make(refused()).recognize!(IN_TRANSIT)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(make(refused()).recognize!(IN_TRANSIT)).rejects.toMatchObject({ kind: 'challenge' });
    expect(scrape).not.toHaveBeenCalled();
  });

  it('recognizes on the tracking page the shipment the refused lookup could not confirm', async () => {
    const make = (entries: TrawlCapturedResponse[]) => {
      const { trawl, scrape } = setup(entries);
      return { scrape, carrier: adapter({ env: {}, fetcher: refused(), trawl, browserExecutablePath: null, recorder: NOOP_RECORDER }) };
    };
    expect(recognitionCandidates(IN_TRANSIT_LABEL, { phase: 'browser' })[0]?.carrier).toBe('liccardi');
    const held = make([captured()]);
    const lookup = await held.carrier.recognize!(IN_TRANSIT).catch((error: unknown) => error);
    await expect(held.carrier.recognizeWithBrowser!(IN_TRANSIT, {}, lookup)).resolves.toMatchObject({ known: true,
      lastActivityAt: expect.any(String), result: { current_stage: 'out_for_delivery' } });
    expect(held.scrape.mock.calls.map(([request]) => request.url)).toEqual([`https://my.liccarditrasporti.com/segui?ldv=${IN_TRANSIT}`]);
    const unscanned = make([captured({ body: JSON.stringify(changed('in-transit', (tracking) => {
      tracking.colli = [];
      Object.assign(tracking, { codEvento: null, descEvento: null, dateTimeEv: null });
    })) })]);
    await expect(unscanned.carrier.recognizeWithBrowser!(IN_TRANSIT)).resolves.toEqual({ known: true, lastActivityAt: null });
    // A shipment only registered yet, whose summary's event is all it has.
    const registered = make([captured({ body: JSON.stringify(changed('in-transit', (tracking) => {
      tracking.colli[0]!.esiti = [];
      Object.assign(tracking, { codEvento: 50, descEvento: 'DATI SPEDIZIONE TRASMESSI A LICCARDI', dateTimeEv: '2026-05-18T07:39:51Z' });
    })) })]);
    await expect(registered.carrier.recognizeWithBrowser!(IN_TRANSIT)).resolves.toEqual({ known: true, lastActivityAt: '2026-05-18T07:39:51.000Z' });
    const unknown = make([captured({ status: 404, body: text('not-found') })]);
    await expect(unknown.carrier.recognizeWithBrowser!(IN_TRANSIT)).resolves.toEqual({ known: false, lastActivityAt: null });
    await expect(make([]).carrier.recognizeWithBrowser!(IN_TRANSIT)).rejects.toMatchObject({ kind: 'challenge' });
    // A throttle, a malformed reply and a number the tracker does not take leave the page unopened.
    const spared = make([captured()]);
    for (const failure of [new RateLimitedError('Liccardi'), new SchemaError('Liccardi')]) {
      await expect(spared.carrier.recognizeWithBrowser!(IN_TRANSIT, {}, failure)).rejects.toBe(failure);
    }
    await expect(spared.carrier.recognizeWithBrowser!('SAMPLETRACKING')).resolves.toEqual({ known: false, lastActivityAt: null });
    expect(spared.scrape).not.toHaveBeenCalled();
    await expect(carrier(vi.fn<typeof fetch>()).recognizeWithBrowser!(IN_TRANSIT)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('sends the configured proxy with the browser service\'s read, and refuses one that is not an HTTP(S) origin at setup', async () => {
    const proxy = 'http://user:opaque@proxy.invalid:8080';
    const { trawl, scrape } = setup([captured()]);
    const make = (env: Record<string, string>) => adapter({ env, fetcher: refused(), trawl, browserExecutablePath: null, recorder: NOOP_RECORDER });
    await expect(make({ LICCARDI_BROWSER_PROXY_URL: ` ${proxy} ` }).track({ number: IN_TRANSIT }, {})).resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(scrape.mock.calls[0]![0]).toMatchObject({ proxy });
    for (const bad of ['relay.internal:3128', `${proxy}/path`]) expect(() => make({ LICCARDI_BROWSER_PROXY_URL: bad })).toThrow(TypeError);
  });
});

type Entry = { code?: string; wording: string; stage?: string; unmapped?: boolean };

describe('Liccardi status vocabulary', () => {
  it('maps every code it recorded to the stage recorded for it, and leaves the others out on purpose', () => {
    for (const entry of (statuses.entries as Entry[]).filter((candidate) => candidate.code)) {
      const code = entry.code!;
      if (entry.unmapped) {
        expect(statusMap.stage(code, entry.wording.toLowerCase()), code).toBeUndefined();
        expect(liccardiStage(code, entry.wording), code).toBeNull();
        expect(statusMapAnswer({ carrier: 'liccardi', providerCode: code, description: entry.wording }), code)
          .toEqual({ kind: 'intentional_gap', note: expect.any(String) });
        continue;
      }
      expect(statusMap.stage(code, entry.wording.toLowerCase()), code).toBe(entry.stage);
      expect(liccardiStage(code, entry.wording), code).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'liccardi', providerCode: '28', description: 'ASSENTE' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'liccardi', providerCode: '999', description: 'Sample note' })).toEqual({ kind: 'unknown' });
    // A code the list does not hold falls to the shared wording rules.
    expect(liccardiStage('999', 'SPEDIZIONE CONSEGNATA')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(liccardiStage('999', 'Sample note')).toBeNull();
  });
});
