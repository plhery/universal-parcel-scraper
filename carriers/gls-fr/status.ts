/**
 * GLS France status codes.
 *
 * The public consignee endpoint reports letter codes and no human wording:
 * `statutEvenement` and `typeEvenement` on every event, `statutColis` on the
 * parcel. This map is therefore the only status source for the adapter, and the
 * English descriptions below are ours, not GLS's. A code that is not listed
 * stays unmapped: the adapter emits the event without a stage and the sync
 * classifies and records it for review.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { cleanScalar } from '../../core/transport/text.js';
import type { Stage } from '../../generated/catalog.js';

export interface GLSFranceStatusMetadata {
  status: CarrierStatus;
  stage: Stage;
  description: string;
}

/**
 * GLS's frontend treats DEL as a rescheduled delay by default. It only marks
 * the parcel as failed when the newest event has typeEvenement=LIV.
 */
export const DELAYED_DELIVERY: GLSFranceStatusMetadata = {
  status: 'in_transit',
  stage: 'in_transit',
  description: 'Delivery delayed',
};
export const FAILED_DELAYED_DELIVERY: GLSFranceStatusMetadata = {
  status: 'exception',
  stage: 'failed_attempt',
  description: 'Delivery delayed',
};

export const GLS_FRANCE_STATUSES = new Map<string, GLSFranceStatusMetadata>([
  ['CON', { status: 'pending', stage: 'registered', description: 'Shipment information received' }],
  ['REC', { status: 'in_transit', stage: 'accepted', description: 'Parcel received at GLS depot' }],
  ['EXP', { status: 'in_transit', stage: 'in_transit', description: 'Parcel in transit' }],
  ['PBC', { status: 'in_transit', stage: 'in_transit', description: 'Parcel in transit' }],
  ['DOU', { status: 'in_transit', stage: 'customs', description: 'Parcel in customs clearance' }],
  ['TRV', { status: 'out_for_delivery', stage: 'out_for_delivery', description: 'Out for delivery' }],
  ['LIV', { status: 'delivered', stage: 'delivered', description: 'Delivered' }],
  ['LTV', { status: 'delivered', stage: 'delivered', description: 'Delivered' }],
  ['LTL', { status: 'delivered', stage: 'delivered', description: 'Delivered, left at the requested place' }],
  ['LIL', { status: 'delivered', stage: 'delivered', description: 'Delivered, left at the requested place' }],
  ['LIT', { status: 'delivered', stage: 'delivered', description: 'Delivered to a neighbour' }],
  ['LTT', { status: 'delivered', stage: 'delivered', description: 'Delivered to a neighbour' }],
  ['INC', { status: 'exception', stage: 'exception', description: 'Incomplete delivery information' }],
  ['PBP', { status: 'exception', stage: 'failed_attempt', description: 'Parcel delivery issue' }],
  ['NLI', { status: 'exception', stage: 'failed_attempt', description: 'Delivery attempt unsuccessful' }],
  ['NLK', { status: 'exception', stage: 'failed_attempt', description: 'Locker delivery unsuccessful' }],
  ['NLP', { status: 'exception', stage: 'failed_attempt', description: 'ParcelShop delivery unsuccessful' }],
  ['RET', { status: 'exception', stage: 'exception', description: 'Returning to sender' }], // Returned once the sender has it: LIR.
  ['PBA', { status: 'exception', stage: 'failed_attempt', description: 'Not delivered: address problem' }],
  ['SIN', { status: 'exception', stage: 'exception', description: 'Shipment incident' }],
  ['LIP', { status: 'out_for_delivery', stage: 'ready_for_pickup', description: 'Ready for pickup at GLS ParcelShop' }],
  ['LTP', { status: 'out_for_delivery', stage: 'ready_for_pickup', description: 'Ready for pickup at GLS ParcelShop' }],
  ['LIK', { status: 'out_for_delivery', stage: 'ready_for_pickup', description: 'Ready for pickup at GLS Locker' }],
  ['LTK', { status: 'out_for_delivery', stage: 'ready_for_pickup', description: 'Ready for pickup at GLS Locker' }],
  ['PAQ', { status: 'out_for_delivery', stage: 'ready_for_pickup', description: 'Ready for pickup at GLS depot' }],
  // These additional values are present in the current official tracking frontend.
  ['DEP', { status: 'in_transit', stage: 'in_transit', description: 'ParcelShop delivery planned' }],
  ['DEK', { status: 'in_transit', stage: 'in_transit', description: 'Locker delivery planned' }],
  ['DEL', DELAYED_DELIVERY],
  ['LIR', { status: 'exception', stage: 'returned', description: 'Returned to sender' }],
  ['CCO', { status: 'pending', stage: 'registered', description: 'Parcel prepared by the sender for collection' }],
  ['TRA', { status: 'in_transit', stage: 'in_transit', description: 'Parcel in transit' }],
  ['MRP', { status: 'out_for_delivery', stage: 'ready_for_pickup', description: 'Ready for pickup at GLS ParcelShop' }],
]);

/**
 * What an event's reason (`codefamille.codemotif.codesousmotifEvenement`) says of a delivery that its
 * code does not, as the portal words it.
 */
const DELIVERY_REASONS = new Map([
  ['1.10.20', 'Delivered, collected at GLS depot'],
  ['47.1.2', 'Delivered to a neighbour'],
  ['47.2.1', 'Delivered, left at the requested place'],
  ['47.3.0', 'Delivered, collected at GLS ParcelShop'],
]);

/** Our description of a delivery with this reason, or undefined when its code says as much. */
export function glsFranceDeliveryWords(reason: string): string | undefined {
  return DELIVERY_REASONS.get(reason);
}

/** Why a parcel was not delivered, is late or goes back, by the same reason, as the portal explains it to the recipient. */
const CAUSES: ReadonlyMap<string, string> = new Map(([
  [['2.1.0', '2.3.5', '2.6.1', '2.7.5', '2.8.0', '2.8.7', '2.13.0', '2.14.0', '2.14.7', '49.2.0'], 'refused by the recipient'],
  [['2.15.7', '2.15.8', '2.15.9', '2.15.10', '2.15.11'], 'the planned GLS ParcelShop could not take it'],
  [['58.2.0', '58.2.1', '58.2.2', '58.2.3'], 'the planned GLS Locker could not take it'],
  [['3.13.6'], 'the address needs more details'],
  [['3.13.10'], 'intercom name or key code missing'],
  [['3.13.13'], 'problem with the postcode or town'],
  [['43.5.0'], 'address problem'],
  [['8.1.1'], 'nobody was home'],
  [['15.1.0', '15.1.4', '15.1.11', '15.2.6', '15.2.9', '33.1.0', '33.2.10', '33.3.0', '33.4.0', '33.4.8', '33.5.0', '33.6.0', '33.7.12',
    '36.0.0', '43.3.0', '43.17.0', '43.19.0', '43.20.0', '43.21.0'], 'incident'],
  [['15.2.10', '43.8.0'], 'waiting for the other parcels of the order'],
  [['43.13.0', '43.13.3'], 'the recipient asked for another day'],
  [['58.3.0', '58.5.0'], 'not collected in time'],
] as const).flatMap(([reasons, cause]) => reasons.map((reason) => [reason, cause] as const)));

/** Our description of a failed, late or returning parcel with this reason, or undefined when the portal gives none. */
export function glsFranceProblemWords(code: string, { stage, description }: GLSFranceStatusMetadata, reason: string): string | undefined {
  const cause = CAUSES.get(reason);
  if (!cause) return undefined;
  if (code === 'RET' || (code === 'DEL' && stage === 'in_transit')) return `${description}: ${cause}`;
  return stage === 'failed_attempt' || stage === 'exception' ? `Not delivered: ${cause}` : undefined;
}

/** The type of an event that is the recipient's or the sender's instruction, which moves nothing. */
export const INSTRUCTION = 'ACT';
/** The instructions, by `categorieActionEvenement.codeActionEvenement`, as the portal words them. */
const INSTRUCTIONS = new Map([
  ['RL.1', 'new delivery date'],
  ['RL.8', 'new delivery date'],
  ['RL.13', 'new address'],
  ['RL.14', 'new address'],
  ['RL.21', 'delivery to a safe place'],
  ['RL.22', 'new delivery date'],
  ['RL.23', 'another GLS ParcelShop'],
  ['RL.24', 'delivery to a GLS ParcelShop'],
  ['DR.20', 'collection at GLS depot'],
  ['RT.15', 'return requested'],
  ['RT.27', 'return to sender'],
  ['RE.16', 'new address'],
  ['RE.25', 'delivery to a GLS ParcelShop'],
  ['RE.28', 'held by customs'],
]);

/** Our description of an instruction. A point whose id starts `2502` is a locker. */
export function glsFranceInstruction(action: string, point: string): string {
  const words = INSTRUCTIONS.get(action);
  if (!words) return 'Delivery instruction saved';
  return `Instruction saved: ${point.startsWith('2502') ? words.replace('ParcelShop', 'Locker') : words}`;
}

/** A provider code is two to four letters; anything else is not a code we can read. */
export function glsFranceStatusCode(value: unknown): string {
  const code = cleanScalar(value, 12).toLocaleUpperCase('en-US');
  return /^[A-Z]{2,4}$/.test(code) ? code : '';
}

export function glsFranceStatusMetadata(value: unknown): GLSFranceStatusMetadata | null {
  return GLS_FRANCE_STATUSES.get(glsFranceStatusCode(value)) ?? null;
}

export function glsFranceStatus(value: unknown): CarrierStatus {
  return glsFranceStatusMetadata(value)?.status ?? 'unknown';
}

/** Each description of ours with the one stage its codes give, left out where codes it describes differ. */
const DESCRIPTION_STAGES = new Map<string, Stage | undefined>();
for (const { description, stage } of [...GLS_FRANCE_STATUSES.values(), FAILED_DELAYED_DELIVERY]) {
  const key = normalizeStatusWording(description);
  DESCRIPTION_STAGES.set(key, DESCRIPTION_STAGES.has(key) && DESCRIPTION_STAGES.get(key) !== stage ? undefined : stage);
}
for (const description of DELIVERY_REASONS.values()) DESCRIPTION_STAGES.set(normalizeStatusWording(description), 'delivered');

/**
 * What the map says about one event: its code, as the adapter writes it, since GLS sends no
 * wording. A delay is a failed attempt when its event type is a delivery, which the stored row
 * does not keep. A copy of the adapter's event without its code reads by the description the
 * adapter gave it, where that description stands for one stage.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code
    ? (code !== 'DEL' ? GLS_FRANCE_STATUSES.get(code)?.stage : undefined)
    : DESCRIPTION_STAGES.get(wording)),
  gaps: [
    { code: 'DEL', note: 'A delivery delay, or a failed attempt when its event type is a delivery (LIV): the stored row does not keep the type.' },
    { code: INSTRUCTION, note: 'An instruction of the recipient or the sender: it moves nothing and keeps the stage of the scan before it.' },
  ],
};
