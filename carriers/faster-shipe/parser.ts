import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { scanStage } from './status.js';

const provider = 'faster-shipe';

/**
 * The recipient's name and town, and the driver once the parcel is on its way to the recipient: the
 * driver named before that may be the one who collects it. One in another shape is left out.
 */
function people(reply: Record<string, unknown>): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'courier_name'> {
  const text = (key: string) => typeof reply[key] === 'string' ? clean(reply[key], 120) : '';
  const name = text('receiverName'), town = text('receiverCity');
  const driver = reply.status === 'transit' || reply.status === 'delivered' ? text('driver') : '';
  return { ...(name ? { receiver_name: name } : {}), ...(town ? { receiver_address: town } : {}), ...(driver ? { courier_name: driver } : {}) };
}

export function parseTracking(text: string, number: string, httpStatus: number): CarrierResult {
  let reply: unknown;
  try { reply = JSON.parse(text); }
  catch { throw new SchemaError(provider, 'Tracking service returned invalid JSON'); }
  if (!isRecord(reply)) throw new SchemaError(provider, 'Invalid shipment reply');
  if (httpStatus === 404 && reply.error === 'لم يُعثر على شحنة بهذا الرقم') throw new NotFoundError(provider);
  if (httpStatus !== 200 || !Array.isArray(reply.timeline)) throw new SchemaError(provider, 'Missing shipment timeline');
  if (reply.id !== number) throw new IndeterminateError(provider, 'Shipment identity mismatch');
  const current = reply.timeline.filter((step: unknown) => isRecord(step) && step.current === true);
  const step: unknown = current[0];
  if (current.length !== 1 || !isRecord(step) || step.status !== reply.status || typeof step.label !== 'string' || !step.label.trim()) {
    throw new SchemaError(provider, 'Inconsistent current milestone');
  }
  const stage = scanStage(step.label);
  return { status: stage ? languageStageStatus(stage.stage) : 'unknown',
    ...(stage ? { current_stage: stage.stage, current_stage_source: stage.source } : {}),
    last_status_text: step.label, ...people(reply), events: [], summary_only: true };
}
