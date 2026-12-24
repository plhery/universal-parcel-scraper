/**
 * KwickBox's tracking box on kwick-box.com. The home page, or its address `/<number>/`, posts `{number}` to
 * `system.kwick-box.com/api/public/track`. Only HTTP 200 is a shipment, which the page draws whole: its number
 * (`number`), its reference (`uniqueReference`), the shipper, the delivery address, weight, dimensions, description and
 * rows (`trackingEntries`: `date`, `status`). The page names five status codes and shows any other as it is. A number
 * the service does not hold gets HTTP 400 with `shipmenT_NOT_FOUND`. The rows, the shipper and the delivery address are
 * read; the page writes the weight and the dimensions without a unit.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'KwickBox';
export const KWICK_BOX_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page opens a number from its address only when it is all digits; the API reference's example has twelve, and its
// number field takes up to 30 characters.
const NUMBER = /^\d{6,30}$/;
// "2026-03-04T10:20:30", with a space, without seconds, with a fraction of up to seven digits or with an offset.
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,7})?)?(Z|[+-]\d{2}:?\d{2})?$/i;
// The key of the service's answer for a number it does not hold.
const NOT_FOUND = /^shipment_not_found$/i;

// The page's titles for the status codes it names, with the stage each gives.
const CODES: ReadonlyMap<string, { label: string; stage: Stage }> = new Map([
  ['AcceptOffer', { label: 'Pending Delivery', stage: 'registered' }],
  ['ItemStoredInWarehouse', { label: 'Kwickbox warehouse', stage: 'in_transit' }],
  ['ItemAssignedToCourier', { label: 'Out for delivery', stage: 'out_for_delivery' }],
  ['ItemDeliveredToCustomer', { label: 'Delivered', stage: 'delivered' }],
  ['ReturnedToCompanyStore', { label: 'Failed Delivery', stage: 'returned' }],
]);

/** The stage of a row's status code. */
export function kwickBoxStage(code: string | null): Stage | undefined {
  return code === null ? undefined : CODES.get(code)?.stage;
}

const STATUS_MAP: CarrierStatusMap = { stage: (code) => kwickBoxStage(code), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A KwickBox number, without spaces. */
export function normalizeKwickBoxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 digits`);
  return number;
}

/** A row's clock: an instant when it carries an offset, else the wall clock the page shows. */
function clockOf(value: unknown): { time: string; at: number } | { local_time: string; at: number } {
  const match = CLOCK.exec(text(value, 40));
  const fail = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  if (!match) throw fail();
  const local = `${match[1]}T${match[2]}:${match[3] ?? '00'}`;
  const at = Date.parse(`${local}Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) throw fail();
  if (!match[4]) return { local_time: local, at };
  const time = explicitOffsetTime(`${local}${match[4].toUpperCase()}`);
  if (!time) throw fail();
  return { time: time.iso, at: time.timestamp };
}

/** The error the service's HTTP 400 answer stands for: not found only under its not-found key. */
export function kwickBoxRefusal(body: string): NotFoundError | IndeterminateError {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    reply = null;
  }
  if (isRecord(reply) && Object.keys(reply).some((key) => NOT_FOUND.test(key))) {
    return new NotFoundError(PROVIDER, `${PROVIDER} has no shipment under this number`);
  }
  return new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
}

/** The service's shipment for one number: its rows newest first. */
export function parseKwickBoxReply(body: string, raw: string): CarrierResult {
  const number = normalizeKwickBoxNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('trackingEntries' in reply || 'number' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page shows the shipment's number and reference; a reply that names one must name the number asked.
  const named = [reply.number, reply.uniqueReference].map((value) => squeeze(text(value, 64))).filter(Boolean);
  if (named.length && !named.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = reply.trackingEntries ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const code = text(row.status, 80);
    // A row without a status or a clock says nothing that can be placed among the others.
    if (!code || !text(row.date, 40)) continue;
    const { at, ...clock } = clockOf(row.date);
    const key = JSON.stringify([clock, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    // The page shows its title for a code it names, and any other code as it is.
    const known = CODES.get(code);
    const description = known?.label ?? code;
    const worded = known ? { stage: known.stage, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    kept.push({ at, index: kept.length, event: { ...clock, description, provider_code: code,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the reply gives.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const sender = text(reply.shipperName, 160);
  const address = text(reply.address, 300);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(sender ? { sender_name: sender } : {}),
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
