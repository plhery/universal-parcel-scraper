import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../app.js';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { relayedWordingStage } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, GLSItalyTracker, glsItalyLookupUrl } from './adapter.js';
import { normalizeGLSItalyNumber, parseGLSItaly, parseGLSItalyReply } from './parser.js';
import { glsItalyEnglish, glsItalyItalian, glsItalyScanStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'ZZ900000001';
// A made-up label barcode for NUMBER: one parcel of type 0, for a depot coded ZZ.
const LABEL = 'ZZ900000001010ZZ';
const fixture = (name = 'delivered') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
type Row = Record<string, unknown> & { history: Record<string, unknown>[]; progressBar: Record<string, unknown> };
/** The fixture's one shipment row, changed by `change`. */
const shipment = (change: (row: Row) => void = () => {}) => {
  const value = fixture();
  change(value.tuStatus[0]);
  return value;
};
const reply = (body: unknown = fixture(), status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json;charset=UTF-8', ...headers } });
const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'HostAgent/1.0',
  recorder: { step() {}, lookup() {} } });

describe('GLS Italy direct tracking', () => {
  it('reads the scans newest first in Italian time, with the weight, the consignee\'s town and the masked signer', () => {
    const result = normalizeCarrierResult(parseGLSItaly(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered.', last_update: '2026-03-05T11:42:00+01:00', expected_delivery: null, weight_kg: 1.4,
      receiver_address: 'Secretville - YY', signed_by: 'PR**** RE********', delivered_at: '2026-03-05T11:42:00+01:00' });
    expect(result).not.toHaveProperty('last_update_local');
    // The repeated scan is kept once.
    expect(result.events).toHaveLength(9);
    expect(result.events?.[0]).toEqual({ time: '2026-03-05T11:42:00+01:00', description: 'Delivered.', location: 'Sample Village',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events?.[2]).toMatchObject({ stage: 'exception', description: expect.stringMatching(/^Not in delivery\./) });
    expect(result.events?.[3]).toMatchObject({ stage: 'failed_attempt', time: '2026-03-04T12:03:00+01:00',
      description: 'Parcel not delivered as the consignee was absent, please book redelivery within 3 working days as per instructions provided by email or sms.' });
    expect(result.events?.[4]).toMatchObject({ stage: 'out_for_delivery' });
    expect(result.events?.[6]).toMatchObject({ stage: 'in_transit', location: 'Centro Di Smistamento - HUB' });
    // A scan with a date and no time keeps its day.
    expect(result.events?.at(-1)).toMatchObject({ local_time: '2026-03-01', stage: 'registered', location: 'Sample Depot Town' });
    expect(result.events?.slice(0, -1).every((event) => event.time && !('local_time' in event))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|Pr\*{4}|Privatetown|SAMPLE DEPOT|EXAMPLE DEPOT|Departure|02\/03\/2026|Volume|2,0/);
    // Without the shipment's signature, the note beside the delivery names who took it; before the delivery, nobody signed.
    expect(parseGLSItaly(shipment((row) => { delete row.signature; }), NUMBER).signed_by).toBe('Pr**** Re********');
    // The page asks for the consignee's postcode before it shows such a signature.
    expect(parseGLSItaly(shipment((row) => { Object.assign(row.signature as object, { validate: true }); }), NUMBER).signed_by).toBe('Pr**** Re********');
    // An earlier delivery's note names nobody of the newest one.
    expect(parseGLSItaly(shipment((row) => {
      delete row.signature;
      row.history.unshift({ time: '10:05:00', date: '2026-03-07', evtDscr: 'Delivered.' }, { time: '08:05:00', date: '2026-03-06', evtDscr: 'Shipment in transit.' });
    }), NUMBER)).not.toHaveProperty('signed_by');
    const before = parseGLSItaly(shipment((row) => { row.history.shift(); }), NUMBER);
    expect(before).not.toHaveProperty('signed_by');
    expect(before).not.toHaveProperty('delivered_at');
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    expect(metadata.capabilities).toEqual(['history', 'location', 'delivered_at', 'eta', 'weight', 'pickup_point', 'destination_country']);
    expect(parseGLSItaly(shipment((row) => { row.history[0]!.address = { city: 'Sample Village', countryCode: 'DE' }; }), NUMBER).destination_country).toBeTruthy();
    expect(metadata.tracking).toMatchObject({ adapter: 'gls-it', steps: ['direct', 'retry'], localClocks: true });
  });

  it('reads summer scans at Italian summer time, the repeated hour once, and keeps a skipped hour local', () => {
    const result = parseGLSItaly(shipment((row) => {
      row.history.unshift(
        { time: '02:30:00', date: '2026-10-25', evtDscr: 'Zxq.', address: { city: 'Sample Village' } },
        { time: '02:30:00', date: '2026-03-29', evtDscr: 'Zxq.', address: { city: 'Sample Village' } },
        { time: '09:15', date: '2026-07-01', evtDscr: 'Zxq.', address: { city: 'Sample Village' } },
      );
    }), NUMBER);
    expect(result.events?.slice(0, 3).map((event) => event.time ?? event.local_time))
      .toEqual(['2026-10-25T02:30:00+02:00', '2026-03-29T02:30:00', '2026-07-01T09:15:00+02:00']);
    expect(result.events?.[1]).not.toHaveProperty('time');
  });

  it('dates the hub\'s "Forwarded abroad" on the day of its in-transit scan at the same clock', () => {
    const hub = (forwardedDate: string, transitTime = '05:24:00') => parseGLSItaly(shipment((row) => {
      row.history.unshift(
        { time: transitTime, date: '2026-12-07', evtDscr: 'In transito.', address: { city: 'Hub Internazionale' } },
        { time: '05:22:39', date: '2026-12-07', evtDscr: 'The parcel was handed over to GLS.', address: { city: 'Sordio' } },
        { time: '05:24:00', date: forwardedDate, evtDscr: 'Forwarded abroad', address: { city: 'Hub Internazionale' } },
      );
    }), NUMBER).events!.find((event) => event.description === 'Forwarded abroad')!.time;
    expect(hub('2026-12-03')).toBe('2026-12-07T05:24:00+01:00');
    expect(hub('2026-12-07')).toBe('2026-12-07T05:24:00+01:00');
    // Another clock at the hub leaves the day as written.
    expect(hub('2026-12-03', '05:25:00')).toBe('2026-12-03T05:24:00+01:00');
    // The Italian locale's sentences date it the same way.
    const italian = parseGLSItaly(shipment((row) => {
      row.history.unshift(
        { time: '05:24:00', date: '2026-12-07', evtDscr: 'In transito.', address: { city: 'Hub Internazionale' } },
        { time: '05:24:00', date: '2026-12-03', evtDscr: "Inoltrata all'estero", address: { city: 'Hub Internazionale' } },
      );
    }), NUMBER, 'it').events!.find((event) => event.description === "Inoltrata all'estero")!;
    expect(italian).toMatchObject({ time: '2026-12-07T05:24:00+01:00', stage: 'in_transit' });
  });

  it('takes the stage from the newest scan, the rail only when its sentence says nothing, and the return flag first', () => {
    const pending = parseGLSItaly(shipment((row) => { row.history.splice(0, 9); }), NUMBER);
    expect(pending).toMatchObject({ status: 'pending', current_stage: 'registered', last_update_local: '2026-03-01' });
    // A sentence nothing reads leaves the scan without a stage; the rail's current step stands in.
    const unread = parseGLSItaly(shipment((row) => {
      row.history.unshift({ time: '13:00:00', date: '2026-03-05', evtDscr: 'Zxq.', address: { city: 'Sample Village' } });
    }), NUMBER);
    expect(unread).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Zxq.' });
    expect(unread.events?.[0]).not.toHaveProperty('stage');
    const railUnknown = parseGLSItaly(shipment((row) => {
      row.history.unshift({ time: '13:00:00', date: '2026-03-05', evtDscr: 'Zxq.' });
      row.progressBar.statusInfo = 'SOMETHINGNEW';
    }), NUMBER);
    expect(railUnknown).toMatchObject({ status: 'unknown', last_status_text: 'Zxq.' });
    expect(railUnknown).not.toHaveProperty('current_stage');
    expect(railUnknown.events?.[0]).not.toHaveProperty('location');
    // A sentence the map does not hold goes to the shared wording rules.
    const worded = parseGLSItaly(shipment((row) => {
      row.history.unshift({ time: '13:00:00', date: '2026-03-05', evtDscr: 'Spedizione consegnata al destinatario.', address: { city: 'Sample Village' } });
    }), NUMBER);
    expect(worded.events?.[0]).toMatchObject({ stage: 'delivered', stage_source: expect.stringMatching(/^wording:/) });
    expect(worded.current_stage_source).toMatch(/^wording:/);
    const returning = parseGLSItaly(shipment((row) => { row.progressBar.retourFlag = true; }), NUMBER);
    expect(returning).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it('reads a booked redelivery as the parcel on its way again, its day the estimate until a newer scan', () => {
    const booked = (sentence: string) => parseGLSItaly(shipment((row) => {
      row.history.splice(0, 1, { time: '22:47:00', date: '2026-03-04', evtDscr: sentence });
    }), NUMBER);
    expect(booked('Consegna prenotata il 06/03/26')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      current_stage_source: 'carrier_map', last_status_text: 'Consegna prenotata il 06/03/26', expected_delivery: '2026-03-06' });
    expect(booked('Consegna prenotata il 6/3/26')).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Consegna prenotata il 6/3/26', expected_delivery: '2026-03-06' });
    expect(booked('Consegna prenotata il 31/02/26')).toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
    expect(parseGLSItaly(fixture(), NUMBER).expected_delivery).toBeNull();
  });

  it('counts the business days the receiving depot gives from its scan, while that scan is the newest', () => {
    const planned = (date: string, sentence: string) => parseGLSItaly(shipment((row) => {
      row.history.splice(0, row.history.length, { time: '17:47:00', date, evtDscr: sentence });
    }), NUMBER);
    // A Wednesday, a Friday, and the day before Christmas.
    expect(planned('2026-03-04', 'Delivery scheduled for first next business day.').expected_delivery).toBe('2026-03-05');
    expect(planned('2026-03-06', 'Consegna prevista per il giorno lavorativo successivo.').expected_delivery).toBe('2026-03-09');
    expect(planned('2026-12-24', 'Delivery scheduled for first next business day.').expected_delivery).toBe('2026-12-28');
    expect(planned('2026-03-04', 'Area served in 48 hours, we will deliver within the next two business days.'))
      .toMatchObject({ expected_delivery_from: '2026-03-05', expected_delivery: '2026-03-06' });
    expect(planned('2026-03-06', 'Zona servita in 72 ore, effettueremo la consegna entro i prossimi tre giorni lavorativi.'))
      .toMatchObject({ expected_delivery_from: '2026-03-09', expected_delivery: '2026-03-11' });
    expect(planned('2026-03-04', 'Shipment in transit.').expected_delivery).toBeNull();
  });

  it('names the GLS Point a parcel waits at, or was collected from, by the note beside its scan', () => {
    const held = (note: string, ...newer: Record<string, unknown>[]) => normalizeCarrierResult(parseGLSItaly(shipment((row) => {
      row.history.splice(0, 5, ...newer, { time: '15:20:00', date: '2026-03-04', evtDscr: 'Available for collection at GLS POINT.',
        note, address: { city: 'Sample Village' } });
    }), NUMBER));
    // The note's postcode lacks its leading zeros.
    expect(held('Bar Example - VIA ESEMPIO 1/A - 199 - SAMPLE VILLAGE - (YY)')).toMatchObject({ current_stage: 'ready_for_pickup',
      pickup_point: 'Bar Example\nVIA ESEMPIO 1/A\n00199 SAMPLE VILLAGE (YY)' });
    expect(held('LOCKER EXAMPLE 1 - VIA ESEMPIO, 1 - ANGOLO VIA PROVA - 99100 - SAMPLE VILLAGE').pickup_point)
      .toBe('LOCKER EXAMPLE 1\nVIA ESEMPIO, 1 - ANGOLO VIA PROVA\n99100 SAMPLE VILLAGE');
    for (const note of ['', 'Pr**** Re********', 'Bar Example - VIA ESEMPIO 1']) expect(held(note), note).not.toHaveProperty('pickup_point');
    const delivered = { time: '10:05:00', date: '2026-03-05', evtDscr: 'Delivered.' };
    const point = 'Bar Example - VIA ESEMPIO 1 - 99100 - SAMPLE VILLAGE - (YY)';
    expect(held(point, delivered)).toMatchObject({ current_stage: 'delivered', pickup_point: expect.stringContaining('Bar Example') });
    // Sent on from there, the parcel waits nowhere.
    const onward = { ...delivered, time: '08:05:00', evtDscr: 'Shipment in transit.' };
    for (const newer of [[onward], [delivered, onward]]) expect(held(point, ...newer)).not.toHaveProperty('pickup_point');
    // It waits again, at a point its scan doesn't name.
    const waiting = { ...delivered, evtDscr: 'Available for collection at GLS POINT.' };
    expect(held(point, waiting, onward)).not.toHaveProperty('pickup_point');
    expect(held(point, waiting)).toMatchObject({ pickup_point: expect.stringContaining('Bar Example') });
  });

  it('gives the day the depot agreed with the recipient, from the note beside the newest scan', () => {
    const HELD = 'Shipment in storage at GLS Depot, we are awaiting instructions. Please contact sender to schedule redelivery.';
    const newest = (evtDscr: string, note: unknown, date = '2026-03-06') => normalizeCarrierResult(parseGLSItaly(shipment((row) => {
      Object.assign(row, { progressBar: {} });
      row.history.unshift({ time: '08:10:00', date, evtDscr, note });
    }), NUMBER)).expected_delivery ?? null;
    expect(newest(HELD, 'Concordato 09/03')).toBe('2026-03-09');
    expect(newest('Delivery date agreed with recipient.', ' Concordato  9/3 ')).toBe('2026-03-09');
    // The note has no year.
    expect(newest(HELD, 'Concordato 04/01', '2026-12-30')).toBe('2027-01-04');
    // The day the sentence itself plans is the newer one.
    expect(newest('Delivery scheduled for first next business day.', 'Concordato 06/03')).toBe('2026-03-09');
    // A day before the scan, one that isn't in the calendar, another note.
    for (const note of ['Concordato 05/03', 'Concordato 31/04', 'Concordato', 'Via inesistente 09/03', '09/03', null, 7, [], {}]) {
      expect(newest(HELD, note), JSON.stringify(note)).toBeNull();
    }
    // On the round, once back with the sender or delivered, it says nothing more.
    for (const sentence of ['Delivery scheduled during the day.', 'We returned the shipment to the sender, please contact sender.', 'Delivered.']) {
      expect(newest(sentence, 'Concordato 09/03'), sentence).toBeNull();
    }
  });

  it("gives the depot's note after a failed, held or returned scan, and never a masked name or a phone", () => {
    const newest = (evtDscr: string, note: unknown, locale: 'en' | 'it' = 'en') => parseGLSItaly(shipment((row) => {
      Object.assign(row.history[0]!, { evtDscr, note });
      delete row.signature;
    }), NUMBER, locale);
    const failed = 'Incorrect address, please contact sender to schedule redelivery.';
    const returned = 'We returned the shipment to the sender, please contact sender.';
    const noted = newest(failed, ' Citofono  guasto ');
    expect(noted).toMatchObject({ current_stage: 'failed_attempt', last_status_text: `${failed} (Citofono guasto)` });
    expect(noted.events![0]).toMatchObject({ description: `${failed} (Citofono guasto)`, stage: 'failed_attempt', stage_source: 'carrier_map' });
    expect(newest(returned, 'Returned as shipment: ZZ900000002')).toMatchObject({ current_stage: 'returned',
      last_status_text: `${returned} (Returned as shipment: ZZ900000002)` });
    expect(newest(returned, 'Resa con spedizione: ZZ900000002', 'it').last_status_text)
      .toBe('Abbiamo restituito la spedizione al mittente, ti invitiamo a contattare il mittente. (Resa con spedizione: ZZ900000002)');
    for (const note of ['Ma*** Ro***', 'Chiamare 333 000 0000', '06/03', ' ', null, 7]) expect(newest(failed, note).last_status_text, String(note)).toBe(failed);
    // Another scan's note is not a reason.
    expect(newest('Delivery scheduled for first next business day.', 'Citofono guasto').last_status_text).toBe('Delivery scheduled for first next business day.');
    // The note changes no reading of the sentence.
    expect(statusMapAnswer({ carrier: 'gls-it', description: `${failed} (Via Prova (int. 2))` })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
  });

  it('keeps the weight only when the page prints one', () => {
    for (const value of ['   0,0 Kg', '', 'n/a', '1.4 kg; 2 kg']) {
      const result = parseGLSItaly(shipment((row) => { (row.infos as Record<string, unknown>[])[1]!.value = value; }), NUMBER);
      expect(result, value).not.toHaveProperty('weight_kg');
    }
    expect(parseGLSItaly(shipment((row) => { (row.infos as Record<string, unknown>[])[1]!.value = '12 kg'; }), NUMBER).weight_kg).toBe(12);
    // A parcel sent abroad has its weight with a decimal point.
    expect(parseGLSItaly(shipment((row) => { (row.infos as Record<string, unknown>[])[1]!.value = '2.35 kg'; }), NUMBER).weight_kg).toBe(2.35);
  });

  it('maps every recorded sentence, and the status map answers as the parser stages', () => {
    for (const entry of statuses.entries) {
      if (!('wording' in entry)) continue;
      const wording = entry.wording!.replace('<date>', '06/11/26').replace('<n>', '48');
      expect(glsItalyScanStage(wording), wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'gls-it', description: wording })).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'gls-it', description: '  DELIVERED. ' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'gls-it', providerCode: 'DELIVERED', description: 'Delivered.' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'gls-it', description: 'Delivered' })).toEqual({ kind: 'unknown' });
    for (const wording of ['constructor', 'toString', 'Zxq.']) expect(glsItalyScanStage(wording), wording).toBeNull();
    expect(glsItalyScanStage('Area served in 72 hours, we will deliver within the next three business days.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(glsItalyScanStage('Area served in many hours, we will deliver within the next two business days.')).toBeNull();
    // The GLS group's sentences: its collection, its parcel centres, and a ParcelShop that holds the parcel, then hands it over.
    for (const [description, stage] of [
      ['The parcel has been picked up by GLS.', 'accepted'],
      ['The parcel has reached the parcel center and was sorted manually.', 'in_transit'],
      ['The parcel is stored in the parcel center.', 'in_transit'],
      ['The parcel has been delivered at the ParcelShop (see ParcelShop information).', 'ready_for_pickup'],
      ['Handing over the parcel to the recipient at the GLS ParcelShop.', 'delivered'],
      ['Your parcel was delivered with an electric vehicle.', 'delivered'],
    ] as const) expect(statusMapAnswer({ carrier: 'gls-it', description }), description).toEqual({ kind: 'mapped', stage });
    // Postal Ninja's copies under GLS Italy's name take the map's stage, its English for the round included.
    expect(relayedWordingStage('gls-it', 'Delivery expected today')).toBe('out_for_delivery');
    expect(relayedWordingStage('gls-it', 'Delivered')).toBeUndefined();
  });

  it('shows the English locale sentence for an Italian one', () => {
    const italian = parseGLSItaly(shipment((row) => {
      row.history[0]!.evtDscr = 'Consegnata.';
      row.history[1]!.evtDscr = 'In transito.';
    }), NUMBER);
    expect(italian.events![0]).toMatchObject({ description: 'Delivered.', stage: 'delivered', stage_source: 'carrier_map' });
    expect(italian.events![1]).toMatchObject({ description: 'Shipment in transit.', stage: 'in_transit' });
    expect(italian.last_status_text).toBe('Delivered.');
    for (const entry of statuses.entries) {
      // A sentence GLS gives no English for, such as a booked redelivery's, stays Italian.
      if (!('wording' in entry) || entry.language !== 'it' || !('english' in entry)) continue;
      expect(glsItalyEnglish(entry.wording), entry.wording).toBe(entry.english);
      const shown = parseGLSItaly(shipment((row) => { row.history[0]!.evtDscr = entry.wording; }), NUMBER).events![0]!;
      expect(shown.description, entry.wording).not.toBe(entry.wording);
      expect(glsItalyScanStage(shown.description!), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
  });

  it('keeps the Italian locale\'s sentences, shows an English one in Italian and stages each as its English', () => {
    const italian = parseGLSItaly(shipment((row) => {
      row.history[0]!.evtDscr = 'Consegnata.';
      row.history[1]!.evtDscr = 'Delivery scheduled during the day.';
    }), NUMBER, 'it');
    expect(italian.events![0]).toMatchObject({ description: 'Consegnata.', stage: 'delivered', stage_source: 'carrier_map' });
    expect(italian.events![1]).toMatchObject({ description: 'Consegna prevista nel corso della giornata odierna.', stage: 'out_for_delivery' });
    expect(italian.events![3]).toMatchObject({ stage: 'failed_attempt',
      description: 'Destinatario assente al primo passaggio. Prego prenotare la consegna entro 3 giorni lavorativi, seguendo le istruzioni ricevute via mail o sms.' });
    expect(italian.events!.at(-1)).toMatchObject({ stage: 'registered',
      description: "La spedizione e' stata creata dal mittente, attendiamo che ci venga affidata per l'invio a destinazione." });
    expect(italian).toMatchObject({ last_status_text: 'Consegnata.', current_stage: 'delivered', signed_by: 'PR**** RE********' });
    for (const entry of statuses.entries) {
      if (!('wording' in entry) || entry.language !== 'it' || !('english' in entry)) continue;
      // Each Italian sentence stays itself, and its English shows it, both at the English's stage.
      for (const sentence of [entry.wording, entry.english!]) {
        const shown = parseGLSItaly(shipment((row) => { row.history[0]!.evtDscr = sentence; }), NUMBER, 'it');
        expect(shown.events![0], sentence).toMatchObject({ description: entry.wording, stage: entry.stage, stage_source: 'carrier_map' });
        expect(shown.current_stage, sentence).toBe(entry.stage);
      }
      expect(glsItalyItalian(entry.english!), entry.english).toBe(entry.wording);
    }
    // Two group sentences share one Italian sentence, which reads as the first in English.
    expect(glsItalyItalian('The parcel has left the parcel center.')).toBe('Partita dalla sede mittente. In transito.');
    expect(glsItalyEnglish('Partita dalla sede mittente. In transito.')).toBe('Shipped from sending Depot. In transit.');
    // The shop receiving the parcel is no delivery, a held parcel no movement, and a wrong address a failed attempt.
    for (const [description, stage] of [
      ['Spedizione consegnata al parcel shop', 'ready_for_pickup'],
      ['Spedizione consegnata', 'delivered'],
      ['Spedizione ferma', 'in_transit'],
      ['Indirizzo errato, ti invitiamo a contattare il mittente per programmare la riconsegna.', 'failed_attempt'],
      ['Spedizione in giacenza presso la sede GLS, siamo in attesa di istruzioni. Ti invitiamo a contattare il mittente per programmare la riconsegna.', 'exception'],
      ['Zona servita in 72 ore, effettueremo la consegna entro i prossimi tre giorni lavorativi.', 'in_transit'],
      ['Consegna prenotata il 06/11/26', 'in_transit'],
    ] as const) {
      expect(glsItalyScanStage(description), description).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'gls-it', description }), description).toEqual({ kind: 'mapped', stage });
    }
    // The Italian locale marks a group sentence it has no Italian for; the mark is dropped.
    const electric = parseGLSItaly(shipment((row) => { row.history[0]!.evtDscr = '#Your parcel was delivered with an electric vehicle.'; }), NUMBER, 'it');
    expect(electric.events![0]).toMatchObject({ description: 'Your parcel was delivered with an electric vehicle.', stage: 'delivered' });
    expect(parseGLSItaly(shipment((row) => { row.history[0]!.evtDscr = '#Your parcel was delivered with an electric vehicle.'; }), NUMBER).events![0])
      .toMatchObject({ description: 'Your parcel was delivered with an electric vehicle.', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'gls-it', description: '#Your parcel was delivered with an electric vehicle.' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // The Italian not-found notice is a missing shipment in the Italian locale too.
    expect(() => parseGLSItalyReply(404, { exceptionText: 'Non sono stati trovati risultati.' }, NUMBER, 'it')).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('lets a scan worded in the other locale take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('gls-it', { supportsScanMatching: true });
    const english = { stage: 'failed_attempt', location: 'Milano', providerCode: '',
      description: 'Incorrect address, please contact sender to schedule redelivery.' };
    const italian = { ...english, description: 'Indirizzo errato, ti invitiamo a contattare il mittente per programmare la riconsegna.' };
    expect(policy).toMatchObject({ storedSources: ['gls-it'], requireProviderCode: false, matchEachScan: true });
    expect(policy?.matches?.(italian, english)).toBe(true);
    expect(policy?.matches?.(english, italian)).toBe(true);
    expect(policy?.matches?.({ ...italian, location: 'Roma' }, english)).toBe(false);
    expect(policy?.matches?.({ ...italian, description: 'Spedizione ferma' }, english)).toBe(false);
    // A scan with its depot's note takes over the row stored without it, in either language.
    const noted = { ...english, description: `${english.description} (Citofono guasto)` };
    for (const stored of [english, italian, { ...italian, description: `${italian.description} (Citofono guasto)` }]) {
      expect(policy?.matches?.(noted, stored), stored.description).toBe(true);
    }
    expect(policy?.matches?.({ ...noted, location: 'Roma' }, english)).toBe(false);
    expect(policy?.matches?.(noted, { ...english, description: 'The parcel is stored in the parcel center.' })).toBe(false);
  });

  it('binds the reply to the whole shipment number', () => {
    expect(() => parseGLSItaly(fixture(), 'ZZ900000002')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const other = shipment((row) => { row.tuNo = 'ZZ 9000000011'; });
    expect(() => parseGLSItaly(other, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const twice = fixture();
    twice.tuStatus.push(structuredClone(twice.tuStatus[0]));
    delete twice.tuStatus[0].infos;
    expect(() => parseGLSItaly(twice, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema', message: expect.stringMatching(/ambiguous/) }));
    // A reply of several rows starts with the shipment, then its parcels.
    const parcels = fixture();
    parcels.tuStatus.push({ ...structuredClone(parcels.tuStatus[0]), tuNo: '123456', history: [] });
    expect(parseGLSItaly(parcels, NUMBER)).toMatchObject({ status: 'delivered' });
    const overviewOfAnother = fixture();
    overviewOfAnother.tuStatus.unshift({ ...structuredClone(overviewOfAnother.tuStatus[0]), tuNo: 'ZZ 900000002' });
    expect(parseGLSItaly(overviewOfAnother, NUMBER)).toMatchObject({ status: 'delivered' });
    for (const tuNo of [undefined, 900000001, ['ZZ 900000001']]) {
      expect(() => parseGLSItaly(shipment((row) => { row.tuNo = tuNo; }), NUMBER), String(tuNo)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a label barcode as the shipment number it starts with, which it reports as the carrier\'s', () => {
    expect(parseGLSItaly(fixture(), LABEL)).toMatchObject({ status: 'delivered', canonical_tracking_number: NUMBER });
    expect(parseGLSItaly(fixture(), NUMBER)).not.toHaveProperty('canonical_tracking_number');
    expect(parseGLSItaly(fixture(), 'zz 900000001')).not.toHaveProperty('canonical_tracking_number');
    expect(() => parseGLSItaly(fixture(), 'ZZ900000002010ZZ')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGLSItalyReply(404, fixture('not-found'), LABEL)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('binds a parcel listed under its GLS international number by the national number it names, and gives that number', () => {
    const international = (references: { type: string; value: string }[]) => shipment((row) => {
      row.tuNo = '90000000001';
      row.references = references;
    });
    const named = [{ type: 'RifInternazionale', value: '90000000001' }, { type: 'UNITNO', value: 'ZZ 900000001' }];
    expect(parseGLSItaly(international(named), NUMBER)).toMatchObject({ status: 'delivered', international_tracking_number: '90000000001' });
    expect(parseGLSItaly(fixture(), NUMBER)).not.toHaveProperty('international_tracking_number');
    // The international number must be the row's own, and the parcel number the one asked.
    for (const references of [
      [named[1]!],
      [{ type: 'RifInternazionale', value: '90000000002' }, named[1]!],
      [named[0]!, { type: 'UNITNO', value: 'ZZ 900000002' }],
      [...named, { type: 'UNITNO', value: 'ZZ 900000001' }],
    ]) {
      expect(() => parseGLSItaly(international(references), NUMBER), JSON.stringify(references)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it("reads the consignee's postcode before the town, which no viewer of a shared parcel reads", () => {
    const result = parseGLSItaly(shipment((row) => { row.postalCode = '09999'; }), NUMBER);
    expect(result.receiver_address).toBe('09999 Secretville - YY');
    expect(viewerText(result)).not.toMatch(/09999|Secretville/);
    for (const postalCode of ['', '-', '00000', null]) {
      expect(parseGLSItaly(shipment((row) => { row.postalCode = postalCode; }), NUMBER).receiver_address, String(postalCode)).toBe('Secretville - YY');
    }
  });

  it('gives the country of the round, which the scans of a parcel sent abroad name', () => {
    const abroad = (code: unknown, evtDscr = 'Delivered.') => parseGLSItaly(shipment((row) => {
      row.history[0]!.evtDscr = evtDscr;
      row.history = row.history.map((scan, index) => ({ ...scan, address: { city: 'Sample Village', ...(index ? {} : { countryCode: code }) } }));
    }), NUMBER);
    expect(abroad('DE')).toMatchObject({ destination_country: 'DE' });
    expect(abroad('DE', 'Shipment in transit.')).not.toHaveProperty('destination_country');
    for (const code of ['', undefined, 7]) expect(abroad(code), String(code)).not.toHaveProperty('destination_country');
  });

  it('validates the reply and its scans', () => {
    expect(() => parseGLSItaly({ tuStatus: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGLSItaly(shipment((row) => { row.history = []; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const value of [null, [], {}, { tuStatus: {} }, { tuStatus: Array.from({ length: 51 }, () => ({})) }]) {
      expect(() => parseGLSItaly(value, NUMBER), JSON.stringify(value)?.slice(0, 40)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const broken: [string, (row: Row) => void][] = [
      ['no list', (row) => { row.history = 'x' as unknown as Row['history']; }],
      ['too many scans', (row) => { row.history = Array.from({ length: 501 }, () => row.history[0]!); }],
      ['a scan that is not an object', (row) => { row.history.unshift('Delivered.' as unknown as Record<string, unknown>); }],
      ['no wording', (row) => { row.history[0]!.evtDscr = ' '; }],
      ['an impossible day', (row) => { row.history[0]!.date = '2026-02-30'; }],
      ['another date format', (row) => { row.history[0]!.date = '05/03/2026'; }],
      ['an impossible clock', (row) => { row.history[0]!.time = '25:00:00'; }],
      ['a clock as a number', (row) => { row.history[0]!.time = 1142; }],
    ];
    for (const [name, change] of broken) {
      expect(() => parseGLSItaly(shipment(change), NUMBER), name).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('knows a missing shipment only from the 404 with the no-results notice', () => {
    expect(() => parseGLSItalyReply(404, fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const italian = { exceptionText: 'Non sono stati trovati risultati.<br>Per favore controllare i dati inseriti.' };
    expect(() => parseGLSItalyReply(404, italian, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const payload of [
      { lastError: 'E800', exceptionText: 'An error occurred while retrieving the shipment information.' },
      { exceptionText: 'Internal system error [00000000-0000-0000-0000-000000000000].<br>Please try again later.' },
      { ...fixture('not-found'), tuStatus: [] }, {}, null,
    ]) {
      expect(() => parseGLSItalyReply(404, payload, NUMBER), JSON.stringify(payload)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // The notice with a success status is not an answer either.
    expect(() => parseGLSItalyReply(200, fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseGLSItalyReply(200, fixture(), NUMBER)).toMatchObject({ status: 'delivered' });
  });

  it('accepts the national shipment numbers of the tracking form', () => {
    expect(normalizeGLSItalyNumber(' zz 900000001 ')).toBe(NUMBER);
    expect(normalizeGLSItalyNumber('Z9900000001')).toBe('Z9900000001');
    expect(normalizeGLSItalyNumber('ZZ1234')).toBe('ZZ1234');
    expect(normalizeGLSItalyNumber(LABEL)).toBe(NUMBER);
    expect(normalizeGLSItalyNumber('z9900000001021m5')).toBe('Z9900000001');
    // No parcel count, the short barcode a GLS Check routing prints, or a character too many or too few.
    for (const number of ['ZZ900000001000ZZ', 'ZZ90000000101', 'ZZ900000001010Z', 'ZZ900000001010ZZZ', '9Z900000001010ZZ', 'ZZ90000000101099']) {
      expect(() => normalizeGLSItalyNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    for (const number of ['ZZ9000000001', '9Z900000001', 'ZZ', '00000000000', '000000000000GLS', 'ZZ90000000A']) {
      expect(() => normalizeGLSItalyNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(glsItalyLookupUrl('zz 900000001'))
      .toBe('https://gls-group.com/app/service/open/rest/IT/en/rstt030?match=ZZ900000001&type=NAT&caller=witt002');
    expect(glsItalyLookupUrl(LABEL)).toBe(glsItalyLookupUrl(NUMBER));
  });

  it('keeps detection as it was and reads GLS Italy links', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ confidence: 'low', candidates: ['gls-it'] });
    // Eight digits after two letters is TNT Italy's waybill shape too, so both are offered.
    expect(detectCarrierMatch('ZZ90000001')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch('ZZ90000001').candidates).toEqual(expect.arrayContaining(['gls-it', 'tnt-it']));
    for (const number of ['ZZ9000001', 'Z990000001', '9Z90000001']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('gls-it');
    }
    // Chinese forwarders' numbers share a label barcode's shape: a provider's name places it.
    expect(detectCarrierMatch(LABEL).candidates ?? []).not.toContain('gls-it');
    expect(parseTrackingInput(`https://gls-group.com/IT/it/servizi-online/ricerca-spedizioni/?match=${NUMBER}&type=NAT`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'gls-it', source: 'link' });
  });

  it('holds back a delay notice the receiving depot dates at a time still to come, until it is due', () => {
    const instance = adapter(environment(vi.fn<typeof fetch>()));
    expect(instance.plannedScans).toBe(true);
    const notice = 'The shipment did not arrive at the receiving GLS Depot.';
    const ahead = DateTime.now().setZone('Europe/Rome').plus({ hours: 3 });
    const result = parseGLSItaly(shipment((row) => {
      row.history.unshift({ time: ahead.toFormat('HH:mm:ss'), date: ahead.toFormat('yyyy-MM-dd'), evtDscr: notice });
    }), NUMBER);
    expect(result.events?.[0]).toMatchObject({ description: notice });
    expect(finishAdapterAnswer('gls-it', result, instance.plannedScans).events?.map((event) => event.description)).not.toContain(notice);
  });

  it('asks the national lookup once, with the host agent and no session', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init): Promise<Response> => {
      expect(String(url)).toBe(glsItalyLookupUrl(NUMBER));
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers);
      expect(headers.get('user-agent')).toBe('HostAgent/1.0');
      expect(headers.get('accept')).toBe('application/json');
      expect(headers.has('cookie')).toBe(false);
      return reply();
    });
    const instance = adapter(environment(fetcher));
    expect(await instance.track({ number: 'zz 900000001', postcode: 'PRIVATE_SYNTHETIC_POSTCODE' })).toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // A label barcode asks for the shipment number it starts with.
    expect(await instance.track({ number: LABEL })).toMatchObject({ status: 'delivered', canonical_tracking_number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(instance.track({ number: '00000000000' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks the Italian locale for a reader who reads Italian and the English one otherwise', async () => {
    const urls: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      urls.push(String(url));
      return reply(shipment((row) => { row.history[0]!.evtDscr = 'Delivered.'; }));
    });
    const instance = adapter(environment(fetcher));
    expect(glsItalyLookupUrl(NUMBER)).toBe('https://gls-group.com/app/service/open/rest/IT/en/rstt030?match=ZZ900000001&type=NAT&caller=witt002');
    expect(glsItalyLookupUrl(NUMBER, 'it')).toBe('https://gls-group.com/app/service/open/rest/IT/it/rstt030?match=ZZ900000001&type=NAT&caller=witt002');
    for (const language of ['it', 'it-IT', 'IT', 'it_CH']) {
      expect(await instance.track({ number: NUMBER, language }), language).toMatchObject({ last_status_text: 'Consegnata.', status: 'delivered' });
      expect(urls.pop(), language).toBe(glsItalyLookupUrl(NUMBER, 'it'));
    }
    for (const language of [undefined, null, 'en', 'en-GB', 'fr', 'de-CH', 'italian']) {
      expect(await instance.track({ number: NUMBER, language }), String(language)).toMatchObject({ last_status_text: 'Delivered.', status: 'delivered' });
      expect(urls.pop(), String(language)).toBe(glsItalyLookupUrl(NUMBER));
    }
    // Recognition asks in English whatever the reader reads.
    await instance.recognize!(NUMBER);
    expect(urls.pop()).toBe(glsItalyLookupUrl(NUMBER));
  });

  it('keeps the failure taxonomy, retries a failed connection once and bounds bodies', async () => {
    for (const [body, status, kind] of [
      [{ exceptionText: 'Internal system error [x].' }, 500, 'indeterminate'],
      ['', 403, 'challenge'], ['', 429, 'rate_limited'], ['', 503, 'maintenance'],
      ['<html><title>Just a moment...</title></html>', 200, 'challenge'],
      ['<!doctype html><html><body>Maintenance</body></html>', 200, 'indeterminate'],
      ['<html><head><title>GLS</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></head></html>', 200, 'indeterminate'],
      ['<html><body><div class="cf-turnstile"></div></body></html>', 403, 'challenge'],
      ['{"tuStatus":', 200, 'schema'],
    ] as const) {
      const fetcher = vi.fn(async () => reply(body, status)) as unknown as typeof fetch;
      await expect(new GLSItalyTracker({ fetcher }).fetch(NUMBER), `${status} ${String(body).slice(0, 20)}`).rejects.toMatchObject({ kind });
    }
    const flaky = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply());
    expect(await new GLSItalyTracker({ fetcher: flaky as unknown as typeof fetch }).fetch(NUMBER)).toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const absentOnce = vi.fn(async () => reply(fixture('not-found'), 404));
    await expect(new GLSItalyTracker({ fetcher: absentOnce as unknown as typeof fetch }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(absentOnce).toHaveBeenCalledTimes(1);
    const large = vi.fn(async () => new Response(new Uint8Array(600_000))) as unknown as typeof fetch;
    await expect(new GLSItalyTracker({ fetcher: large }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });

  it('asks a shipment the tracker does not find once more when tracking, and keeps the not-found otherwise', async () => {
    const clock = fakeBudgetClock();
    const notFound = () => reply(fixture('not-found'), 404);
    const cases = [
      [[notFound(), reply()], 'delivered'],
      [[notFound(), notFound()], 'not_found'],
      [[notFound(), reply({ exceptionText: 'Internal system error [x].' }, 500)], 'not_found'],
    ] as const;
    for (const [replies, outcome] of cases) {
      const fetcher = vi.fn<typeof fetch>();
      for (const answer of replies) fetcher.mockResolvedValueOnce(answer);
      const step = vi.fn();
      const tracked = clock.settle(adapter({ ...environment(fetcher), recorder: { step, lookup() {} } }).track({ number: NUMBER }));
      if (outcome === 'delivered') await expect(tracked).resolves.toMatchObject({ status: 'delivered' });
      else await expect(tracked).rejects.toMatchObject({ kind: outcome, provider: 'GLS Italy' });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(step.mock.calls.map(([event]) => [event.step, event.outcome]))
        .toEqual([['direct', 'not_found'], ['recheck', outcome === 'delivered' ? 'ok' : 'not_found']]);
    }
    // Without the time for a pause and a request, the not-found stands; recognition takes the first answer.
    const once = vi.fn<typeof fetch>(async () => notFound());
    await expect(adapter(environment(once)).track({ number: NUMBER }, { budgetMs: 2_500 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(await adapter(environment(once)).recognize!(NUMBER)).toEqual({ known: false });
    expect(once).toHaveBeenCalledTimes(2);
    expect(adapter(environment(once)).steps).toEqual(['direct', 'retry', 'recheck']);
  });

  it('recognizes a known shipment and treats only the no-results notice as unknown', async () => {
    const known = vi.fn<typeof fetch>(async () => reply());
    const instance = adapter(environment(known));
    expect(await instance.recognize!('00000000000')).toEqual({ known: false });
    expect(known).not.toHaveBeenCalled();
    // The newest scan's Italian time dates the shipment.
    expect(await instance.recognize!(NUMBER)).toEqual({ known: true, lastActivityAt: '2026-03-05T10:42:00.000Z', finished: true });
    expect(await instance.recognize!(LABEL)).toEqual({ known: true, lastActivityAt: '2026-03-05T10:42:00.000Z', finished: true });
    const unknown = vi.fn(async () => reply(fixture('not-found'), 404));
    expect(await adapter(environment(unknown as unknown as typeof fetch)).recognize!(NUMBER)).toEqual({ known: false });
    const outage = vi.fn(async () => reply({ exceptionText: 'Internal system error [x].' }, 500));
    await expect(adapter(environment(outage as unknown as typeof fetch)).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('honors cancellation and the whole-lookup budget', async () => {
    const immediate = vi.fn(async () => reply()) as unknown as typeof fetch;
    await expect(new GLSItalyTracker({ fetcher: immediate }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    await expect(new GLSItalyTracker({ fetcher: immediate }).fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    // A request that hangs ends with the budget, retried at most once.
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(new GLSItalyTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
