import { load, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { clean } from '../../core/transport/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, zonedTime } from '../../core/time/index.js';
import { classifyCiblexStatus, comparableText, keepsCiblexStage } from './status.js';

export function normalizeCiblexTrackingNumber(raw: string): string {
  const number = raw.replace(/\s/g, '');
  if (!/^(?:\d{14}|\d{24})$/.test(number)) throw new InvalidInputError('Ciblex', 'Ciblex requires exactly 14 or 24 digits');
  return number;
}

/** The extranet answered without a page, which one more try can get. */
export class CiblexEmptyReply extends IndeterminateError {}

export function ciblexTrackingUrl(raw: string): string {
  const url = new URL('https://secure.extranet.ciblex.fr/extranet/client/corps.php');
  url.search = new URLSearchParams({ module: 'colis', colis: normalizeCiblexTrackingNumber(raw) }).toString();
  return url.toString();
}

function scanTime(rawDate: string, rawClock: string): { time?: string; local_time?: string; provider_time_text?: string } {
  const [date, clock] = [paddedDate(rawDate), paddedDate(rawClock)];
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date);
  const day = match && calendarDay(Number(match[3]), Number(match[2]), Number(match[1]));
  // A scan dated by its day alone keeps that day.
  if (day && !clock) return { local_time: day };
  if (day && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(clock)) {
    const local = `${day}T${clock.length === 5 ? `${clock}:00` : clock}`;
    const parsed = zonedTime(`${date} ${clock}`, clock.length === 8 ? 'dd/MM/yyyy HH:mm:ss' : 'dd/MM/yyyy HH:mm', 'Europe/Paris');
    const unique = DateTime.fromISO(local, { zone: 'Europe/Paris' }).getPossibleOffsets().length === 1;
    if (parsed?.iso.startsWith(local) && unique) return { time: parsed.iso };
    return { local_time: local };
  }
  const text = clean(`${rawDate} ${rawClock}`, 64);
  return text ? { provider_time_text: text } : {};
}

/**
 * A scan's place, and whether it is one of Ciblex's depots. A depot label is
 * kept as "TOWN 68 (68)" writes it, and as the town alone of "TOWN 44 (44 49X)"
 * and of "TOWN 69", whose department, written once, must be a French one. Any
 * other place, which can be the recipient's address, is kept as written,
 * without a depot code.
 */
function scanPlace(raw: string): { place: string; depot: boolean } {
  const value = clean(raw, 200);
  if (/^([\p{Letter}\p{Mark} .'/-]{1,70}) (\d{2,3}) \(\2\)$/u.test(value)) return { place: value, depot: true };
  const depot = /^([\p{Letter}\p{Mark} .'/-]{1,70}) (?:(\d{2,3}) \(\2 [A-Z0-9]{1,4}\)|(?:0[1-9]|[1-8]\d|9[0-5]|97[1-6]))$/u.exec(value);
  if (depot) return { place: depot[1]!.trim(), depot: true };
  const place = value.replace(/ \(\d{2,3} [A-Z0-9]{1,4}\)$/, '');
  return { place: /\p{L}/u.test(place) ? place : '', depot: false };
}

/** The sender's and the recipient's names and address lines, from the table that can frame the two side by side. */
function partyBlocks($: CheerioAPI, tables: readonly AnyNode[]): { name: string; address: string[] }[] {
  const framed = tables.map(table => $(table).find('tr')).filter(rows => rows.first().children('td, th')
    .map((_, node) => comparableText($(node).text())).get().join('|') === 'expediteur|destinataire');
  return [0, 1].map((column) => {
    const lines = framed.length === 1 ? framed[0]!.slice(1).toArray().map(row => clean($(row).children('td').eq(column).text(), 200)) : [];
    const [name = '', ...address] = lines.map(line => (/[\p{L}\d]/u.test(line) ? line : ''));
    return { name, address: address.filter(Boolean) };
  });
}

export function parseCiblexTrackingHtml(html: string, raw: string): CarrierResult {
  const number = normalizeCiblexTrackingNumber(raw);
  if (!html.trim()) throw new CiblexEmptyReply('Ciblex', 'Ciblex returned an empty tracking response');
  const $ = load(html);
  $('script, style, noscript').remove();
  const banners = $('.t_bandeau_detail td').toArray().map(node => clean($(node).text(), 500))
    .filter(text => /SUIVI\s+COLIS/i.test(text));
  if (!banners.length && $('.f_erreur').length) throw new IndeterminateError('Ciblex', 'Ciblex did not return bound parcel information');
  if (banners.length !== 1) throw new SchemaError('Ciblex', 'Ciblex did not return one shipment identifier');
  // The native banner can append a shorter numeric annotation and merchant
  // reference in parentheses. Neither is an identity alias or projected data.
  const identity = /^SUIVI\s+COLIS\s*:\s*(\d{14}|\d{24})(?:\s*\([^()\r\n]{1,160}\))*$/i.exec(banners[0]!);
  if (!identity || identity[1] !== number) throw new SchemaError('Ciblex', 'Ciblex returned a different shipment');
  // The history is the bordered table under its four columns. A shipment's page can also frame its sender and
  // recipient in a bordered table ("Expéditeur", "Destinataire").
  const bordered = $('table[border="2"]').toArray();
  const histories = bordered.filter(table => $(table).find('tr').first().children('td, th')
    .map((_, node) => comparableText($(node).text())).get().join('|') === 'date|heure livraison|action|lieu');
  if (histories.length > 1) throw new SchemaError('Ciblex', 'Ciblex returned ambiguous tracking history');
  if (!histories.length) throw new SchemaError('Ciblex', bordered.length ? 'Ciblex tracking columns changed' : 'Ciblex returned no tracking table');
  const rows = $(histories[0]).find('tr');
  if (rows.length > 501) throw new SchemaError('Ciblex', 'Ciblex returned excessive tracking history');
  // The page Ciblex shows for any number it has no scans for, a label not yet
  // scanned or one it never issued: an answer about the number, not an outage.
  if (rows.length === 1) throw new NoHistoryError('Ciblex', 'Ciblex returned no parcel history', { reason: 'portal_not_found' });
  const [sender, receiver] = partyBlocks($, bordered);
  // Places that are no depot, on the scans of a delivery or of a problem with it: the recipient's address.
  const recipientPlaces: string[] = [];
  const scanned: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows.slice(1).toArray()) {
    const cells = $(row).children('td');
    if (cells.length !== 4) throw new SchemaError('Ciblex', 'Ciblex returned an incomplete scan');
    const date = clean(cells.eq(0).text(), 32);
    const clock = clean(cells.eq(1).text(), 24);
    const rawLabel = cells.eq(2).text();
    if (!rawLabel.trim() || rawLabel.length > 200) throw new SchemaError('Ciblex', 'Ciblex returned an invalid scan');
    const label = clean(rawLabel, 200);
    // Deduplicate native scans before their places are shortened.
    const key = JSON.stringify([date, clock, label, clean(cells.eq(3).text(), 200)]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = classifyCiblexStatus(label);
    const { place: location, depot } = scanPlace(cells.eq(3).text());
    if (location && !depot && (['delivered', 'exception'].includes(mapped.status) || /\d/.test(location))) recipientPlaces.push(location);
    scanned.push({ ...scanTime(date, clock), description: mapped.description, provider_status: label, location,
      ...(mapped.status !== 'unknown' ? { stage: mapped.stage } : {}) });
  }
  // Native position is authoritative when any clock is unresolved. Fully
  // dated histories can be ordered by instant with stable equal-time ties.
  if (scanned.every(event => event.time)) scanned.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const events = scanned;
  const latest = events[0]!;
  // A label that leaves the parcel its stage does not decide: the newest other scan does.
  const current = events.find(event => !keepsCiblexStage(String(event.provider_status))) ?? latest;
  const mapped = classifyCiblexStatus(String(current.provider_status));
  return { status: mapped.status, ...(mapped.status !== 'unknown' ? { current_stage: mapped.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, expected_delivery: null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(mapped.stage === 'delivered' && current.time ? { delivered_at: current.time } : {}),
    ...(sender!.name ? { sender_name: sender!.name } : {}),
    ...(receiver!.name ? { receiver_name: receiver!.name } : {}),
    ...(receiver!.address.length || recipientPlaces.length ? { receiver_address: receiver!.address.join('\n') || recipientPlaces[0]! } : {}),
    timezone: 'Europe/Paris', ...(events.length > 100 ? { history_truncated: true } : {}), events: events.slice(0, 100) };
}
