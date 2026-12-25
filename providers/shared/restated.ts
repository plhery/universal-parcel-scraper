import { carrierIdFromName } from '../../core/catalog/hints.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { ALIBABA_KEYS } from '../../core/result/statusKeys.js';
import { languageStageStatus } from '../../core/status/language.js';
import type { Stage } from '../../generated/catalog.js';
import { yieldsToWording } from '../seventeentrack/status.js';
import { classifyEvent } from './result.js';

/**
 * One step of Alibaba.com's feed under the words it comes in: its Chinese or its status key, and the English a provider
 * gives for it. A provider can answer with one or the other from one lookup to the next, or with both, and 17TRACK
 * relays the Chinese and the keys. An ellipsis in the Chinese is a value the English repeats in the same order.
 */
const ALIBABA_STEPS: readonly (readonly [relayed: string, english: string])[] = [
  ['下单成功，等待包裹全部到仓', 'Order successful, waiting for all packages to arrive at the warehouse'],
  ['揽收异常：经客户同意,更改收派时间', 'Pickup exception: the delivery time has been changed with customer approval.'],
  ['服务商回传面单', 'Carrier has returned the waybill'],
  ['包裹已出库，国际快递单号 …', 'The package has been dispatched from the warehouse, international express waybill number …'],
  ...Object.entries(ALIBABA_KEYS),
  ['航班起飞', 'Flight departure'],
  ['Flight take off', 'Flight departure'],
  ['航班到达', 'Flight arrival'],
  ['航班已起飞', 'Flight has taken off'],
  ['航班已到达', 'The flight has arrived'],
  ['航班已起飞，实际航班号…，实际起飞时间…，预计到达时间…',
    'The flight has departed. Actual flight number: …. Actual departure time: …. Estimated arrival time: ….'],
  ['航班已到达，实际航班号…，实际起飞时间…，实际到达时间…',
    'The flight has arrived; the actual flight number is …; the actual departure time is …; the actual arrival time is …'],
  ['清关开始', 'Customs clearance begins'],
  ['清关完成', 'Customs clearance completed'],
  ['目的地清关开始', 'Customs clearance at the destination has started.'],
  ['目的地清关完成', 'Customs clearance at the destination is complete.'],
  // Steps no provider was seen to give in English.
  ['清关', 'Customs clearance'],
  ['包裹已配载航班', 'The package has been booked on a flight'],
  ['货物等待中转', 'The package is waiting for transfer'],
  ['末端承运商已提取', 'The last-mile carrier has picked up the package'],
  ['末端承运商已提取，待送达', 'The last-mile carrier has picked up the package, which awaits delivery'],
  ['安排投递', 'Arranged for delivery'],
  ['快件已签收', 'Delivered'],
];

const ESCAPED = /[.*+?^${}()|[\]\\]/g;
const STEPS = new Map([['alibaba-com-logistics', ALIBABA_STEPS.map(([relayed, english]) => ({
  relayed: new RegExp(`^${relayed.split('…').map((part) => part.replace(ESCAPED, '\\$&')).join('(.{1,40}?)')}[.。]?$`, 'u'),
  english: english.split('…'),
}))]]);

/** A step's words in the English its feed also comes in, with the values the relayed words give; undefined for any other words. */
function restatedStep(carrier: string | null, description: string): string | undefined {
  for (const { relayed, english } of STEPS.get(carrier ?? '') ?? []) {
    const values = relayed.exec(description.trim());
    if (values) return english.map((part, index) => (index ? values[index] : '') + part).join('');
  }
  return undefined;
}

/** Whether a row stored in one wording of a feed's step is that step under the words it now comes in, whichever feed's. */
export function isRestated(stored: string, incoming: string): boolean {
  return [...STEPS.keys()].some((carrier) => restatedStep(carrier, stored) === incoming.trim());
}

/**
 * A provider's answer with each step of a feed that comes in several wordings (`STEPS`) in one of them, so the step
 * keeps one row whichever wording and provider the next lookup brings. The words are read again where the provider gave
 * no stage of its own for the scan, or 17TRACK's generic transit. The carrier is the one the scan names
 * (`reporting_carrier`), else the parcel's (`discovered_carrier`).
 */
export function withOneWording(result: CarrierResult, source: string): CarrierResult {
  const events: CarrierEvent[] = Array.isArray(result.events) ? result.events : [];
  const parcel = typeof result.discovered_carrier === 'string' ? result.discovered_carrier : null;
  let changed = false;
  const reworded = events.map((event) => {
    const carrier = typeof event.reporting_carrier === 'string' ? carrierIdFromName(event.reporting_carrier) ?? null : parcel;
    const description = restatedStep(carrier, event.description ?? '');
    if (description === undefined) return event;
    changed = true;
    const coded = event.stage_source === 'carrier_map' && !(source === '17TRACK' && yieldsToWording(event.provider_code ?? ''));
    const read = classifyEvent(description);
    return { ...event, description, ...(coded || read.stage === 'pending' ? {} : read) };
  });
  if (!changed) return result;
  const current = reworded.find((event) => event.stage && event.stage !== 'pending');
  const restaged = current && current.stage !== result.current_stage && events[reworded.indexOf(current)]?.stage !== current.stage;
  return { ...result, events: reworded,
    ...(result.last_status_text === events[0]!.description ? { last_status_text: reworded[0]!.description } : {}),
    ...(restaged ? { status: languageStageStatus(current.stage as Stage), current_stage: current.stage, current_stage_source: current.stage_source } : {}) };
}
