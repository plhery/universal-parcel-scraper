import { carrierIdFromName } from '../../core/catalog/hints.js';
import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, holdsCollectionCode, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'King Solutions';
const stages = new Map<string, Stage>([['Enroute', 'in_transit'], ['Delivered', 'delivered']]);

// Who signed, as a note on a delivery says it: "Delivered, signed by Sample Person".
const SIGNER = /\bdelivered\b.*\bsigned (?:for )?by\b\s*:?\s*(\S.*?)[.\s]*$/i;

/** The consignee of the shipment record, and its town, state and ZIP code. */
function consignee(item: Record<string, unknown>): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const [name, city, state, zip] = ['destName', 'destCity', 'destState', 'destZip'].map((key) => (typeof item[key] === 'string' ? clean(item[key], 120) : ''));
  const address = [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/** The line that hauls the shipment and its own pro number, when the catalog knows the line. */
function haulier(item: Record<string, unknown>, asked: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const carrier = typeof item.carrier === 'string' ? carrierIdFromName(clean(item.carrier, 120)) : null;
  const pro = clean(item.carrierProNum, 40).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!carrier || !/^(?=.*\d)[A-Z0-9]{4,40}$/.test(pro)) return {};
  return { delivery_carrier: carrier, ...(pro === asked ? {} : { delivery_tracking_number: pro }) };
}

/** The estimated delivery's day. Its hour repeats the pickup's, four o'clock in Minnesota, so only the day says something. */
function estimatedDay(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 8.64e15) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(value));
}

/** A status's stage: the map, else the shared wording rules, else none. */
function statusStage(status: string): ClassifiedWording | null {
  const mapped = stages.get(status);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(status, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

function instant(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 8.64e15) throw new SchemaError(PROVIDER, 'Invalid trace date');
  return new Date(value).toISOString();
}

export function parseReply(body: string, number: string): CarrierResult {
  let data: unknown;
  try { data = JSON.parse(body); } catch { throw new SchemaError(PROVIDER, 'Invalid tracking response'); }
  if (!isRecord(data) || !Array.isArray(data.trackResults) || !Array.isArray(data.unknownPros) || !Array.isArray(data.erroneousPros)) throw new SchemaError(PROVIDER, 'Missing PRO results');
  if (!data.trackResults.length && !data.erroneousPros.length && data.unknownPros.length === 1 && data.unknownPros[0] === number) throw new NotFoundError(PROVIDER);
  const result: unknown = data.trackResults[0];
  if (data.trackResults.length !== 1 || !isRecord(result) || !isRecord(result.trackItem)) throw new IndeterminateError(PROVIDER, 'Expected one matched shipment');
  const item = result.trackItem;
  if (result.searchString !== number || result.proNum !== item.proNumber || (item.proNumber !== number && item.carrierProNum !== number)) throw new IndeterminateError(PROVIDER, 'PRO mismatch');
  if (typeof item.status !== 'string' || !item.status.trim() || !Array.isArray(result.externalNotes)) throw new SchemaError(PROVIDER, 'Incomplete shipment');
  const read = statusStage(item.status);
  const stage = read?.stage;
  let omitted = false;
  const events: CarrierEvent[] = result.externalNotes.flatMap((note: unknown) => {
    if (!isRecord(note) || typeof note.comments !== 'string' || !note.comments.trim()) throw new SchemaError(PROVIDER, 'Invalid trace note');
    // The notes are written by hand: one holding a code costs only its own row.
    if (holdsCollectionCode(note.comments)) { omitted = true; return []; }
    const noteStage = typeof note.traceStatus === 'string' ? statusStage(note.traceStatus) : null;
    return [{ time: instant(note.traceDate), description: note.comments.trim(), ...(noteStage ? { stage: noteStage.stage, stage_source: noteStage.source } : {}) }];
  });
  events.sort((a, b) => b.time!.localeCompare(a.time!));
  const signer = stage === 'delivered' ? events.map((event) => SIGNER.exec(event.description!)?.[1]).find(Boolean) : undefined;
  const delivery = stage === 'delivered' && item.actualDeliveryDate ? instant(item.actualDeliveryDate) : undefined;
  const sender = clean(item.pickupName, 120);
  return { status: stage ? languageStageStatus(stage) : 'unknown', ...(read ? { current_stage: read.stage, current_stage_source: read.source } : {}),
    last_status_text: item.status, last_update: [delivery, events[0]?.time].filter(Boolean).sort().at(-1) ?? null,
    // The record keeps its first estimate once the shipment is held, refused or waiting for collection.
    expected_delivery: stage && ['delivered', 'returned', 'exception', 'ready_for_pickup'].includes(stage) ? null : estimatedDay(item.estDeliveryDate),
    ...(sender ? { sender_name: sender } : {}), ...consignee(item), ...haulier(item, number), ...(signer ? { signed_by: signer } : {}),
    ...(delivery ? { delivered_at: delivery } : {}), ...(!events.length ? { summary_only: true } : {}), ...(omitted ? { history_truncated: true } : {}), events };
}
