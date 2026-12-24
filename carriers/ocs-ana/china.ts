/**
 * OCS China's open lookup, the one its tracking page's script posts waybills
 * to. It holds a waybill shipped from China from the shipper's data entry, days
 * before OCS Japan's history page knows it, and words its scans in Chinese.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { CHALLENGE, normalizeOcsNumber } from './parser.js';
import { ocsChinaStage } from './status.js';

export const OCS_CHINA_PROVIDER = 'OCS China';
/** The lookup OCS China's tracking page posts waybills to. */
export const OCS_CHINA_LOOKUP = 'https://www.ocschina.com/Home/QueryCwb';
/** The tracking page the lookup belongs to, sent as the referrer. */
export const OCS_CHINA_PAGE = 'https://www.ocschina.com/Home/CargoTracking';
// A reply with thirteen scans is about 7 kB.
export const OCS_CHINA_MAX_BYTES = 256 * 1024;

// "2026-04-13 15:44", the scan's wall clock to the minute.
const CLOCK = /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/;
const CODE = /^[A-Z0-9]{2,10}$/;
// The row the lookup gives a waybill it does not hold: "no checkpoint found".
const NOT_FOUND = /^未查询到检查点[。.]?$/;
const MAX_SHIPMENTS = 20;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

const NOT_COUNTRIES = new Set(['EU', 'EZ', 'QO', 'UN', 'ZZ']);
// Countries by their Simplified Chinese name, as the reply names the shipper's and the receiver's ("日本").
const COUNTRY_BY_NAME: ReadonlyMap<string, string> = (() => {
  const names = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
  const map = new Map<string, string>([['香港', 'HK'], ['中国香港', 'HK'], ['澳门', 'MO'], ['中国澳门', 'MO'], ['中国台湾', 'TW']]);
  for (let first = 65; first <= 90; first += 1) {
    for (let second = 65; second <= 90; second += 1) {
      const code = String.fromCharCode(first, second);
      if (countryCode(code) !== code || NOT_COUNTRIES.has(code)) continue;
      const name = names.of(code);
      if (name && name !== code && !map.has(name)) map.set(name, code);
    }
  }
  return map;
})();

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(OCS_CHINA_PROVIDER, `OCS China returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** Whether a field names the whole waybill, compared before any display limit. */
function names(value: unknown, number: string): boolean {
  if (value !== null && value !== undefined && typeof value !== 'string') throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned an invalid waybill');
  return typeof value === 'string' && normalizeTrackingNumber(value) === number;
}

/** The rows of one waybill's item, which the reply holds as a JSON string. */
function rowsOf(item: unknown): Record<string, unknown>[] {
  if (!isRecord(item)) throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned an invalid waybill');
  const list = item.totalList;
  if (list === null || list === undefined) return [];
  if (typeof list !== 'string') throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned invalid scans');
  let rows: unknown;
  try {
    rows = JSON.parse(list);
  } catch (cause) {
    throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned invalid scans', { cause });
  }
  if (!Array.isArray(rows) || !rows.every(isRecord)) throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned an oversized history');
  return rows;
}

/** A scan's wall clock, to the minute, with no zone. */
function wallClock(value: string): string {
  // Read in UTC to check the calendar alone: a day or time that does not exist is refused.
  const parsed = CLOCK.test(value) ? DateTime.fromFormat(value, 'yyyy-MM-dd H:mm', { zone: 'UTC' }) : null;
  if (!parsed?.isValid) throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned an invalid scan time');
  return parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/** The station, written "中国,深圳" as its country then its city, read city first; or only its country. */
function place(station: string): string {
  return station.split(/[,，]/).map((part) => clean(part, 60)).filter(Boolean).reverse().join(', ');
}

/** The receiver's country, by its Chinese name; the receiver's city and the shipper's places are not kept. */
function destination(name: string): Pick<CarrierResult, 'destination_country' | 'destination_country_name'> {
  if (!name) return {};
  const code = COUNTRY_BY_NAME.get(name) ?? countryCode(name);
  return code ? { destination_country: code } : { destination_country_name: name };
}

/**
 * OCS China's reply to its lookup for one waybill: `{status, message, data}`,
 * an item in `data` per waybill asked, whose `totalList` is a JSON string of
 * its scans, newest first. Each scan names the waybill, the shipper's and the
 * receiver's countries and cities, a Chinese wording, OCS's station, a wall
 * clock and a checkpoint code. A waybill the lookup does not hold gets a single
 * row with no scan, `未查询到检查点`. Only rows that name the whole waybill
 * asked count. `flowIconList` is the page's progress rail.
 */
export function parseOcsChina(body: string, raw: string): CarrierResult {
  const number = normalizeOcsNumber(raw);
  let payload: unknown;
  try {
    payload = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(OCS_CHINA_PROVIDER, 'OCS China answered with a browser check');
    throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned a reply that is not JSON', { cause });
  }
  if (!isRecord(payload) || typeof payload.status !== 'string' || !Array.isArray(payload.data)) {
    throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned an invalid reply');
  }
  if (payload.status !== 'ok') throw new IndeterminateError(OCS_CHINA_PROVIDER, 'OCS China did not complete the lookup');
  if (payload.data.length > MAX_SHIPMENTS) throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned an oversized reply');
  const shipments = payload.data.flatMap((item) => {
    const named = isRecord(item) ? item.cwb_no : null;
    if (named !== null && named !== undefined && !names(named, number)) return [];
    const rows = rowsOf(item).filter((row) => names(row.cwbno, number));
    return rows.length ? [rows] : [];
  });
  // An answer about other waybills only, or about several shipments under this one, says nothing sure about it.
  if (!shipments.length) throw new IndeterminateError(OCS_CHINA_PROVIDER, 'OCS China answered for another waybill');
  if (shipments.length > 1) throw new IndeterminateError(OCS_CHINA_PROVIDER, 'OCS China listed several shipments for this waybill');
  const rows = shipments[0]!;
  const scans = rows.filter((row) => text(row, 'cptime', 40));
  if (scans.length < rows.length) {
    if (scans.length || !rows.every((row) => NOT_FOUND.test(text(row, 'comments', 200)))) {
      throw new IndeterminateError(OCS_CHINA_PROVIDER, 'OCS China did not complete the lookup');
    }
    throw new NotFoundError(OCS_CHINA_PROVIDER);
  }

  const seen = new Set<string>();
  const dated: { event: CarrierEvent; id: number; index: number }[] = [];
  scans.forEach((row, index) => {
    const local = wallClock(text(row, 'cptime', 40));
    const description = text(row, 'intro', 200);
    if (!description) throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned a scan without wording');
    const code = text(row, 'checkPoint', 20).toUpperCase();
    if (code && !CODE.test(code)) throw new SchemaError(OCS_CHINA_PROVIDER, 'OCS China returned an invalid checkpoint');
    const location = place(text(row, 'station', 120));
    const key = JSON.stringify([local, code, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const staged = ocsChinaStage(code, description);
    dated.push({ id: typeof row.id === 'number' && Number.isSafeInteger(row.id) ? row.id : Number.NaN, index, event: {
      local_time: local, ...(location ? { location } : {}), description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  });
  // Newest first, and among scans of one minute the later row first, as the reply numbers them.
  const numbered = dated.every(({ id }) => !Number.isNaN(id));
  const events = dated.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!)
    || (numbered ? b.id - a.id : a.index - b.index)).map(({ event }) => event);

  const newest = events[0]!;
  const town = text(scans[0]!, 'dest', 100);
  const decider = events.find((event) => event.stage);
  const stage = decider?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: decider!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(town ? { receiver_address: town } : {}),
    ...destination(text(scans[0]!, 'consignee', 60)),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
