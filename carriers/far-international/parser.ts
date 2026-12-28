import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isFarPlaceholder } from './identity.js';
import { farStage } from './status.js';

export const PROVIDER = 'FAR International';
// A parcel's page is some twenty kilobytes.
export const FAR_MAX_BYTES = 1024 * 1024;

// FAR, two letters, ten digits and YQ, as the catalog's `far-international-1` rule reads them.
const NUMBER = /^FAR[A-Z]{2}\d{10}YQ$/;
const COLUMNS = '轨迹时间|轨迹地点|轨迹时区|轨迹描述';
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(:\d{2})?$/;
const OFFSET = /^(?:GMT|UTC) ?([+-])(\d{1,2})(?::?([0-5]\d))?$/i;
// The last-mile carrier's number, when it is not FAR's own.
const ONWARD = /^[A-Z0-9]{8,40}$/;
// A Chinese scan with its English translation: the English is kept.
const BILINGUAL = /^[^A-Za-z]*\p{Script=Han}[^A-Za-z]*?\s+([A-Za-z][^\p{Script=Han}]*)$/u;
// Who took a delivered parcel, as a delivery scan can name them.
const RECEIVER = /\s*[,;:.\-–]?\s*\b(?:(?:signed|received|collected|accepted)(?:\s+for)?\s+by|signatory|signature)\b.*$/i;
// The name in it. FedEx's "Signature Service not requested." after a parcel left at the door names nobody.
const SIGNER = /\b(?:(?:signed|received|collected|accepted)(?:\s+for)?\s+by\b|signatory\b|signature\s*:)\s*:?\s*(.*)$/i;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A FAR waybill number; anything else is not one its tracker answers. */
export function normalizeFarNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'FAR International waybills are FAR, two letters, ten digits and YQ');
  return number;
}

/** A scan's clock: an instant at the offset the tracker states, else the wall clock alone. */
function scanTime(clock: string, zone: string): Pick<CarrierEvent, 'time' | 'local_time'> {
  const parts = CLOCK.exec(clock);
  const local = parts && `${parts[1]}T${parts[2]}${parts[3] ?? ':00'}`;
  if (!local || !DateTime.fromISO(local, { zone: 'UTC' }).isValid) throw new SchemaError(PROVIDER, 'FAR International returned an invalid scan time');
  if (!zone) return { local_time: local };
  const offset = OFFSET.exec(zone);
  if (!offset || Number(offset[2]) > 14) throw new SchemaError(PROVIDER, 'FAR International returned an invalid scan zone');
  const time = explicitOffsetTime(`${local}${offset[1]}${offset[2]!.padStart(2, '0')}:${offset[3] ?? '00'}`)?.iso;
  if (!time) throw new SchemaError(PROVIDER, 'FAR International returned an invalid scan time');
  return { time };
}

// Buenos Aires's airport, where FAR's import steps in Argentina stand by its code alone: every other place names its country.
const BARE_AIRPORT = new Map([['EZE', 'EZE, AR']]);

// FAR's steps where the parcel lands: its import, and the hand-over to the last-mile carrier.
const LANDED = /^(?:Picked up by Customs clearance company|In clearance processing-import|Handover To Last Mile|Delivery to local carrier|Received by Last Mile Provider)$/i;

// InPost's depots in Britain, "【… SERVICE CENTRE】": the last mile of FAR's line there. That line's page leaves the zone
// of every scan empty and has them all on Beijing's clock, InPost's too: a delivery comes eight hours after the clock the
// driver's round is due at, and a scan shows hours before its digits come on British clocks.
const BRITISH_DEPOT = /\bSERVICE CENTRE\b/i;
const DEPOT_RECEIPT = /^We have your parcel\b/i;
const BEIJING = 'GMT+08:00';

/** "【San Francisco,CA,US】" as "San Francisco, CA, US"; a place of one letter is none. */
function place(text: string): string {
  const read = clean(text.replace(/[【】]/g, ''), 120).split(',').map((part) => part.trim()).filter(Boolean).join(', ').slice(0, 100);
  return isFarPlaceholder(read) ? '' : BARE_AIRPORT.get(read) ?? read;
}

/** InPost can name its depot again after its sentence, in brackets: "… at your delivery depot (SAMPLETON SERVICE CENTRE)". */
function withoutPlace(wording: string, location: string): string {
  const named = `(${location})`;
  return location && wording.toUpperCase().endsWith(named.toUpperCase()) ? wording.slice(0, -named.length).trim() || wording : wording;
}

/**
 * The page can list one scan twice for some days, with one clock under two offsets an hour apart, before it
 * keeps one of them. The copy whose offset more of the parcel's other scans state stays, else the first listed.
 */
function withoutZoneTwins(events: readonly CarrierEvent[]): CarrierEvent[] {
  const offset = (event: CarrierEvent) => event.time!.slice(19);
  const groups = new Map<string, CarrierEvent[]>();
  for (const event of events) {
    const key = event.time ? JSON.stringify([event.time.slice(0, 19), event.location, event.description]) : '';
    if (key) groups.set(key, [...groups.get(key) ?? [], event]);
  }
  const twins = [...groups.values()].filter((group) => group.length > 1);
  if (!twins.length) return [...events];
  const others = events.filter((event) => event.time && !twins.some((group) => group.includes(event)));
  const votes = (event: CarrierEvent) => others.filter((other) => offset(other) === offset(event)).length;
  const dropped = new Set(twins.flatMap((group) => {
    const kept = group.reduce((best, event) => votes(event) > votes(best) ? event : best);
    return group.filter((event) => event !== kept);
  }));
  return events.filter((event) => !dropped.has(event));
}

/**
 * The tracking page's result for one number: the waybill and last-mile
 * numbers, a status, and the scans with their clock, place, offset and
 * wording. A number the tracker has nothing for gets an empty list. Only the
 * entry that names the whole number asked is read.
 */
export function parseFar(html: string, raw: string): CarrierResult {
  const number = normalizeFarNumber(raw);
  const $ = load(html);
  const container = $('.search_resultcon');
  if (container.length !== 1) throw new SchemaError(PROVIDER, 'FAR International returned a page without its results');
  const entries = container.find('> ul > li').toArray();
  if (!entries.length) {
    if (/暂无内容/.test(container.text())) throw new NoHistoryError(PROVIDER);
    throw new SchemaError(PROVIDER, 'FAR International returned an empty result');
  }
  const bound = entries.filter((entry) => normalizeTrackingNumber(clean($(entry).find('> h4 > span').first().text(), 64)) === number);
  if (bound.length !== 1) throw new SchemaError(PROVIDER, 'FAR International did not answer for the waybill asked');
  const entry = $(bound[0]);
  const header = entry.find('.search_resultxlcon > h5 > span').toArray().map((cell) => clean($(cell).text(), 20)).join('|');
  if (header !== COLUMNS) throw new SchemaError(PROVIDER, 'FAR International changed its scan columns');
  const rows = entry.find('.search_resultxlcon > dl > dd').toArray();
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'FAR International returned an oversized history');

  const texts = rows.map((row) => $(row).children('span').toArray().map((cell) => $(cell).text()));
  const unzoned = texts.every((cells) => !clean(cells[2], 16)) && texts.some((cells) => BRITISH_DEPOT.test(cells[1] ?? '')) ? BEIJING : '';
  const seen = new Set<string>();
  const listed: CarrierEvent[] = [];
  const signers = new Map<CarrierEvent, string>();
  for (const cells of texts) {
    if (cells.length !== 4) throw new SchemaError(PROVIDER, 'FAR International returned an incomplete scan');
    const time = scanTime(clean(cells[0], 32), clean(cells[2], 16) || unzoned);
    const shown = clean(cells[3], 300);
    // A row without wording says nothing.
    if (!shown) continue;
    const location = place(cells[1]!);
    const wording = withoutPlace(BILINGUAL.exec(shown)?.[1]?.trim() || shown, location);
    const worded = farStage(wording);
    // Who took a delivery stays in its wording; the rest is staged again without them.
    const signer = worded?.stage === 'delivered' ? RECEIVER.exec(wording) : null;
    const bare = signer ? clean(wording.slice(0, signer.index), 300) : '';
    const staged = bare ? farStage(bare) ?? worded : worded;
    const description = wording;
    const key = JSON.stringify([time.time ?? time.local_time, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const event: CarrierEvent = { ...time, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    listed.push(event);
    const name = clean(signer && SIGNER.exec(wording)?.[1], 160);
    if (name) signers.set(event, name);
  }
  if (!listed.length) throw new NoHistoryError(PROVIDER);
  const events = withoutZoneTwins(listed);

  // The page lists the newest first. Scans that all state their offset are ordered by instant;
  // a wall clock without one keeps the page's order. InPost's receipt at the second of another scan came before it.
  if (events.every((event) => event.time)) {
    const at = new Map(events.map((event, index) => [event, { ms: Date.parse(event.time!), receipt: Number(DEPOT_RECEIPT.test(event.description!)), index }]));
    events.sort((left, right) => at.get(right)!.ms - at.get(left)!.ms || at.get(left)!.receipt - at.get(right)!.receipt
      || at.get(left)!.index - at.get(right)!.index);
  }
  const newest = events[0]!;
  // The last-mile label, listed after the parcel has reached the departure hub, is no step back.
  const staged = events.find((event) => event.stage && event.stage !== 'registered') ?? events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  // The place of those steps, or of the delivery, ends in the destination's country; InPost's depots name none.
  const country = events.filter((event) => event.stage === 'delivered' || LANDED.test(event.description!))
    .map((event) => countryCode(event.location?.split(', ').at(-1))).find(Boolean);
  const signedBy = stage === 'delivered' ? signers.get(staged!) : undefined;
  const onward = entry.find('.search_resulttop > h2').toArray().map((line) => $(line))
    .filter((line) => clean(line.children('span').first().text(), 20) === '尾程单号：')
    .map((line) => normalizeTrackingNumber(clean(line.clone().children().remove().end().text(), 64)))[0];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(stage === 'delivered' && staged!.time ? { delivered_at: staged!.time } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(onward && onward !== number && ONWARD.test(onward) ? { delivery_tracking_number: onward } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
