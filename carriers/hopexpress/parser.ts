/**
 * Hopexpress's tracker. Its tracking page posts `ajax=yes`, `task=search` and the code as
 * `data[package_tracking_search]` back to itself, and the page's script reads the JSON reply: `flag`
 * false with the notice in `info` for a code it does not hold, else `flag` true with the code
 * (`shipmentCode`), a summary as HTML label and value pairs (`htmlTable`), the scans
 * (`historyStatuses`: `statusTime`, `statusValue`), a fiscal receipt link and the recipient's service
 * panels. The page shows each scan's time as it comes, so a time without an offset is a wall clock.
 *
 * The summary's masked recipient, address and town are read. The panels, which offer the recipient's options, are not.
 *
 * The site runs D Express's tracking theme, block for block, on its own tracker, so its scans are
 * staged by D Express's wording map, else the shared wording rules.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { load } from '../../core/transport/html.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { dexpressStage, statusMap } from '../d-express/status.js';

export const PROVIDER = 'Hopexpress';
// A reply is a few kilobytes: a short summary and a dozen scans.
export const HOPEXPRESS_MAX_BYTES = 256 * 1024;
// The form asks for twelve characters; its example is two letters and ten digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{12}$/;
// "20.04.2026 12:12:43", or the year first, with or without seconds.
const DAY_FIRST = /^(\d{2})\.(\d{2})\.(\d{4})\.? (\d{2}):(\d{2})(?::(\d{2}))?$/;
const YEAR_FIRST = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
// The tracker's notice for a code it does not hold, with or without the diacritic.
const NOT_FOUND = /^Po(?:s|š)iljka ne postoji\.?$/i;
const MAX_ROWS = 200;
const MAX_EVENTS = 100;

/** The recipient's name and their address with the town under it, masked, from the summary's label and value pairs. */
function recipientOf(html: unknown): { name: string; address: string } {
  const fields = new Map<string, string>();
  let label = '';
  if (typeof html === 'string') {
    const $ = load(html.slice(0, 64_000));
    $('dl').first().children().each((_index, node) => {
      const item = $(node);
      const value = clean(item.text(), 200);
      if (item.is('dt')) label = value.replace(/\s*:$/, '');
      else if (item.is('dd') && label) {
        // The page's own placeholder for a missing value.
        fields.set(label, value === '-' ? '' : value);
        label = '';
      }
    });
  }
  return { name: fields.get('Primalac') ?? '', address: [fields.get('Adresa'), fields.get('Grad')].filter(Boolean).join('\n') };
}

/** A Hopexpress code in capitals and without spaces, as the page sends it. */
export function normalizeHopexpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} shipment codes are twelve letters and digits`);
  return number;
}

/** A scan's wall clock, checked as a real date and time. The reply gives no zone. */
function wallClock(value: unknown): string {
  const text = typeof value === 'string' ? clean(value, 40) : '';
  const day = DAY_FIRST.exec(text);
  const year = day ? null : YEAR_FIRST.exec(text);
  const parts = day ? [day[3], day[2], day[1], day[4], day[5], day[6]] : year ? year.slice(1, 7) : null;
  if (!parts) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const [y, mo, d, h, mi] = parts.slice(0, 5).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (y < 2000 || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h || mi > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  return `${parts[0]}-${parts[1]}-${parts[2]}T${parts[3]}:${parts[4]}:${parts[5] ?? '00'}`;
}

/**
 * The reply of the tracking page's lookup for one code: a code it does not hold is `flag` false
 * with its notice; a known one names its code and lists its scans, each a wall clock and a wording.
 */
export function parseHopexpress(payload: unknown, raw: string): CarrierResult {
  const number = normalizeHopexpressNumber(raw);
  if (!isRecord(payload) || typeof payload.flag !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid envelope`);
  if (!payload.flag) {
    if (typeof payload.info === 'string' && NOT_FOUND.test(clean(payload.info, 200))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (typeof payload.shipmentCode !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its code`);
  if (normalizeTrackingNumber(clean(payload.shipmentCode, 64)).toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  }
  const rows = payload.historyStatuses ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const scans: { event: CarrierEvent; local: string; index: number }[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = typeof row.statusValue === 'string' ? clean(row.statusValue, 200) : '';
    if (!description) throw new SchemaError(PROVIDER, `${PROVIDER} returned a scan without wording`);
    const local = wallClock(row.statusTime);
    const identity = JSON.stringify([local, description]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const staged = dexpressStage(description);
    scans.push({ local, index, event: { local_time: local, description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  });
  if (!scans.length) throw new NoHistoryError(PROVIDER);

  // Newest first; scans on the same clock keep the reply's order, the later one newer.
  scans.sort((left, right) => right.local.localeCompare(left.local) || right.index - left.index);
  const events = scans.map(({ event }) => event);
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const recipient = recipientOf(payload.htmlTable);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(recipient.name ? { receiver_name: recipient.name } : {}),
    ...(recipient.address ? { receiver_address: recipient.address } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
