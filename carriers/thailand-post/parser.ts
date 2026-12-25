import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { eventPoint, type CarrierEvent, type CarrierResult } from '../../core/result/index.js';
import { sinceLastMove } from '../../core/result/courier.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { thailandPostForeignOffice } from './clock.js';
import { ACTIVITY, COD_REMITTANCE, FINAL_DELIVERY, OUT_FOR_DELIVERY, thailandPostStage } from './status.js';

export const PROVIDER = 'Thailand Post';
const ZONE = 'Asia/Bangkok';
const MAX_SCANS = 500;
const MAX_EVENTS = 100;
// The network's scans weigh in kilograms, a bulk sender's posting scan in grams: past this a weight is not in kilograms.
const MAX_KILOGRAMS = 100;
// The arrival at the inward office of exchange and the departure from it, which a foreign post reports by its country.
const INWARD = new Set(['18', '23']);
// Codes whose detail says more than their label: the scan's offices, or the call to the recipient.
const DETAILED = new Set(['3', '9', '15', '18', '23', '24', '25', '27', '31', '34', '35', '57']);
// A refusal that asks for a verification, or for a registered API account.
const VERIFICATION = /captcha|turnstile|verif|robot|regist|cf-chl|challenge|just a moment|access denied/i;
const THROTTLED = /too many requests|rate.?limit/i;
const S10_SHAPE = /^[A-Z]{2}\d{9}[A-Z]{2}$/i;

export function normalizeThailandPostNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^[A-Z]{2}\d{9}TH$/.test(number) || !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError(PROVIDER, 'Thailand Post requires a valid S10 number ending in TH');
  }
  return number;
}

/**
 * The website's request encoding: base64 of a JSON envelope cut into nine
 * parts, then a base64 index of each part's position and length. The site
 * shuffles the parts; it accepts them in order too. There is no key.
 */
export function encodeThailandPostRequest(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify({ data: JSON.stringify(payload), d: null }), 'utf8').toString('base64');
  const size = Math.ceil(encoded.length / 9);
  const parts = Array.from({ length: 9 }, (_, position) => encoded.slice(size * position, size * (position + 1)));
  const index = parts.map((part, position) => `${position}${part.length}`).join(':');
  return `${parts.join('')},${Buffer.from(index, 'utf8').toString('base64')}`;
}

/** The site's own payload for one number; `checkBot` must be "1" or the reply is a rejection. */
export function thailandPostRequestBody(number: string): string {
  return encodeThailandPostRequest({ trackingNo: normalizeThailandPostNumber(number), flagOS: '1', flagBill: '',
    checkBot: '1', check: 'AA', tnt: '', turnstileToken: null });
}

interface Scan {
  event: CarrierEvent; instant: number | null; activity: boolean; mapped: ClassifiedWording | null;
  addressee: string; postcode: string; taker: string; sender: string; officer: { name: string; phone: string } | null;
  kilograms: number | null; destination: string | null;
}

/** A name field of a scan: a string with a letter, anything else nothing. */
function nameOf(value: unknown): string {
  const name = typeof value === 'string' ? clean(value, 120) : '';
  return /\p{L}/u.test(name) ? name : '';
}

/** A phone field of a scan: digits, which the service may mask in part. */
function phoneOf(value: unknown): string {
  const phone = cleanScalar(value, 40);
  return /^[+\d*][\d* ()/-]{5,}$/.test(phone) ? phone : '';
}

function scan(raw: unknown, number: string): Scan {
  if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'Thailand Post returned an invalid scan');
  if (typeof raw.mailingNo !== 'string' || raw.mailingNo.trim() !== number
    || (raw.prefix != null && raw.prefix !== number.slice(0, 2)) || (raw.suffix != null && raw.suffix !== number.slice(-2))) {
    throw new SchemaError(PROVIDER, 'Thailand Post returned a scan of another shipment');
  }
  const created = raw.createDate;
  if (typeof created !== 'number' || !Number.isSafeInteger(created) || created < 1e12 || created >= 1e14) {
    throw new SchemaError(PROVIDER, 'Thailand Post returned an invalid scan clock');
  }
  const code = cleanScalar(raw.statusID, 8);
  if (!/^\d{1,4}$/.test(code)) throw new SchemaError(PROVIDER, 'Thailand Post returned an invalid scan code');
  const label = isRecord(raw.statusName) ? clean(raw.statusName['1'], 300) : '';
  if (!label) throw new SchemaError(PROVIDER, 'Thailand Post returned a scan without a status');
  const detail = isRecord(raw.statusDetail) ? clean(raw.statusDetail['1'], 400) : '';
  const words = DETAILED.has(code) && detail ? detail : label;
  // Who brings the item, on the scan that takes it out: the officer's name and phone.
  const officer = { name: nameOf(raw.delivery_officer_name), phone: phoneOf(raw.delivery_officer_tel) };
  const shown = code === OUT_FOR_DELIVERY ? [officer.name, officer.phone].filter(Boolean).join(', ') : '';
  const description = shown ? `${words} (${shown})` : words;
  // A payment to the seller is no scan of the parcel, so its office is no location.
  const location = isRecord(raw.outletName) && code !== COD_REMITTANCE ? clean(raw.outletName['1'], 200) : '';
  const clock = DateTime.fromMillis(created, { zone: ZONE });
  // The office's own point. A final delivery can hold where the item was handed over instead, which is the addressee's.
  const point = location && code !== FINAL_DELIVERY && isRecord(raw.latlng) ? eventPoint(raw.latlng.lat, raw.latlng.lng) : null;
  // Foreign posts' EDI scans hold their office's wall clock stored as if it
  // were Bangkok time, so they keep that wall clock without an offset.
  const foreign = cleanScalar(raw.portalCode, 16) === '99999' || cleanScalar(raw.outletType, 8) === '25' || raw.itemTypeFlag === 'EDI';
  const activity = ACTIVITY.has(code);
  const group = typeof raw.statusGroup === 'number' ? raw.statusGroup : null;
  // The delivery result of a final delivery: the addressee's, or the sender's after a return.
  const result = cleanScalar(raw.dStatusCode, 8);
  // On a final delivery, who took the item, with their relation to the addressee. An address can stand before the name.
  const taker = code === FINAL_DELIVERY ? nameOf(typeof raw.recipientName === 'string' ? raw.recipientName.replace(/^.*\/{3}/su, '') : '') : '';
  const relation = taker ? nameOf(raw.dRelationName) : '';
  return {
    event: {
      ...(foreign ? { local_time: clock.toFormat("yyyy-MM-dd'T'HH:mm:ss") } : { time: clock.toFormat("yyyy-MM-dd'T'HH:mm:ssZZ") }),
      description, ...(location ? { location } : {}), ...(point && !foreign ? { point } : {}), provider_code: code,
    },
    instant: foreign ? null : created, activity, mapped: activity ? null : thailandPostStage(code, label, group, result),
    // Who sent the item, the addressee it was posted to, who brings it and who took it.
    sender: nameOf(raw.senderName), addressee: nameOf(raw.addressFullName),
    postcode: /^\d{5}$/.test(cleanScalar(raw.addressPostCode, 8)) ? cleanScalar(raw.addressPostCode, 8) : '',
    officer: officer.name || officer.phone ? officer : null, taker: relation ? `${taker} (${relation})` : taker,
    kilograms: typeof raw.weight === 'number' && raw.weight > 0 && raw.weight <= MAX_KILOGRAMS ? raw.weight : null,
    destination: countryCode(cleanScalar(raw.destinationCntryCd, 2)) ?? countryCode(cleanScalar(raw.mailcountryCode, 2)),
  };
}

/** The text of a refusal: its string values, at the top and one level down, bounded. */
function refusalText(value: unknown): string {
  let text = '';
  for (const child of isRecord(value) ? Object.values(value) : Array.isArray(value) ? value : [value]) {
    for (const leaf of isRecord(child) ? Object.values(child) : Array.isArray(child) ? child : [child]) {
      if (typeof leaf === 'string') text = `${text} ${leaf.slice(0, 2_000)}`.slice(0, 2_000);
    }
  }
  return text;
}

/** A reply without the history: a verification or a throttle when it says so, else a rejection. */
function refusal(value: unknown, message: string, cause?: unknown): Error {
  const text = refusalText(value);
  if (VERIFICATION.test(text)) return new ChallengeError(PROVIDER, 'Thailand Post asked for a verification');
  if (THROTTLED.test(text)) return new RateLimitedError(PROVIDER);
  return new SchemaError(PROVIDER, message, { cause });
}

/**
 * The getMailing reply: a map keyed by the requested number. Only that whole
 * key is read; a null value is the site's answer for an unknown or expired
 * number. A reply without that key is the server refusing the request, or a
 * different shipment when it is keyed by another number.
 */
export function parseThailandPostReply(text: string, requested: string): CarrierResult {
  const number = normalizeThailandPostNumber(requested);
  const body = text.replace(/^\uFEFF/, '').trim();
  if (body.startsWith('<')) throw new ChallengeError(PROVIDER, 'Thailand Post answered with a web page instead of tracking data');
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch (cause) {
    throw refusal(body.slice(0, 2_000), 'Thailand Post returned invalid tracking JSON', cause);
  }
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  const keys = Object.keys(payload);
  if (!Object.hasOwn(payload, number)) {
    if (keys.some((key) => S10_SHAPE.test(key))) throw new SchemaError(PROVIDER, 'Thailand Post returned a different shipment');
    throw refusal(payload, 'Thailand Post rejected the tracking request');
  }
  if (keys.length !== 1) throw new SchemaError(PROVIDER, 'Thailand Post returned more than the requested shipment');
  const history = payload[number];
  if (history === null) throw new NotFoundError(PROVIDER);
  if (!Array.isArray(history)) throw refusal(history, 'Thailand Post returned an invalid tracking history');
  if (!history.length || history.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Thailand Post returned an invalid tracking history');

  const scans = history.map((raw) => scan(raw, number));
  // The site lists scans newest first. Thai scans are instants and can be
  // ordered; a foreign post's wall clock cannot be compared with them.
  if (scans.every((row) => row.instant !== null)) {
    if (listsNewestFirst(scans.map(({ event }) => event)) === false) scans.reverse();
    scans.sort((left, right) => right.instant! - left.instant!);
  }
  const seen = new Set<string>();
  const unique = scans.filter(({ event }) => {
    const key = JSON.stringify([event.time ?? event.local_time, event.description, event.location, event.provider_code]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Oldest first: a call or a payment to the seller records activity under
  // the stage the scans before it established, without becoming the parcel's
  // stage.
  let current: ClassifiedWording | null = null;
  for (const row of [...unique].reverse()) {
    const stage = row.activity ? current && { stage: current.stage, source: 'none' } : row.mapped;
    if (stage) Object.assign(row.event, { stage: stage.stage, stage_source: stage.source });
    if (!row.activity) current = row.mapped;
  }
  const events = unique.slice(0, MAX_EVENTS).map(({ event }) => event);
  const latest = events[0]!;
  // The newest final delivery to the addressee dates the delivery; activity
  // after it does not. A delivery abroad has only the destination post's wall
  // clock, so no delivery instant.
  const delivery = current?.stage === 'delivered'
    ? unique.find((row) => row.event.provider_code === FINAL_DELIVERY && row.mapped?.stage === 'delivered') : undefined;
  const delivered = delivery?.event.time;
  const receiver = unique.find((row) => row.addressee)?.addressee;
  const postcode = unique.find((row) => row.postcode)?.postcode;
  const sender = unique.find((row) => row.sender)?.sender;
  // An item that moved on from a round has another officer, or none yet.
  const officer = unique.slice(0, sinceLastMove(unique.map(({ event }) => event)).length).find((row) => row.officer)?.officer;
  const inward = unique.find(({ event }) => INWARD.has(event.provider_code!) && thailandPostForeignOffice(event.location));
  const destination = (inward ? countryCode(thailandPostForeignOffice(inward.event.location)!) : null)
    ?? unique.find((row) => row.destination)?.destination;
  const weight = unique.find((row) => row.kilograms !== null)?.kilograms;
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: latest.description,
    last_update: latest.time ?? null,
    ...(typeof latest.local_time === 'string' ? { last_update_local: latest.local_time } : {}),
    ...(delivered ? { delivered_at: delivered } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(weight ? { weight_kg: weight } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(postcode ? { receiver_address: postcode } : {}),
    ...(officer?.name ? { courier_name: officer.name } : {}),
    ...(officer?.phone ? { courier_phone: officer.phone } : {}),
    ...(delivery?.taker ? { signed_by: delivery.taker } : {}),
    events,
  };
}
