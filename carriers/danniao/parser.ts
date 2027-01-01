/**
 * Danniao Express's tracker. The home page at danniao.com asks
 * `dnedi-api.sto.cn/logisticsDetails/lpcPackPubQuery?mailNoList=` and lists a row per number: the number
 * (`mailNo`), whether it was found (`success`, with `errorCode` and `errorMsg` when not), the parcel's status
 * (`logisticsStatus`, `logisticsStatusDesc`) and its scans (`fullTraceDetail`: `desc`, `time`, `city`,
 * `action`), newest first. A number of the wrong shape gets `mailNoError`, a well-shaped one the service does
 * not hold `mailNoNoMessage`.
 *
 * Scan sentences are Cainiao's and STO's: they can name the courier with a mobile, the station with its phone
 * and who signed, and are shown as ZTO's relayed sentences are. Clocks are China wall clocks.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { relayedZtoText, shownZtoText } from '../zto/relayed.js';

export const PROVIDER = 'Danniao Express';
export const DANNIAO_MAX_BYTES = 512 * 1024;
const ZONE = 'Asia/Shanghai';
const MAX_EVENTS = 300;
// No public page states the layout: 8 to 30 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
// A number of the wrong shape, and a well-shaped one the service does not hold.
const UNKNOWN = new Set(['mailNoError', 'mailNoNoMessage']);

// The scan actions seen on Danniao's tracker. A shop's warehouse steps before Danniao collects the parcel: the
// order placed (CREATE), its expected dispatch (FCS_SEND_STORE), the warehouse taking the order in, printing the
// label, packing and releasing the parcel (WMS_*) and the parcel waiting for collection (CONSIGN). Danniao's
// collection (DANNIAO_ACCEPT); its sites' arrivals and departures (TMS_AC_IN, TMS_AC_OUT), the delivery station's
// arrival (TMS_SITE_IN), loading (DIS_VEHICLE)
// and the trunk line's collection, run and unsealing (TRUNK_*), a logistics company's collection (TMS_ACCEPT), its
// loading (ENTRUCKING) and a station's departure (TMS_SITE_OUT). A Cainiao station or another point taking the parcel
// in for collection (STA_INBOUND, INBOUND), and the recipient collecting it there. Others are staged by their wording. A parcel sent back as asked
// (TMS_CANCEL_SUCCESSED) moves back through the hubs (INVERSE_AC_IN, INVERSE_AC_OUT) to the sender's signature
// (INVERSE_TMS_SIGNED).
const ACTIONS = new Map<string, Stage>([
  ...['CREATE', 'FCS_SEND_STORE', 'WMS_ACCEPT', 'WMS_PRINT', 'WMS_PACKAGE', 'WMS_CONFIRMED', 'CONSIGN']
    .map((action) => [action, 'registered'] as const),
  ['DANNIAO_ACCEPT', 'accepted'],
  ...['TMS_AC_IN', 'TMS_AC_OUT', 'TMS_SITE_IN', 'DIS_VEHICLE', 'TRUNK_ACCEPT', 'TRUNK_DELIVERING', 'TRUNK_SIGN', 'ENTRUCKING', 'TMS_SITE_OUT']
    .map((action) => [action, 'in_transit'] as const),
  ['TMS_ACCEPT', 'accepted'],
  ...['TMS_CANCEL_SUCCESSED', 'INVERSE_AC_IN', 'INVERSE_AC_OUT'].map((action) => [action, 'exception'] as const),
  ['INVERSE_TMS_SIGNED', 'returned'],
  // The courier's delivery round, and the delivery signed for: by the recipient, or by family, a friend or a
  // neighbour the sentence names after "签收地".
  ['TMS_DELIVERING', 'out_for_delivery'],
  ['TMS_SIGN', 'delivered'],
  ['STA_INBOUND', 'ready_for_pickup'],
  ['INBOUND', 'ready_for_pickup'],
  ['STA_SIGN', 'delivered'],
]);
// Who a delivery was signed for by: "您的包裹已送达签收，签收地:家人/朋友". "送货上门", to the door, names nobody.
const SIGNED_BY = /签收地\s*[:：]\s*(?!送货上门)([^，,。；;！!【】]{1,40})/u;
// The parcel being stopped as its customer asked, which Danniao files as the courier's round.
const INTERCEPTED = /包裹已发起拦截/u;
// The delivery's sentence, which can come without its action.
const SIGNED = /包裹已送达签收/u;
// The trunk line's driver, named after its collection, which the bare step leaves out.
const DRIVER = /[:：]?\s*干线司机【[^【】]*】/u;
// The actions of the way back to the sender.
const RETURN = /^(?:TMS_CANCEL_SUCCESSED|INVERSE_)/;
// The parcel's own status, where it settles the stage: signed for.
const PARCEL_STAGES = new Map<string, Stage>([['SIGN', 'delivered']]);

/** What the map says about one scan: the stage of its action, unless its sentence tells of an interception, or of a delivery without one. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (wording && INTERCEPTED.test(wording) ? 'exception' : code ? ACTIONS.get(code) : wording && SIGNED.test(wording) ? 'delivered' : undefined),
  gaps: [],
};

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Danniao number, upper case and without spaces, as the home page sends it. */
export function normalizeDanniaoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 8 to 30 letters and digits`);
  return number;
}

/** The row for one number: its scans newest first, as the page lists them, and the parcel's status. */
export function parseDanniaoReply(body: string, raw: string): CarrierResult {
  const number = normalizeDanniaoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (String(reply.code) !== '2000') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  const row = reply.data.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && typeof candidate.mailNo === 'string' && candidate.mailNo.trim().toUpperCase() === number);
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  if (row.success === false) {
    if (UNKNOWN.has(text(row.errorCode, 64))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  }
  if (row.success !== true) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  const scans = row.fullTraceDetail ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let signer: string | undefined, point: string | undefined;
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const sentence = text(scan.desc, 2000);
    const { description, city, signedBy, pickupPoint } = shownZtoText(sentence);
    if (!description) continue;
    const clock = text(scan.time, 40);
    const parsed = CLOCK.test(clock) ? zonedTime(clock, 'yyyy-MM-dd HH:mm:ss', ZONE) : null;
    if (!parsed) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.city, 100) || city;
    const action = text(scan.action, 64);
    const key = JSON.stringify([parsed.iso, description, location, action]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = statusMap.stage(action || null, sentence);
    const worded = mapped ? undefined : classifyWording(relayedZtoText(sentence.replace(DRIVER, '')).description, 'in_transit');
    const stage = mapped ?? worded?.stage;
    if (stage === 'delivered') signer ??= signedBy ?? SIGNED_BY.exec(sentence)?.[1]!.trim();
    if (stage === 'ready_for_pickup') point ??= pickupPoint;
    events.push({ time: parsed.iso, description, ...(location ? { location } : {}), ...(action ? { provider_code: action } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // From the return on, a station's or a hub's ordinary scan is the way back too.
  let turned = events.length;
  while (turned > 0 && !RETURN.test(events[turned - 1]!.provider_code ?? '')) turned--;
  for (const event of events.slice(0, turned)) {
    Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
  }

  const latest = events[0]!;
  const parcel = PARCEL_STAGES.get(text(row.logisticsStatus, 40).toUpperCase());
  const lead = leadingScan(events, statusMap);
  const stage = parcel ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: parcel ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    expected_delivery: null,
    // The courier of the round with their phone, and what else the sentences name. The round back to the sender is
    // nobody's the recipient waits for.
    ...(turned ? {} : relayedFields(events, stage)),
    ...(stage === 'delivered' && signer ? { signed_by: signer } : {}),
    ...((stage === 'delivered' || stage === 'ready_for_pickup') && point ? { pickup_point: point } : {}),
    timezone: ZONE,
    events,
  };
}
