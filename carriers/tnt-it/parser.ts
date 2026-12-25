import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { xmlDocument, type XmlNode } from '../../core/transport/xml.js';
import { normalizeTntItalyNumber } from './number.js';
import { tntItalyStage } from './status.js';

export { normalizeTntItalyNumber };

export const PROVIDER = 'TNT Italy';
// A reply is padded with blanks to some tens of kilobytes.
export const TNT_ITALY_MAX_BYTES = 512 * 1024;
// Every scan is at an Italian depot.
const ZONE = 'Europe/Rome';
// The reply names its DTD by a relative path; only that declaration is dropped before parsing.
const DOCTYPE = /^(\s*<\?xml[^>]*\?>\s*)<!DOCTYPE ResultSet SYSTEM "traOU\.dtd">/;
// Akamai's refusal and bot checks that can come instead of the reply.
const CHALLENGE = /<title>\s*Access Denied|errors\.edgesuite\.net|_abck|bm-verify|sec-if-cpt|captcha/i;
// "Nessun dato rientra nei criteri di scelta": the tracker's own answer for a number it does not know.
const NOT_FOUND = '00015';
// The page sends the visitor to fedex.com for a shipment FedEx carries.
const FEDEX = '40000';
const MAX_SHIPMENTS = 20;
const MAX_ROWS = 300;
const MAX_EVENTS = 100;
// Left the origin depot.
const DEPARTED = '07';
// The depot of a transit scan that is at none: the network's own name.
const NETWORK = /^NETWORK TNT$/i;
// The stages at which a delivery is still ahead.
const AHEAD: ReadonlySet<Stage | undefined> = new Set<Stage | undefined>(['registered', 'accepted', 'in_transit', 'out_for_delivery', 'failed_attempt']);

function children(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name && !child.uri);
}

/** A leaf's text; a field with markup inside, or given twice, is a changed reply. */
function field(node: XmlNode, name: string, maxLength = 300): string {
  const found = children(node, name);
  if (found.length > 1 || found[0]?.children.length) throw new SchemaError(PROVIDER, `TNT Italy returned a malformed ${name}`);
  return clean(found[0]?.text ?? '', maxLength);
}

interface Scan { event: CarrierEvent; timestamp: number; index: number }

/**
 * One consignment's scans, newest first. Each is a depot's wall clock in
 * Italy, to the minute, with a day that drops its leading zero. The depot is
 * the location when the reply marks it for display and it names one.
 */
function history(consignment: XmlNode): Scan[] {
  const rows = children(consignment, 'StatusDetails');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'TNT Italy returned an oversized history');
  const scans: Scan[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const code = field(row, 'StatusCode', 16).toUpperCase();
    const description = field(row, 'StatusDescription');
    const time = zonedTime(`${field(row, 'StatusDate', 16)} ${field(row, 'StatusTime', 16)}`, 'd/M/yyyy H:mm', ZONE);
    if (!description || !time) throw new SchemaError(PROVIDER, 'TNT Italy returned an incomplete scan');
    const depot = field(row, 'TrackingDisplayDepot', 4) === 'Y' ? field(row, 'Depot', 120) : '';
    const location = NETWORK.test(depot) ? '' : depot;
    const key = JSON.stringify([time.iso, code, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const stage = code ? tntItalyStage(code, description) : undefined;
    scans.push({ event: {
      time: time.iso, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    }, timestamp: time.timestamp, index });
  });
  return scans.sort((a, b) => b.timestamp - a.timestamp || a.index - b.index);
}

/** The recipient's name and address, the postcode, town and province on their own line, and its country, the destination. */
function recipient(consignment: XmlNode): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'destination_country'> {
  const details = children(consignment, 'ReceiverDetails')[0];
  if (!details) return {};
  const name = field(details, 'RcvName', 160);
  const town = ['RcvZIP', 'RcvTown', 'RcvProvince'].map((part) => field(details, part, 120)).filter(Boolean).join(' ');
  const address = [field(details, 'RcvAddress', 200), town].filter(Boolean).join('\n');
  const country = countryCode(field(details, 'RcvCountry', 80));
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}), ...(country ? { destination_country: country } : {}) };
}

/**
 * The due date, which the page shows as the planned delivery ("Data prevista consegna") of a parcel on its way until that
 * day has passed. A parcel without one has no such field. The page adds the hour a "10:00 Express" is due by, kept until
 * it has passed.
 */
function dueDay(consignment: XmlNode, service: string, stage: Stage | undefined, events: readonly CarrierEvent[], readAt: number): string | null {
  const due = (clock: string) => zonedTime(`${field(consignment, 'DueDate', 32).replaceAll('.', '/')} ${clock}`, 'd/M/yyyy H:mm', ZONE);
  const end = due('23:59');
  if (!end || end.timestamp < readAt || !AHEAD.has(stage)) return null;
  const day = end.iso.slice(0, 10);
  if (!isDayAhead(day, events, (event) => event.time)) return null;
  const hour = /^(?:9|10|12):00(?= )/.exec(service)?.[0];
  const by = hour ? due(hour) : null;
  return by && by.timestamp > readAt ? `${day} ${by.iso.slice(11, 16)}` : day;
}

/** Where a parcel held for collection waits, as the page shows it: the FedEx point the reply names, else the depot of its scan. */
function heldAt(consignment: XmlNode, depot: string | undefined): string | undefined {
  const point = children(consignment, 'DOPDetails')[0];
  if (!point) return depot;
  const province = field(point, 'DOPProvince', 40);
  const town = [field(point, 'DOPPostcode', 20), field(point, 'DOPTown', 120), province && `(${province})`].filter(Boolean).join(' ');
  return [field(point, 'DOPName', 160), field(point, 'DOPAddress', 200), town].filter(Boolean).join('\n') || depot;
}

/** Why the tracker answered without a shipment. */
function refusal(error: XmlNode): never {
  const code = field(error, 'Code', 16);
  if (code === NOT_FOUND) throw new NotFoundError(PROVIDER);
  if (code === FEDEX) throw new IndeterminateError(PROVIDER, 'TNT Italy sends this shipment to FedEx\'s tracker');
  throw new IndeterminateError(PROVIDER, `TNT Italy answered with error ${code || 'without a code'}`);
}

// What a reply that is not the tracking XML starts with, its first tag's name or "text": the night
// maintenance sends one, and the name, unlike the body, carries nothing of a shipment.
const FIRST_TAG = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+([A-Za-z][\w:.-]{0,30})[^>]*>\s*)?<([A-Za-z][\w:.-]{0,30})/;
function replyShape(body: string): string {
  const match = FIRST_TAG.exec(body.slice(0, 4096));
  return match ? `<${(match[2] ?? match[1])!.toLowerCase()}>` : 'text';
}

/**
 * The XML tnt.it's tracking page reads for one waybill. A number it does not
 * know is error 00015. Waybills are reused: every consignment with the number
 * is listed, and the one with the most recent scan is the parcel. `readAt` is
 * when the reply was read, in milliseconds.
 */
export function parseTntItaly(xml: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeTntItalyNumber(raw);
  // Its page gets the same blank reply for every waybill while the tracker is down, as in its night maintenance.
  if (!xml.trim()) throw new IndeterminateError(PROVIDER, 'TNT Italy returned an empty reply');
  const root = xmlDocument(xml.replace(DOCTYPE, '$1'), TNT_ITALY_MAX_BYTES);
  if (!root || root.name !== 'ResultSet' || root.uri) {
    if (CHALLENGE.test(xml.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'TNT Italy answered with a browser check');
    throw new SchemaError(PROVIDER, `TNT Italy returned a reply that is not its tracking XML (${replyShape(xml)})`);
  }
  const consignments = children(root, 'Consignment');
  const errors = children(root, 'RuntimeError');
  if (!consignments.length) {
    if (errors.length === 1) refusal(errors[0]!);
    throw new SchemaError(PROVIDER, 'TNT Italy returned neither a shipment nor an error');
  }
  if (consignments.length > MAX_SHIPMENTS) throw new SchemaError(PROVIDER, 'TNT Italy returned excessive shipments');
  const shipments = consignments
    .filter((consignment) => normalizeTrackingNumber(field(consignment, 'ConNo', 64)) === number)
    .map((consignment) => ({ consignment, scans: history(consignment) }));
  if (!shipments.length) throw new SchemaError(PROVIDER, 'TNT Italy answered for another shipment');
  const newest = ({ scans }: { scans: Scan[] }) => scans[0]?.timestamp ?? -Infinity;
  const { consignment, scans } = shipments.reduce((best, shipment) => newest(shipment) > newest(best) ? shipment : best);
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'TNT Italy lists the shipment without scans', { reason: 'listed' });

  const events = scans.map(({ event }) => event);
  // A courier's collection has no scan of its own: the origin depot's departure, with only the booking before it,
  // is when FedEx took the parcel.
  const oldestFirst = [...events].reverse();
  const moved = oldestFirst.findIndex((event) => event.stage && event.stage !== 'registered');
  const firstMove = moved > 0 && oldestFirst.slice(0, moved).some((event) => event.stage === 'registered') ? oldestFirst[moved] : undefined;
  if (firstMove?.provider_code === DEPARTED && firstMove.stage === 'in_transit') firstMove.stage = 'accepted';
  const latest = events[0]!;
  const stage = events.find((event) => event.stage)?.stage as Stage | undefined;
  // The delivery's own clock, to the second; the delivery scan can be a minute apart.
  const delivered = stage === 'delivered' ? zonedTime(field(consignment, 'DeliveryDate', 32), 'd/M/yyyy, H:mm:ss', ZONE) : null;
  const signedBy = stage === 'delivered' ? field(consignment, 'CollectionName', 160) : '';
  const details = children(consignment, 'ConsignmentDetails')[0];
  const service = details ? field(details, 'ServiceType', 80) : '';
  const from = children(consignment, 'SenderDetails')[0];
  const sender = from ? field(from, 'SendName', 160) : '';
  const point = stage === 'ready_for_pickup' ? heldAt(consignment, latest.location) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: dueDay(consignment, service, stage, events, readAt),
    ...(delivered ? { delivered_at: delivered.iso } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(service ? { service_name: service } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(/\p{L}/u.test(sender) && !sender.includes('*') ? { sender_name: sender } : {}),
    ...recipient(consignment),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
