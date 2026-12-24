import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { xmlDocument, type XmlNode } from '../../core/transport/xml.js';
import { statusMap, totalTransportationStage } from './status.js';

export const PROVIDER = 'total-transportation';
// A long history is a few kilobytes.
export const TOTAL_TRANSPORTATION_MAX_BYTES = 256 * 1024;

// The trace reads a PRO as a whole number: it answers "0123" as PRO 123, so a leading zero would
// name another shipment. The PROs seen are seven digits; numbers past ten digits are none.
const NUMBER = /^[1-9]\d{0,9}$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;
// The answer Carrier Logistics' trace gives for a PRO it does not hold: "Invalid pronumber 9999999999".
const NOT_FOUND = /^Invalid pronumber(?: (\S+))?$/;
// The error page of Carrier Logistics' WebSpeed broker, for a lookup the tracker could not run.
const WEBSPEED = /WebSpeed error|WebSpeed Agent/i;
// Firewall and bot check pages, which could stand in for the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|requested URL was rejected|Request blocked|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|ERROR: The request could not be satisfied)/i;
// A town and its state, as the pickup and delivery rows give it: "La Puente, CA". Other remarks
// name a terminal by a short name ("Rancho") or no place ("On Local Delivery Truck").
const PLACE = /^\p{L}[\p{L} .'-]{0,59}, [A-Z]{2}$/u;
const POUNDS = /^\d{1,6}(?:\.\d+)?$/;
const POUNDS_TO_KG = 0.453_592_37;
const MAX_ROWS = 300;

/** A Total Transportation PRO: a whole number of up to ten digits, as typed. */
export function normalizeTotalTransportationNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Total Transportation PROs are up to ten digits, without a leading zero');
  return number;
}

function elements(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name && child.uri === '');
}

/** One text field; a repeated field or one that nests elements is a changed reply. */
function text(node: XmlNode, name: string, maxLength = 200): string {
  const found = elements(node, name);
  if (found.length > 1 || found[0]?.children.length) throw new SchemaError(PROVIDER, `Total Transportation returned an invalid ${name}`);
  return clean(found[0]?.text ?? '', maxLength);
}

/** A value that only adds to the result: a changed one is left out instead of failing the history. */
function extra(node: XmlNode, name: string, maxLength: number): string {
  const found = elements(node, name);
  return found.length === 1 && !found[0]!.children.length ? clean(found[0]!.text, maxLength) : '';
}

/** A row's date and 24-hour time as a wall clock. The trace gives no zone; a time without digits leaves the day. */
function wallClock(date: string, time: string): string {
  const parts = ISO_DAY.exec(date);
  const day = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!day) throw new SchemaError(PROVIDER, 'Total Transportation returned an invalid history date');
  if (!/\d/.test(time)) return day;
  const match = TIME.exec(time);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new SchemaError(PROVIDER, 'Total Transportation returned an invalid history time');
  return `${day}T${match[1]}:${match[2]}:00`;
}

/** One history row: its clock, the wording and its town when the remark names one. */
function rowOf(row: XmlNode): CarrierEvent {
  const description = text(row, 'histcode', 300);
  if (!description) throw new SchemaError(PROVIDER, 'Total Transportation returned a history row without its wording');
  const local_time = wallClock(text(row, 'histdate', 16), text(row, 'histtime', 16));
  const remark = text(row, 'histremarks', 120);
  const staged = totalTransportationStage(description);
  return {
    local_time,
    ...(PLACE.test(remark) ? { location: remark } : {}),
    description,
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/** The history rows, newest first and once each. */
function history(shipment: XmlNode): CarrierEvent[] {
  const lists = elements(shipment, 'shiphists');
  if (lists.length > 1) throw new SchemaError(PROVIDER, 'Total Transportation returned two histories');
  const list = lists[0];
  const rows = list ? elements(list, 'shiphist') : [];
  if (list && rows.length !== list.children.length) throw new SchemaError(PROVIDER, 'Total Transportation returned an unexpected history');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Total Transportation returned an oversized history');
  const seen = new Set<string>();
  const events = rows.map(rowOf).filter((event) => {
    const key = JSON.stringify([event.local_time, event.description, event.location]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // The trace lists the newest first; a list the other way round is turned round.
  return events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time! ? events.reverse() : events;
}

/** The shipment's weight in pounds, as kilograms. */
function weightKg(value: string): number | null {
  const pounds = POUNDS.test(value) ? Number(value) : Number.NaN;
  return Number.isFinite(pounds) && pounds > 0 ? Math.round(pounds * POUNDS_TO_KG * 1000) / 1000 : null;
}

/** The trace's error document: "Invalid pronumber" naming the number asked is the only missing shipment. */
function failure(root: XmlNode, pro: string): never {
  const messages = elements(root, 'errormessage');
  if (messages.length !== 1 || root.children.length !== 1 || messages[0]!.children.length) {
    throw new SchemaError(PROVIDER, 'Total Transportation returned an unexpected error document');
  }
  const match = NOT_FOUND.exec(clean(messages[0]!.text, 200));
  if (!match) throw new SchemaError(PROVIDER, 'Total Transportation answered with an error it does not usually give');
  if (match[1] === pro) throw new NotFoundError(PROVIDER);
  throw new IndeterminateError(PROVIDER, 'Total Transportation answered for another PRO');
}

/**
 * The reply of Total Transportation's XML trace on Carrier Logistics (`tot.pol/protracexml.htm`)
 * for one PRO, without a login: the shipment with its lifecycle, weight, history, newest first,
 * the consignee's town and who received it, or an error naming the number. The references and
 * quote number, the shipper's town, the terminals, the pallets and pieces and the delivery's clock
 * and status line are not read.
 */
export function parseTotalTransportation(xml: string, raw: string): CarrierResult {
  const pro = normalizeTotalTransportationNumber(raw);
  const root = xmlDocument(xml, TOTAL_TRANSPORTATION_MAX_BYTES);
  if (!root || root.uri !== '' || !['protrace', 'error'].includes(root.name)) {
    const head = xml.slice(0, 64_000);
    if (CHALLENGE.test(head)) throw new ChallengeError(PROVIDER, 'Total Transportation answered with a block page');
    if (WEBSPEED.test(head)) throw new IndeterminateError(PROVIDER, 'The Total Transportation tracker could not run the lookup');
    throw new SchemaError(PROVIDER, 'Total Transportation returned a reply that is not its trace document');
  }
  if (root.name === 'error') failure(root, pro);

  const number = text(root, 'pronumb', 32);
  if (!number) throw new SchemaError(PROVIDER, 'Total Transportation returned a shipment without its PRO');
  // A lookup that falls back to another reference names another shipment.
  if (number !== pro) throw new IndeterminateError(PROVIDER, 'Total Transportation answered for another shipment');

  const lifecycle = text(root, 'lifecycle', 80);
  // Carrier Logistics' trace files a rate quote under a PRO too; it has no freight behind it.
  if (text(root, 'lifecyclestatuscode', 8) === '0' || /^quote$/i.test(lifecycle)) {
    throw new IndeterminateError(PROVIDER, 'Total Transportation answered with a rate quote, not a shipment');
  }
  const delivered = /^delivered$/i.test(lifecycle) || text(root, 'prodelivered', 8).toLowerCase() === 'yes';
  const headline: ClassifiedWording | null = delivered ? { stage: 'delivered', source: 'carrier_map' } : null;
  const events = history(root);
  if (!events.length && !headline) throw new NoHistoryError(PROVIDER, 'Total Transportation lists the shipment without a history', { reason: 'listed' });

  // A delivery settles the stage; otherwise the newest staged row leads, past the rows that keep the stage before them.
  const lead = leadingScan(events, statusMap);
  const decided: ClassifiedWording | null = headline
    ?? (lead?.stage ? { stage: lead.stage as Stage, source: lead.stage_source ?? 'carrier_map' } : null);
  const newest = events[0];
  const weight = weightKg(text(root, 'weight', 16));
  const signer = delivered ? extra(root, 'receivedby', 120) : '';
  const region = [extra(root, 'deststate', 16), extra(root, 'destzip', 16)].filter(Boolean).join(' ');
  const town = [extra(root, 'destcity', 80), region].filter(Boolean).join(', ');
  return {
    status: decided ? languageStageStatus(decided.stage) : 'unknown',
    ...(decided ? { current_stage: decided.stage, current_stage_source: decided.source } : {}),
    // A delivery is shown as such, though the trace can list another row at the same minutes.
    last_status_text: (headline ? lifecycle || 'Delivered' : newest?.description) ?? (lifecycle || null),
    last_update: null,
    ...(newest ? { last_update_local: newest.local_time! } : {}),
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}
