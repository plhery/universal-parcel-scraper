import { DateTime } from 'luxon';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { collectByDay } from '../../core/result/pickup.js';
import { comparablePlace } from '../../core/result/repeats.js';
import { canadaProvinceTimeZone, countryCode, countryTimeZone, explicitOffsetTime, isoTime, usZipState } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { airportTimeZone, locatePlace, placeTimeZone, splitRegionTownZone } from '../../places/index.js';
import { keepsZone, otherRegionZones, regionZone } from '../../places/zones.js';
import { canadaPostPackageStage, canadaPostScanStage, canadaPostStage, isKnownCanadaPostScan, PHOTO_CODE, RETURNED_TO_SENDER, SIGNATURE_CODES, statusForStage } from './status.js';

export function normalizeCanadaPostNumber(raw: string): string {
  const value = raw.toUpperCase().replace(/[\s.-]/g, '');
  // Mail arriving from abroad keeps the sending post's S10 number on Canada Post's tracker.
  if (!/^\d{11,24}$/.test(value) && !isValidS10TrackingNumber(value)) {
    throw new InvalidInputError('canada-post', 'Canada Post requires a parcel PIN, numeric reference or valid postal tracking number');
  }
  return value;
}

export function canadaPostLookupKind(number: string): 'pin' | 'dnc' | 'reference' {
  if (/^(?:\d{11,12}|\d{16}|[A-Z]{2}\d{9}[A-Z]{2})$/.test(number)) return 'pin';
  return /^\d{15}$/.test(number) ? 'dnc' : 'reference';
}

function sameNumber(value: unknown, requested: string): boolean {
  return typeof value === 'string' && value.trim().toUpperCase() === requested;
}

function checkError(item: JsonObject): void {
  if (!Object.hasOwn(item, 'error')) return;
  if (!isRecord(item.error) || typeof item.error.cd !== 'string' || !item.error.cd.trim()) throw new SchemaError('canada-post');
  // The same 004 envelope is used for unknown, not yet scanned and expired parcels.
  // It cannot distinguish a new reference from history that has been removed. The
  // reason marks that known code as an answer about the number, not an outage.
  throw new IndeterminateError('canada-post', 'Canada Post returned no usable parcel history',
    item.error.cd.trim() === '004' ? { reason: 'portal_not_found' } : {});
}

export function resolveCanadaPostPin(payload: unknown, requested: string, kind: 'dnc' | 'reference'): string {
  if (!Array.isArray(payload) || payload.length > 100 || !payload.every(isRecord)) throw new SchemaError('canada-post', 'Canada Post returned invalid alias results');
  if (!payload.length || payload.length > 1) throw new IndeterminateError('canada-post', 'Canada Post did not resolve one parcel for this reference');
  const item = payload[0]!;
  const bound = kind === 'dnc' ? sameNumber(item.dnc, requested)
    : sameNumber(item.refNbr1, requested) || sameNumber(item.refNbr2, requested);
  if (!bound) throw new SchemaError('canada-post', 'Canada Post returned another reference');
  checkError(item);
  if (typeof item.pin !== 'string') throw new SchemaError('canada-post', 'Canada Post omitted the parcel PIN');
  let pin: string;
  try { pin = normalizeCanadaPostNumber(item.pin.trim()); }
  catch (cause) { throw new SchemaError('canada-post', 'Canada Post returned an invalid parcel PIN', { cause }); }
  // Returned identities may trim/case-fold, but never gain stripped separators.
  if (!sameNumber(item.pin, pin) || canadaPostLookupKind(pin) !== 'pin') throw new SchemaError('canada-post', 'Canada Post returned an invalid parcel PIN');
  return pin;
}

function textField(item: JsonObject, key: string, limit: number): string {
  if (item[key] != null && typeof item[key] !== 'string') throw new SchemaError('canada-post', 'Canada Post returned an invalid text field');
  return clean(item[key], limit);
}

/** Who signed or the parcel is addressed to: words, not a link to a picture. */
function person(value: unknown): string {
  const name = clean(value, 200);
  return name.length <= 120 && /\p{L}/u.test(name) && !/^(?:https?:|data:|\/)/i.test(name) ? name : '';
}

/** A postcode or ZIP code as the reply gives it. */
function postcode(value: unknown): string {
  const code = clean(value, 40).toUpperCase();
  return /^(?=.*\d)[A-Z\d][A-Z\d -]{1,11}$/.test(code) ? code : '';
}

/** A delivery label that says no more than that. */
const PLAIN_DELIVERY = /^(?:item )?(?:successfully )?delivered\.?$/i;

function calendarDate(value: unknown): string | null {
  if (value != null && typeof value !== 'string') throw new SchemaError('canada-post', 'Canada Post returned an invalid date field');
  const raw = clean(value, 64);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = DateTime.fromISO(raw, { zone: 'UTC' });
  return parsed.isValid ? parsed.toISODate() : null;
}

// Exchange scans other posts report through the postal union: mailed,
// processed and left in the originating country, arrived abroad, customs, and
// arrived at the delivery office in the destination country.
const EXCHANGE_SCANS = new Set(['4000', '4100', '4202', '4310', '4311', '4330', '4400', '4450', '4600']);

/** "Expected delivery date updated". */
const DATE_NOTICE = '1200';

/**
 * The clock of a scan whose offset is not its own: one in another country, or
 * an exchange scan with no Canadian province. Canada Post labels them -05:00
 * or -04:00 with no regard to the place, and even varies the label within one
 * office: a Japanese posting at "12:33 -04:00" is 12:33 in Tokyo on Japan
 * Post's own page, a Korean one is on Korea Post's clock, a Montana delivery
 * office's "05:05 -05:00" is 05:05 MDT on USPS's page, and the Toronto
 * exchange office's "01:11 -05:00" fell in summer time (checked 2026-10-10).
 * Such a scan is read on its country's single clock, or on that of the town
 * an office of exchange names by its airport: Canada Post labels every such
 * office in the US with Central time's offset, where USPS's page has the same
 * digits on Pacific time in Los Angeles ("USLAXA") and on Eastern time in New
 * York ("USJFKA"). In the United States and Australia a postcode gives the
 * state, and the reply's destination the town, where the parcel is delivered.
 * A town named alone is on the clock of the place the gazetteer knows by it.
 * Elsewhere it keeps Canada Post's offset, the last guess: hours off, but the
 * reply keeps its instant. Null for a scan whose offset stands.
 *
 * The notice of a new delivery date is written in Ottawa just after midnight there, under the
 * offset of the parcel's place: at Richmond's label it came two hours after it was first read.
 */
function relayedClock(code: string, country: string, region: string, city: string, destination: Town | null, atDoor: boolean): { zone: string | null } | null {
  if (code === DATE_NOTICE) return { zone: 'America/Toronto' };
  // A delivery abroad can name no place, not even the country.
  if (atDoor && !country && !city && destination) return { zone: townZone(destination) };
  const abroad = country !== '' && country !== 'CA';
  if (!abroad && (!EXCHANGE_SCANS.has(code) || (country === 'CA' && region))) return null;
  return { zone: abroad ? countryTimeZone(country) ?? officeZone(country, city) ?? stateZone(country, city, destination, atDoor) ?? namedTownZone(country, city) : null };
}

/** The zone of a UPU office of exchange in a country of several clocks, by the airport its code names after the country's: "USLAXA". */
function officeZone(country: string, office: string): string | null {
  const [, home, airport] = /^([A-Z]{2})([A-Z]{3})[A-Z0-9]$/.exec(office) ?? [];
  const zone = home === country && airport ? airportTimeZone(airport) : null;
  return zone && keepsZone(country, zone) ? zone : null;
}

/** The zone of a town named with its country alone. */
function namedTownZone(country: string, city: string): string | null {
  const place = /^\p{L}{3}/u.test(city) && !OFFICE_CODE.test(city) ? locatePlace(city, { countries: [country] }) : null;
  return place?.precision === 'city' && place.country === country ? placeTimeZone(place) : null;
}

/** A town of the United States or Australia, with its state. */
interface Town { country: string; state: string; name: string }

// Australian postcodes by their first digit. The Capital Territory's share New South Wales's clock.
const AUSTRALIA_POSTCODE_STATES: Readonly<Record<string, string>> = {
  0: 'NT', 1: 'NSW', 2: 'NSW', 3: 'VIC', 4: 'QLD', 5: 'SA', 6: 'WA', 7: 'TAS', 8: 'VIC', 9: 'QLD',
};

/** The state of a scan whose place is a postcode of the United States or Australia. */
function postcodeState(country: string, city: string): string | null {
  if (country === 'US') return usZipState(city);
  return country === 'AU' && /^\d{4}$/.test(city) ? AUSTRALIA_POSTCODE_STATES[city[0]!] ?? null : null;
}

/**
 * The town a parcel for the United States or Australia goes to, as the reply names it: "EXAMPLE, MT, US", or
 * "EXAMPLE, AU", whose state the newest scan placed by a postcode gives. None for a parcel on its way back.
 */
function destinationTown(payload: JsonObject): Town | null {
  if (payload.returnedToSender === true || !Array.isArray(payload.events)) return null;
  const [, name, named, country] = /^(.+?)(?:, ([A-Z]{2,3}))?, (US|AU)$/.exec(clean(payload.addtnlDestInfo, 200).toUpperCase()) ?? [];
  if (!name || !country) return null;
  const state = named ?? payload.events.map(raw => isRecord(raw) && isRecord(raw.locationAddr) && raw.locationAddr.countryCd === country
    ? postcodeState(country, clean(raw.locationAddr.city, 160)) : null).find(Boolean);
  return state ? { country, state, name } : null;
}

/** The clock of a town: its state's, or in a state of two clocks the one places/ finds the town on. */
function townZone({ country, state, name }: Town): string | null {
  return otherRegionZones(country, state).length ? splitRegionTownZone(country, state, name) : regionZone(country, state);
}

/** The clock of a scan placed by its postcode, or in the country alone where the parcel is delivered. */
function stateZone(country: string, city: string, destination: Town | null, atDoor: boolean): string | null {
  const home = destination?.country === country ? destination : null;
  const state = postcodeState(country, city) ?? (atDoor && !city ? home?.state : null);
  return state ? townZone({ country, state, name: home?.state === state ? home.name : '' }) : null;
}

// A post's office by its code, its country's first: an office of exchange ("USLAXA"), or a posting office's letters or
// postcode ("LVRED", "PL91371").
const OFFICE_CODE = /^([A-Z]{2})(?:[A-Z]{3}[A-Z0-9]?|\d{4,7})$/;

/**
 * The town of a scan. Another post's scan can name its office by a code or a postcode alone: such a code gives the town
 * the gazetteer knows it by, with its country, else the country alone, and a postcode the scan's country. A town whose
 * name looks like a code ("INDORE" in India) stays.
 */
function scanTown(code: string, country: string, region: string, city: string): string {
  if (region || !city) return city;
  if (/^\d+$/.test(city)) return country;
  if (/^[A-Z]{2}$/i.test(city)) return countryCode(city) ?? city;
  const home = OFFICE_CODE.exec(city)?.[1] ?? '';
  // Without a country, only an exchange scan's code is one.
  if (!home || countryCode(home) !== home || (country ? country !== home : !EXCHANGE_SCANS.has(code))) return city;
  const place = locatePlace(city, { countries: [home] });
  if (place && comparablePlace(place.name) === comparablePlace(city)) return city;
  return place?.precision === 'city' && place.country === home ? `${place.name}, ${home}` : home;
}

// The clocks a province or territory keeps, its main one first: Alberta, Manitoba, the Maritimes and
// Yukon are each on one. Saskatchewan's towns on its borders keep Alberta's and Manitoba's. British Columbia's East Kootenays keep Alberta's clock, and Creston, Dawson
// Creek and Fort Nelson Mountain Standard Time. Elsewhere scans keep their labels.
const PROVINCE_CLOCKS: Readonly<Record<string, readonly string[]>> = {
  AB: ['America/Edmonton'], MB: ['America/Winnipeg'], NB: ['America/Moncton'], NS: ['America/Halifax'],
  PE: ['America/Halifax'], SK: ['America/Regina', 'America/Edmonton', 'America/Winnipeg'], YT: ['America/Whitehorse'],
  BC: ['America/Vancouver', 'America/Edmonton', 'America/Creston', 'America/Dawson_Creek', 'America/Fort_Nelson'],
};

/**
 * The instant of a scan in a province whose offset label holds on none of its clocks. Canada Post
 * labelled Winnipeg's scans -06:00 on 2026-10-30, while Manitoba was on -05:00, before it stayed on
 * -05:00 for good: the label put them after the moment they were first read, while Alberta's,
 * Ontario's and Québec's scans carried their own offsets. Saskatchewan's arrivals and departures come
 * labelled -07:00 in the same way, beside sorting scans on the -06:00 it keeps all year. It labels some of British Columbia's
 * sorting scans -05:00, which it shows hours after the instant that label gives, and others with
 * the -08:00 the province no longer keeps. The wall clock is read on the province's main clock. A
 * label that holds on one of its clocks, as in an hour a clock change repeats, stands. So does a UTC
 * label: British Columbia's pickup scans carry one, and on Vancouver's clock they would fall after
 * the moment they were first read and after the sorting scans that follow them.
 */
function provinceClock(local: string, offset: string, region: string): string | null {
  const zones = Object.hasOwn(PROVINCE_CLOCKS, region) ? PROVINCE_CLOCKS[region]! : [];
  const labelled = DateTime.fromISO(`${local}${offset}`, { setZone: true });
  if (!zones.length || !labelled.isValid || labelled.offset === 0) return null;
  if (zones.some(zone => labelled.setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm:ss") === local)) return null;
  return isoTime(local, zones[0]!)?.iso ?? null;
}

function eventClock(value: unknown, relayed: { zone: string | null } | null = null, province = ''): Record<string, string> {
  if (value == null) return {};
  if (!isRecord(value)) throw new SchemaError('canada-post', 'Canada Post returned an invalid scan clock');
  const date = textField(value, 'date', 32);
  const time = textField(value, 'time', 32);
  const offset = textField(value, 'zoneOffset', 16);
  const raw = [date, time, offset].filter(Boolean).join(' ');
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) {
    const local = `${date}T${time.length === 5 ? `${time}:00` : time}`;
    const placed = relayed?.zone ? isoTime(local, relayed.zone) : null;
    if (placed) return { time: placed.iso };
    if (/^(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/i.test(offset)) {
      const parsed = explicitOffsetTime(`${local}${offset}`);
      if (parsed) return { time: (province && provinceClock(local, offset, province)) || parsed.iso };
    } else if (!offset) {
      // UTC validates the calendar only; no timezone is attached to local digits.
      const parsed = DateTime.fromISO(local, { zone: 'UTC' });
      const valid = parsed.isValid ? parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
      if (valid) return { local_time: valid };
    }
  }
  return raw ? { provider_time_text: raw } : {};
}

/** The scan of an item leaving Canada: "International item being forwarded to destination country". */
const FORWARDED_ABROAD = '8901';

/**
 * The country an item goes to. The reply's destination ends with a province in Canada ("EXAMPLE, NL") and with a
 * country abroad ("EXAMPLE, AU", "EXAMPLE, MT, US"), and `canadianDest` tells the two apart. A letter abroad can come
 * with a flag that says Canada, so the scan that sent it abroad outweighs the flag.
 */
function destinationCountry(payload: JsonObject, rows: readonly Row[]): string | null {
  const place = clean(payload.addtnlDestInfo, 200).toUpperCase();
  const country = countryCode(/(?:^|, ?)([A-Z]{2})$/.exec(place)?.[1] ?? '');
  if (payload.canadianDest === false && country) return country;
  if (rows.some(row => row.event.provider_code === FORWARDED_ABROAD)) {
    return countryCode(rows.find(row => row.country && row.country !== 'CA')?.country ?? '') ?? (/^[A-Z]{2}$/.test(place) ? country : null);
  }
  return payload.canadianDest === true ? 'CA' : null;
}

/** The town the item goes to ("EXAMPLE, ON"), then its postcode. A reply can name the country alone. */
function recipientAddress(payload: JsonObject, postCd: string): string {
  const town = clean(payload.addtnlDestInfo, 120);
  return [/^\p{L}[^,]+, ?[A-Z]{2}/u.test(town) ? town : '', postCd].filter(Boolean).join(', ');
}

/** The scans of a return label: the tracking page then names whom the parcel returns to, and no sender. */
const RETURN_LABEL = new Set(['1303', '3002']);
/** "Return address", the heading of an account nobody named. */
const NO_ACCOUNT = /^(?:adresse de retour|return address)$/i;

/** The post office a scan says the parcel waits at, then its place. */
function postOffice(row: Row | undefined): string | null {
  return row?.office ? [row.office, row.event.location].filter(Boolean).join('\n') : null;
}

/** "Final Notice; Item will be returned to sender if not collected within 10 days": the last of those days. */
function lastDay(row: Row | undefined): string | null {
  const days = /\bif not collected within (\d{1,2}) days\b/i.exec(row?.event.description ?? '')?.[1];
  return days && row?.sourceDate ? DateTime.fromISO(row.sourceDate, { zone: 'UTC' }).plus({ days: Number(days) }).toISODate() : null;
}

interface Row {
  event: CarrierEvent;
  sourceDate: string | null;
  office: string;
  region: string;
  country: string;
}

/**
 * The zone of the office delivering the parcel: the province of its newest
 * out-for-delivery scan, when that scan's offset agrees with the province's
 * main clock. Several provinces span more than one zone.
 */
function deliveryZone(rows: readonly Row[]): string | null {
  const out = rows.find(row => row.event.stage === 'out_for_delivery');
  if (!out?.event.time || (out.country && out.country !== 'CA')) return null;
  const zone = canadaProvinceTimeZone(out.region);
  const shown = DateTime.fromISO(out.event.time, { setZone: true });
  return zone && shown.isValid && shown.offset === shown.setZone(zone).offset ? zone : null;
}

const WINDOW_CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

/**
 * The window the tracking page shows on the expected day, as wall clocks.
 * "End of day" says no more than the day itself.
 */
function deliveryWindow(window: unknown, day: string, zone: string | null, after: number | null) {
  if (!zone || !isRecord(window) || window.dlvryWindowEOD === true) return null;
  const start = clean(window.dlvryWindowStartTime, 16);
  const end = clean(window.dlvryWindowEndTime, 16);
  if (!WINDOW_CLOCK.test(start) || !WINDOW_CLOCK.test(end)) return null;
  const from = isoTime(`${day}T${start}`, zone);
  const to = isoTime(`${day}T${end}`, zone);
  if (!from || !to || from.timestamp >= to.timestamp || (after !== null && to.timestamp < after)) return null;
  return { expected_delivery: to.iso, expected_delivery_from: from.iso };
}

function returnStarted(text: string): boolean {
  if (/\b(?:will|may|might|would)\b.*\breturn(?:ed)?\b/i.test(text)) return false;
  return /\b(?:being returned|returning|en\s?route|in transit)\b.*\bsender\b|\breturned to (?:the )?sender\b/i.test(text);
}

export function parseCanadaPostTrackingResponse(payload: unknown, trackingNumber: string): CarrierResult {
  const number = normalizeCanadaPostNumber(trackingNumber);
  if (!isRecord(payload) || !sameNumber(payload.pin, number)) throw new SchemaError('canada-post', 'Canada Post returned another parcel or an invalid detail response');
  checkError(payload);
  const summary = textField(payload, 'status', 64);
  for (const flag of ['returnedToSender', 'returnPinIndicator', 'delivered']) {
    if (payload[flag] != null && typeof payload[flag] !== 'boolean') throw new SchemaError('canada-post', 'Canada Post returned an invalid parcel flag');
  }
  if (!Array.isArray(payload.events) || payload.events.length > 500) throw new SchemaError('canada-post', 'Canada Post returned invalid parcel history');
  if (!payload.events.length) throw new IndeterminateError('canada-post', 'Canada Post returned empty parcel history');
  const town = destinationTown(payload);
  const rows = payload.events.map(raw => {
    if (!isRecord(raw)) throw new SchemaError('canada-post', 'Canada Post returned an invalid scan');
    const code = textField(raw, 'cd', 40);
    const description = textField(raw, 'descEn', 500);
    const type = textField(raw, 'type', 64);
    if (!code || !/^[A-Za-z0-9_-]+$/.test(code) || !description) throw new SchemaError('canada-post', 'Canada Post returned an incomplete scan');
    if (raw.locationAddr != null && !isRecord(raw.locationAddr)) throw new SchemaError('canada-post', 'Canada Post returned an invalid scan location');
    const region = isRecord(raw.locationAddr) ? textField(raw.locationAddr, 'regionCd', 40) : '';
    const country = isRecord(raw.locationAddr) ? textField(raw.locationAddr, 'countryCd', 8).toUpperCase() : '';
    const city = isRecord(raw.locationAddr) ? textField(raw.locationAddr, 'city', 160) : '';
    const location = isRecord(raw.locationAddr)
      ? [scanTown(code, country, region, city), region, postcode(raw.locationAddr.postCd)].filter(Boolean).join(', ') : '';
    // The signature row can come without its type.
    const signature = type === 'Signature' || SIGNATURE_CODES.has(code);
    const stage = signature ? null : canadaPostScanStage(code, description) ?? canadaPostStage(description);
    const atDoor = code === '4600' || ['out_for_delivery', 'ready_for_pickup', 'failed_attempt', 'delivered'].includes(stage ?? '');
    const relayed = relayedClock(code, country, region, city, town, atDoor);
    const clock = eventClock(raw.datetime, relayed, relayed || (country && country !== 'CA') ? '' : region.toUpperCase());
    const event: CarrierEvent = { ...clock, description: stage === 'delivered' && PLAIN_DELIVERY.test(description) ? 'Delivered' : description,
      provider_code: code, ...(stage ? { stage } : {}), ...(location ? { location } : {}) };
    return { event, type, proof: signature || code === PHOTO_CODE, region, country, office: clean(raw.retailNmEn, 120), sourceDate: isRecord(raw.datetime) ? calendarDate(raw.datetime.date) : null,
      returnCue: returnStarted(description) || type === 'RtsLabelProc', guessed: relayed?.zone === null && 'time' in clock };
  });
  // Native detail history is newest first. Compare instants only when every
  // row resolves, and none only by a guess; an unresolved latest row must not
  // fall behind old scans, nor a guessed one behind a scan placed abroad.
  if (rows.every(row => row.event.time && !row.guessed)) rows.sort((a, b) => Date.parse(b.event.time!) - Date.parse(a.event.time!));
  // An acceptance once the parcel has moved on is a late pickup scan or an office down the line taking the item in
  // ("Item accepted" at the destination days after its arrival there), not the parcel going back to its start.
  let moved = false;
  for (const row of [...rows].reverse()) {
    const stage = row.event.stage as Stage | undefined;
    if (stage === 'accepted' && moved) row.event.stage = 'in_transit';
    if (stage && !['registered', 'accepted', 'exception'].includes(stage)) moved = true;
  }
  let returning = false;
  for (const row of [...rows].reverse()) {
    if (row.returnCue) returning = true;
    if (returning) {
      row.event.provider_leg = 'return';
      if (row.event.stage === 'delivered') { row.event.stage = 'returned'; row.event.original_description = row.event.description; row.event.description = RETURNED_TO_SENDER; }
      else if (row.event.stage) Object.assign(row.event, onReturnLeg(row.event.stage as Stage));
    }
  }
  const latest = rows[0]!;
  const staged = rows.flatMap(row => row.event.stage ?? []);
  const explicitReturn = latest.event.provider_leg === 'return';
  const currentReturn = explicitReturn || payload.returnedToSender === true;
  const summaryStage = canadaPostPackageStage(summary);
  const delivery = rows.find(row => row.event.stage === (currentReturn ? 'returned' : 'delivered'));
  const matchingDelivery = delivery?.event.time && latest.event.time === delivery.event.time
    && (latest === delivery || latest.proof) ? delivery : undefined;
  // The summary calls a parcel in transit as soon as its recipient has chosen a delivery preference, before Canada Post has it.
  const announced = summaryStage === 'in_transit' && staged.length > 0 && staged.every(stage => stage === 'registered');
  let current: Stage | null = (latest.event.stage as Stage | undefined) ?? (announced ? 'registered' : summaryStage);
  let snapshot: 'delivery' | 'return' | null = null;
  if (currentReturn && !explicitReturn) {
    // A summary flag can announce a return before a return scan exists. Its
    // timing cannot relabel an old outbound delivery as sender completion.
    current = 'exception';
    snapshot = 'return';
  } else if (summaryStage === 'delivered' && !currentReturn) {
    current = 'delivered';
    snapshot = matchingDelivery ? null : 'delivery';
  } else if (currentReturn && !latest.event.stage) {
    current = matchingDelivery ? 'returned' : summaryStage === 'delivered' ? null : summaryStage;
  }
  const seen = new Set<string>();
  const events = rows.map(row => row.event).filter(event => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  if (snapshot === 'delivery') events.unshift({ description: 'Delivered', stage: 'delivered', summary_snapshot: true });
  if (snapshot === 'return') events.unshift({ description: 'Return to sender', stage: 'exception', provider_leg: 'return', summary_snapshot: true });
  const estimate = payload.expectedDlvryDateTime;
  if (estimate != null && !isRecord(estimate)) throw new SchemaError('canada-post', 'Canada Post returned an invalid delivery estimate');
  const revised = isRecord(estimate) ? calendarDate(estimate.revisedDate) : null;
  const standard = isRecord(estimate) ? calendarDate(estimate.dlvryDate) : null;
  const actualDay = calendarDate(payload.actualDlvryDate);
  const deliveryTime = current === 'delivered' ? matchingDelivery?.event.time : undefined;
  // The reply gives the day on the scan's clock or in UTC, where an evening is already the next day.
  const deliveredAt = deliveryTime && (!actualDay || actualDay === deliveryTime.slice(0, 10)
    || actualDay === new Date(deliveryTime).toISOString().slice(0, 10)) ? deliveryTime : null;
  const candidate = isRecord(estimate) && clean(estimate.revisedDate, 64) ? revised : standard;
  const expected = !currentReturn && current !== 'delivered' && current !== 'returned' && current !== 'exception' && current !== 'failed_attempt' && current !== 'ready_for_pickup'
    && summary !== 'FullProgressAlert' && summary !== 'InTransitAlert' && isKnownCanadaPostScan(latest.event.provider_code!)
    && candidate && latest.sourceDate && candidate >= latest.sourceDate ? candidate : null;
  // The tracking page shows a window only while the parcel is accepted, moving or out for delivery.
  const window = expected && (summaryStage === 'accepted' || summaryStage === 'in_transit' || summaryStage === 'out_for_delivery')
    ? deliveryWindow(payload.expectedDlvryWindow, expected, deliveryZone(rows), latest.event.time ? Date.parse(latest.event.time) : null)
    : null;
  // The tracking page labels this "Sender": the business account that shipped the parcel.
  // On a return label it names nobody as the sender: the parcel goes back to that account.
  const returnLabel = rows.some(row => RETURN_LABEL.has(row.event.provider_code!));
  const sender = typeof payload.custNm === 'string' && !payload.custNm.includes('*') && /[\p{L}\d]/u.test(payload.custNm) && !NO_ACCOUNT.test(payload.custNm.trim()) ? clean(payload.custNm, 160) : '';
  // The page's "Service type", in English.
  const service = clean(payload.productNmEn, 80);
  // The signature row beside the delivery scan names who signed.
  const signer = current === 'delivered' || current === 'returned'
    ? payload.events.filter(isRecord).map(raw => person(raw.signatureNm)).find(Boolean) : undefined;
  const shipTo = isRecord(payload.shipToAddr) ? payload.shipToAddr : {};
  // What the sender booked: a signature, given at the post office when the parcel goes straight there.
  const booked = new Set(Array.isArray(payload.deliveryOptions) ? payload.deliveryOptions.filter(isRecord).map(option => cleanScalar(option.cd, 40)) : []);
  const signature = booked.has('SignatureOption') && !booked.has('DeliverToPo');
  const destination = destinationCountry(payload, rows);
  const waiting = rows.find(row => row.event.stage === 'ready_for_pickup');
  // The office of the current wait: a parcel sent on from it, or out on another round, left it.
  const later = rows.findIndex(row => row.event.stage && !['ready_for_pickup', 'delivered', 'exception'].includes(row.event.stage));
  const office = current === 'ready_for_pickup' || current === 'delivered'
    ? postOffice(rows.slice(0, later < 0 ? undefined : later).find(row => row.event.stage === 'ready_for_pickup' && row.office)) : null;
  const receiver = person(shipTo.name), address = currentReturn ? '' : recipientAddress(payload, postcode(shipTo.postCd));
  return { status: current ? statusForStage(current) : 'unknown', ...(current ? { current_stage: current } : {}),
    last_status_text: snapshot === 'return' ? 'Return to sender' : current === 'delivered' ? (snapshot ? 'Delivered' : delivery?.event.description ?? 'Delivered')
      : current === 'returned' ? RETURNED_TO_SENDER : latest.event.description,
    last_update: snapshot ? null : latest.event.time ?? null,
    ...(!snapshot && latest.event.local_time ? { last_update_local: latest.event.local_time } : {}),
    expected_delivery: window?.expected_delivery ?? expected,
    ...(window ? { expected_delivery_from: window.expected_delivery_from } : {}), ...(deliveredAt ? { delivered_at: deliveredAt } : {}), ...(returnLabel ? { sender_name: null } : sender ? { sender_name: sender } : {}),
    ...(service ? { service_name: service } : {}), ...(destination ? { destination_country: destination } : {}),
    ...(office ? { pickup_point: office } : {}), ...collectByDay(current ?? undefined, lastDay(waiting)),
    ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}),
    ...(signer ? { signed_by: signer } : {}), ...(signature ? { signature_required: true } : {}), events: events.slice(0, 100) };
}
