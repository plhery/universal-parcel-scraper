import { DateTime } from 'luxon';
import type { CarrierEvent } from '../../core/result/index.js';
import { EXPLICIT_OFFSET_PATTERN } from '../../core/time/index.js';
import type { Stage } from '../../generated/catalog.js';
import { unescapeHtmlQuotes } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { classifyEvent, event, eventStage, isMessageRow, place, text } from '../shared/result.js';
import {
  chineseStageUnderRound, deliveryCodeAtPickupPoint, deliveryCodeOnLeg, endCodeOnJourney, failureCodeBeforeLastMile, movingCodeAtPickupPoint, returnLeg, roundCodeOnFailedAttempt,
  roundCodeOnLineHaul, SUB_STAGES, subStatusStage, transitCodeBeforeCollection, wordedOnGenericTransit,
} from './status.js';
import { chineseFinalStage, nonterminalEnglishReturn } from '../../core/status/language.js';
import { chinaPostRelayedStage } from '../../carriers/china-post/status.js';
import { posteItalianeRelayedStage } from '../../carriers/poste-italiane/status.js';
import { shouwuStage } from '../../carriers/shouwu/status.js';
import { isJsExpressGap, jsExpressMappedStage, jsExpressStage } from '../../carriers/js-express/status.js';

/** 17TRACK's key for Shouwu International, which it names SWE. */
const SHOUWU = 190436;
/** 17TRACK's key for Poste Italiane. */
const POSTE_ITALIANE = 9071;
/** 17TRACK's key for JS Express, which it names JS. */
const JS_EXPRESS = 190199;

/**
 * A scan the carrier did not date. Besides leaving both readings empty,
 * 17TRACK can write a placeholder such as `01.01.2000, 00:00` into `time_iso`
 * of a scan whose raw clock has no date (DPD Germany's rows for a parcel
 * from abroad); `time_utc` is then empty too.
 */
export function undatedScan(raw: JsonObject): boolean {
  if (raw.time_utc != null) return false;
  return raw.time_iso == null || (isRecord(raw.time_raw) && raw.time_raw.date === null
    && !(typeof raw.time_iso === 'string' && EXPLICIT_OFFSET_PATTERN.test(raw.time_iso)));
}

/**
 * 17TRACK's two readings of a scan usually name one instant. When they
 * disagree, `time_iso` is the clock and offset 17TRACK shows: on India Post's
 * legs `time_utc` lands 30 minutes after it, on scans India Post itself dates.
 */
function scanTime(raw: JsonObject): unknown {
  const { time_utc: utc, time_iso: iso } = raw;
  if (typeof utc === 'string' && typeof iso === 'string' && EXPLICIT_OFFSET_PATTERN.test(iso)) {
    const shown = DateTime.fromISO(iso, { setZone: true });
    const converted = DateTime.fromISO(utc, { setZone: true });
    if (shown.isValid && converted.isValid && shown.toMillis() !== converted.toMillis()) return iso;
  }
  return utc ?? iso;
}

/**
 * Keep scan codes/operator and the origin of 17TRACK's converted timestamp.
 * `placed` is the instant a caller read from the facility's own clock instead.
 */
export function seventeenTrackEvent(raw: JsonObject, operator: JsonObject, placed?: string): CarrierEvent | null {
  // Some completed responses contain undated explanatory rows alongside real
  // scans. Skip only absent dates; malformed nonempty timestamps still fail.
  if (!placed && undatedScan(raw)) return null;
  const time = placed ?? scanTime(raw);
  const code = text(raw.sub_status);
  // Information received is left to the code, which yields only to a scan filed under it.
  const declared = code === 'InfoReceived' ? undefined : raw.stage ?? (Object.hasOwn(SUB_STAGES, code) ? code.split('_')[0] : undefined);
  // Some carriers' rows reach 17TRACK escaped for HTML: "J&amp;T courier".
  const parsed = event(time, typeof raw.description === 'string' ? unescapeHtmlQuotes(raw.description) : raw.description, declared);
  if (!parsed) return null;
  // 17TRACK files a line's copy of China Post's own labels under generic transit: a final scan in
  // Chinese ("已试投/投递失败") or import customs abroad ("送交境外进口海关"). Their exact wording gives the stage.
  const chinese = code === 'InTransit_Other' && parsed.stage_source === 'carrier_map' && parsed.description
    ? chineseFinalStage(parsed.description) ?? chinaPostRelayedStage(parsed.description) : undefined;
  if (chinese) Object.assign(parsed, { stage: chinese, stage_source: 'wording:language' });
  // A message has no stage of its own, whatever code 17TRACK files it under.
  const coded = chinese || isMessageRow(parsed.description ?? '') ? undefined : subStatusStage(code, parsed.stage as Stage, parsed.description);
  // A stage the code gives comes from 17TRACK's map, even where its stage name was not one the wording rules read.
  if (coded) Object.assign(parsed, { stage: coded, stage_source: 'carrier_map' });
  // Shouwu's warehouse taking the parcel in and done with it before its flight ("Arrival processing center", "Package
  // processing completed"), which 17TRACK files under transport arrived and generic transit: the acceptance, as
  // Shouwu's own map reads both under its page's Preparing status. Read in transit, they put the parcel a step ahead
  // of Shouwu's own answer.
  const shouwu = operator.reporting_carrier_key === SHOUWU && parsed.stage === 'in_transit' ? shouwuStage(parsed.description ?? '') : null;
  if (shouwu?.source === 'carrier_map' && shouwu.stage === 'accepted') Object.assign(parsed, { stage: 'accepted', stage_source: 'carrier_map' });
  // Its wording, not the code of the delivery round or of the delivery, stages a leg between offices.
  if (roundCodeOnLineHaul(code, parsed.description) || deliveryCodeOnLeg(code, parsed.description) || endCodeOnJourney(code, parsed.description)) {
    Object.assign(parsed, { stage: 'in_transit', stage_source: 'wording:language' });
  }
  if (roundCodeOnFailedAttempt(code, parsed.description)) Object.assign(parsed, { stage: 'failed_attempt', stage_source: 'wording:language' });
  const underRound = chineseStageUnderRound(code, parsed.description);
  if (underRound) Object.assign(parsed, { stage: underRound, stage_source: 'wording:language' });
  if (transitCodeBeforeCollection(code, parsed.description)) Object.assign(parsed, { stage: 'registered', stage_source: 'wording:language' });
  if (failureCodeBeforeLastMile(code, parsed.description)) Object.assign(parsed, { stage: 'exception', stage_source: 'wording:language' });
  // Generic transit names no step: the round, the failed delivery, the pickup point or the problem its wording names is the scan's.
  const named = parsed.stage_source === 'carrier_map' ? eventStage(parsed.description ?? '') : undefined;
  if (wordedOnGenericTransit(code, named)) Object.assign(parsed, { stage: named, stage_source: 'wording:language' });
  // JS Express's feed files every row from its warehouse on under the delivery round's code, a sea line's sailing and
  // customs clearance included: JS Express's map stages such a row, else its wording, else 17TRACK's generic transit.
  // A row the map records as moving nothing, such as the line's forecast of a sailing, has no stage.
  if (operator.reporting_carrier_key === JS_EXPRESS && SUB_STAGES[code] === 'out_for_delivery') {
    const wording = parsed.description ?? '';
    const own = isJsExpressGap(wording) ? undefined : jsExpressStage(wording);
    Object.assign(parsed, own === undefined ? { stage: 'pending', stage_source: 'none' }
      : own ? { stage: own.stage, stage_source: own.source } : { stage: 'in_transit', stage_source: 'carrier_map' });
  }
  // JS Express's map reads the export clearance in China, and the agent waiting for or taking the parcel, as steps on the
  // way ("Start domestic customs clearance"): read in the destination's customs, 17TRACK's copy put the parcel a step ahead
  // of JS Express's own answer.
  if (operator.reporting_carrier_key === JS_EXPRESS && parsed.stage === 'customs' && jsExpressMappedStage(parsed.description ?? '') === 'in_transit') {
    Object.assign(parsed, { stage: 'in_transit', stage_source: 'carrier_map' });
  }
  // Nor does the round's code, transit's or the delivery's stage a drop at a pickup point: the parcel waits there for its recipient.
  if (movingCodeAtPickupPoint(code, parsed.description) || deliveryCodeAtPickupPoint(code, parsed.description)) {
    Object.assign(parsed, { stage: 'ready_for_pickup', stage_source: 'wording:language' });
  }
  // 17TRACK keeps a round's code on Poste Italiane's movements after it, a parcel in transit again or held for the
  // sender's instructions: Poste's own map reads its sentences, after every rule above. The return's codes stay, since
  // Poste words the way back, and the sender's delivery, as the way out.
  const poste = operator.reporting_carrier_key === POSTE_ITALIANE && !code.startsWith('Exception_Return')
    ? posteItalianeRelayedStage(parsed.description ?? '') : undefined;
  if (poste && poste !== parsed.stage) Object.assign(parsed, { stage: poste, stage_source: 'carrier_map' });
  // Swiss Post's "Registered" under generic transit is the sender's data before Swiss Post has the item, as its own
  // REGISTERED status reads. Refine only that operator's precise label; keep its original code.
  if (code === 'InTransit_Other' && operator.reporting_carrier === 'Swiss Post' && text(raw.description).toLowerCase() === 'registered') {
    parsed.stage = 'registered';
  }
  const timeRaw = isRecord(raw.time_raw) ? raw.time_raw : null;
  // `address` is never read: it can be the recipient's street.
  const location = place(raw.location);
  return {
    ...parsed,
    ...(location ? { location } : {}),
    ...(code && /^[A-Za-z_]{1,80}$/.test(code) ? { provider_code: code } : {}),
    ...operator,
    ...(typeof raw.time_iso === 'string' ? { provider_time_iso: raw.time_iso } : {}),
    // An inferred offset remains provider-converted time, not independent
    // evidence that China Post knows the destination's local timezone.
    time_provenance: timeRaw?.timezone === null ? 'provider_inferred'
      : typeof timeRaw?.timezone === 'string' ? 'carrier_reported' : 'unspecified',
  };
}

const RETURNING = 'Exception_Returning';
const instant = (scan: CarrierEvent): number => (scan.time ? Date.parse(scan.time) : Number.NaN);

const BEFORE_MOVING: ReadonlySet<string> = new Set(['pending', 'registered', 'accepted']);

/** Whether a scan's stage is only 17TRACK's generic transit: `InTransit_Other`, or no code its map reads. */
const genericTransit = (scan: CarrierEvent): boolean => scan.stage === 'in_transit' && scan.stage_source === 'carrier_map'
  && (scan.provider_code === undefined || scan.provider_code === 'InTransit_Other' || !Object.hasOwn(SUB_STAGES, scan.provider_code));

/**
 * 17TRACK's generic transit names no step, and can hold the acceptance before 17TRACK files it under its pick-up code:
 * USPS's "USPS in possession of item -> USPS is now in possession of your item as of …", the parcel's only scan after
 * its label, which read in transit put the parcel a step ahead of USPS's own answer. Such a scan that its wording reads
 * as the acceptance, before any other scan moved the parcel, is the acceptance, as the carrier reads it. After the
 * parcel moved, such wording is a later leg's pick-up, still in transit.
 */
export function genericAcceptances(events: CarrierEvent[]): CarrierEvent[] {
  const accepting = events.map((scan) => {
    const read = genericTransit(scan) ? classifyEvent(scan.description ?? '') : null;
    return read?.stage === 'accepted' ? read : null;
  });
  const moved = Math.min(...events.filter((scan, index) => !accepting[index] && scan.stage && !BEFORE_MOVING.has(scan.stage))
    .map(instant).filter(Number.isFinite));
  return events.map((scan, index) => {
    const read = accepting[index];
    return read && instant(scan) <= moved ? { ...scan, ...read } : scan;
  });
}

/**
 * 17TRACK files the scans after a return began under `Exception_Returning`, routine legs included, as DHL's
 * arrival at a parcel centre on the parcel's way back. Once a scan has told the return, in its own words or as
 * an exception the code and its wording agree on, a later scan its wording reads in transit is a leg in transit,
 * as the carrier's own answer reads it: the return is already told.
 */
export function returnLegsInTransit(events: CarrierEvent[]): CarrierEvent[] {
  const told = events.filter((scan) => {
    const wording = scan.description ?? '';
    return nonterminalEnglishReturn(wording) || (scan.provider_code === RETURNING && eventStage(wording) === 'exception');
  }).map(instant).filter(Number.isFinite);
  if (told.length === 0) return events;
  const start = Math.min(...told);
  return events.map((scan) => {
    const read = classifyEvent(scan.description ?? '');
    const worded = read.stage_source === 'none' ? undefined : read.stage;
    return scan.stage === 'exception' && instant(scan) > start && returnLeg(scan.provider_code ?? '', worded)
      ? { ...scan, stage: read.stage, stage_source: read.stage_source } : scan;
  });
}
