import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { isRecord } from '../../core/types.js';
import { ecomCareStage, ecomCareStageText } from './status.js';

export const PROVIDER = 'ecom-care';
// A shipment's record is a few kilobytes with its route, cargo and activity.
export const ECOM_CARE_MAX_BYTES = 512 * 1024;

// "EC-7KQ4M-X9T2P": EC and two groups of five, from the letters and digits the tracking page's script allows.
const CODE = /^EC([2-9A-HJ-NP-Z]{5})([2-9A-HJ-NP-Z]{5})$/;
// An ISO time, with an offset when it is an instant.
const ISO = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const MAX_EVENTS = 500;

/** The tracking code on an ECOMCARE order, written as the page writes it. */
export function normalizeEcomCareNumber(raw: string): string {
  const match = typeof raw === 'string' && raw.length <= 30 ? CODE.exec(normalizeTrackingNumber(raw)) : null;
  if (!match) throw new InvalidInputError(PROVIDER, 'Enter the ECOMCARE tracking code, such as EC-7KQ4M-X9T2P');
  return `EC-${match[1]}-${match[2]}`;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max = 300): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** An instant as UTC, or a wall clock without a zone. */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  const raw = text(value, 40);
  if (!raw) return undefined;
  const match = ISO.exec(raw);
  if (!match) return invalid('ECOMCARE returned an invalid time');
  if (match[4] && match[2]) {
    const instant = new Date(raw.replace(' ', 'T'));
    return Number.isNaN(instant.getTime()) ? invalid('ECOMCARE returned an invalid time') : { time: instant.toISOString() };
  }
  return { local_time: match[2] ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : match[1] };
}

const dayOf = (value: unknown): string | undefined => {
  const raw = text(value, 40);
  return /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(raw) && !/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw.slice(0, 10) : undefined;
};

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

const clockKey = (event: CarrierEvent): string => event.time ?? event.local_time ?? '';

/**
 * Reads one `/api/tracking/<code>` record: the stages the page's journey shows, the activity rows
 * under it, the delivery estimate and the cargo's weight, and the size of a cargo of one carton. Cartons,
 * prices and the delivery carrier's own numbers stay behind.
 */
export function parseEcomCare(payload: unknown, code: string): CarrierResult {
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : invalid('ECOMCARE returned an unreadable reply');
  if (text(data.trackingCode, 20) !== code) throw new IndeterminateError(PROVIDER, 'ECOMCARE answered for another tracking code');
  const status = isRecord(data.status) ? data.status : invalid('ECOMCARE returned a shipment without its status');
  const stages = Array.isArray(data.stages) ? data.stages.filter(isRecord) : invalid('ECOMCARE returned a shipment without its stages');
  const rows = Array.isArray(data.events) ? data.events : invalid('ECOMCARE returned a shipment without its activity');
  if (rows.length > MAX_EVENTS) return invalid('ECOMCARE returned too many activity rows');

  const events: CarrierEvent[] = rows.map((row) => {
    if (!isRecord(row)) return invalid('ECOMCARE returned an invalid activity row');
    const title = text(row.title) || invalid('ECOMCARE returned an activity row without its title');
    const clock = clockOf(row.at);
    const worded = classifyWording(title, 'in_transit');
    return {
      ...clock, description: title,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}),
    };
  });
  // The journey's stages that are done or under way, each on the time the page gives it.
  for (const stage of stages) {
    const stageCode = text(stage.code, 30);
    if (stage.phase !== 'completed' && stage.phase !== 'current') continue;
    const mapped = ecomCareStage(stageCode);
    const clock = clockOf(stage.at);
    if (!clock) continue;
    events.push({ ...clock, description: text(stage.label, 80) || ecomCareStageText(stageCode) || stageCode, provider_code: stageCode,
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : {}) });
  }
  events.sort((a, b) => clockKey(b).localeCompare(clockKey(a)));

  const statusCode = text(status.code, 30);
  const current = stages.find((stage) => stage.phase === 'current') ?? [...stages].reverse().find((stage) => stage.phase === 'completed');
  const stage: Stage | undefined = ecomCareStage(statusCode) ?? (current ? ecomCareStage(text(current.code, 30)) : undefined);
  const eta = isRecord(data.eta) && data.eta.basis !== 'delivered' ? data.eta : undefined;
  const etaFrom = eta ? dayOf(eta.from) : undefined;
  const etaTo = eta ? dayOf(eta.to) ?? etaFrom : undefined;
  const latest = events[0];
  const cargo = isRecord(data.cargo) ? data.cargo : {};
  const size = isRecord(cargo.packageSizeCm) && cargo.packages === 1 ? cargo.packageSizeCm : {};
  const sides = [size.length, size.width, size.height];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(statusCode ? { provider_code: statusCode } : {}),
    last_status_text: text(status.headline, 120) || latest?.description || null,
    last_update: latest?.time ?? null,
    ...(latest?.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: stage === 'delivered' ? null : etaTo ?? null,
    ...(stage !== 'delivered' && etaFrom && etaTo && etaFrom !== etaTo ? { expected_delivery_from: etaFrom } : {}),
    ...(positive(cargo.weightKg) ? { weight_kg: cargo.weightKg } : {}),
    ...(sides.every(positive) ? { dimensions_text: `${sides.join(' × ')} cm` } : {}),
    events,
  };
}
