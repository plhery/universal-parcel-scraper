import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { postaSrbijeStage } from './status.js';

export const PROVIDER = 'Pošta Srbije';
// A long history is a few kilobytes.
export const POSTA_SRBIJE_MAX_BYTES = 512_000;

const ZONE = 'Europe/Belgrade';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const CODE = /^[A-Z0-9]{1,8}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,7})?$/;
// A Serbian office: its five-digit number, which is its postcode, then its name.
const OFFICE = /^(\d{5})\s+(\S.*)$/;
// Pošta Srbije's customs and exchange offices, named by their work. Without the country a map takes them for the town
// of Posta in Italy.
const NAMELESS_OFFICE = /^(?:IZMENIČNA POŠTA|POŠTA CARINJENJA)$/i;
// The way a business sender's data came in, given where an office belongs.
const NO_OFFICE = /^B2B$/i;
// A foreign post's office: its country, a dash and the office's code or, in digits alone, its postcode.
const FOREIGN = /^([A-Z]{2})-(?:(\d{3,10})$)?/;
// A Serbian office of exchange by its UPU code.
const EXCHANGE = /^RS[A-Z0-9]{4}$/;
// The service's answer to a number it holds no item for, in English and in Serbian.
const NOT_FOUND = new Set([
  'Postal item not found. Please check the accuracy of the number you entered.',
  'Pošiljka nije pronađena. Proverite ispravnost unetog broja.',
]);
// The service's result codes: 0 is an answer, 1 a notice, 3 a refused credential.
const ANSWERED = 0;
const NOTICE = 1;
const REFUSED = 3;
const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });

/** Pošta Srbije tracks UPU S10 items: its own, ending RS, Post Express's among them. */
export function normalizePostaSrbijeNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Pošta Srbije tracks S10 item codes');
}

/** A JSON document the service sends as text inside its answer. */
function embedded(value: unknown, what: string): unknown {
  if (typeof value !== 'string' || value.length > POSTA_SRBIJE_MAX_BYTES) {
    throw new SchemaError(PROVIDER, `Pošta Srbije returned no ${what}`);
  }
  try { return JSON.parse(value); }
  catch (cause) { throw new SchemaError(PROVIDER, `Pošta Srbije returned invalid ${what}`, { cause }); }
}

interface Place { readonly location: string; readonly zone: string | null; readonly country?: string }

/**
 * Where an event happened. A Serbian office is its name, then its number,
 * which is its postcode. A foreign post's event is the postcode of its
 * office, when it gives one, and its country.
 */
function placeOf(value: unknown): Place {
  const place = clean(value, 120);
  const office = OFFICE.exec(place);
  if (office) {
    const location = [office[2]!, office[1]!, ...(NAMELESS_OFFICE.test(office[2]!) ? [ENGLISH_REGIONS.of('RS')] : [])].join(', ');
    return { location, zone: ZONE, country: 'RS' };
  }
  const foreign = FOREIGN.exec(place) ?? (EXCHANGE.test(place) ? ['', 'RS'] : null);
  if (foreign) {
    const code = countryCode(foreign[1]);
    if (!code) return { location: '', zone: null };
    const location = [foreign[2], ENGLISH_REGIONS.of(code) ?? code].filter(Boolean).join(', ');
    return { location, zone: code === 'RS' ? ZONE : countryTimeZone(code), country: code };
  }
  // Any other place keeps its name and its wall clock.
  return { location: NO_OFFICE.test(place) ? '' : place, zone: null };
}

/**
 * When an event happened: a wall clock without an offset. A Serbian office's
 * is on Belgrade's clock. A foreign post's event comes on its own country's
 * wall clock, as deliveries in the United States at morning hours show, so it
 * is dated on that country's clock when the country keeps one and otherwise
 * stays a local time.
 */
function clockOf(value: unknown, zone: string | null): Pick<CarrierEvent, 'time'> & { local_time?: string } {
  const match = CLOCK.exec(clean(value, 40));
  const wall = match?.[1];
  if (!wall || !DateTime.fromISO(wall, { zone: 'UTC' }).isValid) {
    throw new SchemaError(PROVIDER, 'Pošta Srbije returned an event without a valid time');
  }
  const placed = zone ? isoTime(wall, zone) : null;
  return placed ? { time: placed.iso } : { local_time: wall };
}

/** A scan's code: the service's normalized code, else its own; a scan can carry several. */
function codeOf(row: Record<string, unknown>): string {
  const raw = cleanScalar(row.ApiStatusSifra, 40) || cleanScalar(row.StatusSifra, 40);
  const parts = raw.toUpperCase().split(';').map(part => part.trim()).filter(Boolean);
  if (!parts.length || !parts.every(part => CODE.test(part))) {
    throw new SchemaError(PROVIDER, 'Pošta Srbije returned an event without a status code');
  }
  return parts.join(';');
}

interface Scan { readonly event: CarrierEvent; readonly returned: boolean; readonly weight: number | null; readonly signer: string; readonly country?: string }

function scanOf(row: unknown, number: string): Scan {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Pošta Srbije returned an invalid event');
  if (typeof row.PrijemniBroj !== 'string' || normalizeTrackingNumber(row.PrijemniBroj) !== number) {
    throw new SchemaError(PROVIDER, 'Pošta Srbije answered for a different item');
  }
  const code = codeOf(row);
  const place = placeOf(row.Mesto);
  const event: CarrierEvent = { ...clockOf(row.DatumKretanja, place.zone), description: clean(row.Status, 200) || code,
    provider_code: code, ...(place.location ? { location: place.location } : {}) };
  const weight = typeof row.Masa === 'number' && Number.isInteger(row.Masa) && row.Masa > 0 && row.Masa < 100_000 ? row.Masa : null;
  // Who signed for the item: a delivery's row names them.
  const signer = clean(row.Potpisnik, 100);
  return { event, returned: clean(row.Retur, 4).toUpperCase() === 'D', weight, signer: /\p{L}/u.test(signer) ? signer : '',
    ...(place.country ? { country: place.country } : {}) };
}

/** The history of an item the service answered for: its events, newest first. */
function historyOf(value: unknown, number: string): CarrierResult {
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'Pošta Srbije returned an invalid item');
  const rows = value.Kretanja ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Pošta Srbije returned an invalid item history');
  const scans: Scan[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const scan = scanOf(row, number);
    const identity = JSON.stringify(scan.event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    scans.push(scan);
  }
  if (!scans.length) throw new IndeterminateError(PROVIDER, 'Pošta Srbije returned the item without events', { reason: 'no_history' });

  for (const { event, returned } of scans) {
    const classified = postaSrbijeStage(event.provider_code!, event.description!);
    if (!classified) continue;
    // A delivery the service marks as a return reaches the sender.
    const stage: Stage = classified.stage === 'delivered' && returned ? 'returned' : classified.stage;
    Object.assign(event, { stage, stage_source: classified.source });
  }

  const newest = scans[0]!.event;
  const stage = newest.stage as Stage | undefined;
  // The counter weighs the item at acceptance, the oldest event.
  const weight = [...scans].reverse().find(scan => scan.weight !== null)?.weight;
  const events = scans.map(scan => scan.event);
  // After a return the sender signs.
  const signer = stage === 'delivered' ? scans[0]!.signer : '';
  // The Serbian office an item waits at is its pickup point. A delivered item was collected there when it waited there
  // last. A return's is the sender's.
  const waiting = scans.some(scan => scan.returned) ? undefined : stage === 'ready_for_pickup' ? scans[0]
    : stage === 'delivered' && lastMovement(events.slice(1)) === 'ready_for_pickup'
      ? scans.find(scan => scan.event.stage === 'ready_for_pickup') : undefined;
  const point = waiting?.country === 'RS' ? waiting.event.location ?? '' : '';
  // An item sent abroad reaches the recipient's country last: its post delivers the rest.
  const destination = number.endsWith('RS') ? scans.find(scan => scan.country && scan.country !== 'RS')?.country : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: newest.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time! }),
    expected_delivery: null,
    ...(stage === 'delivered' && newest.time ? { delivered_at: newest.time } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(weight ? { weight_kg: weight / 1000 } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/**
 * The tracking service's answer for one number. It wraps the result in an
 * envelope with a result code; the history and any notice come as JSON text.
 * Each event names the item's number, so the answer is bound to it.
 */
export function parsePostaSrbije(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizePostaSrbijeNumber(rawNumber);
  if (!isRecord(payload) || typeof payload.Rezultat !== 'number' || !Number.isInteger(payload.Rezultat)) {
    throw new SchemaError(PROVIDER, 'Pošta Srbije did not return a tracking result');
  }
  if (payload.Rezultat === ANSWERED) return historyOf(embedded(payload.StrOut, 'item history'), number);

  const result = embedded(payload.StrRezultat, 'notice');
  const notice = isRecord(result) ? clean(result.PorukaKorisnik, 300) || clean(result.Poruka, 300) : '';
  if (payload.Rezultat === NOTICE && NOT_FOUND.has(notice)) throw new NotFoundError(PROVIDER);
  if (payload.Rezultat === REFUSED) throw new ChallengeError(PROVIDER, 'Pošta Srbije refused the app credential');
  throw new IndeterminateError(PROVIDER, 'Pošta Srbije returned a notice instead of the item history');
}
