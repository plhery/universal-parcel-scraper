import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { postaShqiptareStage } from './status.js';

export const PROVIDER = 'Posta Shqiptare';
// A long history is a few kilobytes.
export const POSTA_SHQIPTARE_MAX_BYTES = 256 * 1024;
const ZONE = 'Europe/Tirane';
const MAX_ROWS = 500;
// The tracker's wall clock, with no offset.
const WALL = "yyyy-MM-dd'T'HH:mm:ss";
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,7})?$/;
// The notices the tracker's page shows for a code it does not have.
const MISSING = new Set(['Pakoja nuk ekziston', 'package_not_found']);
// Between a scan's Albanian wording and the IPS event name in English that
// Posta Shqiptare's own scans add: "Pranim objekti nga klienti / Receive item from customer".
const HALVES = /^(.*?)\s*\/(?:\s+(.*))?$/;
// A delivery's wording, which can go on after a dash to name who took the item: "Dorëzuar - Emër Mbiemër".
const DELIVERY = /^(dorëzuar|dorezuar|objekti u dorëzua|objekti u dorezua)(?:\s*[-–:]\s*(.+))?$/i;
// An office of exchange receiving the item, which a foreign post's scan names by its country.
const EXCHANGE_ARRIVAL = /^Objekti u pranua n[eë] zyren e shk[eë]mbimit$/i;
// Albania's own office of exchange taking in an item from abroad.
const HOME_ARRIVAL = /^U pranua objekt nga jashte\b/i;
// The item leaving Albania, which Tirana's office of exchange scans after its own steps.
const SENT_ABROAD = /^Objekti u fut n[eë] thes dhe u d[eë]rgua jasht[eë]$/i;
// The scans a foreign post or the exchange of postal messages brings are written this far ahead of their place's clock.
const RELAYED_AHEAD_HOURS = 2;
// A courier's office can start with its postcode: "12345 SHEMBULL-GRC".
const POSTCODE = /^(\d{4,6})\s+(.*\p{L}.*)$/u;
const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });
const ALBANIAN_REGIONS = new Intl.DisplayNames(['sq'], { type: 'region' });
/** A name compared without case, accents or spacing differences. */
const nameKey = (name: string) => name.normalize('NFD').replace(/\p{Mn}/gu, '').toUpperCase().replace(/\s+/g, ' ').trim();
// The country names the tracker writes for a foreign post's scans, in Albanian ("Gjermani").
const ALBANIAN_COUNTRIES: ReadonlyMap<string, string> = new Map(
  Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)))
    .filter(code => countryCode(code) === code)
    .map(code => [nameKey(ALBANIAN_REGIONS.of(code) ?? code), code] as const),
);

/** Posta Shqiptare's tracker follows S10 item codes: its own, ending AL, and those other posts send to Albania. */
export function normalizePostaShqiptareNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Posta Shqiptare tracks S10 item codes');
}

/** A text field the reply may leave out or null; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Posta Shqiptare returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * The scan's wording as the page shows it, without an empty English half, the
 * words that stage it, and who took the item when a delivery names them.
 * `own` is true for Posta Shqiptare's own scans, the ones that add the IPS
 * event name in English, and `relayed` for those of the posts' messages, which
 * leave it empty after the slash. A courier's scan has no slash.
 */
function wordingOf(raw: string): { description: string; staged: string; signer: string; own: boolean; relayed: boolean } {
  const halves = HALVES.exec(raw);
  const albanian = halves ? halves[1]! : raw;
  const english = halves?.[2] ?? '';
  const delivery = DELIVERY.exec(albanian);
  const signer = clean(delivery?.[2], 120);
  const worded = (own: string) => (english ? `${own} / ${english}` : own);
  return { description: worded(albanian), staged: worded(delivery?.[1] ?? albanian),
    signer: /\p{L}/u.test(signer) ? signer : '', own: Boolean(english), relayed: Boolean(halves) && !english };
}

/** The country a foreign post's scan names in Albanian. */
const countryOf = (office: string): string | null => ALBANIAN_COUNTRIES.get(nameKey(office)) ?? countryCode(office);

/** The scan's place: a foreign post's country by its English name, else the office as the tracker names it, its postcode last. */
function placeOf(office: string): string {
  const code = countryOf(office);
  if (code) return ENGLISH_REGIONS.of(code) ?? office;
  const postcode = POSTCODE.exec(office);
  return postcode ? `${postcode[2]}, ${postcode[1]}` : office;
}

/** The tracker's wall clock, checked digit by digit. */
function wallClock(raw: string): DateTime {
  const wall = WALL_CLOCK.exec(raw)?.[1] ?? '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so the clock must read back unchanged.
  const parsed = DateTime.fromISO(wall, { zone: 'UTC' });
  if (!wall || !parsed.isValid || parsed.toFormat(WALL) !== wall) {
    throw new SchemaError(PROVIDER, 'Posta Shqiptare returned an invalid scan time');
  }
  return parsed;
}

/**
 * When the scan happened. Posta Shqiptare's own scans are on Tirana's clock.
 * The scans of the posts' messages are two hours ahead of the clock of their
 * place, in summer and in winter: a delivery abroad beside the foreign post's
 * own, and Tirana's dispatch beside its scans of the same minutes. Nothing
 * shows the zone of a courier's clock, which stays as it is. Those two, and a
 * wall clock the clocks skip or repeat in Albania, have no offset.
 */
function clockOf(clock: DateTime, { own, ahead }: { own: boolean; ahead: boolean }): Pick<CarrierEvent, 'time'> & { local_time?: string } {
  const wall = (ahead ? clock.minus({ hours: RELAYED_AHEAD_HOURS }) : clock).toFormat(WALL);
  if (own && DateTime.fromISO(wall, { zone: ZONE }).getPossibleOffsets().length === 1) {
    const placed = isoTime(wall, ZONE);
    if (placed?.iso.startsWith(wall)) return { time: placed.iso };
  }
  return { local_time: wall };
}

type Row = ReturnType<typeof wordingOf> & { clock: DateTime; office: string };

function rowOf(row: unknown): Row {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Posta Shqiptare returned an invalid scan');
  const wording = wordingOf(text(row, 'description', 300));
  if (!wording.description) throw new SchemaError(PROVIDER, 'Posta Shqiptare returned a scan without wording');
  return { ...wording, clock: wallClock(text(row, 'date', 40)), office: text(row, 'office', 120) };
}

/**
 * Whether an item's relayed scans are written ahead of their clocks. An old
 * item's aren't: two hours less would send it abroad before Tirana's own scan
 * takes it out of the bag.
 */
function relayedAhead(rows: readonly Row[]): boolean {
  return !rows.some(sent => sent.relayed && SENT_ABROAD.test(sent.staged)
    && rows.some(own => own.own && own.clock <= sent.clock && own.clock > sent.clock.minus({ hours: RELAYED_AHEAD_HOURS })));
}

function scanOf(row: Row, ahead: boolean): { event: CarrierEvent; signer: string; entered: string | null } {
  const { description, staged: words, signer, own, relayed, office } = row;
  const clock = clockOf(row.clock, { own, ahead: relayed && ahead });
  const location = placeOf(office);
  const staged = postaShqiptareStage(words);
  const entered = own ? (HOME_ARRIVAL.test(words) ? 'AL' : null) : EXCHANGE_ARRIVAL.test(words) ? countryOf(office) : null;
  return { signer, entered, event: {
    ...clock,
    description,
    ...(location ? { location } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  } };
}

/**
 * The reply of the e-Posta tracker's `getTrackApi` for one item: its scans,
 * newest first, each with a wall clock, the wording and the office or the
 * foreign post's country. The reply does not repeat the number; the request's
 * address holds the whole of it. A code without scans gets an empty list,
 * which the page reports as having no events, and the page's own notices for
 * a missing item are read the same way.
 */
export function parsePostaShqiptare(payload: unknown, raw: string): CarrierResult {
  const issuer = normalizePostaShqiptareNumber(raw).slice(-2);
  if (typeof payload === 'string' && MISSING.has(payload.trim())) throw new NotFoundError(PROVIDER);
  if (!Array.isArray(payload)) throw new SchemaError(PROVIDER, 'Posta Shqiptare returned an invalid reply');
  if (!payload.length) throw new NotFoundError(PROVIDER);
  if (payload.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Posta Shqiptare returned an oversized history');

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const signers = new Map<CarrierEvent, string>();
  const entries = new Map<CarrierEvent, string>();
  const rows = payload.map(rowOf);
  const ahead = relayedAhead(rows);
  for (const row of rows) {
    const { event, signer, entered } = scanOf(row, ahead);
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    events.push(event);
    if (signer) signers.set(event, signer);
    if (entered && entered !== issuer) entries.set(event, entered);
  }
  // Newest first, as the page lists them; an oldest-first reply is turned round.
  const wall = (event: CarrierEvent) => (event.time ?? event.local_time) as string;
  if (wall(events[0]!).slice(0, 19) < wall(events.at(-1)!).slice(0, 19)) events.reverse();

  const latest = events[0]!;
  const scanned = events.find(event => event.stage);
  const stage = scanned?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? signers.get(scanned!) : undefined;
  // The country whose office of exchange took the item in last; the issuer's own is where it left from.
  const destination = events.map(event => entries.get(event)).find(Boolean);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: scanned!.stage_source! } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time }),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
