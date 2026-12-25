import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, ImportCharges } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { movesNothing } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { paddedDate } from '../../core/time/fields.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { pttLeftWithOfficial, pttReturnCalledOff, pttReturnStarts, pttSentAbroad, pttStage, pttTakenIn, statusMap } from './status.js';

export const PROVIDER = 'PTT';
// A reply with a long history is a few kilobytes.
export const PTT_MAX_BYTES = 512_000;

const MAX_ROWS = 500;
// The service's result codes: the history, a barcode without movements and a barcode it rejects.
const FOUND = 0;
const NO_MOVEMENT = 1;
const INVALID = 2;
// The entered barcode has no movements, in Turkish, which the adapter asks for, or in English.
const NO_MOVEMENT_NOTICE = /^(?:Girilen barkoda ait hareket bulunmamaktad[ıi]r|No tracking history found for the entered barcode)\.?$/i;
const DAY = /^\d{2}\/\d{2}\/\d{4}$/;
const TIME = /^\d{2}:\d{2}(?::\d{2})?$/;
// Abroad, a scan names the country and marks it as abroad, "(Yurt Disi)".
const ABROAD = /\(\s*yurt\s*d[ıi][şs][ıi]\s*\)/giu;
const ABROAD_MARK = /\(\s*yurt\s*d[ıi][şs][ıi]\s*\)/iu;
// The leg of a relayed event, "incoming" in Turkish or in the postal union's English: the destination's post makes those.
const INBOUND = /\((?:gelen|inb)\)/iu;
// A relayed event in Türkiye names the country alone, without that mark.
const TURKEY_ALONE = /^(?:türkiye|turkey)$/iu;
// What shows that the item was at its destination, not passing through a country on its way.
const TRIED: ReadonlySet<Stage | undefined> = new Set<Stage>(['failed_attempt', 'out_for_delivery', 'ready_for_pickup', 'exception']);
/**
 * PTT's app gives a foreign post's scan three hours after that post's wall clock: it reads the wall clock as UTC, as
 * PTT sends its own scans to the postal union, and gives it on Turkey's clock (UTC+3 all year). Kazpost's own copies
 * of five of its scans came three hours earlier, at the wall clock PTT's website gives them.
 */
const TURKEY_HOURS = 3;

/**
 * PTT's barcodes: a PTT Kargo `KP` number, a thirteen-digit barcode or an
 * S10 item code, the only forms its app's thirteen-character field takes.
 */
export function normalizePttNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (/^KP\d{11}$/.test(number) || /^\d{13}$/.test(number) || isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'PTT tracks KP numbers, thirteen-digit barcodes and S10 item codes');
}

/** The scan's date and time ("06/10/2026", "18:31:34") as a wall clock. They carry no offset. */
function wallClock(date: string, clock: string): string | null {
  const day = paddedDate(date);
  const time = paddedDate(clock);
  if (!DAY.test(day) || !TIME.test(time)) return null;
  // UTC only checks the calendar fields. No offset is assigned.
  const parsed = DateTime.fromFormat(`${day} ${time.length === 5 ? `${time}:00` : time}`, 'dd/MM/yyyy HH:mm:ss', { zone: 'UTC' });
  return parsed.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

/** A foreign post's scan at that post's wall clock, from the app's reading of it on Turkey's clock. */
function foreignWall(time: string): string {
  return DateTime.fromISO(time, { zone: 'UTC' }).minus({ hours: TURKEY_HOURS }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/** The scan's whole wording. A delivery names, after a slash, who signed for the item, masked with asterisks. */
function wording(raw: string): string {
  return clean(raw, 300).replace(/[\s/:-]+$/, '');
}

/** The wording the status map reads: without the masked name after a slash. */
function stageWording(description: string): string {
  let text = description.replace(/\s+\/\s[\s\S]*$/, '');
  const masked = text.search(/\S*\*/);
  if (masked >= 0) text = text.slice(0, masked);
  return clean(text.replace(/[\s/:-]+$/, ''), 300);
}

// A part PTT does not have, written "null": the district of "ÖRNEKİL KİM ÖRNEKİL-null".
const NULL_PART = /(?<=^|[\s-])null(?=$|[\s-])/giu;
// The office's name, then its unit: a centre's own scans give the centre as their unit, which its name ends with
// ("ÖRNEKİL BATI KİM BATI KİM ÖRNEKİL-MERKEZ"), so the unit is kept once.
const REPEATED_UNIT = /(?<!\S)(\S+(?:\s+\S+){0,5})\s+\1(?!\S)/gu;

/** The office, its unit, its province and district, or the country abroad, without empty parts or the unit told twice. */
function place(raw: unknown): string {
  return clean(typeof raw === 'string' ? raw.replace(ABROAD, ' ') : raw, 200)
    .replace(NULL_PART, '').replace(REPEATED_UNIT, '$1')
    .replace(/^[\s-]+|[\s-]+$/g, '').replace(/\s+-(?:\s+-)+\s+/g, ' - ');
}

function weightKg(raw: unknown): number | undefined {
  const text = clean(raw, 16);
  // Grams, as the app shows them.
  const grams = /^\d{1,7}$/.test(text) ? Number(text) : Number.NaN;
  return grams > 0 ? grams / 1000 : undefined;
}

/** An amount of the customs part ("877.66"), null for anything but a number. */
function amount(raw: unknown): number | null {
  const text = clean(raw, 16);
  return /^\d{1,9}(?:\.\d{1,2})?$/.test(text) ? Number(text) : null;
}

/**
 * The customs charges PTT lists for an item from abroad, in lira: the tax with its stamp duty, and PTT's fee for
 * presenting the item to customs. A delivered item still lists them, and no field says whether they are paid. Only parts
 * that add up to the reply's total are read, and none beside an amount paid back.
 */
function importCharges(payload: Record<string, unknown>): ImportCharges | null {
  const [tax, stamp, fee, total] = [payload.GUMRUKVERGIUCR, payload.GUMRUKDAMGAUCR, payload.GUMRUKSUNMAUCR, payload.GUMRUKTOPLAMUCR].map(amount);
  if (tax == null || stamp == null || fee == null || !total || amount(payload.GUMRUKIADEUCR)) return null;
  const customs = Math.round((tax + stamp) * 100) / 100;
  if (Math.abs(customs + fee - total) > 0.005) return null;
  return { currency: 'TRY', ...(customs ? { customs } : {}), ...(fee ? { carrier_fee: fee } : {}) };
}

/** A masked name the reply gives, as given. */
function name(raw: unknown): string {
  return typeof raw === 'string' ? clean(raw, 120) : '';
}

/** The masked name a delivery's wording ends with, after a slash ("TESLİM EDİLDİ / A**** B****"). */
function signerInWords(description: string): string {
  return /\s\/\s+([^/]*\p{L}\*[^/]*)$/u.exec(description)?.[1] ?? '';
}

interface Scan { event: CarrierEvent; order: number; wording: string; abroad: boolean; inbound: boolean; country: string | null }

/**
 * Follows an S10 item between countries, one scan at a time, oldest first. Says true for a scan on the way back to the
 * sender, false for one that sends the item out again, and null for the rest. The country that took the item in and
 * could not deliver it sends it back; one it only passes sends it on. Seen after either in the country that issued its
 * number, the item is back.
 */
function wayBack(issuer: string): (scan: Scan, stage: Stage | undefined) => boolean | null {
  // The last country that took the item in, whether it tried to deliver it there, and whether it sent it abroad since.
  let host: string | null = null;
  let tried = false;
  let left = false;
  return ({ wording, inbound, country }, stage) => {
    if (!country) return null;
    const sent = pttSentAbroad(wording);
    if (country === issuer) {
      if (!sent) return left || null;
      host = null;
      tried = left = false;
      return false;
    }
    let turn: boolean | null = null;
    if (country !== host ? inbound || pttTakenIn(wording) : left && pttTakenIn(wording)) {
      if (left) turn = false;
      host = country;
      tried = left = false;
    }
    if (country !== host) return null;
    tried ||= TRIED.has(stage);
    if (!sent) return turn;
    left = true;
    return tried || null;
  };
}

/**
 * The tracking service's reply for one barcode: its movements, newest first,
 * each with PTT's wording, office and wall clock, the recipient's masked name
 * and, for a delivered item, the masked name of who took it, with the
 * customs charges of an item from abroad. The sender's masked name, the
 * postage and the offices of acceptance and delivery are not read.
 */
export function parsePtt(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizePttNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'PTT returned no tracking result');
  const code = payload.sonucKodu;
  if (typeof code !== 'number' || !Number.isInteger(code)) throw new SchemaError(PROVIDER, 'PTT returned no result code');
  // The reply names the barcode it answers for, also when the barcode has no movements.
  const echoed = payload.BARNO;
  const named = typeof echoed === 'string' ? normalizeTrackingNumber(echoed) : '';
  if ((echoed != null && typeof echoed !== 'string') || (named && named !== number)) {
    throw new SchemaError(PROVIDER, 'PTT answered for a different barcode');
  }
  const notice = clean(payload.sonucAciklama, 200);
  // Only the service's own "no movements" notice is a missing item.
  if (code === NO_MOVEMENT) {
    if (NO_MOVEMENT_NOTICE.test(notice)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'PTT returned a notice instead of the item history');
  }
  // "Geçersiz Barkod.": a barcode PTT does not issue.
  if (code === INVALID) throw new InvalidInputError(PROVIDER, 'PTT does not recognize the barcode', { reason: 'wrong_number' });
  if (code !== FOUND) throw new IndeterminateError(PROVIDER, `PTT answered with result ${code}`);
  if (named !== number) throw new SchemaError(PROVIDER, 'PTT returned a history without its barcode');
  const rows = payload.dongu;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'PTT returned an invalid item history');
  if (!rows.length) throw new IndeterminateError(PROVIDER, 'PTT returned no movements for the barcode');

  const scans: Scan[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    if (!isRecord(row) || typeof row.ISLEM !== 'string') throw new SchemaError(PROVIDER, 'PTT returned an invalid movement');
    const wall = wallClock(clean(row.ITARIH, 16), clean(row.ISAAT, 16));
    const abroad = typeof row.IMERK === 'string' && ABROAD_MARK.test(row.IMERK);
    const time = wall && abroad ? foreignWall(wall) : wall;
    const description = wording(row.ISLEM);
    const staged = stageWording(description);
    if (!time || !staged) throw new SchemaError(PROVIDER, 'PTT returned a movement without a clock or wording');
    const location = place(row.IMERK);
    const event: CarrierEvent = { local_time: time, description, ...(location ? { location } : {}) };
    // A parcel can repeat a movement with the same clock, office and wording.
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    // The service numbers its movements in the order it recorded them.
    const sequence = typeof row.siraNo === 'number' && Number.isFinite(row.siraNo) ? row.siraNo : rows.length - index;
    scans.push({ event, order: sequence, wording: staged, abroad, inbound: INBOUND.test(description),
      country: abroad ? countryCode(location) : location ? 'TR' : null });
  });
  // Newest first; equal clocks keep the order PTT recorded them in.
  scans.sort((left, right) => right.event.local_time! > left.event.local_time! ? 1
    : right.event.local_time! < left.event.local_time! ? -1 : right.order - left.order);
  const events = scans.map(({ event }) => event);
  // Oldest first: once PTT sends the item back, its further movements are the return's.
  const issuer = isValidS10TrackingNumber(number) ? number.slice(-2) : null;
  const back = issuer ? wayBack(issuer) : () => null;
  let returning = false;
  for (const scan of [...scans].reverse()) {
    const classified = pttStage(scan.wording);
    const turn = back(scan, classified?.stage);
    returning = turn ?? (returning || pttReturnStarts(scan.wording));
    // The sender's delivery has a wording of its own, except where the item came back from abroad: any other is the
    // recipient's, and ends a return that was called off.
    if ((classified?.stage === 'delivered' && !turn) || pttReturnCalledOff(scan.wording)) returning = false;
    if (classified) {
      Object.assign(scan.event, { stage: returning ? returnLegStage(classified.stage) : classified.stage, stage_source: classified.source });
    }
    if (returning) scan.event.provider_leg = 'return';
  }

  const latest = events[0]!;
  // An instruction given for the item moves nothing: the scans before it set the stage.
  const moving = events.filter(event => !movesNothing(event, statusMap));
  const lead = moving[0] ?? latest;
  const stage = lead.stage as Stage | undefined;
  // The office an item waits at is its pickup point. A delivered item was
  // collected there when it waited there last before the delivery.
  const earlier = moving.slice(1);
  const waiting = stage === 'ready_for_pickup' ? lead
    : stage === 'delivered' && lastMovement(earlier) === 'ready_for_pickup'
      ? earlier.find(event => event.stage === 'ready_for_pickup')
      : undefined;
  // Abroad, and in a relayed event, a scan names the country alone. A notice left with an official is not at the office.
  const point = scans.some(scan => scan.event === waiting && !scan.abroad && !pttLeftWithOfficial(scan.wording)) && !TURKEY_ALONE.test(waiting!.location ?? '')
    ? waiting!.location ?? '' : '';
  // The country whose post took in an item sent abroad; the issuer's own is where one sent back arrives. PTT Kargo's
  // numbers and barcodes that are not S10 are for parcels within Turkey.
  const destination = scans.find(({ abroad, inbound, country }) => abroad && inbound && country && country !== issuer)?.country
    ?? (issuer || returning || scans.some(({ abroad }) => abroad) ? undefined : 'TR');
  const weight = weightKg(payload.GR);
  const recipient = name(payload.ALICI);
  // An item on its way back to its sender owes its recipient's charges no more.
  const charges = returning ? null : importCharges(payload);
  const signer = stage === 'delivered' ? name(payload.TESALAN) || signerInWords(lead.description!) : '';

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(point ? { pickup_point: point } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(weight ? { weight_kg: weight } : {}),
    ...(charges ? { import_charges: charges } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
