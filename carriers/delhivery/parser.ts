import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, sinceLastMove, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { isDayAhead } from '../../core/result/window.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { isoTime, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { classifyDelhiveryMilestone, classifyDelhiveryScan, classifyDelhiveryStatus } from './status.js';

function scanTime(value: unknown) {
  const raw = clean(value, 64);
  // A calendar day is not a midnight scan. Require the supplied civil clock
  // before applying the feed's India timezone to an offset-less timestamp.
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(raw)
    ? isoTime(raw, 'Asia/Kolkata') : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (value: number) => String(value).padStart(2, '0');

// Freight milestones read "Sat, 29 Aug, 7:42 PM", India time without a year.
// The year is the one, no more than a year before the shipment's dated status,
// in which that day falls on that weekday; otherwise the text stays as written.
function milestoneTime(value: string, status: ParsedTime | null): ParsedTime | null {
  const match = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{1,2}) ([A-Z][a-z]{2}), (\d{1,2}):(\d{2}) ([AP]M)$/.exec(value);
  const month = match ? MONTHS.indexOf(match[3]!) : -1;
  if (!match || !status || month < 0 || Number(match[4]) < 1 || Number(match[4]) > 12) return null;
  const day = Number(match[2]);
  const hour = Number(match[4]) % 12 + (match[6] === 'PM' ? 12 : 0);
  const statusYear = Number(status.iso.slice(0, 4));
  for (const year of [statusYear, statusYear - 1]) {
    const date = new Date(Date.UTC(year, month, day));
    if (date.getUTCMonth() !== month || WEEKDAYS[date.getUTCDay()] !== match[1]) continue;
    const time = isoTime(`${year}-${pad(month + 1)}-${pad(day)}T${pad(hour)}:${match[5]}`, 'Asia/Kolkata');
    if (time && time.timestamp <= status.timestamp) return time;
  }
  return null;
}

/**
 * The day of an "Expected Delivery Date", which the reply writes "27 Dec 2026, Evening": the part of the day is no clock.
 * Without that label, "Arriving by Tomorrow" says the day is ahead too, where "Returned on 21 Dec" does not.
 */
function expectedDay(item: Record<string, unknown>): string | null {
  const label = clean(item.deliveryDateText_v1, 80);
  if (label ? !/^expected\b/i.test(label) : !/^arriving\b/i.test(clean(item.deliveryDate_v1, 80))) return null;
  const match = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})(?:,|$)/.exec(clean(item.deliveryDate, 64));
  const month = match ? MONTHS.indexOf(match[2]!) : -1;
  if (!match || month < 0) return null;
  const date = new Date(Date.UTC(Number(match[3]), month, Number(match[1])));
  return date.getUTCMonth() === month ? date.toISOString().slice(0, 10) : null;
}

export function normalizeDelhiveryNumber(raw: string): string {
  const number = raw.replace(/[\s.-]/g, '');
  if (!/^(?:\d{13,14}|\d{16})$/.test(number)) throw new InvalidInputError('Delhivery', 'Delhivery requires a waybill of thirteen, fourteen or sixteen digits');
  return number;
}

/** The town the parcel is addressed to, postcode first. A customer's own return goes to the seller, and its reply still names the customer's town. */
function addressedTown(item: Record<string, unknown>, address: Record<string, unknown>): string {
  if (item.currentFlow === 'Reverse') return '';
  const pincode = typeof address.pincode === 'string' && /^[1-9]\d{5}$/.test(address.pincode.trim()) ? address.pincode.trim() : '';
  return [pincode, noteText(address.city, 80)].filter(Boolean).join(' ');
}

/** The person on the round, whom the remark of its scan names: "Our executive Asha Sample is on their way to deliver your package". */
const COURIER = /^Our executive (\p{L}[\p{L}\p{M} .'-]{1,60}?) is on (?:their|his|her) way to deliver your (?:package|shipment)\b/iu;

/** A status's words. "Dispatched" of a return pickup (type PP) is the courier on the way to collect the parcel, not to deliver it. */
const typedLabel = (label: string, type: unknown): string => type === 'PP' && /^dispatched$/i.test(label) ? 'Dispatched for pickup' : label;

/** A status of a parcel sent back to its origin: its movement is the return under way, its delivery the seller's. */
function sentBack(classified: ClassifiedStatus | undefined): ClassifiedStatus | undefined {
  const stage = classified && returnLegStage(classified.stage);
  return !stage || stage === classified.stage ? classified : { status: 'exception', stage };
}

export function parseDelhivery(payload: unknown, number: string): CarrierResult {
  const requested = normalizeDelhiveryNumber(number);
  if (!isRecord(payload) || payload.statusCode !== 200 || !Array.isArray(payload.data) || payload.data.length > 100) throw new SchemaError('Delhivery');
  if (!payload.data.length && payload.message === 'invalid AWB or very old package') throw new NotFoundError('Delhivery');
  const matches = payload.data.filter(isRecord).filter(item =>
    (typeof item.awb === 'string' ? item.awb.trim()
      : typeof item.awb === 'number' && Number.isSafeInteger(item.awb) ? String(item.awb) : '') === requested);
  if (matches.length !== 1) throw new SchemaError('Delhivery', 'Delhivery did not return one matching shipment');
  const item = matches[0]!;
  if (!isRecord(item.status) || !Array.isArray(item.trackingStates)) throw new SchemaError('Delhivery');
  const description = clean(item.status.status, 200);
  if (!description) throw new IndeterminateError('Delhivery', 'Delhivery returned no current status');
  const returning = item.status.statusType === 'RT' || item.currentFlow === 'Returned' || item.currentFlow === 'Reverse';
  // RETURNED names a flow, including parcels still travelling to the sender.
  // The separate shipment status establishes movement or completed delivery.
  const snapshotDescription = returning && description.toUpperCase() === 'RETURNED'
    ? clean(item.hqStatus, 200) : typedLabel(description, item.status.statusType);
  // A status token reads as its words, "WAITING_PICKUP" as "Waiting pickup", which the map still classifies.
  const snapshotWords = statusWords(snapshotDescription);
  const instructions = noteText(item.status.instructions);
  const current = classifyDelhiveryStatus(snapshotDescription, instructions);
  // A customer's own return, the reverse flow, is a parcel on its way until the seller has it.
  let mapped = returning && (item.currentFlow !== 'Reverse' || current?.stage === 'delivered') ? sentBack(current) : current;
  const updated = scanTime(item.status.statusDateTime);
  const currentTimeText = clean(item.status.statusDateTime, 64);
  const recipient = isRecord(item.addressInfo) ? item.addressInfo : {};
  const receiverName = noteText(recipient.name);
  const receiverAddress = [noteText(recipient.address, 400), addressedTown(item, recipient)].filter(Boolean).join('\n');
  // A freight waybill is one box or the master of a consignment, which Delhivery numbers apart (its LR number).
  const consignment = clean(typeof item.lrn === 'number' ? String(item.lrn) : item.lrn, 40);
  const couriers = new Map<CarrierEvent, NamedCourier>();
  const events: CarrierEvent[] = [];
  // A scan's own label, beside the wording that adds its remark.
  const labels = new Map<CarrierEvent, string>();
  const remarked = new Set<CarrierEvent>();
  const seen = new Set<string>();
  const reached = typeof item.currentTrackIndex === 'number' && Number.isSafeInteger(item.currentTrackIndex) ? item.currentTrackIndex : -1;
  let deliveredAt: ParsedTime | null = null;
  let scanEvents = 0;
  const milestones = new Set<CarrierEvent>();
  // Only completed scans and reached milestones become events. States past the
  // current index are the website's future progress rail and never claim movement.
  for (const [index, state] of item.trackingStates.slice(0, 100).entries()) {
    if (!isRecord(state)) throw new SchemaError('Delhivery', 'Delhivery returned an incomplete tracking state');
    if (state.scans !== undefined && state.scans !== null && !Array.isArray(state.scans)) {
      throw new SchemaError('Delhivery', 'Delhivery returned invalid scan history');
    }
    const scans: unknown[] = Array.isArray(state.scans) ? state.scans : [];
    // Freight replies date a reached milestone rather than its scans (a pickup
    // milestone can have none), so the milestone becomes an event of its own.
    const milestone = clean(state.label, 200);
    const milestoneText = clean(state.date, 64);
    const milestoneAt = milestone && milestoneText ? milestoneTime(milestoneText, updated) : null;
    const status = milestone ? classifyDelhiveryMilestone(milestone) : undefined;
    // A missed delivery takes the index back from "Out for Delivery" to "On the Way". The milestone it
    // leaves past the index keeps a date no later than the status: reached, unlike the rail's. A
    // delivered or returned one is never read so.
    const left = index > reached && milestoneAt !== null && !['delivered', 'returned'].includes(status?.stage ?? '');
    // The return's own round and its end, in the flow of a shipment sent back.
    const back = item.currentFlow === 'Reverse' || (returning && /^(?:out for return|returned)$/i.test(milestone));
    if ((index <= reached || left) && milestone && milestoneText
      && !scans.some(scan => isRecord(scan) && clean(scan.scanDateTime, 64))) {
      const classified = item.currentFlow === 'Reverse' && status?.stage === 'delivered' ? sentBack(status) : status;
      if (classified?.stage === 'delivered' && milestoneAt && (!deliveredAt || milestoneAt.timestamp > deliveredAt.timestamp)) deliveredAt = milestoneAt;
      const event: CarrierEvent = { description: milestone, ...(milestoneAt ? { time: milestoneAt.iso } : { provider_time_text: milestoneText }),
        ...(classified ? { stage: classified.stage } : {}), ...(back ? { provider_leg: 'return' } : {}) };
      events.push(event);
      milestones.add(event);
    }
    if (state.scans === undefined || state.scans === null) continue;
    for (const scan of scans.slice(0, 100)) {
      if (!isRecord(scan)) throw new SchemaError('Delhivery', 'Delhivery returned an incomplete scan row');
      if (events.length >= 500) continue;
      const label = typedLabel(clean(scan.scan, 200), scan.scanType);
      if (!label) throw new SchemaError('Delhivery', 'Delhivery returned a scan with no description');
      const time = scanTime(scan.scanDateTime);
      const timeText = clean(scan.scanDateTime, 64);
      const location = clean(scan.cityLocation, 160);
      const returnScan = scan.scanType === 'RT' || item.currentFlow === 'Reverse';
      const remark = noteText(scan.scanNslRemark);
      const key = `${time?.timestamp ?? timeText}\u0000${label}\u0000${remark}\u0000${location}\u0000${returnScan ? 'return' : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const scanStatus = classifyDelhiveryScan(label, remark);
      const classified = returnScan && (item.currentFlow !== 'Reverse' || scanStatus?.stage === 'delivered') ? sentBack(scanStatus) : scanStatus;
      const event: CarrierEvent = { description: withNote(label, remark), ...(time ? { time: time.iso } : timeText ? { provider_time_text: timeText } : {}), ...(location ? { location } : {}),
        ...(classified ? { stage: classified.stage } : {}), ...(returnScan ? { provider_leg: 'return' } : {}) };
      events.push(event);
      labels.set(event, label);
      if (remark) remarked.add(event);
      const courier = COURIER.exec(remark)?.[1];
      if (courier) couriers.set(event, { name: courier });
      scanEvents += 1;
    }
  }
  // Anonymous tracking shows only the latest scan, undated. A reply holding that one scan and
  // nothing else, in the status's stage and leg, shows the status itself: the dated snapshot
  // takes the scan's words and place, rather than the status token alone.
  const only = events.length === 1 && scanEvents === 1 ? events[0]! : undefined;
  // The status keeps a shipment waiting near its recipient in transit; its one scan says the round missed them, or was refused.
  if (only && remarked.has(only) && !returning && (only.stage === 'failed_attempt' || only.stage === 'exception') && mapped?.stage === 'in_transit') {
    mapped = { status: 'exception', stage: only.stage };
  }
  const latest = only && updated && mapped && !only.time && !only.provider_time_text && only.stage === mapped.stage
    && (only.provider_leg === 'return') === returning ? only : undefined;
  // "Pending" says less than the status it comes with, "Reached dest city".
  const latestWords = latest && !/^pending$/i.test(latest.description!) ? latest.description! : snapshotWords;
  if (latest) {
    events[0] = { description: remarked.has(latest) ? latest.description : withNote(latestWords, instructions), time: updated!.iso, ...(latest.location ? { location: latest.location } : {}),
      stage: mapped!.stage, ...(returning ? { provider_leg: 'return' } : {}), summary_snapshot: true };
    if (couriers.has(latest)) couriers.set(events[0], couriers.get(latest)!);
  }
  // Repeated scan labels cannot bind a summary timestamp to a particular
  // historical location. Keep the dated status snapshot separate. A dated
  // delivered milestone already records the delivery the status repeats.
  const deliveryRecorded = mapped?.stage === 'delivered' && deliveredAt !== null;
  // A milestone shows the minute, the status its seconds: a status in the stage and leg of the
  // milestone dated at its minute repeats that milestone ("OUT_DELIVERY" and "Out for Delivery").
  const minute = updated ? updated.timestamp - updated.timestamp % 60_000 : Number.NaN;
  const milestoneRecorded = [...milestones].find(event => event.time && Date.parse(event.time) === minute
    && event.stage === mapped?.stage && (event.provider_leg === 'return') === returning);
  if (milestoneRecorded) milestoneRecorded.description = withNote(milestoneRecorded.description!, instructions);
  if (snapshotDescription && !latest && !deliveryRecorded && !milestoneRecorded && (!updated || !events.some(event => event.time && Date.parse(event.time) === updated.timestamp
    && (labels.get(event) ?? event.description)?.toUpperCase() === snapshotWords.toUpperCase() && event.stage === mapped?.stage
    && (!returning || event.provider_leg === 'return')))) {
    events.unshift({ description: withNote(snapshotWords, instructions), ...(updated ? { time: updated.iso } : currentTimeText ? { provider_time_text: currentTimeText } : {}),
      ...(mapped ? { stage: mapped.stage } : {}), ...(returning ? { provider_leg: 'return' } : {}), summary_snapshot: true });
  }
  const dated = events.filter(event => event.time);
  if (listsNewestFirst(dated) === false) dated.reverse();
  // The status snapshot stays ahead of a scan at its instant.
  dated.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!) || Number(Boolean(b.summary_snapshot)) - Number(Boolean(a.summary_snapshot)));
  const undated = events.filter(event => !event.time);
  // A freight status can date a later proof-of-delivery audit: its delivered milestone dates the delivery.
  const deliveryTime = deliveredAt ?? updated;
  const day = mapped?.status === 'delivered' || returning ? null : expectedDay(item);
  const status = { time: updated?.iso, ...(mapped ? { stage: mapped.stage } : {}) };
  // Undated scans stand in the order of the website's rail, oldest first.
  const round = dated.some((event) => couriers.has(event)) ? dated : [...undated].reverse();
  const scanDay = ({ time }: { time?: string | null }) => (time ? DateTime.fromISO(time).setZone('Asia/Kolkata').toISODate() : null);
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: latest && !returning ? events[0]!.description! : withNote(statusWords(typedLabel(description, item.status.statusType)), instructions), last_update: updated?.iso ?? null,
    expected_delivery: day && isDayAhead(day, [status, ...dated, ...undated], scanDay) ? day : null,
    ...(mapped?.status === 'delivered' && deliveryTime ? { delivered_at: deliveryTime.iso } : {}),
    ...(receiverName ? { receiver_name: receiverName } : {}), ...(receiverAddress ? { receiver_address: receiverAddress } : {}),
    ...courierFields(sinceLastMove([status, ...round]).map((event) => couriers.get(event))), ...(/^\d{6,20}$/.test(consignment) ? { shipment_number: consignment } : {}),
    ...(item.isInternational === false ? { destination_country: 'IN' } : {}),
    timezone: 'Asia/Kolkata', events: [...dated, ...undated].slice(0, 100) };
}

/** A remark, name or address as text: a string with a letter in it, never a link. */
function noteText(value: unknown, max = 200): string {
  const text = clean(value, max);
  return /\p{L}/u.test(text) && !/https?:\/\//i.test(text) && !/^n\/?a$/i.test(text) ? text : '';
}

/** A label with Delhivery's remark in brackets, "Pending (Consignee unavailable)", unless the remark repeats it. */
function withNote(label: string, note: string): string {
  return note && note.toUpperCase() !== label.toUpperCase() ? `${label} (${note})` : label;
}

function statusWords(value: string): string {
  return /^[A-Z]+(?:_[A-Z]+)+$/.test(value) ? value.charAt(0) + value.slice(1).toLowerCase().replaceAll('_', ' ') : value;
}
