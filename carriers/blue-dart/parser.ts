import { load, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { classifyBlueDartStatus, isBlueDartReturn, stageOnTheWayBack } from './status.js';

export function normalizeBlueDartNumber(raw: string): string {
  const number = raw.replace(/[\s.-]/g, '');
  if (!/^\d{11}$/.test(number)) throw new InvalidInputError('Blue Dart', 'Blue Dart requires an eleven-digit waybill');
  return number;
}

/** The rows' own labels, in the page's shipment tables. */
const isTable = ($: CheerioAPI, table: Element, heading: string): boolean =>
  $(table).find('th').toArray().some(th => clean($(th).text(), 100) === heading);

/** The shipment table's fields by label: a page repeating its number or status names no single shipment. */
function shipmentFields($: CheerioAPI, table: Element): Map<string, string> {
  const fields = new Map<string, string>();
  $(table).find('tr').each((_, row) => {
    const label = clean($(row).find('th').first().text(), 100);
    if (['Waybill No', 'Status'].includes(label) && fields.has(label)) {
      throw new SchemaError('Blue Dart', 'Blue Dart returned ambiguous shipment fields');
    }
    fields.set(label, clean($(row).find('td').first().text(), 500));
  });
  return fields;
}

/** The estimated day of delivery the page writes as "24 Dec 2026". */
function expectedDay(text: string | undefined): string | null {
  const time = zonedTime(`${text ?? ''} 00:00`, 'dd MMM yyyy HH:mm', 'Asia/Kolkata', { locale: 'en' });
  return time?.iso.slice(0, 10) ?? null;
}

function scans($: CheerioAPI, table: Element, back: boolean): CarrierEvent[] {
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  $(table).find('tr').slice(0, 500).each((_, row) => {
    const cells = $(row).children('td');
    if (!cells.length || (cells.length === 1 && Number(cells.first().attr('colspan')) >= 4)) return;
    if (cells.length !== 4) throw new SchemaError('Blue Dart', 'Blue Dart returned an incomplete scan row');
    const location = clean(cells.eq(0).text(), 160);
    const description = clean(cells.eq(1).text(), 500);
    if (!description) throw new SchemaError('Blue Dart', 'Blue Dart returned a scan with no description');
    const date = clean(cells.eq(2).text(), 64);
    const clock = clean(cells.eq(3).text(), 32);
    const local = `${date} ${clock}`;
    const time = zonedTime(local, 'dd MMM yyyy HH:mm', 'Asia/Kolkata', { locale: 'en' });
    // Keep a recognizable clock with an unresolved date. Other text in the
    // clock cell is not timestamp evidence and must not enter the event.
    const timeText = clean(`${date} ${/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock) ? clock : ''}`, 96);
    const key = `${time?.iso ?? local}\u0000${description}\u0000${location}`;
    if (seen.has(key)) return;
    seen.add(key);
    const stage = back ? stageOnTheWayBack(description) : classifyBlueDartStatus(description)?.stage;
    events.push({ description, ...(location ? { location } : {}), ...(time ? { time: time.iso } : timeText ? { provider_time_text: timeText } : {}),
      ...(stage ? { stage } : {}), ...(back ? { provider_leg: 'return' } : {}) });
  });
  return events;
}

export function parseBlueDart(html: string, number: string): CarrierResult {
  const requested = normalizeBlueDartNumber(number);
  const $ = load(html);
  const shipments = new Map<string, Map<string, string>>();
  for (const table of $('table').toArray().filter(table => isTable($, table, 'Waybill No'))) {
    const fields = shipmentFields($, table);
    const waybill = fields.get('Waybill No') ?? '';
    // The page repeats a new waybill's block under the old one's and on its own, for its script to remove one.
    if (waybill === requested && shipments.has(waybill)) throw new SchemaError('Blue Dart', 'Blue Dart returned ambiguous shipments');
    if (!shipments.has(waybill)) shipments.set(waybill, fields);
  }
  if (!shipments.size) {
    const activatesReasons = $('script:not([src])').toArray().some(e => /\$\(\s*(['"])#reasons\1\s*\)\s*\.show\(\s*\)/.test($(e).text()));
    if (activatesReasons && $('#reasons h4').toArray().some(e => clean($(e).text(), 300).startsWith('There is no information on the Waybill/Reference Number/Order Number currently.'))) {
      throw new NotFoundError('Blue Dart');
    }
    throw new SchemaError('Blue Dart', 'Blue Dart returned no shipment summary');
  }
  const fields = shipments.get(requested);
  if (!fields) throw new SchemaError('Blue Dart', 'Blue Dart returned a different shipment');
  // A shipment sent back or redirected goes on under a new waybill, whose block the page adds. Any other shipment
  // beside the one asked for is a page the reader does not know.
  const next = fields.get('New Waybill No');
  const onward = next && next !== requested ? shipments.get(next) : undefined;
  if (shipments.size !== (onward ? 2 : 1)) throw new SchemaError('Blue Dart', 'Blue Dart returned ambiguous shipments');
  const histories = $('table').toArray().filter(table => isTable($, table, 'Status and Scans'));
  const tableOf = (waybill: string) => histories.find(table => $(table).closest('[id^="SCAN"]').attr('id') === `SCAN${waybill}`);
  if (onward ? !tableOf(requested) : histories.length !== 1) throw new SchemaError('Blue Dart', 'Blue Dart returned invalid scan tables');
  const back = onward !== undefined && isBlueDartReturn(fields.get('Status') ?? '');
  const onwardTable = onward ? tableOf(next!) : undefined;
  // The portal lists newest first; unresolved dates cannot reorder that evidence.
  const events = [...(onwardTable ? scans($, onwardTable, back) : []), ...scans($, onward ? tableOf(requested)! : histories[0]!, false)];
  if (!events.length) throw new IndeterminateError('Blue Dart', 'Blue Dart returned no scan history');
  const latest = events[0]!;
  // The summary can keep an older row's words after newer scans, as a network delay before the
  // hub's arrival scan; the newest row then speaks for the parcel when its wording is known. It can
  // also cut a row's last word, which that row then gives.
  const told = (onwardTable ? onward : fields)?.get('Status') ?? '';
  const words = events.map(event => event.description?.toLowerCase() ?? '');
  const exact = words.indexOf(told.toLowerCase());
  const summaryRow = exact >= 0 || !told ? exact : words.findIndex(row => row.startsWith(`${told.toLowerCase()} `));
  const summary = events[summaryRow]?.description ?? told;
  // A shipment on its way has a summary of its own, which no scan repeats: the newest row says where it is.
  const general = /^in transit await delivery information$/i.test(summary);
  const current = latest.stage && latest.description && (summaryRow > 0 || general) ? latest.description : summary;
  const mapped = classifyBlueDartStatus(current);
  // The summary's recipient of a delivered shipment is who took it.
  const recipient = fields.get('Recipient') ?? '';
  // The town it goes to: a redirected shipment's is on its new waybill, and one sent back keeps the recipient's.
  const town = (back ? undefined : onward?.get('To')) || fields.get('To') || '';
  const stage = back && onwardTable ? stageOnTheWayBack(current) : mapped?.stage;
  const status = back && onwardTable && stage ? 'exception' : mapped?.status ?? 'unknown';
  // The way back's estimate is the sender's, not the recipient's.
  const expected = status === 'delivered' || back || stage === 'returned' ? null : expectedDay((onward ?? fields).get('Expected Date of Delivery'));
  return { status, ...(stage ? { current_stage: stage } : {}),
    last_status_text: current || latest.description, last_update: latest.time ?? null, timezone: 'Asia/Kolkata',
    ...(status === 'delivered' && latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(/\p{L}/u.test(recipient) ? { [status === 'delivered' ? 'signed_by' : 'receiver_name']: recipient } : {}),
    ...(/\p{L}{2}/u.test(town) ? { receiver_address: town } : {}),
    expected_delivery: expected, events: events.slice(0, 100) };
}
