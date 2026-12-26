import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { sinceLastRound } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { withoutShortenedScans } from '../../core/result/repeats.js';
import { uspsLabelled } from '../../core/result/uspsSentence.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { countryCode, countryTimeZone, firstOccurrence, usStateTimeZone, type ParsedTime } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/index.js';
import { unescapeHtmlQuotes } from '../../core/transport/text.js';
import { withoutGofoSupportLine } from '../gofo/support.js';
import { isRecord } from '../../core/types.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { mainZone, otherRegionZones } from '../../places/zones.js';
import { DHL_PAKET_ROW, DHL_PAKET_ZONE } from '../dhl/paket-rows.js';
import { hualeiLeftAt, hualeiRoundEstimate } from '../gzyl/usps-rows.js';
import { jcexPlace, OFFSET_PLACE, readerPlace, shownPlace } from './place.js';
import { isJcexGap, jcexEnglish, jcexStage } from './status.js';
import { subStatusWords, withoutPartnerMark } from './wording.js';
import { writtenRows } from './written.js';

export const PROVIDER = 'JCEX';
// A long history is a few dozen kilobytes.
export const JCEX_MAX_BYTES = 512 * 1024;
// JCZ or JCY, ten digits and DH, or JCZ, ten digits and IN, as JCEX prints its waybills, and its waybills of
// JCE and two letters or JCB, ten digits and YQ, and of JC, ten digits and JD.
const NUMBER = /^(?:JC(?:[YZ]\d{10}DH|Z\d{10}IN)|JC(?:E[A-Z]{2}|B)\d{10}YQ|JC\d{10}JD)$/;
// A JCZ waybill typed without its JCZ, which JCEX's tracker does not find.
const WITHOUT_PREFIX = /^\d{10}DH$/;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const OFFSET = /^[+-]\d{2}:\d{2}$/;
// JCEX works on Hangzhou's clock and writes its own rows on it; a row kept as
// a wall clock is read in it only to set aside future rows and its timeline.
const HOME_ZONE = 'Asia/Shanghai';
/** JCEX's code for its order notice, the order data it files under neither a country nor a place, and for a partner's label. */
const ORDER_NOTICE = 'InfoReceived';
const HOME_OFFSET = '+08:00';
// A US place as USPS writes it: "TOWN, ST 00000", or a facility naming its state before its kind.
const US_STATE = /,\s*([A-Z]{2})\b/;
const US_FACILITY_STATE = /\s([A-Z]{2})\s*(?:\(USPS\)|(?:(?:NETWORK|REGIONAL|INTERNATIONAL)\s+)?DISTRIBUTION\s+CENTER)(?:, US)?$/;
// A US place as JCEX writes the delivering partner's scans: the state and the country alone, "ST, US".
const US_STATE_ALONE = /^([A-Z]{2}),\s*US$/;
// A partner's place written state first, "ST,TOWN,00000", which reads as "ST, TOWN".
const US_STATE_FIRST = /^([A-Z]{2}),\s*([^,\s][^,]{2,})$/;
// Two lines' steps in the US on Beijing's clock, where other lines write "Flight arrived", "Import released" or "Clearance processing completed".
const HOME_CLOCK_STEP = /^(?:Flight arrival|Customs clearance has been completed|Shipment arrived at airport|Custom clearance completed)\.?$/i;
const CUSTOMS_CODE = /^InTransit_Customs/;
// Where other delivering partners say they left a parcel: "Delivered. Position: Front door", "Delivered - Left in a safe
// place", "Delivered, Your parcel has been left at a safe place (ATL)". "Position: Meet customer" is the recipient in person.
const LEFT = /^Delivered(?:\. Position: (?!Meet customer\b)| - Left (?:at|in) (?:an? )?|, Your parcel has been left (?:at|in) (?:an? )?)(\p{L}[\p{L} /()-]{2,60})\.?$/iu;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
// Once JCEX takes a parcel in, it writes a timeline up to the delivering partner: rows on one
// second of the minute, each a whole number of six minutes after the one before.
const TIMELINE_STEP_MS = 6 * 60_000;
const TIMELINE_ROWS = 3;
// How soon after the receipt its first rows come.
const TIMELINE_START_MS = 60_000;

/**
 * A JCEX waybill number, its JCZ restored when ten digits and DH come without it; anything else
 * is a number its tracker is not asked for.
 */
export function normalizeJcexNumber(raw: string): string {
  const typed = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  const number = WITHOUT_PREFIX.test(typed) ? `JCZ${typed}` : typed;
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'JCEX waybill numbers are JCZ or JCY, ten digits and DH, JCZ, ten digits and IN, JCE and two letters or JCB, ten digits and YQ, or JC, ten digits and JD');
  return number;
}

/** An optional text field; an object or array is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `JCEX returned an invalid ${key}`);
  return cleanScalar(value, maxLength);
}

/** The US state and the offset JCEX writes after a delivering partner's place ("TOWN;ST;00000;-05:00"). */
interface WrittenPlace {
  readonly state: string;
  readonly offset: string;
}

function writtenPlace(location: string): WrittenPlace | null {
  const written = OFFSET_PLACE.exec(location);
  return written ? { state: written[2]!, offset: written[4]! } : null;
}

/**
 * The zone a row's place keeps. A bare country code is the place, even when
 * the row's country is another: JCEX files its Hong Kong hub's rows under the
 * destination with the destination's offset. A US place settles a zone
 * through its state, written after its town or before it, and so does a place
 * written with its offset, or a state's code alone on a row filed under the US:
 * "NE" is Nebraska there, not Niger.
 */
function placeZone(location: string, country: string, written: WrittenPlace | null): string | null {
  if (written) return usStateTimeZone(written.state);
  if (country === 'US' && /^[A-Z]{2}$/.test(location) && usStateTimeZone(location)) return usStateTimeZone(location);
  const place = /^[A-Z]{2}$/.test(location) && countryCode(location) ? location : country;
  if (place !== 'US') return countryTimeZone(place);
  if (place === location) return null;
  const first = US_STATE_FIRST.exec(location)?.[1];
  if (first && usStateTimeZone(first)) return usStateTimeZone(first);
  return usStateTimeZone((US_STATE_ALONE.exec(location) ?? US_FACILITY_STATE.exec(location) ?? US_STATE.exec(location))?.[1]);
}

/** A wall clock's instant under an offset, when the offset reads it back unchanged. */
function labelledTime(local: string, label: string): ParsedTime | null {
  if (!OFFSET.test(label)) return null;
  const placed = DateTime.fromISO(`${local}${label}`, { setZone: true });
  if (!placed.isValid || placed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) return null;
  return { iso: placed.toISO({ suppressMilliseconds: true }), timestamp: placed.toMillis() };
}

/**
 * DHL Paket's notice of the sender's data and its other rows of `DHL_PAKET_ROW`, filed under neither a country nor a place:
 * JCEX writes China's offset over DHL's digits, which are Germany's (`carriers/dhl/paket-rows.ts`).
 */
function dhlTime(row: Row): ParsedTime | null {
  if (row.country || row.location || !DHL_PAKET_ROW.test(row.description)) return null;
  const placed = firstOccurrence(DateTime.fromISO(row.local, { zone: DHL_PAKET_ZONE }));
  return { iso: placed.toISO({ suppressMilliseconds: true })!, timestamp: placed.toMillis() };
}

/** A wall clock's instant under an offset, when that is the offset the zone keeps at that time. */
function keptTime(local: string, label: string | undefined, zone: string | null): ParsedTime | null {
  const time = zone && label ? labelledTime(local, label) : null;
  if (!zone || !time) return null;
  return DateTime.fromMillis(time.timestamp, { zone }).offset === DateTime.fromISO(time.iso, { setZone: true }).offset ? time : null;
}

/**
 * A wall clock's instant under the offset written after its place, when the
 * state keeps it at that time on its main clock or another of its own (East
 * Tennessee's Eastern time), else under the row's `timeZone`, when that is the
 * offset the row's place keeps at that time. Other rows keep their wall
 * clocks: an offset the place does not have is someone else's clock, and a
 * place without one clock does not say which offset is its own.
 */
function placedTime(local: string, label: string, location: string, country: string, written: WrittenPlace | null): ParsedTime | null {
  const zone = placeZone(location, country, written);
  const stated = written ? [zone, ...otherRegionZones('US', written.state)].map((own) => keptTime(local, written.offset, own)).find(Boolean) : null;
  return stated ?? keptTime(local, label, zone);
}

/** A row as JCEX lists it, before its clock is settled. */
interface Row {
  readonly index: number;
  readonly description: string;
  /** Who signed, where the partner's field names someone. */
  readonly signer: string;
  /** Its place without the postcode, and as it is shown. */
  readonly location: string;
  readonly shown: string;
  /** The state and offset written after its place, which `location` reads as a place. */
  readonly written: WrittenPlace | null;
  readonly country: string;
  readonly code: string;
  readonly label: string;
  /** Its wall clock. */
  readonly local: string;
  /** Its wall clock's instant on Beijing's clock. */
  readonly home: number;
}

/**
 * A partner's field JCEX leaves at the end of a delivery's wording, as it received it: "Delivered -track_signperson:OK".
 */
const SIGNER_FIELD = /\s*-track_signperson:(.*)$/su;
// What the field holds when it names nobody.
const NO_SIGNER = /^(?:ok|n\/?a|null|none|signed|(?:已)?签收)$/i;

/** Who signed, as the partner's field after a wording names them; nothing for a mark such as "OK". */
function signerOf(raw: string): string {
  const signer = cleanScalar(SIGNER_FIELD.exec(raw)?.[1], 120);
  const word = signer.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  return word && !NO_SIGNER.test(word) ? signer : '';
}

/**
 * A row's wording without the partner's field or mark after it, nor GOFO's support line, which GOFO's own page leaves out:
 * "Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at … -track_signperson:OK" is
 * "Delivered, Door/Yard.". A wording of nothing else keeps it. A sub-status in place of a wording reads as its words.
 */
function wordingOf(raw: string): string {
  return subStatusWords(withoutPartnerMark(withoutGofoSupportLine(raw.replace(SIGNER_FIELD, '') || raw)));
}

function rowOf(row: unknown, index: number): Row | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'JCEX returned an invalid scan');
  // The tracker escapes quotes and ampersands for HTML in its wordings and places ("scanned &amp; bagged").
  const raw = unescapeHtmlQuotes(text(row, 'eventDetailEn') || text(row, 'eventDetailCn'));
  const description = wordingOf(raw);
  if (!description) return null;
  const wall = WALL_CLOCK.exec(text(row, 'eventTime', 64));
  const local = wall ? `${wall[1]}T${wall[2]}` : '';
  const home = local ? firstOccurrence(DateTime.fromISO(local, { zone: HOME_ZONE })) : null;
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!home?.isValid || home.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) throw new SchemaError(PROVIDER, 'JCEX returned an invalid scan time');
  const location = unescapeHtmlQuotes(text(row, 'location', 200));
  const shown = shownPlace(location);
  return { index, description, signer: signerOf(raw), location: jcexPlace(shown), shown: readerPlace(shown, description), written: writtenPlace(location), country: text(row, 'countryCode', 8).toUpperCase(),
    code: text(row, 'platformEventCode', 64), label: text(row, 'timeZone', 16), local, home: home.toMillis() };
}

/**
 * JCEX can file a US partner's scan under another country: under its state's
 * code read as a country ("TOWN,IN", Indiana, under India and India's offset,
 * or "CA,TOWN,POSTCODE", California, under Canada), or under China at a place
 * it files under the US in its other rows. On a parcel to the US such a row is
 * in the US: its state settles its clock.
 */
function inTheUs(rows: readonly Row[], destination: string): Row[] {
  if (destination !== 'US') return [...rows];
  const places = new Set(rows.filter((row) => row.country === 'US').map((row) => row.location));
  return rows.map((row) => {
    const state = row.written || row.country === 'US' ? undefined
      : US_STATE.exec(row.location)?.[1] ?? US_STATE_FIRST.exec(row.location)?.[1];
    return state && usStateTimeZone(state) && (row.country === state || places.has(row.location)) ? { ...row, country: 'US' } : row;
  });
}

/**
 * JCEX lists a scan it relays from Yanwen or the delivering partner a second
 * time as its own row, on Beijing's wall clock under China's offset or the
 * destination's: a row whose wall clock, on Beijing's clock, is the instant
 * another row of the same code states under an offset other than China's.
 * A copy without a place can also be to the minute of a scan stated to the
 * second, under the scan's code or, without a code, in the words after the
 * partner's short status ("Delivered, Your parcel has been left …").
 * The copies are dropped, and the offsets they were dated from are the
 * relaying sources' own: every row under one keeps it, wherever its place.
 */
function relayedCopies(rows: readonly Row[]): { copies: Set<Row>; offsets: Set<string> } {
  const stated = new Map<string, Row[]>();
  const minutes = new Map<number, Row[]>();
  for (const row of rows) {
    const time = row.code && row.label !== HOME_OFFSET ? labelledTime(row.local, row.label) : null;
    if (!time) continue;
    const key = JSON.stringify([row.code, time.timestamp]);
    stated.set(key, [...(stated.get(key) ?? []), row]);
    const minute = Math.floor(time.timestamp / 60_000);
    minutes.set(minute, [...(minutes.get(minute) ?? []), row]);
  }
  const copies = new Set<Row>();
  const relayed = new Set<Row>();
  const repeats = (copy: Row, source: Row) => copy.code ? source.code === copy.code : source.description.endsWith(`, ${copy.description}`);
  for (const row of rows) {
    const exact = stated.get(JSON.stringify([row.code, row.home])) ?? [];
    const minute = !row.location && row.home % 60_000 === 0 ? (minutes.get(row.home / 60_000) ?? []).filter((source) => repeats(row, source)) : [];
    const sources = [...new Set([...exact, ...minute])].filter((other) => other !== row);
    if (!sources.length) continue;
    copies.add(row);
    sources.forEach((source) => relayed.add(source));
  }
  return { copies, offsets: new Set([...relayed].filter((row) => !copies.has(row)).map((row) => row.label)) };
}

/**
 * JCEX also lists a scan it relays on Beijing's clock a second time in its own
 * words, filed under the bare country code: a row on China's offset whose
 * place is `CN`, at the wall clock another row on China's offset states with
 * another place or none. Those copies go too, and the source's words stay.
 */
function rewordedCopies(rows: readonly Row[]): Set<Row> {
  const home = rows.filter((row) => row.label === HOME_OFFSET);
  const stated = new Set(home.filter((row) => row.location !== 'CN').map((row) => row.local));
  return new Set(home.filter((row) => row.location === 'CN' && stated.has(row.local)));
}

/** A row of a country's place, on the clock that place keeps. */
interface PlacedRow {
  readonly country: string;
  readonly local: string;
  readonly zone: string;
}

/** The zone a row is ordered on: its place's, or that of a US town named without its state, "Chicago, US". */
function orderZone(row: Row): string | null {
  const zone = placeZone(row.location, row.country, row.written);
  if (zone || row.country !== 'US' || !row.location || row.location === 'US') return zone;
  const place = locatePlace(row.location, { countries: ['US'] });
  return place?.country === 'US' && place.precision === 'city' ? placeTimeZone(place) : null;
}

/** The rows of a reply at a place with a clock of its own, oldest first by their wall clocks. */
function placedRows(rows: readonly Row[]): PlacedRow[] {
  return rows.flatMap((row) => {
    const zone = row.country && row.location && !/^[A-Z]{2}$/.test(row.location) ? orderZone(row) : null;
    return zone ? [{ country: row.country, local: row.local, zone }] : [];
  }).sort((a, b) => (a.local < b.local ? -1 : a.local > b.local ? 1 : 0));
}

/**
 * The clock of a row whose own place names none: that of the reply's last place in the country before it, by their
 * wall clocks, or of the first one after it. A country of several clocks, such as the United States, does not say which
 * is the row's. Where the reply names no other place there, a US row takes the clock most of the country lives on.
 * A notice filed before any of them is written before the parcel lands, on no clock of that country.
 */
function nearbyZone(row: Row, placed: readonly PlacedRow[]): string | null {
  const there = placed.filter(({ country }) => country === row.country);
  const before = there.filter(({ local }) => local <= row.local).at(-1);
  if (before || row.code === ORDER_NOTICE) return before?.zone ?? null;
  return there[0]?.zone ?? (row.country === 'US' ? mainZone('US') : null);
}

/**
 * The rows JCEX files under the United States that China's offset dates. JCEX
 * writes that offset over most rows it lists there, and most of them are on
 * their place's own clock: USPS's sentences state the row's own digits at the
 * facility, and JCEX first lists its flight, customs and warehouse steps just
 * after the place's clock passes them, not thirteen hours later. Those keep
 * their wall clocks. JCEX lists others hours before their place's clock comes
 * to them, and only those are on Beijing's: the rows of a delivering partner
 * that writes its places state first, and the landing and the release as two
 * lines word them, with the customs steps beside them at the same place. The
 * partner's label, under the order data's code, comes on its state's clock with
 * that offset, and a place written with its offset keeps that offset.
 */
function homeClockRows(rows: readonly Row[]): Set<Row> {
  const inTheCountry = (location: string) => !/^[A-Z]{2}$/.test(location) || Boolean(usStateTimeZone(location));
  const scans = rows.filter((row) => row.country === 'US' && row.code !== ORDER_NOTICE && !row.written && row.location);
  const partner = scans.some((row) => usStateTimeZone(US_STATE_FIRST.exec(row.location)?.[1]));
  const labelled = scans.filter((row) => row.label === HOME_OFFSET);
  const steps = labelled.filter((row) => HOME_CLOCK_STEP.test(row.description));
  const places = new Set(steps.map((row) => row.location));
  return new Set(labelled.filter((row) => steps.includes(row) || (places.has(row.location) && CUSTOMS_CODE.test(row.code))
    || (partner && row.location !== 'US' && inTheCountry(row.location))));
}

/**
 * The rows a US delivering partner writes on one clock, which JCEX lists under
 * its offset: rows at a place of their own in the US, under one offset that
 * some of their places keep and others do not. When the reply lists them
 * newest first on that offset, and their places' own clocks would put a row
 * after one listed above it, as a departure from Nevada after the arrival in
 * New Jersey listed above it, the offset is the partner's clock for all of
 * them, a town without its state too.
 */
function partnerClockRows(rows: readonly Row[]): Set<Row> {
  const byLabel = new Map<string, Row[]>();
  for (const row of rows) {
    const foreign = /^[A-Z]{2}$/.test(row.location) && !usStateTimeZone(row.location);
    if (row.country !== 'US' || row.written || !row.location || foreign || !OFFSET.test(row.label)) continue;
    byLabel.set(row.label, [...(byLabel.get(row.label) ?? []), row]);
  }
  const partner = new Set<Row>();
  for (const [label, listed] of byLabel) {
    const labelled = listed.map((row) => labelledTime(row.local, label)?.timestamp ?? NaN);
    const zoned = listed.flatMap((row) => {
      const zone = placeZone(row.location, row.country, row.written);
      return zone ? [{ row, zone }] : [];
    });
    if (!zoned.some(({ row, zone }) => keptTime(row.local, label, zone))) continue;
    const own = zoned.map(({ row, zone }) => firstOccurrence(DateTime.fromISO(row.local, { zone })).toMillis());
    const newestFirst = labelled.every((at, index) => index === 0 || at <= labelled[index - 1]!);
    if (newestFirst && own.some((at, index) => index > 0 && at > own[index - 1]!)) listed.forEach((row) => partner.add(row));
  }
  return partner;
}

/**
 * A row's clock. A row filed under neither a country nor a place is JCEX's
 * own order data, on Beijing's clock whatever offset it carries, but for a
 * scan without a code or a country under the offset the destination keeps
 * then: the delivering partner's own, as Česká pošta's, on that clock, and for
 * DHL Paket's notice, on Germany's (`dhlTime`). A row under
 * a relaying source's offset keeps it, and so does a row of a partner's one
 * clock and a US row on Beijing's clock. Others take their instant where their
 * place settles it, else keep their wall clock.
 */
function clockOf(row: Row, offsets: ReadonlySet<string>, placed: readonly PlacedRow[], partner: ReadonlySet<Row>,
  home: ReadonlySet<Row>, destination: string): { clock: { time: string } | { local_time: string }; at: number; order: number } {
  const delivering = row.country || row.code ? null : keptTime(row.local, row.label, countryTimeZone(destination));
  const time = dhlTime(row) ?? delivering ?? (!row.country && !row.location ? labelledTime(row.local, HOME_OFFSET)
    : offsets.has(row.label) || partner.has(row) || home.has(row) ? labelledTime(row.local, row.label)
      : placedTime(row.local, row.label, row.location, row.country, row.written));
  if (time) return { clock: { time: time.iso }, at: time.timestamp, order: time.timestamp };
  // A wall clock is ordered on its place's clock where the place keeps one, and a row filed under its country alone,
  // or at a US place without a clock of its own, on the clock of the reply's place there before it: an import clearance
  // after a landing in California is not ordered on China's clock, before the landing.
  const own = !row.location || row.location === row.country || row.country === 'US';
  const zone = orderZone(row) ?? (own ? nearbyZone(row, placed) : null);
  const ordered = zone ? firstOccurrence(DateTime.fromISO(row.local, { zone })) : null;
  return { clock: { local_time: row.local }, at: row.home, order: ordered?.isValid ? ordered.toMillis() : row.home };
}

function stageOf(code: string, description: string): { stage: Stage; source: string } | undefined {
  const wording = normalizeStatusWording(description);
  if (isJcexGap(code || null, wording)) return undefined;
  const mapped = jcexStage(code || null, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'pending');
  return worded.source === 'none' ? undefined : { stage: worded.stage, source: worded.source };
}

function projectRow(row: Row, offsets: ReadonlySet<string>, placed: readonly PlacedRow[], partner: ReadonlySet<Row>,
  home: ReadonlySet<Row>, destination: string): { at: number; order: number; index: number; row: Row; event: CarrierEvent } {
  const { clock, at, order } = clockOf(row, offsets, placed, partner, home, destination);
  const staged = stageOf(row.code, row.description);
  const event: CarrierEvent = {
    ...clock,
    description: jcexEnglish(row.description) ?? row.description,
    // A state's code alone is shown with its country: "CO" also names Colombia.
    ...(row.shown ? { location: row.country === 'US' && /^[A-Z]{2}$/.test(row.shown) && usStateTimeZone(row.shown) ? `${row.shown}, US` : row.shown } : {}),
    ...(row.code ? { provider_code: row.code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { at, order, index: row.index, row, event };
}

/**
 * The instants of the timeline JCEX writes: three or more instants on one
 * second of the minute other than :00, each a whole number of six minutes
 * after the one before. They come in a row, or start within a minute after
 * the receipt, when the scans that follow can fall between them.
 */
function timeline(instants: readonly number[]): Set<number> {
  const sorted = [...new Set(instants)].sort((a, b) => a - b);
  const written = new Set<number>();
  const add = (run: readonly number[]) => { if (run.length >= TIMELINE_ROWS) run.forEach((at) => written.add(at)); };
  let run: number[] = [];
  for (const at of sorted) {
    const last = run.at(-1);
    if (last !== undefined && (at - last) % TIMELINE_STEP_MS === 0) {
      run.push(at);
      continue;
    }
    add(run);
    run = at % 60_000 ? [at] : [];
  }
  add(run);
  sorted.forEach((start, index) => {
    const receipt = index > 0 && start - sorted[index - 1]! < TIMELINE_START_MS;
    if (receipt && start % 60_000) add(sorted.slice(index).filter((at) => (at - start) % TIMELINE_STEP_MS === 0));
  });
  return written;
}

/** The one shipment of a reply that is for the number asked. */
function shipmentFor(data: unknown, number: string): Record<string, unknown> {
  if (!Array.isArray(data) || !data.every(isRecord)) throw new SchemaError(PROVIDER, 'JCEX returned invalid shipments');
  const matching = data.filter((entry) => normalizeTrackingNumber(text(entry, 'number', 64)) === number);
  if (matching.length !== 1) throw new IndeterminateError(PROVIDER, 'JCEX did not answer for the number once');
  const content = matching[0]!.content;
  // A number JCEX does not hold comes back without a shipment.
  if (content === null) throw new NotFoundError(PROVIDER);
  if (!isRecord(content)) throw new SchemaError(PROVIDER, 'JCEX returned a shipment without its content');
  return content;
}

/**
 * A partner's scan JCEX lists again to the minute with the offset of its place written after it: the row to the second,
 * the same words at the same place, takes that offset, as its own can be China's.
 */
function withWrittenOffsets(rows: readonly Row[]): Row[] {
  const key = (row: Row) => JSON.stringify([row.local.slice(0, 16), row.code, row.description, row.location]);
  const written = new Map(rows.filter((row) => row.written && row.local.endsWith(':00')).map((row) => [key(row), row.written]));
  return rows.map((row) => (row.written || row.country !== 'US' ? row : { ...row, written: written.get(key(row)) ?? null }));
}

/**
 * A partner's scan JCEX lists again to the minute, by its digits or its instant, at the same place with or without its
 * postcode or its country and in the same label, whatever sentence follows it ("USPS Awaiting Item, Shipping Label
 * Created" is that label's as well): the row to the second stays.
 */
function withoutMinuteCopies<T extends { row: Row; event: CarrierEvent }>(scans: readonly T[]): T[] {
  const label = ({ row, event }: T) => (uspsLabelled(row.description, row.location)?.description ?? event.description!)
    .replace(/^USPS Awaiting Item, /i, '').trim().toLowerCase();
  const place = ({ row }: T) => row.location.replace(/(?:, ?US|,? ?\d{5}(?:-\d{4})?)+$/, '').toLowerCase();
  const keys = (scan: T) => [scan.row.local.slice(0, 16), ...(scan.event.time ? [Math.floor(Date.parse(scan.event.time) / 60_000)] : [])]
    .map((clock) => JSON.stringify([clock, label(scan), place(scan)]));
  const listed = new Set(scans.filter(({ row }) => !row.local.endsWith(':00')).flatMap(keys));
  return scans.filter((scan) => {
    if (!scan.row.local.endsWith(':00')) return true;
    const read = keys(scan);
    if (read.some((key) => listed.has(key))) return false;
    read.forEach((key) => listed.add(key));
    return true;
  });
}

/** A scan JCEX lists at a town and again at the country alone, on one wall clock in the same words: the row at the town stays. */
function withoutCountryCopies<T extends { row: Row }>(scans: readonly T[]): T[] {
  const key = ({ row }: T) => JSON.stringify([row.local, row.code, row.description, row.country]);
  const alone = ({ row }: T) => row.location !== '' && row.location === row.country;
  const placed = new Set(scans.filter((scan) => scan.row.location && !alone(scan)).map(key));
  return scans.filter((scan) => !alone(scan) || !placed.has(key(scan)));
}

// The places JCEX puts before a wording it lists again: "【,SHEN ZHE】, 【SHEN ZHEN】, 深圳市, 邮件到达处理中心【深圳市】".
const COPIED_PLACES = /^(?:【[^】]*】, ?)+/u;

/** A scan JCEX lists again, up to five times, with places before the same words, often under a wrong place: the row without them stays. */
function withoutPlacedCopies(rows: readonly Row[]): Row[] {
  const key = (row: Row, description: string) => JSON.stringify([row.local, row.code, description]);
  const listed = new Set(rows.map((row) => key(row, row.description)));
  return rows.filter((row) => !COPIED_PLACES.test(row.description) || !listed.has(key(row, row.description.replace(COPIED_PLACES, ''))));
}

/** The stages that show the parcel has moved. */
const MOVED = new Set<Stage>(['accepted', 'in_transit', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered', 'returned']);

/**
 * The reply of `POST /api/track/tracking`, the lookup track.jcex.com makes:
 * one entry per number asked, its shipment under `content` with JCEX's
 * waybill and order numbers, its status and its scans, mostly newest first.
 * An unknown number comes back with no shipment or with one without either number; a waybill JCEX has
 * printed but not scanned has them and no scans. The shipment's reference and
 * its other numbers are not read.
 */
export function parseJcex(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeJcexNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'JCEX returned an invalid envelope');
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, 'JCEX did not complete the lookup');
  const shipment = shipmentFor(payload.data, number);
  const own = [text(shipment, 'waybillNumber', 64), text(shipment, 'orderNumber', 64)].filter(Boolean).map(normalizeTrackingNumber);
  const rows = shipment.trackDetails ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'JCEX returned an invalid history');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'JCEX returned an oversized history');
  if (!own.length) {
    if (rows.length || text(shipment, 'platformEventStatus', 32) !== 'NotFound') throw new SchemaError(PROVIDER, 'JCEX returned a shipment without its number');
    throw new NotFoundError(PROVIDER);
  }
  if (!own.includes(number)) throw new IndeterminateError(PROVIDER, 'JCEX answered for another shipment');

  const seen = new Set<string>();
  // JCEX can list its order notice twice at one second in two wordings ("Shipment order info received",
  // "The order information has been sent"): one notice, of which the first listed stays.
  const notices = new Set<string>();
  const destination = text(shipment, 'recipientCountryCode', 8).toUpperCase();
  const filed = withoutPlacedCopies(withWrittenOffsets(rows.map(rowOf).filter((row): row is Row => {
    const key = row && JSON.stringify([row.local, row.label, row.code, row.description, row.location, row.written?.offset]);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    if (row.code !== ORDER_NOTICE || row.location || row.country) return true;
    const notice = JSON.stringify([row.local, row.label]);
    if (notices.has(notice)) return false;
    notices.add(notice);
    return true;
  })));
  // A row `inTheUs` files in the US from a country on China's offset carries that country's own.
  const listed = inTheUs(filed, destination);
  const home = homeClockRows(listed.filter((row, index) => row.country === filed[index]!.country
    || !keptTime(row.local, row.label, countryTimeZone(filed[index]!.country))));
  const { copies, offsets } = relayedCopies(listed);
  const reworded = rewordedCopies(listed);
  const placed = placedRows(listed.filter((row) => !home.has(row)));
  const scans = listed.filter((row) => !copies.has(row) && !reworded.has(row));
  const partner = partnerClockRows(scans);
  const projected = scans.map((row) => projectRow(row, offsets, placed, partner, home, destination));
  // Neither a row dated after the read nor a row JCEX writes, of its timeline or by a formula, is a scan.
  const written = timeline(projected.map(({ at }) => at));
  const formula = writtenRows(scans);
  const ahead = projected.filter(({ at, row }) => at > readAt || written.has(at) || formula.has(row));
  const planned = plannedEvents(ahead.map(({ event }) => plannedEvent(event)));
  // Rows come newest first, but JCEX puts its own milestone, such as the
  // handover to the delivering partner, on top: the rows are ordered by their
  // clocks, and rows at one time keep the reply's order. A delivering partner's scan can come
  // twice, in its short words and again with its sentence after " -> ": the fuller line stays,
  // whatever code JCEX gave each line's words.
  const sorted = projected.filter((scan) => !ahead.includes(scan)).sort((a, b) => b.order - a.order || a.index - b.index);
  const lines = withoutCountryCopies(withoutMinuteCopies(withoutShortenedScans(sorted.map((scan) => ({ ...scan.event, location: scan.row.location, scan })), ' -> ', { anyCode: true })
    .map(({ scan }) => scan)));
  const events = lines.map(({ event }) => event);
  // The rows written ahead are named, so that a provider's copies of them are not taken for scans.
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, 'JCEX has no scans for the waybill yet', ahead.length
      ? { reason: 'written_ahead', writtenAhead: [...new Set(ahead.map(({ event }) => event.time ?? event.local_time!))], plannedEvents: planned }
      : { reason: 'listed' });
  }

  // The delivering partner's receipts at its depots carry the pickup code long after JCEX took the parcel in, so the
  // code reads as transit; on the first scan, before anything moved the parcel, it is the receipt in China: the acceptance.
  const first = [...events].reverse().find((event) => event.stage && event.stage !== 'registered' && event.stage !== 'pending');
  if (first?.provider_code === 'InTransit_PickedUp' && first.stage === 'in_transit') first.stage = 'accepted';
  // A receipt read as an acceptance after the first scan that moved the parcel, such as a hub's
  // under the pickup code a day after the warehouse sent it out, is that hub's: in transit.
  const orderOf = new Map(sorted.map(({ event, order }) => [event, order]));
  const moved = Math.min(...events.filter((event) => event.stage && MOVED.has(event.stage as Stage)).map((event) => orderOf.get(event)!));
  for (const event of events) if (event.stage === 'accepted' && orderOf.get(event)! > moved) event.stage = 'in_transit';

  const newest = events[0]!;
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? lines.slice(0, sinceLastRound(events).length).find(({ row, event }) => row.signer && event.stage === 'delivered')?.row.signer : undefined;
  const wording = (stage === 'delivered' && current!.description) || '';
  const leftAt = hualeiLeftAt(wording) || (LEFT.exec(wording)?.[1] ?? '');
  // USPS promises an hour of the day its scan was made, on the place's clock; a row on China's can stand on another day.
  const round = newest.time?.endsWith(HOME_OFFSET) ? undefined : { ...newest, local_time: newest.time ?? newest.local_time };
  // The reply gives the recipient's town, province and postcode, not their name or street.
  const receiver = [...new Set(['recipientCity', 'recipientProvince', 'recipientPostCode'].map((key) => text(shipment, key, 120)))].filter(Boolean).join(', ');
  return {
    ...(number !== normalizeTrackingNumber(raw) ? { canonical_tracking_number: number } : {}),
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: hualeiRoundEstimate(round),
    ...(stage === 'delivered' && current!.time ? { delivered_at: current!.time } : {}),
    ...(/^[A-Z]{2}$/.test(destination) && countryCode(destination) ? { destination_country: destination } : {}),
    ...(receiver ? { receiver_address: receiver } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
    ...(ahead.length ? { written_ahead: [...new Set(ahead.map(({ event }) => event.time ?? event.local_time!))] } : {}),
    ...(planned.length ? { planned_events: planned } : {}),
  };
}
