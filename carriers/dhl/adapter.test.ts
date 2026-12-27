import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { countryCode } from '../../core/time/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, DHLSessionError, DHLTracker, dhlTrackingUrl, normalizeDHLTrackingNumber, parseDHLTrackingResponse } from './adapter.js';
import { finderHours } from './finder.js';
import { pickupPoint } from './point.js';
import { stageForText, statusMap } from './status.js';

const NUMBER = 'LF999999987DE';
const CONFIG = 'https://www.dhl.de/int-verfolgen/data/config?domain=de&language=en';
const SEARCH = `https://www.dhl.de/int-verfolgen/data/search?piececode=${NUMBER}&noRedirect=true&language=en`;

interface Timeline { status?: string; datumAktuellerStatus?: string; fortschritt?: number; events: Record<string, unknown>[] }
interface Payload {
  sendungen: { id: string; sendungsinfo: Record<string, unknown>; sendungsdetails: { sendungsverlauf: Timeline } & Record<string, unknown> }[];
  rateLimited: boolean;
}

function json<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as T;
}

/** Each scan's stage, newest first, with what it says of a return. */
const stagesOf = (result: CarrierResult) => (result.events ?? []).map((event) => [event.stage, event.return_state].filter(Boolean).join(' '));

function shipment(overrides: Record<string, unknown> = {}): Payload {
  const payload = json<Payload>('./fixtures/in-transit.json');
  Object.assign(payload.sendungen[0]!.sendungsdetails, overrides);
  return payload;
}

function config(token = 'test-csrf') {
  const response = Response.json({ verfolgenCsrfToken: token, initialWG: 0 }, {
    headers: { 'Set-Cookie': `verfolgenCsrfToken=${token}; Path=/; Secure` },
  });
  Object.defineProperty(response, 'url', { value: CONFIG });
  return response;
}

/** A solved browser answer from the private browser service. */
function solved(cookies: Record<string, unknown>[], userAgent?: string) {
  return Response.json({ tier: 3, statusCode: 200, html: '<html>solved</html>', cookies, ...(userAgent ? { userAgent } : {}) });
}

afterEach(() => vi.restoreAllMocks());

describe('DHL public tracking normalization', () => {
  it.each([
    ['http://www.post.ch', 'swiss-post'],
    ['https://service.post.ch/ekp-web/ui/entry/search/' + NUMBER, 'swiss-post'],
    ['https://www.posti.fi/en/tracking', 'posti'],
    ['https://tools.usps.com/go/TrackConfirmAction', 'usps'],
    ['https://www.logistics.dhl/it-it/home/tracking/tracking-express.html?submit=1&tracking-id=' + NUMBER, 'dhl-express'],
    ['https://www.dhlexpress.pl', 'dhl-express'],
    ['http://www.bpost.be', 'bpost'],
    ['https://track.bpost.cloud/etr/light/performSearch.do?searchByItemCode=true&itemCodes=' + NUMBER, 'bpost'],
    ['https://www.sda.it', 'poste-italiane'],
    ['https://www.logistics.dhl/it-it/home.html', undefined],
    // Landmark Global's portal on bpost's tracker serves every postal partner.
    ['https://track.bpost.cloud/btr/web/#/lmg/search?lang=en&itemCodes=' + NUMBER, undefined],
    ['https://www.post.ch.evil.example', undefined],
    ['https://www.post.ch@evil.example', undefined],
    ['https://example.test/?next=https://www.post.ch', undefined],
    ['https://other-carrier.example', undefined],
  ])('recognizes a catalog delivery-partner link: %s', (url, expected) => {
    const payload = shipment();
    payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({
      datum: '2026-08-11T10:00:00+02:00',
      status: `The shipment has arrived in the destination country/destination area. (Homepage / online shipment tracking: ${url})`,
    });
    expect(parseDHLTrackingResponse(payload, NUMBER).delivery_carrier).toBe(expected);
  });

  it('reads the partner from the arrival notice, then shows the notice without its link', () => {
    const arrival = 'The shipment has arrived in the destination country/destination area.';
    for (const link of [`http://www.post.ch/?id=${NUMBER}`, '']) {
      const payload = shipment();
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.status = `${arrival} (Homepage / online shipment tracking: ${link})`;
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({
        datum: '2026-08-11T10:00:00+02:00', status: `${arrival} (Homepage / online shipment tracking: ${link})` });
      const result = parseDHLTrackingResponse(payload, NUMBER);
      expect(result.delivery_carrier, link).toBe(link ? 'swiss-post' : undefined);
      expect(result.events?.[0]).toMatchObject({ description: arrival, stage: 'in_transit' });
      expect(result.last_status_text).toBe(arrival);
      expect(JSON.stringify(result)).not.toMatch(/Homepage|post\.ch/);
    }
  });

  it('leaves out a receiving option the recipient booked, a wish rather than a movement', () => {
    for (const status of ['Für diese Sendung wurde ein Liefertag als Empfangsoption vorgemerkt.',
      'A preferred location was designated as a reception option for this shipment.']) {
      const payload = shipment();
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-11T10:00:00+02:00', status });
      const result = parseDHLTrackingResponse(payload, NUMBER);
      expect(result.events?.map((event) => event.time), status).toEqual(['2026-08-10T18:30:00+02:00', '2026-08-09T20:00:00+02:00']);
      expect(result.current_stage).toBe('in_transit');
    }
  });

  it('leaves out the English booked option too, and gives the newest day it names as the expected delivery', () => {
    const read = (options: [string, string][], change: (details: Record<string, unknown>) => void = () => {}) => {
      const payload = shipment({ zustellung: {} });
      for (const [datum, day] of options) {
        payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum, status: `The preferred day delivery on ${day} was ordered by Recipient..` });
      }
      change(payload.sendungen[0]!.sendungsdetails);
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    const booked = read([['2026-08-10T05:47:25+02:00', '12.08.2026'], ['2026-08-10T19:00:00+02:00', '13.08.2026']]);
    expect(booked.events?.map((event) => event.time)).toEqual(['2026-08-10T18:30:00+02:00', '2026-08-09T20:00:00+02:00']);
    expect(booked).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-08-13' });
    // A day that does not exist is no date, DHL's own window wins, and a finished parcel expects nothing.
    expect(read([['2026-08-10T05:47:25+02:00', '31.02.2026']])).toMatchObject({ events: [{}, {}], expected_delivery: null });
    expect(read([['2026-08-10T05:47:25+02:00', '12.08.2026']], (details) => {
      details.zustellung = { zustellzeitfensterVon: '2026-08-14T10:00:00+02:00', zustellzeitfensterBis: '2026-08-14T12:00:00+02:00' };
    }).expected_delivery).toMatch(/^2026-08-14/);
    expect(read([['2026-08-10T05:47:25+02:00', '12.08.2026']], (details) => {
      const timeline = details.sendungsverlauf as { status: string; events: Record<string, unknown>[] };
      timeline.status = 'Die Sendung wurde erfolgreich zugestellt.';
      timeline.events.push({ datum: '2026-08-11T12:00:00+02:00', status: timeline.status });
    })).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
  });

  it('expects nothing on a booked or planned day whose round missed the recipient, nor while the parcel waits for them', () => {
    const missed = { status: 'The recipient was not present. Please find more information here.', datum: '2026-08-12T11:00:00+02:00' };
    const waits = { status: 'Shipment ready for collection from PACKSTATION.', datum: '2026-08-12T17:00:00+02:00' };
    const sorted = { status: 'The shipment has been processed in the parcel center.', datum: '2026-08-12T21:00:00+02:00' };
    const read = (day: string, zustellung: Record<string, unknown>, ...after: { status: string; datum: string }[]) => {
      const payload = shipment({ zustellung });
      const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
      timeline.events.push({ datum: '2026-08-10T05:47:25+02:00', status: `The preferred day delivery on ${day} was ordered by Recipient..` }, ...after);
      if (after.length) Object.assign(timeline, { status: after.at(-1)!.status, datumAktuellerStatus: after.at(-1)!.datum });
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    const window = { zustellzeitfensterVon: '2026-08-12T10:00:00+02:00', zustellzeitfensterBis: '2026-08-12T12:00:00+02:00' };
    for (const zustellung of [{}, window]) {
      expect(read('12.08.2026', zustellung).expected_delivery).toMatch(/^2026-08-12/);
      for (const after of [[missed], [missed, waits], [missed, sorted]]) {
        const result = read('12.08.2026', zustellung, ...after);
        expect(result.expected_delivery).toBeNull();
        expect(result).not.toHaveProperty('expected_delivery_from');
      }
    }
    // A day after the missed round stands.
    expect(read('14.08.2026', {}, missed)).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-08-14' });
  });

  it('leaves out a pre-advice dated after a scan that moved the parcel, and keeps one dated first', () => {
    const late = 'Die Sendung wurde elektronisch angekündigt. Sobald die Sendung von uns bearbeitet wurde, erhalten Sie weitere Informationen.';
    const read = (datum: string, status?: string) => {
      const payload = shipment(status ? { sendungsverlauf: { ...shipment().sendungen[0]!.sendungsdetails.sendungsverlauf, status } } : {});
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum, status: late });
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    const after = read('2026-08-10T18:45:00+02:00');
    expect(after.events?.map((event) => event.time)).toEqual(['2026-08-10T18:30:00+02:00', '2026-08-09T20:00:00+02:00']);
    expect(after.current_stage).toBe('in_transit');
    // As the summary, it gives way to the newest scan.
    const summary = read('2026-08-10T18:45:00+02:00', late);
    expect(summary).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Die Sendung wurde im Briefzentrum bearbeitet.' });
    // One dated before the first move, or with it, stays registered.
    for (const datum of ['2026-08-10T18:00:00+02:00', '2026-08-10T18:30:00+02:00']) {
      expect(read(datum).events?.find((event) => event.description === late)?.stage, datum).toBe('registered');
    }
  });

  it('reads the summary of an international shipment handed to DHL as the move its newest scan is', () => {
    const scan = 'Die Auslandssendung wurde an DHL übergeben und wird für den Weitertransport in das Zielland vorbereitet.';
    const status = 'Auslands-Sendung an DHL übergeben.';
    const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
    const payload = shipment({ sendungsverlauf: { ...timeline, status, datumAktuellerStatus: '2026-08-10T19:00:00+02:00' } });
    payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-10T19:00:00+02:00', status: scan });
    const result = parseDHLTrackingResponse(payload, NUMBER);
    expect(result.events?.[0]).toMatchObject({ description: scan, stage: 'in_transit' });
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: status });
  });

  it('reads the newest scan when DHL left its status behind', () => {
    // Live shape: DHL's status stays at the round it last dated, while its scans take the parcel abroad again.
    const abroad = 'The shipment will be transported to the destination country/destination area and, from there, handed over to the delivery organization.';
    const read = (status: string, dated: string, ...scans: { datum: string; status: string }[]) => {
      const { events, ...timeline } = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
      return parseDHLTrackingResponse(shipment({ sendungsverlauf: { ...timeline, status, datumAktuellerStatus: dated, events: [...events, ...scans] } }), NUMBER);
    };
    const round = { datum: '2026-08-12T08:02:08+02:00', status: 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.' };
    const sorted = { datum: '2026-08-15T18:40:00+02:00', status: 'Die Sendung wurde im Briefzentrum bearbeitet.' };
    const sent = { datum: '2026-08-25T06:47:10+02:00', status: abroad };
    expect(read('In Zustellung', round.datum, round)).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'In Zustellung' });
    expect(read('In Zustellung', round.datum, round, sorted, sent)).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: abroad, last_update: sent.datum });
    const refused = { datum: '2026-08-12T16:16:47+02:00', status: 'The shipment cannot be delivered in the destination country /region .' };
    expect(read(refused.status, refused.datum, refused).current_stage).toBe('exception');
    expect(read(refused.status, refused.datum, refused, sent)).toMatchObject({ current_stage: 'in_transit', last_status_text: abroad });
    // A notice after the status it dates moves nothing: the status stands.
    const notice = { datum: '2026-08-12T09:00:00+02:00', status: 'Sendung auf dem Weg zur Packstation.' };
    expect(read('In Zustellung', round.datum, round, notice)).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'In Zustellung' });
    // So does it under a forecast or a sentence DHL's map does not know.
    const waiting = { datum: '2026-08-12T16:00:00+02:00', status: 'Die Sendung liegt in der Filiale zur Abholung bereit.' };
    for (const status of ['The shipment will be delivered tomorrow.', 'Example sentence nobody has mapped.']) {
      expect(read('Abholbereit in Filiale', waiting.datum, waiting, { datum: '2026-08-13T09:00:00+02:00', status }), status)
        .toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Abholbereit in Filiale' });
    }
  });

  it('reads a parcel stopped abroad and back at its origin as the return under way, over a "ready for collection" of the same instant', () => {
    const at = '2026-08-20T11:15:00+02:00';
    const stop = 'The shipment cannot be delivered in the destination country/region. Please find more information here.';
    const back = 'The shipment has arrived at the parcel center of origin';
    const ready = 'The shipment is ready for collection';
    const read = (status: string, ...scans: { datum: string; status: string }[]) => {
      const { events, ...timeline } = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
      return parseDHLTrackingResponse(shipment({ sendungsverlauf: { ...timeline, status, datumAktuellerStatus: at, events: [...events, ...scans] },
        zustellung: { zustellzeitfensterVon: '2026-08-21', zustellzeitfensterBis: '2026-08-21' } }), NUMBER);
    };
    // DHL lists the two scans of one instant in either order.
    for (const scans of [[stop, back], [back, stop]]) {
      const result = read(ready, ...scans.map((status) => ({ datum: at, status })));
      expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: back, last_update: at, expected_delivery: null });
      expect(result.events?.slice(0, 2).map(({ description }) => description)).toEqual([back, stop]);
      expect(stagesOf(result).slice(0, 3)).toEqual(['exception under_way', 'exception under_way', 'in_transit']);
    }
    const stopped = { datum: '2026-08-19T09:00:00+02:00', status: stop };
    // Back at the origin after the stop: the way back too.
    expect(stagesOf(read(back, stopped, { datum: at, status: back })).slice(0, 2)).toEqual(['exception under_way', 'exception under_way']);
    // The stop alone outranks that summary, and says nothing of the way back yet.
    const alone = read(ready, { datum: at, status: stop });
    expect(alone).toMatchObject({ current_stage: 'exception', last_status_text: stop });
    expect(stagesOf(alone)[0]).toBe('exception');
    // A pickup's scan and its summary share an instant: the summary stands, whatever else DHL dates then.
    const sorted = { datum: at, status: 'The shipment has arrived at the parcel center.' };
    for (const scans of [[{ datum: at, status: ready }], [{ datum: at, status: ready }, sorted]]) {
      expect(read('Ready for collection', ...scans)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Ready for collection' });
    }
  });

  it('reads a redirect DHL refused as a notice that keeps the stage before it, not a delivery attempt', () => {
    const refused = 'Die Paketumleitung wurde aufgrund Produkt/Service- Kombination nicht erlaubt storniert. Die Sendung wird an die Hausadresse zugestellt.';
    const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
    const payload = shipment({ sendungsverlauf: { ...timeline, status: refused } });
    payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-10T19:00:00+02:00', status: refused });
    const result = parseDHLTrackingResponse(payload, NUMBER);
    expect(result.events?.[0]).toMatchObject({ description: refused, stage: 'in_transit', stage_source: 'none' });
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: refused });
  });

  it('reads a Packstation as the address as a notice that keeps the stage before it', () => {
    const packstation = 'Sendung auf dem Weg zur Packstation.';
    const read = (before: string) => {
      const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
      const payload = shipment({ sendungsverlauf: { ...timeline, status: packstation, datumAktuellerStatus: '2026-08-11T06:30:00+02:00' } });
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-11T06:29:59+02:00', status: before },
        { datum: '2026-08-11T06:30:00+02:00', status: packstation });
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    // Written beside the loading onto the delivery vehicle, it does not undo it.
    const loaded = read('Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.');
    expect(loaded.events?.[0]).toMatchObject({ description: packstation, stage: 'out_for_delivery', stage_source: 'none' });
    expect(loaded).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: packstation });
    // Written on a redirect before the delivery run, it is no delivery run either.
    const redirected = read('Die Sendung ist in der Region des Empfängers angekommen und wird im nächsten Schritt zur Zustellbasis transportiert.');
    expect(redirected.events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
    expect(redirected.current_stage).toBe('in_transit');
  });

  it("reads the courier's pickup after DHL took the parcel out of the sender's Packstation as that move", () => {
    const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
    const picked = 'Die Sendung wurde abgeholt.';
    const payload = shipment({ sendungsverlauf: { ...timeline, status: picked, events: [
      { datum: '2026-08-10T10:39:10+02:00', status: 'Die Sendung wurde vom Absender in die Packstation eingeliefert.' },
      { datum: '2026-08-10T12:05:35+02:00', status: 'Die Sendung wurde zum Weitertransport aus der Packstation entnommen.' },
      { datum: '2026-08-10T12:20:12+02:00', status: picked },
    ] } });
    const result = parseDHLTrackingResponse(payload, NUMBER);
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted']);
    expect(result).toMatchObject({ current_stage: 'in_transit' });
    // The pickup that comes first is the acceptance.
    const first = shipment({ sendungsverlauf: { ...timeline, status: picked, events: [{ datum: '2026-08-10T12:20:12+02:00', status: picked }] } });
    expect(parseDHLTrackingResponse(first, NUMBER)).toMatchObject({ current_stage: 'accepted' });
  });

  it("reads the recipient's collection from a Packstation as the delivery", () => {
    const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
    const payload = shipment({ istZugestellt: true, sendungsverlauf: { ...timeline, status: 'Abholung aus Packstation' } });
    payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push(
      { datum: '2026-08-11T12:02:24+02:00', status: 'Die Sendung liegt in der Packstation zur Abholung bereit.' },
      { datum: '2026-08-11T14:50:54+02:00', status: 'Abholung aus Packstation' });
    const result = parseDHLTrackingResponse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events?.slice(0, 2).map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup']);
  });

  it("reads the English of the recipient's collection from a Packstation as the delivery", () => {
    expect(stageForText('Pickup from Packstation / DeinFach locker')).toBe('delivered');
    expect(stageForText('Shipment ready for collection from Packstation / DeinFach locker')).toBe('ready_for_pickup');
  });

  it('dates a delivery booked at the parcel center for a business customer by its scan, in either English wording', () => {
    for (const status of ['The shipment has been sent directly from the parcel center to the business customer.',
      'The shipment has been delivered directly from the parcel center to the business customer.',
      'Die Sendung wurde direkt ab Paketzentrum dem Geschäftskunden zugestellt.']) {
      const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
      const payload = shipment({ istZugestellt: true, sendungsverlauf: { ...timeline, status: 'Delivery successful' } });
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push(
        { datum: '2026-08-11T02:56:46+02:00', status: 'The shipment was prepared for onward transport.' },
        { datum: '2026-08-11T10:00:00+02:00', status });
      const result = parseDHLTrackingResponse(payload, NUMBER);
      expect(result, status).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
      expect(result.events?.[0], status).toMatchObject({ stage: 'delivered', time: '2026-08-11T10:00:00+02:00' });
    }
  });

  it('reads a failed round that starts the return as the return under way, under the headline "Delivery not possible"', () => {
    const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
    const payload = shipment({ sendungsverlauf: { ...timeline, status: 'Delivery not possible', datumAktuellerStatus: '2026-08-11T15:04:26+02:00' } });
    payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push(
      { datum: '2026-08-11T15:04:25+02:00', status: 'The recipient could not be found at the address on the shipment.' },
      { datum: '2026-08-11T15:04:26+02:00', status: 'Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.' });
    const result = parseDHLTrackingResponse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Delivery not possible', expected_delivery: null });
    expect(stagesOf(result).slice(0, 2)).toEqual(['exception under_way', 'failed_attempt']);
  });

  it('reads the moves after the latest return start as the way back, until a round or a failed attempt ends it', () => {
    const returnStart = 'Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.';
    const rounds = [
      { datum: '2026-08-11T08:04:31+02:00', status: 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.' },
      { datum: '2026-08-11T15:04:25+02:00', status: 'The recipient could not be found at the address on the shipment.' },
      { datum: '2026-08-11T15:04:26+02:00', status: returnStart },
      { datum: '2026-08-11T18:39:57+02:00', status: 'The shipment arrived in the region of recipient and will be transported to the delivery base in the next step.' },
      { datum: '2026-08-12T08:58:33+02:00', status: 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.' },
      { datum: '2026-08-12T12:37:35+02:00', status: returnStart },
    ];
    const read = (...after: { datum: string; status: string }[]) => {
      const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
      const last = after.at(-1) ?? rounds.at(-1)!;
      const payload = shipment({ sendungsverlauf: { ...timeline, status: last.status, datumAktuellerStatus: last.datum },
        zustellung: { zustellzeitfensterVon: '2026-08-14T10:45:00+02:00', zustellzeitfensterBis: '2026-08-14T13:45:00+02:00' } });
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push(...rounds, ...after);
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    const origin = { datum: '2026-08-13T15:37:44+02:00', status: 'The shipment has been processed in the parcel center of origin' };
    const back = read(origin);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null,
      last_status_text: 'The shipment has been processed in the parcel center of origin' });
    expect(back).not.toHaveProperty('expected_delivery_from');
    // The return started the day before went to the recipient again: its move keeps its stage.
    expect(stagesOf(back).slice(0, 5)).toEqual(['exception under_way', 'exception under_way', 'out_for_delivery', 'in_transit', 'exception under_way']);
    // A round after the return ends it, and so does a failed attempt.
    const round = read(origin, { datum: '2026-08-14T08:10:00+02:00', status: 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.' });
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-08-14T13:45:00+02:00' });
    expect(round.events?.slice(0, 2).map((event) => event.stage)).toEqual(['out_for_delivery', 'in_transit']);
    const attempt = read(origin, { datum: '2026-08-14T15:00:00+02:00', status: 'The recipient could not be found at the address on the shipment.' });
    expect(attempt.events?.slice(0, 2).map((event) => event.stage)).toEqual(['failed_attempt', 'in_transit']);
  });

  it('reads a refusal a partner abroad dates by the day alone after that day\'s round, and the moves after it as the way back', () => {
    const refused = 'The recipient refused acceptance of the shipment. The shipment is being returned to sender.';
    const stored = 'Delivery not possible - shipment is being stored.';
    const scans = [
      { datum: '2026-08-13T00:00:00+02:00', status: refused },
      { datum: '2026-08-13T09:04:00+02:00', status: 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.' },
      { datum: '2026-08-13T11:04:00+02:00', status: 'The recipient could not be found at the address on the shipment.' },
      { datum: '2026-08-13T18:20:00+02:00', status: 'The shipment has arrived at the parcel center.' },
    ];
    const read = (events: { datum: string; status: string }[]) => {
      const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
      return parseDHLTrackingResponse(shipment({ sendungsverlauf: { ...timeline, status: stored,
        datumAktuellerStatus: events.at(-1)!.datum, events: [...timeline.events, ...events] } }), NUMBER);
    };
    const back = read(scans);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: stored, expected_delivery: null });
    expect(stagesOf(back).slice(0, 4)).toEqual(['exception under_way', 'exception under_way', 'failed_attempt', 'out_for_delivery']);
    expect(back.events?.[1]).toMatchObject({ description: refused, local_time: '2026-08-13' });
    expect(back.events?.[1]).not.toHaveProperty('time');
    // Without a round that day, nothing says the midnight is not the scan's own.
    expect(read([scans[0]!, scans[3]!]).events?.[1]).toMatchObject({ description: refused, time: '2026-08-13T00:00:00+02:00' });
    // A round of a later day goes to the recipient again.
    const again = read([...scans, { datum: '2026-08-14T08:58:00+02:00', status: scans[1]!.status }]);
    expect(again.events?.slice(0, 3).map((event) => event.stage)).toEqual(['out_for_delivery', 'in_transit', 'exception']);
  });

  it('reads the round after the return start of a shipment DHL flags as sent back as the way back to the sender', () => {
    const read = (ruecksendung: boolean, delivered = false) => {
      const timeline = shipment().sendungen[0]!.sendungsdetails.sendungsverlauf;
      const payload = shipment({ ruecksendung, sendungsverlauf: { ...timeline, status: 'In Zustellung', datumAktuellerStatus: '2026-08-13T06:15:55+02:00' },
        zustellung: { zustellzeitfensterVon: '2026-08-13', zustellzeitfensterBis: '2026-08-13' }, ...(delivered ? { istZugestellt: true } : {}) });
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push(
        { datum: '2026-08-11T02:59:59+02:00', status: 'Die Sendung wird von DHL nachverpackt.' },
        { datum: '2026-08-11T03:00:59+02:00', status: 'Aufgrund einer Beschädigung wurde die Sendung von DHL nachverpackt und befindet sich jetzt auf dem Weg zum Absender. Der DHL Kundenservice wird den Vertragspartner kontaktieren.' },
        { datum: '2026-08-11T03:23:39+02:00', status: 'Die Sendung wurde von DHL bearbeitet und wird für den Weitertransport in die Region des Empfängers vorbereitet.' },
        { datum: '2026-08-13T05:45:35+02:00', status: 'Die Sendung ist in der Region des Empfängers angekommen und wird im nächsten Schritt zur Zustellbasis transportiert.' },
        { datum: '2026-08-13T06:15:55+02:00', status: 'Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.' });
      if (delivered) payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-13T08:54:10+02:00', status: 'Die Sendung wurde erfolgreich zugestellt.' });
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    const back = read(true);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null, last_status_text: 'In Zustellung' });
    expect(stagesOf(back).slice(0, 5)).toEqual([...Array<string>(4).fill('exception under_way'), 'in_transit']);
    // Without the flag, the round after the return goes to the recipient again.
    const round = read(false);
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-08-13' });
    expect(round.events?.slice(0, 4).map((event) => event.stage)).toEqual(['out_for_delivery', 'in_transit', 'in_transit', 'exception']);
    // Delivered under the flag, the round and the moves before it, back to the return start, are the way to the sender.
    const home = read(true, true);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(stagesOf(home).slice(0, 6)).toEqual(['returned', ...Array<string>(4).fill('exception under_way'), 'in_transit']);
  });

  it("reads a missed round and the wait at a branch after the return start as the sender's, once DHL flags the parcel as sent back", () => {
    const read = (ruecksendung: boolean) => {
      const payload = shipment({ ruecksendung, sendungsverlauf: { status: 'Die Sendung liegt in der Filiale zur Abholung bereit.', datumAktuellerStatus: '2026-12-22T17:10:00+01:00', fortschritt: 4, events: [
        { datum: '2026-12-14T01:15:00+01:00', status: 'Die Sendung wurde im Start-Paketzentrum bearbeitet.' },
        { datum: '2026-12-15T09:12:00+01:00', status: 'Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.' },
        // DHL dates the missed door and the return it starts at one instant, in either order.
        { datum: '2026-12-15T13:40:00+01:00', status: 'Die Sendung wird zurückgesandt.' },
        { datum: '2026-12-15T13:40:00+01:00', status: 'Die Sendung konnte nicht zugestellt werden.' },
        { datum: '2026-12-22T09:05:00+01:00', status: 'Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.' },
        { datum: '2026-12-22T12:30:00+01:00', status: 'Die Sendung konnte nicht zugestellt werden.' },
        { datum: '2026-12-22T17:10:00+01:00', status: 'Die Sendung liegt in der Filiale zur Abholung bereit.' },
      ] } });
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    const back = read(true);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(back.events?.every((event, index) => index > 3 || event.return_state === 'under_way')).toBe(true);
    expect(back.events?.slice(4).map((event) => event.stage)).toEqual(['failed_attempt', 'out_for_delivery', 'in_transit']);
    // Without the flag, DHL tries the recipient again.
    expect(read(false)).toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('reads the way back of a parcel left uncollected past its storage period, once DHL flags it as sent back', () => {
    const read = (ruecksendung: boolean) => {
      const payload = shipment({ ruecksendung, istZugestellt: ruecksendung, sendungsverlauf: { status: 'Die Sendung wurde zugestellt.', fortschritt: 5, events: [
        { datum: '2026-11-19T10:15:00+01:00', status: 'Die Sendung wurde vom Absender in der Filiale eingeliefert.' },
        { datum: '2026-11-20T01:15:00+01:00', status: 'Die Sendung wurde im Start-Paketzentrum bearbeitet.' },
        { datum: '2026-11-23T15:11:00+01:00', status: 'Die Sendung liegt in der Packstation zur Abholung bereit.' },
        { datum: '2026-12-01T09:33:00+01:00', status: 'Lagerfrist überschritten' },
        { datum: '2026-12-01T09:47:00+01:00', status: 'Die Sendung wurde abgeholt.' },
        { datum: '2026-12-02T05:25:00+01:00', status: 'Die Sendung ist in der Region des Empfängers angekommen und wird im nächsten Schritt zur Zustellbasis transportiert.' },
        { datum: '2026-12-02T09:33:00+01:00', status: 'Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.' },
        ...(ruecksendung ? [{ datum: '2026-12-02T11:31:00+01:00', status: 'Die Sendung wurde zugestellt.' }] : []),
      ] } });
      return stagesOf(parseDHLTrackingResponse(payload, NUMBER));
    };
    expect(read(true)).toEqual(['returned', ...Array<string>(3).fill('exception under_way'), 'exception', 'ready_for_pickup', 'in_transit', 'accepted']);
    expect(read(false)).toEqual(['out_for_delivery', 'in_transit', 'in_transit', 'exception', 'ready_for_pickup', 'in_transit', 'accepted']);
  });

  it('keeps the correct event order, stages and dates, and names the recipient', () => {
    const result = parseDHLTrackingResponse(shipment(), NUMBER);
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', timezone: 'Europe/Berlin',
      last_update: '2026-08-10T18:30:00+02:00', expected_delivery: '2026-08-12', receiver_name: 'Jane Example', receiver_address: 'Musterstr. 1\n12345 Musterstadt',
      events: [
        { stage: 'in_transit', location: 'Germany', time: '2026-08-10T18:30:00+02:00' },
        { stage: 'registered', time: '2026-08-09T20:00:00+02:00' },
      ],
    });
    expect(result).not.toHaveProperty('signed_by');
    expect(viewerText(result)).not.toMatch(/Jane Example|Musterstr/);
    expect(JSON.stringify(result)).not.toContain(NUMBER);
  });

  it('says who took a delivered parcel, and never the place of a pick-up order as its recipient', () => {
    const zustellung = { empfaenger: { name: 'Ann Example', strasse: 'Musterstr. 2', ort: '12345 Musterstadt' } };
    const taken = parseDHLTrackingResponse(shipment({ istZugestellt: true, zustellung }), NUMBER);
    expect(taken).toMatchObject({ current_stage: 'delivered', signed_by: 'Ann Example', receiver_name: 'Jane Example', delivery_note: 'Musterstr. 2, 12345 Musterstadt' });
    expect(viewerText(taken)).not.toMatch(/Ann Example|Musterstr/);
    // Taken at the recipient's own address, or without one, there is no other place to tell.
    for (const address of [{ strasse: 'Musterstr. 1', ort: '12345 Musterstadt' }, {}]) {
      expect(parseDHLTrackingResponse(shipment({ istZugestellt: true, zustellung: { empfaenger: { name: 'Ann Example', ...address } } }), NUMBER)).not.toHaveProperty('delivery_note');
    }
    // What a shipment sent back ends with is its sender's.
    expect(parseDHLTrackingResponse(shipment({ istZugestellt: true, ruecksendung: true, zustellung }), NUMBER)).not.toHaveProperty('signed_by');
    const collection = parseDHLTrackingResponse(shipment({ quelle: 'OPTIMA', istZugestellt: true, zustellung: { empfaenger: { name: ' ' } } }), NUMBER);
    for (const field of ['signed_by', 'receiver_name', 'receiver_address']) expect(collection).not.toHaveProperty(field);
  });

  it('names the shipper, the letter service and the number abroad when DHL shows them', () => {
    const facts = (sendungsdetails: Record<string, unknown>) => parseDHLTrackingResponse(shipment(sendungsdetails), NUMBER);
    expect(facts({ versender: { name: 'Example Shop' }, produktName: 'Warenpost International',
      sendungsnummern: { sendungsnummer: NUMBER, internationaleSendungsnummer: 'RR999999989CH' } }))
      .toMatchObject({ sender_name: 'Example Shop', service_name: 'Warenpost International', international_tracking_number: 'RR999999989CH' });
    const bare = facts({ versender: {}, produktName: '', sendungsnummern: { sendungsnummer: NUMBER, internationaleSendungsnummer: NUMBER } });
    for (const field of ['sender_name', 'service_name', 'international_tracking_number']) expect(bare).not.toHaveProperty(field);
  });

  it('tells the hours of the live map over the window DHL planned, and the day the recipient chose', () => {
    const read = (details: Record<string, unknown>) => {
      const { expected_delivery_from: from, expected_delivery: to } = parseDHLTrackingResponse(shipment(details), NUMBER);
      return [from, to];
    };
    const zustellung = { zustellzeitfensterVon: '2026-08-12T09:00:00+02:00', zustellzeitfensterBis: '2026-08-12T18:00:00+02:00' };
    const timeframe = { from: '2026-08-12T10:15:00+02:00', to: '2026-08-12T11:15:00+02:00' };
    expect(read({ zustellung, liveTracking: { timeframe } })).toEqual([timeframe.from, timeframe.to]);
    expect(read({ zustellung, liveTracking: { timeframe: { from: timeframe.from } } })).toEqual([zustellung.zustellzeitfensterVon, zustellung.zustellzeitfensterBis]);
    expect(read({ zustellung: {}, services: { wunschtag: '2026-08-14' } })).toEqual([undefined, '2026-08-14']);
    expect(read({ istZugestellt: true, zustellung: {}, liveTracking: { timeframe }, services: { wunschtag: '2026-08-14' } })).toEqual([undefined, null]);
  });

  it('reads a scan DHL lists again without its place abroad on that country’s clock', () => {
    // Live shape: a parcel from Latvia, whose arrival at its parcel center of origin DHL listed in Latvia, then without a place.
    const answer = (rows: { datum: string; ort?: string; status: string }[], zielland?: string) => {
      const payload = shipment();
      const details = payload.sendungen[0]!.sendungsdetails;
      Object.assign(details, zielland ? { zielland } : {});
      details.sendungsverlauf.events = rows;
      details.sendungsverlauf.datumAktuellerStatus = rows.at(-1)!.datum;
      return parseDHLTrackingResponse(payload, NUMBER).events?.map(({ time, local_time, location }) => [time ?? local_time, location || null]);
    };
    const origin = { datum: '2026-10-31T12:39:00+01:00', status: 'The shipment has arrived at the parcel center of origin' };
    const exported = { datum: '2026-11-01T08:22:00+01:00', ort: 'Latvia', status: 'The shipment has arrived at the export parcel center' };
    const arrived = { datum: '2026-11-04T14:57:51+01:00', ort: 'Germany', status: 'The shipment has arrived in the destination country/destination area' };
    expect(answer([origin, exported, arrived])).toEqual([
      ['2026-11-04T14:57:51+01:00', 'Germany'], ['2026-11-01T08:22:00', 'Latvia'], ['2026-10-31T12:39:00', null],
    ]);
    const payload = shipment();
    payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events = [origin, exported, arrived];
    // Its neighbour dates it on Riga's clock, at the instant of its placed listing.
    expect(dateLocalClocks('dhl', parseDHLTrackingResponse(payload, NUMBER)).events?.[2]).toMatchObject({ time: '2026-10-31T12:39:00+02:00' });
    // Between two scans in that country too, but not next to a scan in Germany, nor at the start of a parcel bound there.
    expect(answer([{ ...exported, datum: '2026-10-30T09:00:00+01:00' }, origin, exported, arrived])?.[2]).toEqual(['2026-10-31T12:39:00', null]);
    expect(answer([{ ...arrived, datum: '2026-10-30T09:00:00+01:00' }, origin, exported, arrived])?.[2]).toEqual(['2026-10-31T12:39:00+01:00', null]);
    expect(answer([origin, exported], 'Latvia')?.[1]).toEqual(['2026-10-31T12:39:00+01:00', null]);
    expect(answer([origin, arrived])?.[1]).toEqual(['2026-10-31T12:39:00+01:00', null]);
  });

  it("keeps the recipient's order for the delivery on Germany's clock, whatever country it names, as a notice", () => {
    const ordered = 'Der Empfänger hat Änderungen in der Zustellung beauftragt';
    const announced = 'Die Sendung wurde elektronisch angekündigt. Sobald die Sendung von uns bearbeitet wurde, erhalten Sie weitere Informationen.';
    const payload = shipment();
    const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
    Object.assign(payload.sendungen[0]!.sendungsdetails, { zielland: 'Irland' });
    timeline.status = announced;
    timeline.datumAktuellerStatus = '2026-12-03T19:33:41+01:00';
    timeline.events = [
      { datum: '2026-12-03T19:33:40+01:00', ort: 'Irland', status: ordered },
      { datum: '2026-12-03T19:33:41+01:00', status: announced },
    ];
    const parsed = parseDHLTrackingResponse(payload, NUMBER);
    // DHL logs it beside its announcement, a second apart: read on Dublin's clock, it came an hour after it.
    expect(parsed.events?.map(({ time, local_time, stage, stage_source }) => [time ?? `local ${local_time}`, stage, stage_source ?? null])).toEqual([
      ['2026-12-03T19:33:41+01:00', 'registered', null],
      ['2026-12-03T19:33:40+01:00', 'registered', 'none'],
    ]);
    expect(statusMap.gapNote?.(null, ordered.toLowerCase())).toMatch(/^The recipient's order/);
  });

  it('reads a scan abroad on its country’s clock, where DHL puts Germany’s offset on it', () => {
    const payload = shipment();
    const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
    timeline.datumAktuellerStatus = '2026-10-21T11:38:00+02:00';
    timeline.events.push(
      { datum: '2026-10-21T01:17:00+02:00', ort: 'Romania', status: 'The shipment has arrived in the destination country/destination area.' },
      { datum: '2026-10-21T03:00:00-04:00', ort: 'Canada', status: 'The shipment has arrived at the parcel center' },
      { datum: '2026-10-21T11:38:00+02:00', ort: 'Bulgaria', status: 'The shipment has been loaded onto the delivery vehicle' },
    );
    const parsed = parseDHLTrackingResponse(payload, NUMBER);
    expect(parsed).toMatchObject({ last_update: null, last_update_local: '2026-10-21T11:38:00' });
    expect(parsed.events?.slice(0, 3)).toEqual([
      expect.objectContaining({ location: 'Bulgaria', local_time: '2026-10-21T11:38:00' }),
      // An offset that is not Germany's is DHL's own.
      expect.objectContaining({ location: 'Canada', time: '2026-10-21T03:00:00-04:00' }),
      expect.objectContaining({ location: 'Romania', local_time: '2026-10-21T01:17:00' }),
    ]);
    expect(parsed.events?.[0]).not.toHaveProperty('time');
    const dated = dateLocalClocks('dhl', parsed);
    expect(dated.last_update).toBe('2026-10-21T11:38:00+03:00');
    expect(dated.events?.slice(0, 4)).toEqual([
      expect.objectContaining({ time: '2026-10-21T11:38:00+03:00', time_zone: 'Europe/Sofia' }),
      expect.objectContaining({ time: '2026-10-21T03:00:00-04:00' }),
      expect.objectContaining({ time: '2026-10-21T01:17:00+03:00', time_zone: 'Europe/Bucharest' }),
      expect.objectContaining({ location: 'Germany', time: '2026-08-10T18:30:00+02:00' }),
    ]);
  });

  it('reads an export scan DHL places in "China VR" on China’s clock', () => {
    // Live shape: China Post's export customs scan, which DHL's German history repeats at China's wall clock under Germany's offset.
    const payload = shipment({ zielland: 'Deutschland' });
    const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
    timeline.datumAktuellerStatus = '2026-11-20T10:30:00+01:00';
    timeline.events.push(
      { datum: '2026-11-20T10:00:00+01:00', ort: 'China VR', status: 'Die Sendung ist im Exportland abgangsbereit.' },
      { datum: '2026-11-20T10:30:00+01:00', ort: 'China VR', status: 'Die Sendung wurde zur Verzollung im Exportland angemeldet.' },
    );
    const dated = dateLocalClocks('dhl', parseDHLTrackingResponse(payload, NUMBER));
    expect(dated.events?.slice(0, 2)).toEqual([
      expect.objectContaining({ location: 'China VR', time: '2026-11-20T10:30:00+08:00', time_zone: 'Asia/Shanghai' }),
      expect.objectContaining({ location: 'China VR', time: '2026-11-20T10:00:00+08:00', time_zone: 'Asia/Shanghai' }),
    ]);
  });

  it.each([
    ['Großbritannien', '2026-11-20T10:30:00+00:00', 'Europe/London'],
    ['Korea Süd', '2026-11-20T10:30:00+09:00', 'Asia/Seoul'],
    ['Russische Föderation', '2026-11-20T10:30:00+03:00', 'Europe/Moscow'],
    ['Slowakische Republik', '2026-11-20T10:30:00+01:00', 'Europe/Bratislava'],
  ])('reads the origin post’s scan DHL places in "%s" on that country’s clock', (ort, time, time_zone) => {
    // Korea Post, Royal Mail and Russian Post give the same scans the same wall clocks in their own zones.
    const payload = shipment({ zielland: 'Deutschland' });
    payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push(
      { datum: '2026-11-20T10:30:00+01:00', ort, status: 'Die Sendung ist im Export-Paketzentrum eingetroffen.' },
    );
    const { events } = dateLocalClocks('dhl', parseDHLTrackingResponse(payload, NUMBER));
    expect(events?.find((event) => event.location === ort)).toMatchObject({ time, local_time: '2026-11-20T10:30:00', time_zone, time_zone_basis: 'place' });
  });

  it("reads China Post's steps in China, which DHL relays without a place under Germany's offset, on Beijing's clock", () => {
    // Live shape: each row is China Post's own scan to the minute, on Beijing's wall clock under Germany's offset.
    const number = 'RR123456785CN';
    const payload = shipment({ zielland: 'Deutschland' });
    const [record] = payload.sendungen;
    Object.assign(record!, { id: number, sendungsinfo: { ...record!.sendungsinfo, gesuchteSendungsnummer: number } });
    record!.sendungsdetails.sendungsnummern = { sendungsnummer: number };
    const timeline = record!.sendungsdetails.sendungsverlauf;
    const returned = '2026-12-15T15:58:00+01:00';
    timeline.datumAktuellerStatus = returned;
    timeline.events = [
      { datum: '2026-11-24T15:20:00+01:00', status: 'The shipment has arrived at the parcel center of origin' },
      { datum: '2026-11-25T06:04:00+01:00', status: 'An additional inspection of the shipment is taking place in the country of origin.' },
      { datum: '2026-11-27T05:30:00+01:00', status: 'The shipment will be transported to the destination country/destination area and, from there, handed over to the delivery organization.' },
      { datum: returned, status: 'The shipment cannot be exported to the destination country/region and is returned to the sender.' },
    ];
    for (const readAt of ['2026-12-15T09:00:00Z', '2026-12-15T16:00:00Z']) {
      const result = parseDHLTrackingResponse(payload, number, Date.parse(readAt));
      expect(result.events?.map(({ time, local_time, time_zone }) => ({ time, local_time, time_zone }))).toEqual([
        { time: '2026-12-15T15:58:00+08:00', local_time: '2026-12-15T15:58:00', time_zone: 'Asia/Shanghai' },
        { time: '2026-11-27T05:30:00+08:00', local_time: '2026-11-27T05:30:00', time_zone: 'Asia/Shanghai' },
        { time: '2026-11-25T06:04:00+08:00', local_time: '2026-11-25T06:04:00', time_zone: 'Asia/Shanghai' },
        { time: '2026-11-24T15:20:00+08:00', local_time: '2026-11-24T15:20:00', time_zone: 'Asia/Shanghai' },
      ]);
      expect(result).toMatchObject({ current_stage: 'exception', last_update: '2026-12-15T15:58:00+08:00' });
      expect(result).not.toHaveProperty('last_update_local');
    }
    // Once DHL tells the item's arrival in Germany, its rows are its own.
    timeline.datumAktuellerStatus = '2026-12-03T09:10:00+01:00';
    timeline.events = [
      ...timeline.events.slice(0, 3),
      { datum: '2026-12-02T14:54:00+01:00', status: 'The shipment has arrived in the destination country/destination area.' },
      { datum: '2026-12-03T09:10:00+01:00', status: 'The shipment cannot be delivered in the destination country/region.' },
    ];
    const arrived = parseDHLTrackingResponse(payload, number, Date.parse('2026-12-15T16:00:00Z'));
    expect(arrived.events?.map((event) => event.time)).toEqual([
      '2026-12-03T09:10:00+01:00', '2026-12-02T14:54:00+01:00',
      '2026-11-27T05:30:00+08:00', '2026-11-25T06:04:00+08:00', '2026-11-24T15:20:00+08:00',
    ]);
    expect(arrived).toMatchObject({ last_update: '2026-12-03T09:10:00+01:00' });
    // An item from another post keeps the time DHL states.
    const german = shipment({ zielland: 'Deutschland' });
    german.sendungen[0]!.sendungsdetails.sendungsverlauf.events = timeline.events.slice(0, 3);
    expect(parseDHLTrackingResponse(german, NUMBER, Date.parse('2026-12-15T16:00:00Z')).events?.map((event) => event.time))
      .toEqual(['2026-11-27T05:30:00+01:00', '2026-11-25T06:04:00+01:00', '2026-11-24T15:20:00+01:00']);
  });

  it("keeps the wall clock of a row under Germany's offset that would come after the read, as a post's relayed export return", () => {
    // Live shape: DHL relays an origin post's export return without a place, at that post's wall clock under Germany's offset.
    const payload = shipment({ zielland: 'Deutschland' });
    const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
    const returned = '2026-12-14T15:30:00+01:00';
    timeline.datumAktuellerStatus = returned;
    timeline.events.push({ datum: returned, status: 'The shipment cannot be exported to the destination country/region and is being returned.' });
    // Read at 17:00 in China, 09:00 UTC: Germany's 15:30 would be five and a half hours later.
    const early = parseDHLTrackingResponse(payload, NUMBER, Date.parse('2026-12-14T09:00:00Z'));
    expect(early.events?.[0]).toMatchObject({ local_time: '2026-12-14T15:30:00' });
    expect(early.events?.[0]?.time).toBeUndefined();
    expect(early).toMatchObject({ last_update: null, last_update_local: '2026-12-14T15:30:00' });
    // Read after it, the row is Germany's.
    const late = parseDHLTrackingResponse(payload, NUMBER, Date.parse('2026-12-14T15:00:00Z'));
    expect(late.events?.[0]).toMatchObject({ time: returned });
    expect(late).toMatchObject({ last_update: returned });
  });

  it('reads DHL’s German wording and country names as it reads its English', () => {
    const payload = shipment({ zielland: 'Vereinigtes Königreich' });
    const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
    timeline.status = 'Die Sendung liegt zur Abholung in einem ParcelShop/in der Postfiliale bereit.';
    timeline.datumAktuellerStatus = '2026-10-22T09:05:00+02:00';
    timeline.events = [
      { datum: '2026-10-19T11:29:06+02:00', ort: 'Deutschland', status: 'Die Sendung wurde abgeholt.' },
      { datum: '2026-10-19T12:00:00+02:00', status: 'Die Sendung wurde von DHL abgeholt.' },
      { datum: '2026-10-20T06:10:04+02:00', status: 'Die Sendung wird für die Verladung ins Zustellfahrzeug vorbereitet.' },
      { datum: '2026-10-21T11:48:00+02:00', ort: 'Großbritannien',
        status: "Die Sendung ist im Zielland/Zielgebiet  eingetroffen. (Homepage / online shipment tracking: <a href='https://parcels.example/'>parcels.example</a>)" },
      { datum: '2026-10-22T09:05:00+02:00', ort: 'Großbritannien',
        status: 'Die Sendung liegt zur Abholung in einem ParcelShop/in der Postfiliale bereit. Näheres zum Sendungsstatus finden Sie <a href="https://www.dhl.de/de/">hier</a>.' },
    ];
    const parsed = parseDHLTrackingResponse(payload, NUMBER);
    expect(parsed).toMatchObject({ current_stage: 'ready_for_pickup', destination_country: 'GB', last_update: null, last_update_local: '2026-10-22T09:05:00' });
    expect(parsed.events?.map(({ stage, time, local_time }) => [stage, time ?? local_time])).toEqual([
      ['ready_for_pickup', '2026-10-22T09:05:00'],
      ['in_transit', '2026-10-21T11:48:00'],
      // Still at the delivery base: "processed in the delivery base" in English.
      ['in_transit', '2026-10-20T06:10:04+02:00'],
      ['accepted', '2026-10-19T12:00:00+02:00'],
      ['accepted', '2026-10-19T11:29:06+02:00'],
    ]);
    expect(parsed.events?.[1]?.description).toBe('Die Sendung ist im Zielland/Zielgebiet eingetroffen.');
  });

  it('keeps the day alone of each row in a history DHL dates by the day, which it gives at midnight', () => {
    const payload = shipment();
    const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
    timeline.status = 'Die Sendung wurde am 18.11.2026 ausgeliefert.';
    timeline.datumAktuellerStatus = '2026-11-18T00:00:00+01:00';
    timeline.events = [
      { datum: '2026-11-17T00:00:00+01:00', status: 'Die Sendung wurde am 17.11.2026 eingeliefert.' },
      { datum: '2026-11-17T00:00:00+01:00', status: 'Ihre Sendung wurde am 17.11.2026 im Briefzentrum bearbeitet.' },
      { datum: '2026-11-18T00:00:00+01:00', status: 'Die Sendung befindet sich in der Zustellung.' },
      { datum: '2026-11-18T00:00:00+01:00', status: 'Die Sendung wurde am 18.11.2026 ausgeliefert.' },
    ];
    const parsed = parseDHLTrackingResponse(payload, NUMBER);
    expect(parsed).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-11-18' });
    expect(parsed.events?.map(({ stage, time, local_time }) => [stage, time ?? local_time])).toEqual([
      ['delivered', '2026-11-18'],
      ['out_for_delivery', '2026-11-18'],
      ['in_transit', '2026-11-17'],
      ['accepted', '2026-11-17'],
    ]);
    expect(parsed.events?.some((event) => event.time)).toBe(false);
    // An English lookup names the day after "on".
    const english = shipment();
    const englishTimeline = english.sendungen[0]!.sendungsdetails.sendungsverlauf;
    englishTimeline.status = 'The item was processed in the mail center.';
    englishTimeline.datumAktuellerStatus = '2026-11-17T00:00:00+01:00';
    englishTimeline.events = [
      { datum: '2026-11-17T00:00:00+01:00', status: 'The item was posted on 17.11.2026.' },
      { datum: '2026-11-17T00:00:00+01:00', status: 'The item was processed in the mail center.' },
    ];
    expect(parseDHLTrackingResponse(english, NUMBER).events?.map(({ time, local_time }) => time ?? local_time))
      .toEqual(['2026-11-17', '2026-11-17']);
    // A history with clocks keeps them, a scan at midnight too, though a row names its day.
    timeline.events = [
      { datum: '2026-11-17T00:00:00+01:00', status: 'Die Sendung wurde im Paketzentrum bearbeitet.' },
      { datum: '2026-11-18T10:12:00+01:00', status: 'Die Sendung wurde am 18.11.2026 ausgeliefert.' },
    ];
    timeline.datumAktuellerStatus = '2026-11-18T10:12:00+01:00';
    expect(parseDHLTrackingResponse(payload, NUMBER).events?.map(({ time, local_time }) => time ?? local_time))
      .toEqual(['2026-11-18T10:12:00+01:00', '2026-11-17T00:00:00+01:00']);
  });

  it('produces every capability declared in carrier.json', () => {
    const checks: Record<string, (result: CarrierResult) => unknown> = {
      history: (result) => result.events?.length,
      location: (result) => result.events?.some((event) => event.location),
      eta: (result) => result.expected_delivery,
      destination_country: (result) => result.destination_country,
      signed_by: () => parseDHLTrackingResponse(shipment({ istZugestellt: true, zustellung: { empfaenger: { name: 'Recipient' } } }), NUMBER).signed_by,
      // DHL's page names it, for the delivery postcode (`point.test.ts`).
      pickup_point: () => pickupPoint({ sendungsdetails: { sendungsverlauf: { events: [
        { status: 'in der <a href="https://www.dhl.de/dhl-standorte-finden.html">Packstation 999, Teststraße 9, 99999 Teststadt</a>' }] } } }),
      delivery_note: () => parseDHLTrackingResponse(shipment({ istZugestellt: true,
        zustellung: { empfaenger: { name: 'Ann Example', strasse: 'Musterstr. 2', ort: '12345 Musterstadt' } } }), NUMBER).delivery_note,
      receiver_address: (result) => result.receiver_address,
      sender_name: () => parseDHLTrackingResponse(shipment({ versender: { name: 'Example Shop' } }), NUMBER).sender_name,
      service_name: () => parseDHLTrackingResponse(shipment({ produktName: 'Warenpost International' }), NUMBER).service_name,
      // DHL's finder tells them for that place (`finder.test.ts`).
      opening_hours: () => finderHours({ pfLocations: [{ zipCode: '99999', street: 'Teststr.', houseNo: '9', locationType: 'PACKSTATION', primaryKeyZipRegion: '999',
        pfTimeinfos: [{ type: 'ACCESS_TIME', weekday: 1, timeFrom: '06:00', timeTo: '22:00' }] }] }, 'Packstation 999\nTeststraße 9, 99999 Teststadt'),
    };
    const declared = json<{ capabilities: string[] }>('./carrier.json').capabilities;
    const result = parseDHLTrackingResponse(shipment(), NUMBER);
    expect(declared.length).toBeGreaterThan(0);
    for (const capability of declared) {
      expect(checks[capability], `no check for capability ${capability}`).toBeDefined();
      expect(checks[capability]!(result), capability).toBeTruthy();
    }
  });

  it.each([
    ['The shipment has been loaded into the delivery vehicle', 'out_for_delivery', 'out_for_delivery'],
    ['Die Sendung wurde in das Zustellfahrzeug geladen.', 'out_for_delivery', 'out_for_delivery'],
    ['The shipment could not be delivered', 'failed_attempt', 'exception'],
    ['Die Sendung konnte nicht zugestellt werden.', 'failed_attempt', 'exception'],
    // A round that did not reach the parcel for DHL's own reasons is a delay, not an attempt.
    ['Ihre Sendung konnte heute leider wegen unerwarteter Umstände wie z.B. Krankheit, Unfall, Arbeitszeitüberschreitung nicht zugestellt werden. Ein neuer Zustellversuch erfolgt am nächsten Werktag.', 'in_transit', 'in_transit'],
    ['Your shipment could unfortunately not be delivered today due to unexpected circumstances such as illness, accident, or overtime. A new delivery attempt will be made on the next business day.', 'in_transit', 'in_transit'],
    // A misrouted parcel DHL readdresses is late, not attempted.
    ['The shipment was misrouted and could not be delivered. The shipment will be readdressed and forwarded to the recipient.', 'in_transit', 'in_transit'],
    ['Delivery not possible - shipment forwarded to recipient.', 'in_transit', 'in_transit'],
    ['Die Sendung wurde leider fehlgeleitet. Gegebenenfalls verzögert sich dadurch die Zustellung.', 'in_transit', 'in_transit'],
    ['Die Sendung wurde nicht erfolgreich zugestellt.', 'failed_attempt', 'exception'],
    // A "nicht" in one sentence and "zugestellt" in the next are no failed delivery.
    ['Eine Umleitung ist nicht mehr möglich. Die Sendung wird heute zugestellt.', 'in_transit', 'in_transit'],
    ['Delivery not possible. Pickup information will follow by mail', 'failed_attempt', 'exception'],
    ['Delivery not possible. Forwarding in postal retail outlet', 'failed_attempt', 'exception'],
    // On the way to the outlet after "Forwarding to outlet"; not waiting there yet.
    ['Available for pickup shortly', 'in_transit', 'in_transit'],
    ['In Kürze in Filiale abholbereit', 'in_transit', 'in_transit'],
    // A pickup forecast after a failed round: the outlet's own notice says when the parcel is there.
    ['Ready for pickup next business day', 'in_transit', 'in_transit'],
    ['Vsl. am nächsten Werktag in Filiale abholbereit', 'in_transit', 'in_transit'],
    ['Arrived and ready for pickup soon', 'in_transit', 'in_transit'],
    ['Angekommen und in Kürze abholbereit', 'in_transit', 'in_transit'],
    ['The shipment is ready for collection', 'ready_for_pickup', 'out_for_delivery'],
    ['Die Sendung liegt zur Abholung bereit.', 'ready_for_pickup', 'out_for_delivery'],
    ['The shipment is being processed by customs', 'customs', 'in_transit'],
    ['The customs clearance process for import into the destination country/region has been completed. Please find more information here.', 'in_transit', 'in_transit'],
    ['The customs clearance process for import into the destination country/region has started. Please find more information here.', 'customs', 'in_transit'],
    ['The shipment will be transported to the destination country/destination area and, from there, handed over to the delivery organization.', 'in_transit', 'in_transit'],
    ['The shipment was handed over to DHL.', 'accepted', 'in_transit'],
    ['The shipment has been posted by the sender at the retail outlet', 'accepted', 'in_transit'],
    // The posting in a history dated by the day, in English: "Die Sendung wurde am 17.11.2026 eingeliefert."
    ['The item was posted on 17.11.2026.', 'accepted', 'in_transit'],
    // A letter's posting its sender announced, before Deutsche Post has the item.
    ['The posting of the item was announced to Deutsche Post by the customer on 07.12.2026.', 'registered', 'pending'],
    ['Der Absender hat die Einlieferung dieser Sendung am 07.12.2026 bei der Deutschen Post angekündigt', 'registered', 'pending'],
    ['The shipment is being prepared for delivery in the delivery depot', 'in_transit', 'in_transit'],
    ['The shipment is returning to sender', 'exception', 'exception'],
    ['The recipient has not picked up the shipment from the retail outlet within the seven-day storage period', 'exception', 'exception'],
    ['Der Empfänger hat die Sendung innerhalb der siebentägigen Lagerfrist nicht in der Filiale abgeholt.', 'exception', 'exception'],
    ['Die Sendung wurde nicht abgeholt und wird zurückgesandt.', 'exception', 'exception'],
    ['Die Sendung befindet sich auf dem Weg zurück zum Absender.', 'exception', 'exception'],
    // Repacked after damage to its outer packaging and sent back: the return under way.
    ['Aufgrund einer Beschädigung der Umverpackung wurde die Sendung von DHL nachverpackt und befindet sich jetzt auf dem Weg zum Absender.', 'exception', 'exception'],
    ['The shipment is on its way back to the sender.', 'exception', 'exception'],
    ['Lagerfrist überschritten', 'exception', 'exception'],
    ['The recipient of the shipment is unknown. The shipment will be stored. Please find more information here.', 'exception', 'exception'],
    // An import about to go to the recipient's customs office, whose handover scan follows.
    ["This shipment will be handed over the local Customs Office. The consignee will be notified by DHL- Deutsche Post in writing with instructions how, and where, the item can be collected.", 'customs', 'in_transit'],
    ['The shipment will be returned.', 'exception', 'exception'],
    ['The shipment has been returned to the sender', 'returned', 'exception'],
    ['Shipment returned - storage period exceeded.', 'exception', 'exception'],
    // The English of "wird an den Absender zurückgesandt", after a failed round: the return starts.
    ['Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.', 'exception', 'exception'],
    ['Die Zustellung war nicht möglich. Die Sendung wird an den Absender zurückgesandt.', 'exception', 'exception'],
    ['Leider war eine Zustellung der Sendung nicht möglich. Die Sendung geht zurück zum Absender.', 'exception', 'exception'],
    ['The recipient could not be found at the address on the shipment.', 'failed_attempt', 'exception'],
    // An import its customs stopped: no round went out, and it leaves the country again.
    ['The shipment cannot be delivered in the destination country /region .Please find more information here.', 'exception', 'exception'],
    ['Die Sendung kann nicht im Zielland / Zielgebiet zugestellt werden. Näheres zum Sendungsstatus finden Sie hier.', 'exception', 'exception'],
    // An import stored until its recipient pays the customs fee: no round went out.
    ['Due to a surcharge, the shipment could not be delivered and is being stored. Please find more information here.', 'customs', 'in_transit'],
    ['Der Empfänger konnte unter der Adresse auf der Sendung nicht gefunden werden.', 'failed_attempt', 'exception'],
    ['Der Empfänger konnte nicht gefunden werden, da die Beschriftung der Klingel fehlte oder der Empfänger verzogen ist.', 'failed_attempt', 'exception'],
    ['The shipment has been delivered', 'delivered', 'delivered'],
    ['Die Sendung wurde erfolgreich zugestellt.', 'delivered', 'delivered'],
    // A day-dated history's delivery and the round before it.
    ['Die Sendung wurde am 18.11.2026 ausgeliefert.', 'delivered', 'delivered'],
    ['Die Sendung befindet sich in der Zustellung.', 'out_for_delivery', 'out_for_delivery'],
    ['Die Sendung wurde am 18.11.2026 nicht ausgeliefert.', 'in_transit', 'in_transit'],
  ])('maps %s without confusing future or failed delivery with delivery', (text, stage, status) => {
    const result = parseDHLTrackingResponse(shipment({
      sendungsverlauf: { status: text, fortschritt: 4, events: [{ status: text, datum: '2026-08-10T10:00:00Z' }] },
    }), NUMBER);
    expect(result.current_stage).toBe(stage);
    expect(result.status).toBe(status);
    expect(result.events?.[0]?.stage).toBe(stage);
  });

  it('reads the summary of the next round at the stage of the scan before it', () => {
    const delay = 'Ihre Sendung konnte heute leider wegen unerwarteter Umstände wie z.B. Krankheit, Unfall, Arbeitszeitüberschreitung nicht zugestellt werden. Ein neuer Zustellversuch erfolgt am nächsten Werktag.';
    const read = (scan: string, status = 'Zustellversuch am nächsten Werktag') => parseDHLTrackingResponse(shipment({
      sendungsverlauf: { status, fortschritt: 4, events: [{ status: scan, datum: '2026-08-10T10:00:00Z' }] },
    }), NUMBER);
    // A round DHL did not complete for its own reasons is a delay.
    expect(read(delay)).toMatchObject({ current_stage: 'in_transit', status: 'in_transit', last_status_text: 'Zustellversuch am nächsten Werktag' });
    // After an attempt at the door, a failed attempt.
    expect(read('Die Sendung konnte nicht zugestellt werden.')).toMatchObject({ current_stage: 'failed_attempt', status: 'exception' });
    // A summary that says an attempt failed is that failure.
    expect(read(delay, 'Zustellversuch am 10.08. nicht erfolgreich').current_stage).toBe('failed_attempt');
    // The same summary in English.
    const english = 'Your shipment could unfortunately not be delivered today due to unexpected circumstances such as illness, accident, or overtime. A new delivery attempt will be made on the next business day.';
    expect(read(english, 'Delivery attempt on the next business day')).toMatchObject({ current_stage: 'in_transit', status: 'in_transit' });
    expect(read('The shipment could not be delivered.', 'Delivery attempt on the next business day').current_stage).toBe('failed_attempt');
  });

  it('puts the expected delivery off to the next working day after a round DHL missed for its own reasons', () => {
    const delay = 'Ihre Sendung konnte heute leider wegen unerwarteter Umstände wie z.B. Krankheit, Unfall, Arbeitszeitüberschreitung nicht zugestellt werden. Ein neuer Zustellversuch erfolgt am nächsten Werktag.';
    const english = 'Your shipment could unfortunately not be delivered today due to unexpected circumstances such as illness, accident, or overtime. A new delivery attempt will be made on the next business day.';
    const loaded = 'Die Sendung wurde in das Zustellfahrzeug geladen. Die Zustellung erfolgt voraussichtlich heute.';
    const morning = { zustellzeitfensterVon: '2026-12-07T13:10:00+01:00', zustellzeitfensterBis: '2026-12-07T14:40:00+01:00' };
    const read = (events: { status: string, datum: string }[], zustellung: Record<string, unknown> = {}) => parseDHLTrackingResponse(shipment({
      sendungsverlauf: { status: 'Zustellversuch am nächsten Werktag', fortschritt: 4, events }, zustellung,
    }), NUMBER);
    const missed = (datum: string, zustellung?: Record<string, unknown>) => read([{ status: delay, datum }], zustellung);
    // Missed on a Monday with the morning's window still in the reply: the Tuesday, without the window.
    const monday = read([{ status: loaded, datum: '2026-12-07T07:09:00+01:00' }, { status: delay, datum: '2026-12-07T15:15:00+01:00' }], morning);
    expect(monday).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-12-08' });
    expect(monday).not.toHaveProperty('expected_delivery_from');
    // German counts Saturday a working day and Sunday not; the day is Germany's.
    expect(missed('2026-12-04T15:15:00+01:00').expected_delivery).toBe('2026-12-05');
    expect(missed('2026-12-05T15:15:00+01:00').expected_delivery).toBe('2026-12-07');
    expect(missed('2026-12-07T23:30:00Z').expected_delivery).toBe('2026-12-09');
    expect(read([{ status: english, datum: '2026-12-07T15:15:00+01:00' }]).expected_delivery).toBe('2026-12-08');
    // A window DHL names for a later day stands.
    expect(missed('2026-12-07T15:15:00+01:00', { zustellzeitfensterVon: '2026-12-09T10:00:00+01:00', zustellzeitfensterBis: '2026-12-09T12:00:00+01:00' }))
      .toMatchObject({ expected_delivery_from: '2026-12-09T10:00:00+01:00', expected_delivery: '2026-12-09T12:00:00+01:00' });
    // Once a later scan follows the miss, DHL's window is the expected delivery again.
    expect(read([{ status: delay, datum: '2026-12-07T15:15:00+01:00' }, { status: loaded, datum: '2026-12-08T07:05:00+01:00' }],
      { zustellzeitfensterVon: '2026-12-08T10:00:00+01:00', zustellzeitfensterBis: '2026-12-08T12:00:00+01:00' }))
      .toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-12-08T12:00:00+01:00' });
  });

  it.each([
    ['Germany', { destination_country: 'DE' }],
    ['United Kingdom', { destination_country: 'GB' }],
    ['Greece', { destination_country: 'GR' }],
    ['Example Federation', { destination_country_name: 'Example Federation' }],
  ])('reads the destination country %s', (zielland, expected) => {
    const result = parseDHLTrackingResponse(shipment({ zielland }), NUMBER);
    expect(result).toMatchObject(expected);
  });

  // ARCHITECTURE: an S10 item that names no partner is proposed to its
  // destination's national post, which then has to confirm it.
  it.each([
    ['France', { carrier: 'la-poste', number: NUMBER, basis: 'destination' }],
    ['Italy', { carrier: 'poste-italiane', number: NUMBER, basis: 'destination' }],
    ['India', null],
  ])('proposes an S10 item bound for %s to that country’s post only when it has one', (zielland, expected) => {
    const result = parseDHLTrackingResponse(shipment({ zielland }), NUMBER);
    expect(deliveryHandoff('dhl', NUMBER, result)).toEqual(expected);
  });

  // DHL Paket's international parcels go to the partner DHL names for their
  // destination; Deutsche Post's letter-post items to that country's post.
  const PARCEL = 'CX123456785DE';
  function parcel(zielland: string, arrival?: string) {
    const payload = shipment({ zielland });
    payload.sendungen[0]!.id = PARCEL;
    if (arrival) payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-11T10:00:00+02:00',
      status: `The shipment has arrived in the destination country/destination area. (Homepage / online shipment tracking: ${arrival})` });
    return parseDHLTrackingResponse(payload, PARCEL);
  }
  it.each([
    ['Finland', 'postnord'], ['Ukraine', 'meest'], ['Poland', null], ['Switzerland', null],
    ['Lithuania', null], ['Latvia', null], ['Italy', null], ['Slovakia', null],
    ['Netherlands', 'dhl-ecommerce-nl'], ['Spain', 'dhl-ecommerce-es'], ['Portugal', 'dhl-ecommerce-es'],
  ])('proposes a parcel bound for %s to the partner DHL names there, when it looks up DHL’s number', (zielland, partner) => {
    expect(deliveryHandoff('dhl', PARCEL, parcel(zielland))).toEqual(partner && { carrier: partner, number: PARCEL, basis: 'destination' });
    expect(deliveryHandoff('dhl', PARCEL, { status: 'in_transit' }, countryCode(zielland))?.carrier ?? null).toBe(partner);
  });

  it('asks no post about a parcel its partner there follows, which the partner delivers itself', () => {
    expect(deliveryHandoff('meest', PARCEL, { destination_country: 'UA', current_stage: 'accepted' })).toBeNull();
    expect(deliveryHandoff('meest', PARCEL, { current_stage: 'accepted' }, 'UA')).toBeNull();
    expect(deliveryHandoff('postnord', PARCEL, { destination_country: 'FI' })).toBeNull();
    expect(deliveryHandoff('aliexpress', PARCEL, { destination_country: 'UA' })?.carrier).toBe('ukrposhta');
    expect(deliveryHandoff('meest', 'RR123456785DE', { destination_country: 'UA' })?.carrier).toBe('ukrposhta');
    // DHL's own network delivers it whoever else follows it, never the post; other mail from Germany is the post's.
    for (const [country, network, post] of [['NL', 'dhl-ecommerce-nl', 'spring-gds'], ['ES', 'dhl-ecommerce-es', 'correos-spain'], ['PT', 'dhl-ecommerce-es', 'ctt']] as const) {
      expect(deliveryHandoff(network, PARCEL, { destination_country: country }), country).toBeNull();
      expect(deliveryHandoff('aliexpress', PARCEL, { destination_country: country })?.carrier).toBe(network);
      expect(deliveryHandoff('dhl', 'RR123456785DE', { destination_country: country })?.carrier).toBe(post);
    }
  });

  it.each([['Poland', 'poczta-polska'], ['Switzerland', 'swiss-post']])('proposes a letter-post item bound for %s to its post', (zielland, post) => {
    expect(deliveryHandoff('dhl', NUMBER, parseDHLTrackingResponse(shipment({ zielland }), NUMBER))?.carrier).toBe(post);
  });

  it('follows the partner the arrival scan links, and names DHL Express without asking it about DHL’s number', () => {
    expect(deliveryHandoff('dhl', PARCEL, parcel('Switzerland', 'http://www.post.ch')))
      .toEqual({ carrier: 'swiss-post', number: PARCEL, basis: 'partner' });
    expect(deliveryHandoff('dhl', PARCEL, parcel('Lithuania', `https://www.itella.lt/en/private-customer/track-shipment/?trackingCode=${PARCEL}`)))
      .toEqual({ carrier: 'posti', number: PARCEL, basis: 'partner' });
    expect(deliveryHandoff('dhl', PARCEL, parcel('Spain', `https://clientesparcel.dhl.es/LiveTracking/ModifyMyShipment/en?codigo=${PARCEL}&app=TRACKING`)))
      .toEqual({ carrier: 'dhl-ecommerce-es', number: PARCEL, basis: 'partner' });
    // The post delivers some of DHL's parcels in Spain and Portugal, and DHL then links it.
    expect(deliveryHandoff('dhl', PARCEL, parcel('Spain', 'https://www.correos.es'))).toEqual({ carrier: 'correos-spain', number: PARCEL, basis: 'partner' });
    expect(deliveryHandoff('dhl', PARCEL, parcel('Portugal', 'https://www.ctt.pt'))).toEqual({ carrier: 'ctt', number: PARCEL, basis: 'partner' });
    const express = parcel('Italy', `https://www.logistics.dhl/it-it/home/tracking/tracking-express.html?submit=1&tracking-id=${PARCEL}`);
    expect(express.delivery_carrier).toBe('dhl-express');
    expect(deliveryHandoff('dhl', PARCEL, express)).toBeNull();
    // SPS's track-and-trace host names SPS, which is not asked about DHL's number, nor is Slovakia's post.
    const sps = parcel('Slovakia', 'https://t-t.sps-sro.sk');
    expect(sps.delivery_carrier).toBe('slovak-parcel-service');
    expect(deliveryHandoff('dhl', PARCEL, sps)).toBeNull();
  });

  it('leaves the destination out when DHL names none', () => {
    const result = parseDHLTrackingResponse(shipment({ zielland: undefined }), NUMBER);
    expect(result).not.toHaveProperty('destination_country');
    expect(result).not.toHaveProperty('destination_country_name');
  });

  it('uses the explicit delivered flag and removes stale estimates', () => {
    expect(parseDHLTrackingResponse(shipment({ istZugestellt: true }), NUMBER)).toMatchObject({
      status: 'delivered', current_stage: 'delivered', expected_delivery: null,
    });
    expect(parseDHLTrackingResponse(shipment({ istZugestellt: true, ruecksendung: true }), NUMBER))
      .toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(parseDHLTrackingResponse(shipment({ zustellung: { zustellzeitfensterVon: '2026-02-30' } }), NUMBER).expected_delivery).toBeNull();
  });

  it('keeps an import DHL handed over to customs at customs, though DHL flags it delivered', () => {
    const atCustoms = (status: string, scans: string[]) => {
      const payload = shipment({ istZugestellt: true });
      const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
      timeline.status = status;
      timeline.events.push(...scans.map((scan, index) => ({ datum: `2026-08-12T1${index}:00:00+02:00`, status: scan })));
      return parseDHLTrackingResponse(payload, NUMBER);
    };
    const handover = 'The shipment has been handed over to customs. A letter with your customs information is on its way to you.';
    expect(atCustoms('Handing over to customs', [handover])).toMatchObject({ status: 'in_transit', current_stage: 'customs' });
    expect(atCustoms('Die Sendung wurde an den Zoll übergeben.', ['Die Sendung wurde an den Zoll übergeben.']).current_stage).toBe('customs');
    // A delivery after the handover is the recipient's.
    expect(atCustoms('Handing over to customs', [handover, 'Die Sendung wurde erfolgreich zugestellt.']).current_stage).toBe('delivered');
  });

  it('reads the delivery of a shipment DHL repacked and sent back as the return to the sender', () => {
    const payload = shipment({ istZugestellt: true, ruecksendung: true });
    const timeline = payload.sendungen[0]!.sendungsdetails.sendungsverlauf;
    timeline.status = 'Zustellung erfolgreich';
    timeline.events.push(
      { datum: '2026-08-11T01:18:40+02:00', status: 'Aufgrund einer Beschädigung der Umverpackung wurde die Sendung von DHL nachverpackt und befindet sich jetzt auf dem Weg zum Absender.' },
      { datum: '2026-08-12T10:39:06+02:00', status: 'Die Sendung wurde erfolgreich zugestellt.' },
    );
    const result = parseDHLTrackingResponse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(stagesOf(result).slice(0, 2)).toEqual(['returned', 'exception under_way']);
    // Without the flag, the delivery is the recipient's.
    const delivered = shipment({ istZugestellt: true });
    delivered.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-12T10:39:06+02:00', status: 'Die Sendung wurde erfolgreich zugestellt.' });
    expect(parseDHLTrackingResponse(delivered, NUMBER).events?.[0]?.stage).toBe('delivered');
  });

  it('keeps both ends of the delivery window', () => {
    const window = (von: unknown, bis: unknown) => {
      const result = parseDHLTrackingResponse(shipment({ zustellung: { zustellzeitfensterVon: von, zustellzeitfensterBis: bis } }), NUMBER);
      return { from: result.expected_delivery_from, to: result.expected_delivery };
    };
    expect(window('2026-08-12T10:45:00.000+02:00', '2026-08-12T13:45:00.000+02:00'))
      .toEqual({ from: '2026-08-12T10:45:00.000+02:00', to: '2026-08-12T13:45:00.000+02:00' });
    // Days apart, the window is the days; reversed or with one end alone, the day DHL names first.
    expect(window('2026-08-12T09:00:00+02:00', '2026-08-13T18:00:00+02:00')).toEqual({ from: '2026-08-12', to: '2026-08-13' });
    expect(window('2026-08-12', '2026-08-13')).toEqual({ from: '2026-08-12', to: '2026-08-13' });
    expect(window('2026-08-12T13:45:00+02:00', '2026-08-12T10:45:00+02:00')).toEqual({ from: undefined, to: '2026-08-12' });
    expect(window(undefined, '2026-08-12T13:45:00+02:00')).toEqual({ from: undefined, to: '2026-08-12' });
    expect(window('2026-08-12T10:45:00', '2026-08-12T13:45:00')).toEqual({ from: undefined, to: '2026-08-12' });
    expect(parseDHLTrackingResponse(shipment({ istZugestellt: true,
      zustellung: { zustellzeitfensterVon: '2026-08-12T10:45:00+02:00', zustellzeitfensterBis: '2026-08-12T13:45:00+02:00' } }), NUMBER))
      .not.toHaveProperty('expected_delivery_from');
  });

  it('does not treat a planned delivery as completed', () => {
    const result = parseDHLTrackingResponse(shipment({
      sendungsverlauf: { status: 'The shipment will be delivered tomorrow', fortschritt: 3, events: [] },
    }), NUMBER);
    expect(result.current_stage).toBe('in_transit');
  });

  it('reads a booked collection as announced, so the pick-up that follows is progress', () => {
    const result = parseDHLTrackingResponse(shipment({ sendungsverlauf: { status: 'Pick-up was successful.', fortschritt: 1, events: [
      { datum: '2026-08-09T20:00:00+02:00', status: 'Pick-up has been scheduled for the next working day and the information has been sent to the delivery person' },
      { datum: '2026-08-10T09:58:52+02:00', status: 'Pick-up was successful.' },
    ] } }), NUMBER);
    expect(result.events?.map((event) => event.stage)).toEqual(['accepted', 'registered']);
    expect(result.current_stage).toBe('accepted');
  });

  it.each([
    // Logged a minute after the sender's announcement, before DHL has the parcel.
    ['Neue Zustellanschrift: Packstation', '2026-12-07T10:21:00+01:00'],
    ['New delivery address stated.', '2026-12-07T10:21:00+01:00'],
    ['Der Abholauftrag wurde zur Durchführung am nächsten Werktag an den Zusteller übermittelt.', '2026-12-08T00:00:00+01:00'],
    ['Die Abholung war nicht erfolgreich, da der Kunde nicht angetroffen wurde.', '2026-12-08T12:51:00+01:00'],
    ['Die Sendung wurde vom Absender zur Abholung durch DHL bereitgestellt.', '2026-12-08T23:24:00+01:00'],
  ])('leaves a parcel announced after "%s"', (status, datum) => {
    const result = parseDHLTrackingResponse(shipment({ sendungsverlauf: { status, datumAktuellerStatus: datum, fortschritt: 1, events: [
      { datum: '2026-12-07T10:20:00+01:00', status: 'Die Sendung wurde elektronisch angekündigt. Sobald die Sendung von uns bearbeitet wurde, erhalten Sie weitere Informationen.' },
      { datum, status },
    ] } }), NUMBER);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(result.events?.map((event) => event.stage)).toEqual(['registered', 'registered']);
  });

  it('keeps a parcel ready for pickup when DHL logs its message to the recipient or the order to take the parcel back out', () => {
    for (const status of ['The notification for delivery has been sent to the recipient', 'Der Abholauftrag wurde zur Durchführung am nächsten Werktag an den Zusteller übermittelt.',
      'The package rerouting was canceled due to . The shipment will be delivered to the home address.']) {
      const result = parseDHLTrackingResponse(shipment({ sendungsverlauf: { status, fortschritt: 4, events: [
        { datum: '2026-12-08T13:33:00+01:00', status: 'Shipment ready for collection from PACKSTATION.' }, { datum: '2026-12-08T13:37:00+01:00', status },
      ] } }), NUMBER);
      expect(result.current_stage, status).toBe('ready_for_pickup');
      expect(result.events?.[0], status).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'none' });
      expect(statusMap.gapNote?.(null, status.toLowerCase()), status).toMatch(/keeps the stage it had\.$/);
    }
  });

  it('puts the expected delivery off to the next working day for a parcel left for the next round or refused by the Packstation', () => {
    const read = (status: string, datum: string) => parseDHLTrackingResponse(shipment({ zustellung: {}, sendungsverlauf: { status, datumAktuellerStatus: datum, fortschritt: 3, events: [
      { datum: '2026-12-11T18:32:00+01:00', status: 'The shipment has been processed in the parcel center of origin' }, { datum, status },
    ] } }), NUMBER);
    // Saturday evening to Monday.
    expect(read('The shipment has been postponed and will probably be delivered on the next working day', '2026-12-12T22:06:00+01:00'))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-12-14' });
    expect(read('Die Sendung wurde zurückgestellt. Die Zustellung erfolgt vrs. am nächsten Werktag.', '2026-12-12T22:06:00+01:00'))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-12-14' });
    expect(read('Einstellung in Packstation nicht möglich. Erneute Zustellung am nächsten Werktag.', '2026-12-15T16:15:00+01:00'))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-12-16' });
    // The access point did not take the parcel: no acceptance, and no day named.
    expect(read("The shipment couldn't be handed over to the access point", '2026-12-15T19:13:00+01:00'))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
  });

  it('expects a parcel on the next working day once DHL announces another round after a failed attempt', () => {
    const read = (scan: string, datum: string, status = scan, dated = datum, ort = '') => parseDHLTrackingResponse(shipment({
      zustellung: {}, zielland: ort || 'Germany', sendungsverlauf: { status, datumAktuellerStatus: dated, fortschritt: 4, events: [
        { datum: '2026-12-10T08:32:00+01:00', status: 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.', ort },
        { datum, status: scan, ort },
      ] },
    }), NUMBER);
    const again = 'Your shipment could not be delivered today. We will try again on the next working day.';
    // Friday: Saturday in Germany, Monday where a partner delivers abroad.
    expect(read(again, '2026-12-11T15:02:00+01:00')).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-12-12' });
    const missed = 'The recipient was not present. Please find more information here.';
    const summary = 'Delivery not possible - new delivery attempt the next working day.';
    // Christmas is a Friday and Boxing Day a Saturday, both holidays in Germany; New Year's Day is a Friday.
    expect(read(again, '2026-12-24T14:02:00+01:00')).toMatchObject({ expected_delivery: '2026-12-28' });
    expect(read(again, '2026-12-31T14:02:00+01:00')).toMatchObject({ expected_delivery: '2027-01-02' });
    expect(read(missed, '2026-12-31T10:00:00+01:00', summary, undefined, 'Spain')).toMatchObject({ expected_delivery: '2027-01-04' });
    expect(read(missed, '2026-12-11T10:00:00+01:00', summary, undefined, 'Spain')).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-12-14' });
    expect(read("Delivery is scheduled for the next working day at the recipient's request.", '2026-12-15T10:00:00+01:00')).toMatchObject({ expected_delivery: '2026-12-16' });
    // A summary DHL left behind a later scan announces nothing, nor does a parcel that goes to a retail outlet.
    expect(read(missed, '2026-12-15T10:00:00+01:00', summary, '2026-12-14T10:00:00+01:00').expected_delivery).toBeNull();
    expect(read('Delivery not possible. Forwarding in postal retail outlet', '2026-12-15T10:00:00+01:00').expected_delivery).toBeNull();
  });

  it('expects a letter on the day its letter centre sends it out, the newest one named', () => {
    const read = (...events: Record<string, unknown>[]) => parseDHLTrackingResponse(shipment({ zustellung: {}, sendungsverlauf: { fortschritt: 2, events } }), NUMBER);
    const german = { datum: '2026-12-04T10:11:00+01:00', status: 'Ihre Sendung wurde am 04.12.2026 in unserem Logistikzentrum Hamm bearbeitet und geht am 05.12.2026 in die Zustellung.' };
    const english = { datum: '2026-12-08T05:40:00+01:00', status: 'The item was processed on 08.12.2026 at our Logistics Center Halle and is expected to be delivered on 09.12.2026.' };
    expect(read(german)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-12-05' });
    expect(read(german, english).expected_delivery).toBe('2026-12-09');
    expect(read({ datum: '2026-12-08T05:40:00+01:00', status: 'The item was processed on 08.12.2026 at our Logistics Center Halle.' }).expected_delivery).toBeNull();
    expect(read(german, { datum: '2026-12-05T11:00:00+01:00', status: 'Die Sendung wurde am 05.12.2026 ausgeliefert.' }).expected_delivery).toBeNull();
    // Nor after a round that missed the recipient, at the branch it waits in, or once a scan comes after the day.
    for (const [datum, status, stage] of [['2026-12-05T11:00:00+01:00', 'Die Sendung konnte nicht zugestellt werden, der Empfänger wurde nicht angetroffen.', 'failed_attempt'],
      ['2026-12-05T17:00:00+01:00', 'Die Sendung liegt in der Filiale zur Abholung bereit.', 'ready_for_pickup'],
      ['2026-12-09T06:00:00+01:00', 'Die Sendung wurde im Zustell-Depot bearbeitet.', 'in_transit']] as const) {
      expect(read(german, { datum, status })).toMatchObject({ current_stage: stage, expected_delivery: null });
    }
    expect(read(german, { datum: '2026-12-04T20:00:00+01:00', status: 'Die Sendung wurde im Zustell-Depot bearbeitet.' }).expected_delivery).toBe('2026-12-05');
  });

  it('expects a parcel two people carry in the slot DHL agreed, the newest one', () => {
    const slot = (datum: string, from: string, to: string) => ({ datum, status: `Die Zustellung/Abholung der Sendung wurde für den Zeitraum ${from} Uhr bis ${to} Uhr avisiert. (Art: Telefon)` });
    const read = (...events: Record<string, unknown>[]) => parseDHLTrackingResponse(shipment({ zustellung: {}, sendungsverlauf: { fortschritt: 3, events } }), NUMBER);
    const first = slot('2026-12-07T08:04:00+01:00', '08.12.2026 08:30', '08.12.2026 12:30');
    expect(read(first)).toMatchObject({ expected_delivery_from: '2026-12-08T08:30:00+01:00', expected_delivery: '2026-12-08T12:30:00+01:00' });
    expect(read(first, slot('2026-12-08T10:33:00+01:00', '11.12.2026 07:00', '11.12.2026 11:00')))
      .toMatchObject({ expected_delivery_from: '2026-12-11T07:00:00+01:00', expected_delivery: '2026-12-11T11:00:00+01:00' });
  });

  it("dates the answer by its newest scan when DHL's status stays behind it, as on a return", () => {
    const result = parseDHLTrackingResponse(shipment({ sendungsverlauf: {
      status: 'Shipment processed at delivery depot.', datumAktuellerStatus: '2026-12-06T20:02:00+01:00', fortschritt: 4, events: [
        { datum: '2026-12-06T20:02:00+01:00', status: 'The shipment is being prepared for delivery in the delivery depot' },
        { datum: '2026-12-10T08:55:00+01:00', status: 'The international shipment has been processed in the parcel center of origin' },
      ],
    } }), NUMBER);
    expect(result.last_update).toBe('2026-12-10T08:55:00+01:00');
  });

  it('keeps scans of one instant in the carrier\'s order', () => {
    const result = parseDHLTrackingResponse(shipment({ sendungsverlauf: { status: 'Pick-up was successful.', fortschritt: 2, events: [
      { datum: '2026-08-09T20:00:00+02:00', status: 'The instruction data for this shipment have been provided by the sender to DHL electronically' },
      { datum: '2026-08-10T09:58:52+02:00', status: 'Pick-up was successful.' },
      { datum: '2026-08-10T09:58:52+02:00', status: 'The shipment has been posted by the sender at the retail outlet' },
    ] } }), NUMBER);
    expect(result.events?.map((event) => event.description)).toEqual(['The shipment has been posted by the sender at the retail outlet',
      'Pick-up was successful.', 'The instruction data for this shipment have been provided by the sender to DHL electronically']);
  });

  it('accepts only an explicit no-data result for the requested number', () => {
    const payload = { sendungen: [{ id: NUMBER, sendungNichtGefunden: { keineDatenVerfuegbar: true } }] };
    expect(parseDHLTrackingResponse(payload, NUMBER)).toMatchObject({ status: 'unknown', events: [] });
    expect(() => parseDHLTrackingResponse(payload, 'LF000000005DE')).toThrow('matching shipment');
    expect(() => parseDHLTrackingResponse({ sendungen: [] }, NUMBER)).toThrow('empty tracking response');
    expect(() => parseDHLTrackingResponse({ sendungen: [{ id: NUMBER }] }, NUMBER)).toThrow('no usable tracking status');
    expect(() => parseDHLTrackingResponse({ sendungen: [...payload.sendungen, ...payload.sendungen] }, NUMBER)).toThrow('one matching shipment');
    expect(() => parseDHLTrackingResponse({ rateLimited: true }, NUMBER)).toThrow('rate limiting');
  });

  it('does not silently treat other DHL services or required verification as unannounced', () => {
    expect(() => parseDHLTrackingResponse({ sendungen: [{ id: NUMBER, plzBenoetigt: true }] }, NUMBER)).toThrow('verification');
    // A postcode request is a parcel DHL holds, unless the record also says DHL has none.
    expect(() => parseDHLTrackingResponse({ sendungen: [{ id: NUMBER, plzBenoetigt: true, sendungNichtGefunden: { keineDatenVerfuegbar: false } }] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'input_required', reason: 'parcel_found' }));
    for (const shipment of [{ plzBenoetigt: true, sendungNichtGefunden: { keineDhlPaketSendung: true } }, { versandDatumBenoetigt: true }]) {
      expect(() => parseDHLTrackingResponse({ sendungen: [{ id: NUMBER, ...shipment }] }, NUMBER))
        .toThrow(expect.objectContaining({ kind: 'input_required', reason: undefined }));
    }
    expect(() => parseDHLTrackingResponse({ sendungen: [{ id: NUMBER, sendungNichtGefunden: { keineDhlPaketSendung: true } }] }, NUMBER)).toThrow('own tracking website');
    for (const missing of [{ keineDhlPaketSendung: true, keineDatenVerfuegbar: true }, { sendungsnummerNichtSuchbar: true }]) {
      expect(() => parseDHLTrackingResponse({ sendungen: [{ id: NUMBER, sendungNichtGefunden: missing }] }, NUMBER))
        .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    }
  });

  it('reads a failed search behind the page as no answer, whatever not-found flag it sets', () => {
    for (const missing of [{ keineDatenVerfuegbar: true }, { keineDhlPaketSendung: true }, { sendungsnummerNichtSuchbar: true }]) {
      const payload = { sendungen: [{ id: NUMBER, hasCompleteDetails: true, shipmentSearchBackendError: true, sendungNichtGefunden: missing }] };
      expect(() => parseDHLTrackingResponse(payload, NUMBER))
        .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: undefined, message: 'DHL’s shipment search failed' }));
    }
    // A record that lists scans despite the flag is still DHL's answer.
    const listed = parseDHLTrackingResponse({ sendungen: [{
      id: NUMBER, shipmentSearchBackendError: true,
      sendungsdetails: { sendungsverlauf: { status: 'The shipment has been processed in the parcel center', events: [
        { datum: '2026-03-02T08:00:00.000+01:00', ort: 'Sample Town', status: 'The shipment has been processed in the parcel center' },
      ] } },
    }] }, NUMBER);
    expect(listed).toMatchObject({ current_stage: 'in_transit', events: [{ description: 'The shipment has been processed in the parcel center' }] });
  });

  it('normalizes safe identifiers and builds an official tracking link', () => {
    expect(normalizeDHLTrackingNumber('lf 999.999-987 de')).toBe(NUMBER);
    expect(dhlTrackingUrl(NUMBER)).toBe(`https://www.dhl.de/en/privatkunden/dhl-sendungsverfolgung.html?piececode=${NUMBER}`);
    expect(() => normalizeDHLTrackingNumber('https://evil.example')).toThrow('invalid');
  });

  it('asks DHL for an SSCC typed without its (00) as the whole SSCC, and binds the answer to it', () => {
    const sscc = '00340434509999999994';
    expect(normalizeDHLTrackingNumber('3404 3450 9999 9999 94')).toBe(sscc);
    expect(dhlTrackingUrl('340434509999999994')).toBe(`https://www.dhl.de/en/privatkunden/dhl-sendungsverfolgung.html?piececode=${sscc}`);
    // A failing check digit, or eighteen digits outside DHL Paket's prefixes, is asked as typed.
    expect(normalizeDHLTrackingNumber('340434509999999995')).toBe('340434509999999995');
    expect(normalizeDHLTrackingNumber('340424509999999997')).toBe('340424509999999997');
    const wholesaler = '34043366' + '0'.repeat(9) + '7';
    expect(normalizeDHLTrackingNumber(wholesaler)).toBe(wholesaler);
    // A bare SSCC in DHL Paket's wider range, which only the whole SSCC's rule names, keeps its (00) too.
    expect(normalizeDHLTrackingNumber('34043300' + '0'.repeat(9) + '1')).toBe('0034043300' + '0'.repeat(9) + '1');
    expect(parseDHLTrackingResponse({ sendungen: [{ id: wholesaler, sendungNichtGefunden: { keineDatenVerfuegbar: true } }] }, wholesaler))
      .toMatchObject({ events: [] });
    const payload = { sendungen: [{ id: sscc, sendungNichtGefunden: { keineDatenVerfuegbar: true } }] };
    expect(parseDHLTrackingResponse(payload, '340434509999999994')).toMatchObject({ status: 'unknown', events: [] });
    expect(() => parseDHLTrackingResponse({ sendungen: [{ id: '00340434509999999987', sendungNichtGefunden: { keineDatenVerfuegbar: true } }] }, '340434509999999994'))
      .toThrow('matching shipment');
  });

  it('offers DHL first for an SSCC under Conrad Electronic\'s GS1 company prefix whose check digit holds, and asks it', () => {
    for (const sscc of ['00340161380000000017', '00040161380000000016']) {
      expect(detectCarrierMatch(sscc)).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['dhl'] });
      expect(detectCarrierMatch(sscc).candidates[0]).toBe('dhl');
      expect(recognitionAskedCarriers(sscc)[0]).toBe('dhl');
    }
    // A wrong check digit, the next company prefix and the SSCC without its (00) are not offered to DHL.
    for (const number of ['00340161380000000018', '00340161390000000016', '340161380000000017']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('dhl');
      expect(recognitionAskedCarriers(number), number).not.toContain('dhl');
    }
  });
});

describe('DHL sessions and browser fallback', () => {
  it('uses the public config, CSRF cookie and WG header, then reuses the session', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(config())
      .mockResolvedValueOnce(Response.json(shipment(), { headers: { 'verfolgen-CSRF-token': 'rotated-csrf' } }))
      .mockResolvedValueOnce(Response.json(shipment()));
    const tracker = new DHLTracker({ trawl: null });
    expect((await tracker.fetch(NUMBER)).events).toHaveLength(2);
    await tracker.fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(String(fetcher.mock.calls[0]![0])).toBe(CONFIG);
    expect(String(fetcher.mock.calls[1]![0])).toBe(SEARCH);
    const first = new Headers(fetcher.mock.calls[1]![1]?.headers);
    expect(first.get('verfolgen-CSRF-token')).toBe('test-csrf');
    expect(first.get('verfolgen-wg')).toBe('0');
    expect(first.get('cookie')).toContain('verfolgenCsrfToken=test-csrf');
    expect(new Headers(fetcher.mock.calls[2]![1]?.headers).get('verfolgen-CSRF-token')).toBe('rotated-csrf');
  });

  it('asks for German for a German reader and English for anyone else', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) => (String(url).startsWith(CONFIG) ? config() : Response.json(shipment())));
    const carrier = adapter({ fetcher: fetch, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    for (const [language, asked] of [['de', 'de'], ['de-AT', 'de'], ['fr', 'en'], [null, 'en']] as const) {
      await carrier.track({ number: NUMBER, language }, { budgetMs: 10_000 });
      expect(new URL(String(fetcher.mock.calls.at(-1)![0])).searchParams.get('language')).toBe(asked);
    }
    expect(String(fetcher.mock.calls[0]![0])).toBe(CONFIG);
  });

  it('reads the booked day from the English reply when the German one names the booking without a date', async () => {
    const reply = (language: string | null) => {
      const payload = shipment({ zustellung: {} });
      payload.sendungen[0]!.sendungsdetails.sendungsverlauf.events.push({ datum: '2026-08-10T05:47:25+02:00', status: language === 'de'
        ? 'Für diese Sendung wurde ein Liefertag als Empfangsoption vorgemerkt.' : 'The preferred day delivery on 12.08.2026 was ordered by Recipient..' });
      return payload;
    };
    let english = (language: string | null) => Response.json(reply(language));
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).startsWith(CONFIG)) return config();
      const language = new URL(String(url)).searchParams.get('language');
      return language === 'en' ? english(language) : Response.json(reply(language));
    });
    const carrier = adapter({ fetcher: fetch, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    const languages = () => fetcher.mock.calls.filter(([url]) => !String(url).startsWith(CONFIG))
      .map(([url]) => new URL(String(url)).searchParams.get('language'));
    const german = await carrier.track({ number: NUMBER, language: 'de' }, { budgetMs: 10_000 });
    expect(german).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-08-12' });
    expect(german.events).toHaveLength(2);
    expect(languages()).toEqual(['de', 'en']);
    // English names the day itself, and a failed English read keeps the German answer without it.
    fetcher.mockClear();
    expect(await carrier.track({ number: NUMBER, language: 'fr' }, { budgetMs: 10_000 })).toMatchObject({ expected_delivery: '2026-08-12' });
    expect(languages()).toEqual(['en']);
    english = () => new Response('busy', { status: 503 });
    fetcher.mockClear();
    expect(await carrier.track({ number: NUMBER, language: 'de' }, { budgetMs: 10_000 })).toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
    expect(languages()).toEqual(['de', 'en']);
  });

  it('uses the configured private browser for a rejected session', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('<html>Challenge</html>', { headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(solved([
        { name: 'ak_bmsc', value: 'browser-proof', domain: '.dhl.de', path: '/', secure: true },
        { name: 'unrelated', value: 'private-other-site', domain: 'evil-dhl.de', path: '/' },
      ], 'Browser UA'))
      .mockResolvedValueOnce(config())
      .mockResolvedValueOnce(Response.json(shipment()));
    const result = await new DHLTracker({ trawl: new TrawlClient('http://trawl:8191/v1') }).fetch(NUMBER);
    expect(result.current_stage).toBe('in_transit');
    expect(String(fetcher.mock.calls[1]![0])).toBe('http://trawl:8191/scrape');
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toMatchObject({ skipHttp: true, maxTier: 3, url: dhlTrackingUrl(NUMBER) });
    const headers = new Headers(fetcher.mock.calls[2]![1]?.headers);
    expect(headers.get('user-agent')).toBe('Browser UA');
    expect(headers.get('cookie')).toContain('browser-proof');
    expect(headers.get('cookie')).not.toContain('private-other-site');
  });

  it('opens a fresh session before the age at which DHL stops answering the old one', async () => {
    let now = Date.parse('2026-09-17T08:10:00Z');
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()))
      .mockResolvedValueOnce(Response.json(shipment()))
      .mockResolvedValueOnce(config('renewed')).mockResolvedValueOnce(Response.json(shipment()));
    const tracker = new DHLTracker({ trawl: null, now: () => now });
    await tracker.fetch(NUMBER);
    now += 90 * 60_000;
    await tracker.fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(3);
    // The stale session is never asked: that request hung for the whole timeout in production.
    now += 10 * 60_000;
    await tracker.fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(String(fetcher.mock.calls[3]![0])).toBe(CONFIG);
    expect(new Headers(fetcher.mock.calls[4]![1]?.headers).get('verfolgen-CSRF-token')).toBe('renewed');
  });

  it('renews an expired session with HTTP before attempting a browser', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()))
      .mockResolvedValueOnce(new Response('', { status: 403 }))
      .mockResolvedValueOnce(config('renewed')).mockResolvedValueOnce(Response.json(shipment()));
    const tracker = new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') });
    await tracker.fetch(NUMBER);
    await tracker.fetch(NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(String(fetcher.mock.calls[3]![0])).toBe(CONFIG);
  });

  it.each(['config', 'search', 'body', 'cached'])('recovers from an interrupted %s request with one fresh session', async (phase) => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    const tracker = new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') });
    if (phase === 'cached') {
      fetcher.mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()));
      await tracker.fetch(NUMBER);
      fetcher.mockClear();
    } else if (phase !== 'config') {
      fetcher.mockResolvedValueOnce(config());
    }
    const timeout = new DOMException('Timed out', 'TimeoutError');
    if (phase === 'body') {
      fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(timeout); } }), {
        headers: { 'Content-Type': 'application/json' },
      }));
    } else {
      fetcher.mockRejectedValueOnce(timeout);
    }
    fetcher.mockResolvedValueOnce(config('renewed')).mockResolvedValueOnce(Response.json(shipment()));
    expect((await tracker.fetch(NUMBER)).current_stage).toBe('in_transit');
    expect(fetcher).toHaveBeenCalledTimes(['search', 'body'].includes(phase) ? 4 : 3);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('trawl'))).toBe(false);
  });

  it('uses the browser when fresh direct sessions also time out', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(solved([]))
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()));
    const tracker = new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') });
    expect((await tracker.fetch(NUMBER)).events).toHaveLength(2);
    expect(String(fetcher.mock.calls[2]![0])).toBe('http://trawl:8191/scrape');
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('bounds repeated network failures and allows the next sync to recover', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('Timed out', 'TimeoutError'));
    const tracker = new DHLTracker({ trawl: null });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ name: 'UpstreamNetworkError' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockReset().mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()));
    expect((await tracker.fetch(NUMBER)).current_stage).toBe('in_transit');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('cancels one lookup alone: no renewal, no browser, no session left for the next caller', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error));
      }))
      .mockResolvedValueOnce(new Response('', { status: 403 }))
      .mockResolvedValueOnce(solved([]))
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()));
    const tracker = new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') });
    const [running, waiting] = [new AbortController(), new AbortController()];
    const cancelled = tracker.fetch(NUMBER, { signal: running.signal });
    const left = tracker.fetch(NUMBER, { signal: waiting.signal });
    const next = tracker.fetch(NUMBER);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    // A caller that leaves the queue does not wait for the lookup ahead of it.
    waiting.abort(new Error('left the queue'));
    await expect(left).rejects.toThrow('left the queue');
    running.abort(new Error('caller cancelled'));
    await expect(cancelled).rejects.toMatchObject({ name: 'UpstreamNetworkError' });
    // The next lookup opens its own session: rejected outright, it goes straight to the browser.
    expect((await next).current_stage).toBe('in_transit');
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([CONFIG, CONFIG, 'http://trawl:8191/scrape', CONFIG, SEARCH]);
  });

  it('counts the wait for a turn against a budget the caller set', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error));
    }));
    const tracker = new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') });
    const running = new AbortController();
    const hung = tracker.fetch(NUMBER, { signal: running.signal });
    await expect(tracker.fetch(NUMBER, { budgetMs: 20 })).rejects.toMatchObject({ kind: 'budget', message: expect.stringContaining('20 ms') });
    expect(fetcher).toHaveBeenCalledTimes(1);
    running.abort(new Error('caller cancelled'));
    await expect(hung).rejects.toMatchObject({ name: 'UpstreamNetworkError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([429, 500, 503])('does not bypass HTTP %s using the browser', async (status) => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status }));
    await expect(new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') }).fetch(NUMBER)).rejects.toMatchObject({ status });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not downgrade malformed data, rejected challenges or missing results to a waiting parcel', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Challenge', { status: 403 }));
    await expect(new DHLTracker({ trawl: null }).fetch(NUMBER)).rejects.toBeInstanceOf(DHLSessionError);
    fetcher.mockReset().mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json({ error: 'Private upstream details' }));
    await expect(new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') }).fetch(NUMBER)).rejects.toThrow('invalid tracking response');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a parcel DHL has scanned or holds behind a postcode, and not one it has no data for', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()))
      .mockResolvedValueOnce(Response.json({ sendungen: [{ id: NUMBER, sendungNichtGefunden: { keineDatenVerfuegbar: true } }] }))
      .mockResolvedValueOnce(Response.json({ sendungen: [{ id: NUMBER, plzBenoetigt: true }] }));
    const tracker = new DHLTracker({ trawl: null });
    expect(await tracker.recognizes(NUMBER)).toEqual({ known: true, lastActivityAt: '2026-08-10T16:30:00.000Z' });
    expect(await tracker.recognizes(NUMBER)).toEqual({ known: false, lastActivityAt: null });
    expect(await tracker.recognizes(NUMBER)).toEqual({ known: true, lastActivityAt: null });
  });

  it('keeps recognition off the browser, and reads a number DHL Paket does not track as unknown', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Challenge', { status: 403 }));
    await expect(new DHLTracker({ trawl: new TrawlClient('http://trawl:8191') }).recognizes(NUMBER)).rejects.toBeInstanceOf(DHLSessionError);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([CONFIG]);
    fetcher.mockReset().mockResolvedValueOnce(config())
      .mockResolvedValueOnce(Response.json({ sendungen: [{ id: NUMBER, sendungNichtGefunden: { keineDhlPaketSendung: true } }] }));
    await expect(new DHLTracker({ trawl: null }).recognizes(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reports one direct step, then the browser step, through the recorder', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Challenge', { status: 403 }))
      .mockResolvedValueOnce(solved([]))
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()));
    const steps: { step: string; outcome: string; fallbackFrom: string | null }[] = [];
    const lookups: { finalStep: string | null; outcome: string }[] = [];
    await new DHLTracker({ trawl: new TrawlClient('http://trawl:8191'), recorder: {
      step: ({ step, outcome, fallbackFrom }) => { steps.push({ step, outcome, fallbackFrom }); },
      lookup: ({ finalStep, outcome }) => { lookups.push({ finalStep, outcome }); },
    } }).fetch(NUMBER);
    expect(steps).toEqual([
      { step: 'direct', outcome: 'challenge', fallbackFrom: null },
      { step: 'trawl', outcome: 'ok', fallbackFrom: 'direct' },
    ]);
    expect(lookups).toEqual([{ finalStep: 'trawl', outcome: 'ok' }]);
  });
});

describe('DHL recipient postcode', () => {
  const SHIPMENT = 'https://www.dhl.de/int-verfolgen/data/shipment?language=en';
  const held = (details: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    Response.json({ sendungen: [{ id: NUMBER, plzBenoetigt: true, sendungsdetails: details, ...extra }] });
  const carrier = () => adapter({ fetcher: fetch, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

  it('sends the postcode the way DHL’s page does when several shipments share the number', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(held({ international: true }))
      .mockResolvedValueOnce(Response.json(shipment()));
    const result = await carrier().track({ number: NUMBER, postcode: ' 1010 ' }, { budgetMs: 10_000 });
    expect(result.current_stage).toBe('in_transit');
    expect(String(fetcher.mock.calls[2]![0])).toBe(SHIPMENT);
    const init = fetcher.mock.calls[2]![1]!;
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ piececode: NUMBER, zip: '1010', international: true });
    const headers = new Headers(init.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('verfolgen-CSRF-token')).toBe('test-csrf');
    expect(headers.get('verfolgen-wg')).toBeNull();
  });

  it('sends no postcode DHL does not ask for, nor one for the sender or a missing shipment', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()));
    const tracker = new DHLTracker({ trawl: null });
    expect((await tracker.fetch(NUMBER, {}, '10115')).current_stage).toBe('in_transit');
    for (const answer of [held({ isShipperPlz: true }), held({}, { versandDatumBenoetigt: true }),
      held({}, { sendungNichtGefunden: { keineDhlPaketSendung: true } })]) {
      fetcher.mockResolvedValueOnce(answer);
      await expect(tracker.fetch(NUMBER, {}, '10115')).rejects.toMatchObject({ kind: 'input_required' });
    }
    // Without a postcode, a postcode request stays a parcel DHL holds.
    fetcher.mockResolvedValueOnce(held());
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'input_required', reason: 'parcel_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).not.toContain(SHIPMENT);
  });

  it('reads a 404 page from the search as its route failing, never as a parcel DHL does not know', async () => {
    // DHL's own page met this page on every search while DHL's search was down.
    const page = () => new Response('<!DOCTYPE html><html><head><title>Not Found</title></head><body><h2>404 - Not Found</h2></body></html>',
      { status: 404, headers: { 'content-type': 'text/html' } });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(config()).mockResolvedValueOnce(page());
    const tracker = new DHLTracker({ trawl: null });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'route_failed', status: 404 });
    // The session kept from the first lookup is renewed once over HTTP; no browser is asked, since the route failing
    // for a fresh session is no session to renew.
    fetcher.mockResolvedValueOnce(new Response(null, { status: 410 })).mockResolvedValueOnce(config('renewed'))
      .mockResolvedValueOnce(new Response(null, { status: 410 }));
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'route_failed', status: 410 });
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(String(fetcher.mock.calls[3]![0])).toBe(CONFIG);
  });

  it('renews a kept session once when DHL\'s route fails for it, and reads the fresh session\'s answer', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(config()).mockResolvedValueOnce(Response.json(shipment()))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(config('renewed')).mockResolvedValueOnce(Response.json(shipment()));
    const tracker = new DHLTracker({ trawl: null });
    await tracker.fetch(NUMBER);
    await expect(tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(new Headers(fetcher.mock.calls[4]![1]?.headers).get('verfolgen-CSRF-token')).toBe('renewed');
  });

  it('tells a postcode DHL refuses from a failed request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(config());
    const tracker = new DHLTracker({ trawl: null });
    const refused = async (answer: Response) => {
      fetcher.mockResolvedValueOnce(held()).mockResolvedValueOnce(answer);
      return tracker.fetch(NUMBER, {}, '10115').catch((error: unknown) => error);
    };
    expect(await refused(Response.json({ error: 'Your input was incorrect.' }, { status: 400 })))
      .toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    // An answer still asking for the postcode did not take it either.
    expect(await refused(held())).toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    // After repeated refusals DHL names the time it takes another.
    const blocked = await refused(Response.json({ blockTime: Date.now() + 600_000 }, { status: 400 }));
    expect(blocked).toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    expect((blocked as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(500_000);
    expect(await refused(Response.json({ error: 'An error occurred processing the request. Please try again later.' }, { status: 406 })))
      .toMatchObject({ name: 'UpstreamHttpError', status: 406 });
    expect(await refused(Response.json({ error: 'Your input was incorrect.' }, { status: 500 })))
      .toMatchObject({ name: 'UpstreamHttpError', status: 500 });
  });

  it('rejects a postcode no country writes before asking DHL', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    await expect(new DHLTracker({ trawl: null }).fetch(NUMBER, {}, '<1>')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
