/**
 * CTT Portugal status vocabulary.
 *
 * `StateId` is the stable integer key of an event; the Portuguese `State` text
 * next to it is display prose and is never mapped. The vocabulary is explicitly
 * still being observed, so an unmapped id yields no stage at all: the sync then
 * classifies the raw wording and records where the stage came from, rather than
 * this map inventing movement.
 *
 * Provenance: derived from the prior-art client
 * https://github.com/ha-parcel-integrations/ha-ctt (MIT) and confirmed live on
 * 2026-09-10 against a delivered parcel whose whole history mapped. State 10
 * is customs: its scans on mail from abroad read "O envio foi selecionado para
 * apresentação à Alfândega" and "O envio está em desalfandegamento".
 */
import type { ClassifiedStatus } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const EVENT_STATUS: Record<number, ClassifiedStatus> = {
  1: { status: 'pending', stage: 'registered' },
  2: { status: 'in_transit', stage: 'accepted' },
  5: { status: 'exception', stage: 'returned' },
  // The return under way ("O envio está em devolução."), before state 5 hands the item back.
  6: { status: 'exception', stage: 'exception' },
  7: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  8: { status: 'in_transit', stage: 'in_transit' },
  10: { status: 'in_transit', stage: 'customs' },
  11: { status: 'in_transit', stage: 'in_transit' },
  12: { status: 'delivered', stage: 'delivered' },
  13: { status: 'exception', stage: 'failed_attempt' },
  14: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
};

// State 3 ("Cancelado") on an item for abroad whose export was refused: the return follows days later under state 6.
const EXPORT_REFUSED = normalizeStatusWording('A exportação do envio não foi autorizada.');

// State 1 ("Aguarda entrada nos CTT") once CTT has picked the parcel up.
const COLLECTED = normalizeStatusWording('O envio foi recolhido.');

/**
 * The stage and status for a CTT `StateId`, or undefined when the id is not mapped. State 3 is read by its
 * wording, only the refused export being mapped, and so is a parcel collected under state 1.
 */
export function classifyCttStatus(stateId: unknown, wording = ''): ClassifiedStatus | undefined {
  if (stateId === 3 && normalizeStatusWording(wording) === EXPORT_REFUSED) return { status: 'exception', stage: 'exception' };
  if (stateId === 1 && normalizeStatusWording(wording).startsWith(COLLECTED)) return { status: 'in_transit', stage: 'accepted' };
  return typeof stateId === 'number' && Number.isSafeInteger(stateId) ? EVENT_STATUS[stateId] : undefined;
}

/**
 * What the map says about one scan: its `StateId`, as the adapter writes it.
 * Every scan carries one, so wording alone gets nothing; an id the map does not
 * know stays open for review. State 3 ("Cancelado") is left out but for a refused export: its import
 * cancellation (UPU EDX) voids an arrival scan CTT recorded a second earlier at
 * a second office, so it moves nothing. So is state 4, a change to the shipment's details.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code !== null && /^[1-9]\d{0,3}$/.test(code) ? classifyCttStatus(Number(code), wording)?.stage : undefined,
  gaps: [{
    code: '3',
    wording: normalizeStatusWording('Importação cancelada.'),
    note: 'CTT voiding the arrival scan it recorded a second earlier at another office: it moves nothing, so it keeps the stage of the scan before it.',
  }, {
    code: '4',
    wording: normalizeStatusWording('Os dados de envio foram alterados.'),
    note: "A change to the shipment's details, such as its delivery moved to a locker: it moves nothing, so it keeps the stage of the scan before it.",
  }],
};
