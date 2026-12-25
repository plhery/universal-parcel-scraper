import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const STATUS: Record<string, ClassifiedStatus> = {
  "colis chez l'expéditeur": { status: 'pending', stage: 'registered' },
  'en attente': { status: 'pending', stage: 'registered' },
  'ramassage du colis': { status: 'in_transit', stage: 'accepted' },
  // The TNT agency takes the parcel in: TNT's first scan of its own.
  "colis pris en compte par l'agence tnt": { status: 'in_transit', stage: 'accepted' },
  'acheminement': { status: 'in_transit', stage: 'in_transit' },
  "en cours d'acheminement": { status: 'in_transit', stage: 'in_transit' },
  "colis en cours d'acheminement": { status: 'in_transit', stage: 'in_transit' },
  "arrivée à l'agence de destination": { status: 'in_transit', stage: 'in_transit' },
  'livraison en cours': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'départ en livraison': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // The progress rail's step, then the history row.
  'livré': { status: 'delivered', stage: 'delivered' },
  'colis livré': { status: 'delivered', stage: 'delivered' },
  'incident de livraison': { status: 'exception', stage: 'exception' },
  "en attente d'instructions": { status: 'exception', stage: 'exception' },
};

export function tntFranceStatus(text: string): ClassifiedStatus | undefined {
  return STATUS[text.toLocaleLowerCase('fr-FR').replaceAll('’', "'")];
}

// tnt.com scan codes (`legacyCode`). The wording is prose and changes with the
// locale; "partially delivered" must not read as a delivery.
const EXPRESS_CODES: Record<string, ClassifiedStatus> = {
  PU: { status: 'in_transit', stage: 'accepted' },
  CI: { status: 'in_transit', stage: 'in_transit' },
  TR: { status: 'in_transit', stage: 'in_transit' },
  OS: { status: 'in_transit', stage: 'in_transit' },
  IS: { status: 'in_transit', stage: 'in_transit' },
  HW: { status: 'in_transit', stage: 'in_transit' },
  AS: { status: 'in_transit', stage: 'in_transit' },
  IR: { status: 'in_transit', stage: 'in_transit' },
  RC: { status: 'in_transit', stage: 'in_transit' },
  // Delays TNT works to make up: beside the parcel's arrival at its delivery depot, then over a routing error.
  MLH: { status: 'in_transit', stage: 'in_transit' },
  MR: { status: 'in_transit', stage: 'in_transit' },
  WL: { status: 'in_transit', stage: 'in_transit' },
  OD: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  NH: { status: 'exception', stage: 'failed_attempt' },
  OK: { status: 'delivered', stage: 'delivered' },
  RES: { status: 'delivered', stage: 'delivered' },
  LP: { status: 'exception', stage: 'exception' },
  // Held until the address is put right; TNT contacts the sender or the receiver.
  WAS: { status: 'exception', stage: 'exception' },
  RTS: { status: 'exception', stage: 'returned' },
};

export function tntExpressStatus(code: string): ClassifiedStatus | undefined {
  return Object.hasOwn(EXPRESS_CODES, code) ? EXPRESS_CODES[code] : undefined;
}

/** What the map says about one scan: tnt.com scans carry a code, TNT France's rows only wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? tntExpressStatus(code) : tntFranceStatus(wording))?.stage,
  gaps: [],
};
