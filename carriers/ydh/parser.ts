import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, isoTime } from '../../core/time/index.js';
import { DHL_PAKET_ROW, DHL_PAKET_ZONE } from '../dhl/paket-rows.js';
import { jAndTGermanyCopyClock } from '../j-and-t-de/copies.js';
import { repeatsUspsFacilityStep } from '../kun-express/copies.js';
import { isPosteOrderNotice, posteOrderNoticeTime } from '../poste-italiane/relay.js';
import { RTB56_MAX_BYTES, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { readLateAcceptances } from '../../providers/shared/acceptance.js';
import { ydhStage } from './status.js';

export const PROVIDER = 'YDH';
export const YDH_MAX_BYTES = RTB56_MAX_BYTES;

// YDH, ten digits and two letters.
const NUMBER = /^YDH\d{10}[A-Z]{2}$/;
const REFERENCE = /^[A-Z0-9]{4,40}$/;
// Hermes's announcement of a parcel for Germany, copied with its own digits, which are Germany's, as DHL Paket's rows are.
const HERMES_NOTICE = /^Shipment created\.?$/i;
const MAX_EVENTS = 100;

/** A YDH parcel number; anything else is not one it issues. */
export function normalizeYdhNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'YDH parcel numbers are YDH, ten digits and two letters');
  return number;
}

/**
 * The reply of the tracker's `Service.ashx` lookup for one number: `data`
 * holds an entry per number, with the scans newest first, each a wall clock,
 * a place, a code and wording: YDH's own in Chinese or English, then those
 * of the partner that delivers abroad, relayed in its language. Only the
 * entry whose `server_hawbcode` is the whole number asked is read; the
 * merchant's order reference never is. `signatory_name` gives who took a
 * delivered parcel, and so does the neighbour J&T Express Germany names.
 */
export function parseYdh(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYdhNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  // The partner's own pickup from YDH, worded as an acceptance ("The shipment has been successfully picked up"), comes
  // after the parcel has moved: a hand-over on the way, in transit. Only a first acceptance takes the parcel in.
  // J&T Express Germany's rows, copied in German once it has the parcel, keep their wall clock on the offset those
  // copies keep, an hour behind UTC: on Berlin's clock they would come two hours before J&T Express Germany's own.
  // Poste Italiane's notice of the order's data keeps Poste's clock, DHL Paket's rows keep DHL's and Hermes's notice Hermes's.
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const channel = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  const toPoste = country === 'IT' || (!country && detectCarrierMatch(channel).carrier === 'poste-italiane');
  const relayed = rtb56Scans(rows, PROVIDER, ydhStage, { offsets: false, codes: true }).map(jAndTGermanyCopyClock)
    .map((event) => (toPoste && event.local_time && isPosteOrderNotice(event.description ?? '') ? { ...event, ...posteOrderNoticeTime(event.local_time) } : event));
  for (const event of relayed) {
    const text = event.description ?? '';
    const german = DHL_PAKET_ROW.test(text) || (country === 'DE' && !event.location && HERMES_NOTICE.test(text));
    const time = german && event.local_time ? isoTime(event.local_time, DHL_PAKET_ZONE) : null;
    if (time) Object.assign(event, { time: time.iso, time_zone: DHL_PAKET_ZONE, time_zone_basis: 'carrier' });
  }
  // A USPS step at a facility comes twice at one clock and place, once naming the facility's kind: that row stays.
  const scans = relayed.filter((event) => !relayed.some((other) => repeatsUspsFacilityStep(event.description ?? '', other.description ?? '')
    && other.time === event.time && other.local_time === event.local_time && other.location === event.location));
  const events = readLateAcceptances({ status: 'unknown', events: scans }).events ?? scans;
  const newest = events[0]!;
  // A label or electronic information recorded after the parcel moved is no step back.
  const staged = events.find((event) => event.stage && event.stage !== 'registered') ?? events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    // The partner's own number for the parcel; the hand-off decides who that is.
    ...(REFERENCE.test(channel) && channel !== number ? { delivery_tracking_number: channel } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
