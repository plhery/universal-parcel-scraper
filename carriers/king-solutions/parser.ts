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
  return { status: stage ? languageStageStatus(stage) : 'unknown', ...(read ? { current_stage: read.stage, current_stage_source: read.source } : {}),
    last_status_text: item.status, last_update: [delivery, events[0]?.time].filter(Boolean).sort().at(-1) ?? null, expected_delivery: null,
    ...consignee(item), ...(signer ? { signed_by: signer } : {}),
    ...(delivery ? { delivered_at: delivery } : {}), ...(!events.length ? { summary_only: true } : {}), ...(omitted ? { history_truncated: true } : {}), events };
}
