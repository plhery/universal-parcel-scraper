import { DateTime, IANAZone } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { readAnnouncedReturn } from '../../core/status/returnLeg.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { gofoReturnStatus, gofoStatus, gofoSummaryStatus, returnOnItsWay, startsGofoReturn } from './status.js';
import { withoutGofoSupportLine } from './support.js';

const LABEL_CREATED = '100';
/** The address fixed, and the parcel loaded for its recipient again. */
const ADDRESS_CORRECTED = '225';
/** The clock the adapter requests from GOFO US: GOFO prints Pacific clocks with their real offset. */
export const GOFO_CLOCK_ZONE = 'America/Los_Angeles';

/** GOFO US waybills: GFUS numbers, and the older GF and CR series its tracker still serves. */
const WAYBILL = /^(?:GFUS\d{14}|GF\d{13}|CR\d{12})$/;
/** GOFO Canada waybills. */
const CANADA_WAYBILL = /^GFCA\d{14}$/;
/** DHLink's own numbers, which GOFO keeps as the tracking number of the DHgate parcels it delivers. */
const DHLINK = /^FC\d{13}$/;
/** MGP and 13 digits, which GOFO keeps as the tracking number of a GFUS waybill. */
const MGP = /^MGP\d{13}$/;
/**
 * GOFO files some parcels under a GFUS waybill with a CR, DHLink or MGP
 * tracking number. Asked for any of them, it returns that one parcel.
 */
const PAIRED_WAYBILL = /^GFUS\d{14}$/;
const PAIRED_REFERENCE = new RegExp(`^CR\\d{12}$|${DHLINK.source}|${MGP.source}`);
/** YunExpress numbers GOFO delivers under the same number, as both waybill and tracking number. */
const YUNEXPRESS = /^YT\d{16}$/;
/** GOFO US's series whose prefix names no region: the GF and CR waybills, and MGP numbers. */
const UNREGIONED_US = new RegExp(`^GF\\d{13}$|^CR\\d{12}$|${MGP.source}`);

/**
 * A national GOFO site that runs the US consignee service: its gofo.com path,
 * which also keys its error list, the numbers it tracks and the zone whose
 * clocks the adapter requests.
 */
export interface GofoSite {
  readonly carrier: 'gofo' | 'gofo-ca';
  readonly provider: string;
  readonly path: 'us' | 'ca';
  readonly numbers: RegExp;
  readonly requirement: string;
  readonly clockZone: string;
  /** GOFO's `toCountry` for the site's own country. */
  readonly toCountry: string;
  readonly country: string;
}

export const GOFO_US: GofoSite = { carrier: 'gofo', provider: 'GOFO', path: 'us', numbers: new RegExp(`${WAYBILL.source}|${DHLINK.source}|${YUNEXPRESS.source}|${MGP.source}`),
  requirement: 'GOFO US requires a GOFO waybill (GFUS and 14 digits, GF and 13, or CR and 12), an MGP number (MGP and 13 digits), or a DHLink or YunExpress number it delivers',
  clockZone: GOFO_CLOCK_ZONE, toCountry: 'USA', country: 'US' };
export const GOFO_CANADA: GofoSite = { carrier: 'gofo-ca', provider: 'GOFO CA', path: 'ca', numbers: CANADA_WAYBILL,
  requirement: 'GOFO Canada requires a GFCA waybill and 14 digits', clockZone: 'America/Toronto', toCountry: 'CA', country: 'CA' };

export function normalizeGofoNumber(raw: string, site: GofoSite = GOFO_US): string {
  const number = normalizeTrackingNumber(raw);
  if (!site.numbers.test(number)) throw new InvalidInputError(site.provider, site.requirement);
  return number;
}

function scanClock(value: unknown, scanZone: unknown, site: GofoSite): Pick<CarrierEvent, 'time'> & { local_time?: string; provider_time_text?: string } {
  const raw = clean(value, 64);
  const match = /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?)(Z|[+-](?:0\d|1[0-4]):?[0-5]\d)?$/.exec(raw);
  if (!match) {
    // Offset-looking values must not exploit a permissive ISO parser.
    if (raw.includes('T') && /(?:Z|[+-][\d:]+)$/i.test(raw)) throw new SchemaError(site.provider, 'GOFO returned an invalid scan timestamp');
    return raw ? { provider_time_text: raw } : {};
  }
  const local = DateTime.fromISO(match[1]!, { zone: 'UTC' });
  if (!local.isValid) throw new SchemaError(site.provider, 'GOFO returned an invalid scan date');
  if (!match[2]) return { local_time: local.toISO({ includeOffset: false, suppressMilliseconds: true }) };
  const offset = match[2].replace(':', '');
  if (offset !== 'Z' && Number(offset.slice(1, 3)) * 60 + Number(offset.slice(3)) > 840) throw new SchemaError(site.provider, 'GOFO returned an invalid scan offset');
  const time = explicitOffsetTime(raw);
  if (!time) throw new SchemaError(site.provider, 'GOFO returned an invalid scan timestamp');
  // GOFO's "Local Time" setting pairs each scan's local clock with the site
  // zone's offset. A requested clock must carry its zone's offset at that time;
  // the instant is then expressed in the scan's own zone when it has a valid one.
  const instant = DateTime.fromMillis(time.timestamp, { zone: site.clockZone });
  if (instant.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== match[1]!.slice(0, 19)) throw new SchemaError(site.provider, 'GOFO returned a clock outside the requested zone');
  const zone = clean(scanZone, 64);
  return { time: (IANAZone.isValidZone(zone) ? instant.setZone(zone) : instant).toISO({ suppressMilliseconds: true })! };
}

/**
 * The delivery date GOFO gives with a parcel (`estimatedArrivalTime` on the US
 * service, `expectedDeliveryTime` on the national ones): the calendar date as
 * GOFO writes it, alone or before a clock. Anything else gives no date.
 */
export function gofoDeliveryDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const date = /^(\d{4}-\d{2}-\d{2})(?:$|[T ](?:[01]\d|2[0-3]):[0-5]\d)/.exec(value.trim())?.[1];
  return date && DateTime.fromISO(date, { zone: 'UTC' }).isValid ? date : null;
}

/** Where a delivery's fixed wording says the parcel was left: "Delivered, Door/Yard.", "Delivered, Mail Room."; not who fetched it. */
const LEFT_AT = /^Delivered, (?!signed\b|individual picked up|to )([^.]{2,60})(?:\.|$)/i;

/** The weight GOFO gives with a parcel, in kilograms: Nova Poshta's figure for the same parcel is the same. */
function gofoWeight(value: unknown): number | undefined {
  const weight = typeof value === 'number' ? value : /^\d+(?:\.\d+)?$/.test(clean(value, 20)) ? Number(value) : NaN;
  return weight > 0 && weight <= 1_000 ? weight : undefined;
}

/** Stages after which a delivery date no longer stands. */
export const GOFO_ENDED_STAGES: ReadonlySet<string> = new Set(['delivered', 'returned', 'ready_for_pickup']);

/** Scan wording without a trailing support line; a scan worded only by that line keeps it. */
function scanText(value: unknown): string {
  const text = clean(value, 1_000);
  return withoutGofoSupportLine(text).slice(0, 500);
}

export function parseGofo(payload: unknown, rawNumber: string, site: GofoSite = GOFO_US): CarrierResult {
  const number = normalizeGofoNumber(rawNumber, site);
  if (!isRecord(payload)) throw new SchemaError(site.provider);
  if (payload.code !== 200 || payload.success !== 1) {
    // GOFO's own code, and the `msg` its page shows beside it, tell its failures apart in
    // diagnostics, such as a rate limit. A message quoting a number is left out.
    const code = Number.isInteger(payload.code) && Math.abs(payload.code as number) < 1e6 ? ` (code ${payload.code as number})` : '';
    const said = clean(payload.msg, 500);
    const message = said && said.length <= 120 && !/\d{5}/.test(said) && !said.toUpperCase().includes(number) ? `: ${said}` : '';
    // This failed envelope explicitly names a throttle; its code alone supplies no reason or retry delay.
    if (payload.code === 20002 && /\b(?:rate[ -]limit(?:ed|ing)?|too many requests)\b/i.test(said)) {
      throw new RateLimitedError(site.provider, undefined, `GOFO rate limited the lookup${code}${message}`);
    }
    throw new IndeterminateError(site.provider, `GOFO returned an inconclusive lookup${code}${message}`);
  }
  if (!isRecord(payload.data) || !Array.isArray(payload.data.success) || payload.data.success.length > 25
    || !payload.data.success.every(isRecord) || !isRecord(payload.data.error)) throw new SchemaError(site.provider);
  const entries = payload.data.success;
  const error = payload.data.error;
  // GOFO files a number it does not have under the region its prefix names, and one whose prefix names none under
  // `other`. GOFO US's own series without a region are no other region's, so `other` is their absence; a YunExpress
  // or DHLink number GOFO US does not deliver may be another region's, and stays inconclusive.
  const region = site.path === 'us' && UNREGIONED_US.test(number) ? 'other' : site.path;
  const own = error[region];
  if (!entries.length && error.errorCount === 1 && Array.isArray(own) && own.length === 1 && own[0] === number
    && Object.keys(error).every(key => ['errorCount', region].includes(key))) throw new NotFoundError(site.provider);
  if (!entries.length) throw new IndeterminateError(site.provider, 'GOFO returned no matching history');
  // The requested number is the waybill, or the CR or DHLink tracking number of
  // its GFUS waybill. Otherwise the tracking number repeats the waybill or is the
  // shipper's own reference, which must not name another GOFO parcel.
  const waybill = entries[0]!.waybillNo;
  const reference = entries[0]!.trackingNumber;
  const paired = typeof waybill === 'string' && PAIRED_WAYBILL.test(waybill)
    && typeof reference === 'string' && PAIRED_REFERENCE.test(reference);
  const ownReference = reference === number || paired || (!YUNEXPRESS.test(number) && typeof reference === 'string' && clean(reference, 100) !== ''
    && ![WAYBILL, CANADA_WAYBILL].some(pattern => pattern.test(normalizeTrackingNumber(reference))));
  const requested = waybill === number || (paired && reference === number);
  if (entries.length !== 1 || !requested || !ownReference || error.errorCount !== 0) {
    throw new SchemaError(site.provider, 'GOFO returned a different or ambiguous parcel');
  }
  const item = entries[0]!;
  if (!Array.isArray(item.trackEventList) || item.trackEventList.length > 500 || !item.trackEventList.every(isRecord)) throw new SchemaError(site.provider);
  // GOFO answers a number it does not know in its error list, so its parcel for the number without a scan is
  // one it lists: the waybill is booked and GOFO has not scanned it yet.
  if (!item.trackEventList.length) throw new NoHistoryError(site.provider, 'GOFO lists the waybill without a scan', { reason: 'listed' });
  // The public client renders this entire list without paging and ignores the
  // counter, which can also count scans the list omits. A larger counter is
  // accepted only while the list still reaches label creation; the summary
  // check below binds its newest end.
  if (!Number.isInteger(item.trackEventCount) || Number(item.trackEventCount) < item.trackEventList.length
    || Number(item.trackEventCount) > 500) {
    throw new IndeterminateError(site.provider, 'GOFO returned an inconsistent parcel event count');
  }
  if (Number(item.trackEventCount) > item.trackEventList.length && clean(item.trackEventList.at(-1)!.processCode, 32) !== LABEL_CREATED) {
    throw new IndeterminateError(site.provider, 'GOFO returned incomplete parcel history');
  }
  const first = item.trackEventList[0]!;
  const summary = item.lastTrackEvent;
  if (!isRecord(summary) || ['processDate', 'processCode', 'processContent', 'processCity', 'processProvince', 'processLocation', 'processDeptId', 'processSecondCode', 'processTimeZone', 'processTimeZoneMapping'].some(key => summary[key] !== first[key])) {
    throw new IndeterminateError(site.provider, 'GOFO latest summary does not match its first scan');
  }
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of item.trackEventList) {
    const code = clean(row.processCode, 32);
    const rawDescription = scanText(row.processContent);
    if (!code || !rawDescription) throw new SchemaError(site.provider, 'GOFO returned an incomplete scan');
    const mapped = gofoStatus(code, rawDescription);
    if (mapped?.stage === 'delivered' && !/^Delivered(?:,|$)/.test(rawDescription)) throw new IndeterminateError(site.provider, 'GOFO returned inconsistent delivery evidence');
    if ((row.waybillNo != null && row.waybillNo !== waybill) || (row.trackingNumber != null && row.trackingNumber !== reference)) {
      throw new SchemaError(site.provider, 'GOFO returned a scan for a different parcel');
    }
    const timestamp = scanClock(row.processDate, row.processTimeZone, site);
    const location = [clean(row.processCity, 100), clean(row.processProvince, 20)].filter(Boolean).join(', ');
    const event: CarrierEvent = { ...timestamp, description: rawDescription, provider_code: code,
      ...(location ? { location } : {}), ...(mapped ? { stage: mapped.stage } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); events.push(event); }
  }
  const latest = events[0]!;
  // The scans after a return began are the way back, unless the address is corrected or the recipient's town sees a round
  // before the parcel sets off.
  const goingBack = readAnnouncedReturn(events, { starts: (event) => startsGofoReturn(event.provider_code, event.description ?? ''),
    shows: (event, start) => returnOnItsWay(event.provider_code) || Boolean(event.location && start.location && event.location !== start.location),
    toRecipient: (event, shown) => !shown && event.provider_code === ADDRESS_CORRECTED });
  // A newest scan the map does not know keeps no stage, and GOFO's summary of the parcel stands in for it.
  const read = gofoStatus(String(latest.provider_code), latest.description) ?? gofoSummaryStatus(item.status);
  const current = read && goingBack ? gofoReturnStatus(read) : read;
  const service = clean(item.serviceName, 80);
  const weight = gofoWeight(item.weight);
  const leftAt = current?.stage === 'delivered' ? LEFT_AT.exec(latest.description ?? '')?.[1]!.trim() : undefined;
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time ?? null,
    expected_delivery: goingBack || (current && GOFO_ENDED_STAGES.has(current.stage)) ? null : gofoDeliveryDate(item.estimatedArrivalTime),
    ...(current?.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(item.toCountry === site.toCountry ? { destination_country: site.country } : {}), ...(service ? { service_name: service } : {}),
    ...(weight === undefined ? {} : { weight_kg: weight }),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    // The GFUS waybill of a parcel asked by its CR, MGP or DHLink number.
    ...(waybill !== number && typeof waybill === 'string' ? { canonical_tracking_number: waybill } : {}),
    events: events.slice(0, 100) };
}
