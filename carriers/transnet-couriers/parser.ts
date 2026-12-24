/**
 * Transnet Couriers' tracker, its account on courier-bookings.com. `trackit.aspx?AWB=` answers a server-rendered
 * page of labelled fields: the consignment number (`lblAWB`), the day it was booked (`lblDate`, "Booked On"), the
 * delivery address, pieces, weight, customer references, contents and special instructions, the proof of
 * delivery ("Received By": `lblPODDate`, `lblPODName`, `lblPODTime`), and the delivery agent and its waybill
 * (`lblDeliveryAgent`, `lblAgentHAWB`). A number it holds nothing for gets the same page with the number and
 * every other field blank, and no wording.
 *
 * The page gives times without a zone; they are kept as wall clocks.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { textFromHtml } from '../../core/transport/text.js';

export const PROVIDER = 'Transnet Couriers';
// The page is about 6 kB.
export const TRANSNET_MAX_BYTES = 256 * 1024;
// No layout is published: 4 to 30 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,28}[A-Z0-9]$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;
// The fields a booked consignment fills, besides its number and the proof of delivery.
const DETAILS = ['lblCneeAddr', 'lblNOP', 'lblWeight', 'lblCustRef1', 'lblCustRef2', 'lblContents', 'lblSpclInstructions', 'lblDeliveryAgent', 'lblAgentHAWB'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "03/12/2026", "03-12-2026" or "03.12.2026", day first as in Britain.
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;
// "2026-12-03".
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// "3 Dec 2026" or "03-Dec-2026".
const NAMED_MONTH = /^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*\.?[\s-](\d{4})$/;
// "14:05", "14:05:09" or "2:05 PM".
const CLOCK = /^(\d{1,2})[:.](\d{2})(?::(\d{2}))?(?:\s*([AaPp])\.?[Mm]\.?)?$/;

/** The page's fields are free text without codes: the adapter stages the booking and the proof of delivery. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: number) => String(value).padStart(2, '0');

/** A Transnet Couriers consignment number, upper case and without spaces. */
export function normalizeTransnetNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 30 letters, digits and hyphens`);
  return number;
}

/** A labelled field's text, '' when blank, or null when the page lacks the label. */
function field(html: string, id: string): string | null {
  const match = new RegExp(`<span\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]{0,4000}?)</span>`).exec(html);
  return match ? textFromHtml(match[1], 300) : null;
}

/** The delivery address with its lines, as the page breaks them. */
function addressOf(html: string): string {
  const match = /<span\b[^>]*\bid="lblCneeAddr"[^>]*>([\s\S]{0,4000}?)<\/span>/.exec(html);
  return (match?.[1] ?? '').split(/<br\s*\/?>/i).map((line) => textFromHtml(line, 120)).filter(Boolean).slice(0, 8).join('\n');
}

/** A calendar day, "YYYY-MM-DD", or null when the text is not one. */
function dayOf(text: string): string | null {
  let parts: [number, number, number] | null = null;
  const dayFirst = DAY_FIRST.exec(text);
  const iso = ISO_DAY.exec(text);
  const named = NAMED_MONTH.exec(text);
  if (dayFirst) parts = [Number(dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1])];
  else if (iso) parts = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (named && MONTHS.includes(named[2]!.toLowerCase())) parts = [Number(named[3]), MONTHS.indexOf(named[2]!.toLowerCase()) + 1, Number(named[1])];
  if (!parts) return null;
  const [year, month, day] = parts;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** A clock, "HH:MM:SS", or null when the text is not one. */
function clockOf(text: string): string | null {
  const match = CLOCK.exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  if (match[4]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (match[4].toLowerCase() === 'p' ? 12 : 0);
  }
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/**
 * A wall clock from a date field and an optional clock field: the day alone when neither gives a time, as a
 * date printed with a midnight "00:00:00" does. Null when unreadable.
 */
export function readTransnetClock(date: string, time = ''): string | null {
  const [dayText, ...rest] = date.trim().split(/\s+(?=\d{1,2}[:.]\d{2})/);
  const day = dayOf(dayText!.trim());
  if (!day) return null;
  const inline = rest.join(' ').trim();
  const clockText = time.trim() || inline;
  if (!clockText) return day;
  const clock = clockOf(clockText);
  if (!clock) return null;
  return !time.trim() && clock === '00:00:00' ? day : `${day}T${clock}`;
}

/** The delivery agent's own number, when the page names a carrier the catalog tracks and the number is one of its own. */
function handoff(agent: string, waybill: string, own: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const partner = agent ? carrierIdFromName(agent) : undefined;
  const number = normalizeTrackingNumber(waybill);
  if (!partner || partner === 'transnet-couriers' || !number || number === own || !/^[A-Z0-9]{6,40}$/.test(number)) return {};
  return (detectCarrierMatch(number).candidates as string[]).includes(partner) ? { delivery_carrier: partner, delivery_tracking_number: number } : {};
}

/** The consignment's page: its booking, its proof of delivery and where it goes, without its references and contents. */
export function parseTransnetPage(html: string, raw: string): CarrierResult {
  const number = normalizeTransnetNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const shown = field(html, 'lblAWB');
  const booked = field(html, 'lblDate');
  const podDate = field(html, 'lblPODDate');
  const podTime = field(html, 'lblPODTime');
  const error = field(html, 'lblError');
  if (shown === null || booked === null || podDate === null || podTime === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking fields`);
  if (error) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not complete the lookup`);
  if (squeeze(shown) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another consignment`);
  const details = DETAILS.map((id) => field(html, id) ?? '');
  if (!booked && !podDate) {
    // The page for a number it does not hold leaves every field blank.
    if (details.every((value) => !value)) throw new NotFoundError(PROVIDER);
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  }

  const events: CarrierEvent[] = [];
  if (podDate) {
    const delivered = readTransnetClock(podDate, podTime);
    if (!delivered) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid delivery time`);
    events.push({ local_time: delivered, description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' });
  }
  if (booked) {
    const day = readTransnetClock(booked);
    if (!day) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid booking date`);
    events.push({ local_time: day, description: 'Booked', stage: 'registered', stage_source: 'carrier_map' });
  }
  const latest = events[0]!;
  const stage = latest.stage === 'delivered' ? 'delivered' : 'registered';
  const address = addressOf(html);
  const signer = stage === 'delivered' ? field(html, 'lblPODName') ?? '' : '';
  const note = field(html, 'lblSpclInstructions') ?? '';
  return {
    status: stage === 'delivered' ? 'delivered' : 'pending',
    current_stage: stage,
    current_stage_source: 'carrier_map',
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(address ? { receiver_address: address } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...handoff(details[7]!, details[8]!, number),
    events,
  };
}
