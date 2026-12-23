/**
 * A step a carrier records again within minutes, read once.
 * Every adapter's and provider's result goes through it before it leaves the package.
 */
import type { Stage } from '../../generated/catalog.js';
import { countryCode } from '../time/index.js';
import { isRecord } from '../types.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { clocks, reading } from './registration.js';

/** How long after a scan the same wording at the same place still repeats it. */
const REPEAT_MS = 10 * 60_000;

const text = (value: unknown): string => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';

/** A place as two copies of one scan are compared: case, accents, spacing and punctuation aside. */
export const comparablePlace = (value: unknown): string =>
  text(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The step a line writes before iMile's sentence, and writes anew as the parcel moves on: "In Transit, Your order has been
// shipped from 【…】." reads "Delivery, Your order has been shipped from 【…】." once the station has the parcel.
const IMILE_HEADING = /^\s*(?:received|in transit|delivery|delivered)\s*,\s*(?=(?:【[^】]*】\s*)?your order has\b)/i;

/** A wording as two copies of one scan are compared: case, spacing, a closing full stop and the heading of iMile's sentence aside. */
const sentence = (value: unknown): string => text(value).replace(IMILE_HEADING, '').replace(/[\s.。]+$/, '');

/** Whether two scans are iMile's one sentence at one place, each under a heading. */
export function sameImileSentence(left: Pick<CarrierEvent, 'description' | 'location'>, right: Pick<CarrierEvent, 'description' | 'location'>): boolean {
  return [left, right].every((scan) => IMILE_HEADING.test(scan.description ?? ''))
    && sentence(left.description) === sentence(right.description) && comparablePlace(left.location) === comparablePlace(right.location);
}

// Hermes in Germany records a hub's sort in two sentences at one second, as the lines that relay it list them. Its own
// tracking has one scan of it.
const AT_HUB = 'processed at hub', AT_HUB_AGAIN = 'shipment processed';
const AT_HUB_MS = 1000;

/** An answer that reads Hermes's sort at a hub once, in the sentence that names the hub. */
function withoutHubRepeats(result: CarrierResult): CarrierResult {
  const events: unknown[] = Array.isArray(result.events) ? result.events : [];
  const scans = events.map((event, index) => ({ index, wording: isRecord(event) ? sentence(event.description) : '' }));
  const hubs = scans.filter(({ wording }) => wording === AT_HUB), again = scans.filter(({ wording }) => wording === AT_HUB_AGAIN);
  if (!hubs.length || !again.length) return result;
  const at = clocks(events), listed = events as CarrierEvent[];
  const twin = new Map(again.flatMap(({ index }) => {
    const hub = hubs.find((scan) => at[index] !== null && at[scan.index] !== null && Math.abs(at[scan.index]! - at[index]!) <= AT_HUB_MS
      && comparablePlace(listed[scan.index]!.location) === comparablePlace(listed[index]!.location));
    return hub ? [[index, hub.index] as const] : [];
  }));
  if (!twin.size) return result;
  const kept = listed.filter((_, index) => !twin.has(index));
  // The headline's words are still a scan's.
  const headline = kept.some(({ description }) => description === result.last_status_text) ? undefined
    : [...twin].find(([index]) => listed[index]!.description === result.last_status_text)?.[1];
  return { ...result, ...(headline === undefined ? {} : { last_status_text: listed[headline]!.description! }), events: kept };
}

/**
 * A scan with an earlier scan's wording, place and stage, at most ten minutes after it, is left
 * out: a gateway that records one departure several times, or a failed attempt written once by
 * each of a carrier's systems, one of them with a closing full stop, is one step. A scan of
 * another stage between them keeps the repeat, as a second round after a failed attempt.
 * Provider results distinguish milestone codes, while a direct carrier can record a single step
 * under several internal codes. Hermes's two sentences for a hub's sort are one scan too.
 */
export function withoutRepeatedScans(answer: CarrierResult, { distinguishCodes = false } = {}): CarrierResult {
  const result = withoutHubRepeats(answer);
  const events: unknown[] = Array.isArray(result.events) ? result.events : [];
  if (events.length < 2) return result;
  const at = clocks(events);
  const read = events.map(reading);
  // Scans dated alike in the carrier's order (`tie_order`), so the first record of a step is the one kept.
  const tie = (index: number): number => { const event = events[index]; return isRecord(event) && typeof event.tie_order === 'number' ? event.tie_order : 0; };
  const order = events.flatMap((_, index) => at[index] === null ? [] : [index]).sort((left, right) => at[left]! - at[right]! || tie(left) - tie(right));
  // The newest kept scan of each wording, place and stage, and the stages of the scans kept since.
  const kept = new Map<string, { index: number; at: number; code: string; since: (Stage | null)[] }>();
  const repeats = new Set<number>();
  const addedCodes = new Map<number, string>();
  for (const index of order) {
    const event = events[index];
    const wording = isRecord(event) ? sentence(event.description) : '';
    const key = isRecord(event) && wording ? `${wording}\n${text(event.location)}\n${text(event.stage)}` : '';
    const earlier = key ? kept.get(key) : undefined;
    const code = distinguishCodes && isRecord(event) && typeof event.provider_code === 'string' ? event.provider_code : '';
    if (earlier && (!code || !earlier.code || code === earlier.code) && at[index]! - earlier.at <= REPEAT_MS && earlier.since.every(stage => stage === null || stage === read[index])) {
      if (!earlier.code && code) {
        earlier.code = code;
        addedCodes.set(earlier.index, code);
      }
      repeats.add(index);
      continue;
    }
    for (const scan of kept.values()) scan.since.push(read[index] ?? null);
    if (key) kept.set(key, { index, at: at[index]!, code, since: [] });
  }
  if (!repeats.size) return result;
  return { ...result, events: (events as CarrierEvent[]).flatMap((event, index) => {
    if (repeats.has(index)) return [];
    const code = addedCodes.get(index);
    return [code ? { ...event, provider_code: code } : event];
  }) };
}

const MINUTE_MS = 60_000;

/** Two places that name one: the same, one left out, or one that goes on after the other ("Town, ST" and "Town, ST, Town ST 00000"). */
const samePlace = (left: string, right: string): boolean => !left || !right || left === right
  || (left.length < right.length ? right.startsWith(`${left},`) : left.startsWith(`${right},`));

/**
 * One scan a provider's answer lists twice in one minute, from two of the networks it reads:
 * once to the minute and once to the second (YFH's scan at :00 and Cainiao's copy of it at :54).
 * The copy to the minute is left out, and the copy to the second stays, with the other's place
 * where it gives none. Both need the same wording apart from case and spacing, the same stage,
 * places that agree or one left out, codes that agree where both carry one, and a match unique
 * both ways. Scans of other words, stage or place in that minute stay, as do scans dated by day.
 */
export function withoutMinuteCopies(result: CarrierResult): CarrierResult {
  const events: unknown[] = Array.isArray(result.events) ? result.events : [];
  if (events.length < 2) return result;
  const at = clocks(events);
  const scans = events.map((event, index) => {
    const record = isRecord(event) ? event : {};
    return { index, at: at[index], wording: text(record.description), place: text(record.location), stage: text(record.stage),
      code: typeof record.provider_code === 'string' ? record.provider_code : '' };
  }).filter((scan) => scan.at !== null && scan.wording);
  const copies = (minute: typeof scans[number], second: typeof scans[number]) => minute.at! % MINUTE_MS === 0
    && second.at! % MINUTE_MS !== 0 && second.at! - (second.at! % MINUTE_MS) === minute.at
    && minute.wording === second.wording && minute.stage === second.stage && samePlace(minute.place, second.place)
    && (!minute.code || !second.code || minute.code === second.code);
  const merged = new Map<number, number>();
  for (const minute of scans) {
    const seconds = scans.filter((second) => copies(minute, second));
    if (seconds.length === 1 && scans.filter((other) => copies(other, seconds[0]!)).length === 1) merged.set(minute.index, seconds[0]!.index);
  }
  if (!merged.size) return result;
  const listed = events as CarrierEvent[];
  const minutes = new Map([...merged].map(([minute, second]) => [second, listed[minute]!]));
  return { ...result, events: listed.flatMap((event, index) => {
    if (merged.has(index)) return [];
    const minute = minutes.get(index);
    if (!minute) return [event];
    return [{ ...event, ...(minute.location && !event.location ? { location: minute.location } : {}),
      ...(minute.provider_code && !event.provider_code ? { provider_code: minute.provider_code } : {}) }];
  }) };
}

/** The parts of a place, each as `comparablePlace` reads it: "Example City,CA,00000,US". */
const placeParts = (value: unknown): string[] => text(value).split(',').map(comparablePlace).filter(Boolean);

/**
 * Whether a place is only the region or the country of another: "CA, US" beside "Example City,CA,00000,US",
 * or "CN" beside "Hangzhou".
 */
function widerPlace(wide: unknown, full: unknown): boolean {
  const [outer, inner] = [placeParts(wide), placeParts(full)];
  if (!outer.length || !inner.length) return false;
  if (outer.length < inner.length && outer.at(-1) === inner.at(-1) && outer.every((part) => inner.includes(part))) return true;
  const country = outer.length === 1 ? countryCode(outer[0]) : null;
  return country !== null && countryCode(inner.join(' ')) === null && [null, country].includes(inner.length > 1 ? countryCode(inner.at(-1)) : null);
}

/**
 * One scan an answer lists twice, once with its place and once without in the same minute
 * (Chronopost's delivery, to the second at the depot and again to the minute), or at the same
 * instant once at a town and once at only that town's region or country (CJ Packet's American
 * carrier). The copy that says less of the place is left out. Both need the same stage and the
 * same wording apart from case, spacing and a remark in brackets after the placed one's
 * ("Livraison effectuée (Colis remis contre signature)"), and a match unique both ways: a line
 * without a place beside two offices' scans could be either's, and stays. Two towns are two
 * scans, and a scan dated by day is never left out. `distinguishCodes` is as in
 * `withoutRepeatedScans`: a carrier can write one delivery under two codes (Omniva).
 */
export function withoutPlacelessCopies(result: CarrierResult, { distinguishCodes = false } = {}): CarrierResult {
  const events: unknown[] = Array.isArray(result.events) ? result.events : [];
  if (events.length < 2) return result;
  const at = clocks(events);
  const scans = events.map((event, index) => {
    const record = isRecord(event) ? event : {};
    return { index, at: at[index], minute: at[index] === null ? null : Math.floor(at[index]! / MINUTE_MS), wording: text(record.description),
      stage: text(record.stage), place: record.location, placed: comparablePlace(record.location) !== '',
      code: typeof record.provider_code === 'string' ? record.provider_code : '' };
  }).filter((scan) => scan.minute !== null && scan.wording);
  const copies = (bare: typeof scans[number], full: typeof scans[number]) => full.placed
    && (bare.placed ? bare.at === full.at && widerPlace(bare.place, full.place) : bare.minute === full.minute)
    && (bare.wording === full.wording || full.wording.startsWith(`${bare.wording} (`)) && bare.stage === full.stage
    && (!distinguishCodes || !bare.code || !full.code || bare.code === full.code);
  const merged = new Map<number, number>();
  for (const bare of scans) {
    const placed = scans.filter((full) => copies(bare, full));
    if (placed.length === 1 && scans.filter((other) => copies(other, placed[0]!)).length === 1) merged.set(placed[0]!.index, bare.index);
  }
  if (!merged.size) return result;
  const listed = events as CarrierEvent[];
  const left = new Set(merged.values());
  return { ...result, events: listed.flatMap((event, index) => {
    if (left.has(index)) return [];
    const code = merged.has(index) && !event.provider_code ? listed[merged.get(index)!]!.provider_code : undefined;
    return [code ? { ...event, provider_code: code } : event];
  }) };
}

const clockKey = (event: CarrierEvent): string => {
  if (typeof event.time === 'string') {
    const at = Date.parse(event.time);
    return Number.isFinite(at) ? `@${at}` : '';
  }
  return typeof event.local_time === 'string' ? event.local_time : '';
};

/**
 * One scan an answer lists twice at the same clock and place: in its short wording and in a
 * longer one that goes on after `separator` ("Colis non livré" and "Colis non livré : client
 * absent"). The short line is left out and the longer, more specific one stays. Codes must agree
 * where both lines carry one, unless `anyCode` says the source codes each line by its own words.
 * Separate scans, worded otherwise, stay; so do scans without a clock or a wording.
 */
export function withoutShortenedScans<T extends CarrierEvent>(events: readonly T[], separator: string, options: { anyCode?: boolean } = {}): T[] {
  const joint = separator.replace(/\s+/g, ' ').toLowerCase();
  const keyed = events.map((event) => ({ event, clock: clockKey(event), wording: text(event.description), place: text(event.location) }));
  const shortened = keyed.filter((scan) => scan.clock && scan.wording && keyed.some((other) => other !== scan
    && other.clock === scan.clock && other.place === scan.place && other.wording.startsWith(`${scan.wording}${joint}`)
    && (options.anyCode || !scan.event.provider_code || !other.event.provider_code || scan.event.provider_code === other.event.provider_code)));
  if (!shortened.length) return [...events];
  const left = new Set(shortened.map(({ event }) => event));
  return events.filter((event) => !left.has(event));
}
