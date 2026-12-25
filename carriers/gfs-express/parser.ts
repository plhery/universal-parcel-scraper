import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { countryCode, epochSecondsTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { gfsEstimate, gfsStage, gfsTrying } from './status.js';

export const PROVIDER = 'GFS Express';
const NUMBER = /^[0-9A-Z]{6,40}$/;
/** The gateway's code for an answered call. */
const ANSWERED = 1001;
/**
 * A refusal the gateway gives now and then to a signed call, and not when the call is made again
 * later: it says nothing of the parcel. A call it does not take as signed comes back with 3012.
 */
const BUSY = 3008;
const MAX_ITEMS = 10;
const MAX_ROWS = 300;
const MAX_EVENTS = 100;

/** A number of the group's gateway, in upper case, under the name of the carrier it is asked for. */
export function normalizeGfsNumber(raw: string, provider = PROVIDER): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are six to forty letters and digits`);
  return number;
}

function text(value: unknown, field: string, maxLength: number, provider: string): string {
  if (value != null && typeof value !== 'string') throw new SchemaError(provider, `${provider} returned an invalid ${field}`);
  return clean(value, maxLength);
}

/**
 * The scans, newest first: the reply lists them so, and rows of the same second keep its order. GFS's estimates
 * of the flight are left out.
 */
function eventsOf(tracks: unknown, provider: string): CarrierEvent[] {
  const invalid = (message: string) => new SchemaError(provider, `${provider} ${message}`);
  if (tracks == null) return [];
  if (!Array.isArray(tracks) || tracks.length > MAX_ROWS) throw invalid('changed its scan list');
  const rows = tracks.flatMap((track, index) => {
    if (!isRecord(track)) throw invalid('returned an invalid scan');
    const description = text(track.description, 'scan wording', 300, provider);
    if (!description) throw invalid('returned a scan without wording');
    const wording = normalizeStatusWording(description);
    if (gfsEstimate(wording)) return [];
    // The page shows each scan's seconds since the epoch on the reader's own clock.
    const time = Number.isSafeInteger(track.timestamp) ? epochSecondsTime(track.timestamp) : null;
    if (!time) throw invalid('returned an invalid scan time');
    const stage = gfsStage(wording);
    const event: CarrierEvent = { time: time.iso, description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    return [{ index, at: time.timestamp, event }];
  });
  rows.sort((left, right) => right.at - left.at || left.index - right.index);
  const events = rows.map(({ event }) => event);
  // After a round that did not deliver, or another problem, GFS's notice that it is trying tells nothing new.
  let previous: Stage | undefined;
  for (const event of [...events].reverse()) {
    if (gfsTrying(event.description!) && (previous === 'failed_attempt' || previous === 'exception')) Object.assign(event, { stage: previous, stage_source: 'none' });
    if (event.stage) previous = event.stage as Stage;
  }
  return events;
}

/**
 * The gateway's answer: its code, and under `data` one record per number asked, with the countries the
 * parcel goes between and its scans. A number the gateway does not hold comes back as its echo alone.
 * `provider` names the carrier the number was asked for: GFS Express by default.
 */
export function parseGfs(payload: unknown, raw: string, provider = PROVIDER): CarrierResult {
  const number = normalizeGfsNumber(raw, provider);
  const invalid = (message: string) => new SchemaError(provider, `${provider} ${message}`);
  if (!isRecord(payload) || !Number.isSafeInteger(payload.code)) throw invalid('returned an invalid tracking reply');
  if (payload.code === BUSY) throw new IndeterminateError(provider, `${provider} did not answer the tracking page's request (code ${BUSY})`);
  if (payload.code !== ANSWERED) throw invalid(`refused the tracking page's request (code ${payload.code as number})`);
  const { data } = payload;
  if (!Array.isArray(data) || data.length > MAX_ITEMS || !data.every(isRecord)) throw invalid('returned an invalid tracking reply');
  const items = data.filter(item => typeof item.trackingNo === 'string' && normalizeTrackingNumber(item.trackingNo) === number);
  if (items.length !== 1) throw new IndeterminateError(provider, `${provider} did not answer for the number asked`);
  const item = items[0]!;
  const events = eventsOf(item.tracks, provider);
  if (!events.length) throw new IndeterminateError(provider, `${provider} does not hold the number yet`, { reason: 'portal_not_found' });

  const decider = events.find(event => event.stage);
  const stage = decider?.stage as Stage | undefined;
  const latest = events[0]!;
  const delivered = stage === 'delivered' ? decider!.time : undefined;
  const destination = countryCode(text(item.toCountry, 'destination country', 60, provider));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: (decider ?? latest).description!,
    last_update: latest.time ?? null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(destination ? { destination_country: destination } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
