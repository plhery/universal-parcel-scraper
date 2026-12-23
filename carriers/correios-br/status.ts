import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Subtypes distinguish delivery from address problems and cancelled dispatches.
// BDE, BDI and BDR are the same delivery outcomes recorded by different units.
const codes: Record<string, ClassifiedStatus> = {
  'BDE/01': { status: 'delivered', stage: 'delivered' },
  'BDI/01': { status: 'delivered', stage: 'delivered' },
  'BDR/70': { status: 'delivered', stage: 'delivered' },
  // The delivery recorded by another unit, hours after the delivering unit's own (BDE/01).
  'BDR/01': { status: 'delivered', stage: 'delivered' },
  'BDE/10': { status: 'exception', stage: 'failed_attempt' },
  'BDE/20': { status: 'exception', stage: 'failed_attempt' },
  'BDR/20': { status: 'exception', stage: 'failed_attempt' },
  // The postman found nobody to take the item on the delivery run ("carteiro não atendido").
  'BDE/02': { status: 'exception', stage: 'failed_attempt' },
  'BDE/25': { status: 'exception', stage: 'failed_attempt' },
  // The postman found no such address on the delivery run, or one too incomplete to find (BDR/98).
  'BDE/99': { status: 'exception', stage: 'failed_attempt' },
  'BDR/98': { status: 'exception', stage: 'failed_attempt' },
  // Nobody at the address knew the recipient on the delivery run.
  'BDE/06': { status: 'exception', stage: 'failed_attempt' },
  // An attempt that did not deliver, without a reason (BDE/46), and the bare "Objeto não entregue" (BDI/39).
  'BDE/46': { status: 'exception', stage: 'failed_attempt' },
  'BDI/39': { status: 'exception', stage: 'failed_attempt' },
  'BDE/23': { status: 'exception', stage: 'returned' },
  // Nobody collected the item before its pickup deadline ("prazo de retirada encerrado"): its return to the sender starts.
  'BDI/26': { status: 'exception', stage: 'exception' },
  'BDE/34': { status: 'exception', stage: 'exception' },
  // The same address inconsistency recorded by a unit along the way (BDR/19), before a transfer goes on.
  'BDR/19': { status: 'exception', stage: 'exception' },
  'BDE/47': { status: 'exception', stage: 'exception' },
  'BDI/40': { status: 'exception', stage: 'exception' },
  'BDR/83': { status: 'exception', stage: 'exception' },
  // The sender asked Correios to suspend the delivery to the recipient ("Solicitação de suspensão de entrega ao
  // destinatário"): the item goes back to the sender instead.
  'BLQ/11': { status: 'exception', stage: 'exception' },
  'OEC/01': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // Out for delivery back to the sender: the parcel is on its way back.
  'OEC/09': { status: 'exception', stage: 'exception' },
  // Waiting for collection at the address the scan gives, or in a post office box.
  'LDI/01': { status: 'in_transit', stage: 'ready_for_pickup' },
  'LDI/02': { status: 'in_transit', stage: 'ready_for_pickup' },
  'LDI/03': { status: 'in_transit', stage: 'ready_for_pickup' },
  'FC/82': { status: 'pending', stage: 'registered' },
  // The sender cancelled the label before posting: nothing comes under this number.
  'FC/84': { status: 'exception', stage: 'exception' },
  // A missorted item Correios has caught and will forward again.
  'FC/03': { status: 'in_transit', stage: 'in_transit' },
  // A notice that the delivery or the collection may take longer than planned: a delay, and the item is still on its way.
  'FC/08': { status: 'in_transit', stage: 'in_transit' },
  // A delivery unit noting that the item it expects has not reached it yet: a delay, the item still on its way.
  'BDR/09': { status: 'in_transit', stage: 'in_transit' },
  // The postman found nobody to take the item, as BDE/02 words it, under the code its unit gives.
  'FC/07': { status: 'exception', stage: 'failed_attempt' },
  // A unit found the address wrong before any delivery run: an address problem, not an attempt.
  'FC/04': { status: 'exception', stage: 'exception' },
  // Content that is restricted or cannot fly: the item goes on by another route, with its route correction (FC/03).
  'FC/52': { status: 'in_transit', stage: 'in_transit' },
  // Sent on to a Correios unit to be collected there, as the recipient asked: collection follows (LDI).
  'FC/63': { status: 'in_transit', stage: 'in_transit' },
  // Sent on to be collected at the address the scan gives, before it waits there (LDI/01).
  'LDI/14': { status: 'in_transit', stage: 'in_transit' },
  'DO/01': { status: 'in_transit', stage: 'in_transit' },
  'RO/01': { status: 'in_transit', stage: 'in_transit' },
  // In transit between units, worded "Objeto em trânsito", as after a change of route for content that cannot fly (FC/52).
  'CAR/05': { status: 'in_transit', stage: 'in_transit' },
  'PAR/10': { status: 'in_transit', stage: 'in_transit' },
  // The sending post's office of exchange, before the flight to Brazil.
  'PAR/18': { status: 'in_transit', stage: 'in_transit' },
  // An item from abroad arriving in Brazil, after the sending post has accepted and dispatched it.
  'PAR/16': { status: 'in_transit', stage: 'in_transit' },
  'PO/01': { status: 'in_transit', stage: 'accepted' },
  'PO/09': { status: 'in_transit', stage: 'accepted' },
  // The item collected from its sender ("Objeto coletado"), after the label and before its posting at the unit: Correios
  // has it.
  'CO/01': { status: 'in_transit', stage: 'accepted' },
  // A postman's collection round after the item was posted: it moves on.
  'CO/03': { status: 'in_transit', stage: 'in_transit' },
  'PAR/07': { status: 'in_transit', stage: 'in_transit' },
  'PAR/21': { status: 'in_transit', stage: 'customs' },
  // Customs selected the item for inspection; PAR/19 or PAR/17 follows once it is done.
  'PAR/08': { status: 'in_transit', stage: 'customs' },
  // Customs in Brazil finished its inspection, and the item goes on to delivery.
  'PAR/19': { status: 'in_transit', stage: 'in_transit' },
  // The import waits for the recipient's tax number before customs can clear it.
  'FC/16': { status: 'in_transit', stage: 'customs' },
  // The import waits for customs to settle the product's classification code.
  'FC/40': { status: 'in_transit', stage: 'customs' },
  // The recipient answered customs (its tax number), and the answer is under review.
  'PAR/12': { status: 'in_transit', stage: 'customs' },
  // Customs asks the recipient for documents or more information after its inspection: the import is held until they answer.
  'PAR/25': { status: 'in_transit', stage: 'customs' },
  // Customs authorized the import, and taxes or the despacho postal fee are due: it is not released until they are paid.
  'PAR/17': { status: 'in_transit', stage: 'customs' },
  // The recipient paid those taxes or that fee: customs releases the item for delivery.
  'PAR/31': { status: 'in_transit', stage: 'in_transit' },
  // Customs ordered the item back to its sender.
  'PAR/24': { status: 'exception', stage: 'exception' },
  // An item posted for abroad sent to Brazil's export customs inspection; a transfer follows its release.
  'PAR/04': { status: 'in_transit', stage: 'customs' },
  // That item held by the destination country's customs, abroad after the transfers; its delivery there follows the release.
  'PAR/03': { status: 'in_transit', stage: 'customs' },
  // An item received at a unit along its way, which the reply may leave without an address.
  'PAR/15': { status: 'in_transit', stage: 'in_transit' },
};

// Wordings Correios documents without a code, as normalized wording.
const wordings: Record<string, ClassifiedStatus> = {
  // Correios's import guide: taxes or its despacho postal fee are due, and the import is not released until they are paid.
  'aguardando pagamento': { status: 'in_transit', stage: 'customs' },
};

export function classifyCorreiosStatus(code: string): ClassifiedStatus | undefined {
  return Object.hasOwn(codes, code) ? codes[code] : undefined;
}

/** A wording Correios documents without a code. */
export function classifyCorreiosWording(wording: string): ClassifiedStatus | undefined {
  const key = normalizeStatusWording(wording);
  return Object.hasOwn(wordings, key) ? wordings[key] : undefined;
}

/** A scan by its code, else, where the code is not recorded, by a wording documented without one. */
export function classifyCorreiosScan(code: string, wording: string): ClassifiedStatus | undefined {
  return classifyCorreiosStatus(code) ?? classifyCorreiosWording(wording);
}

/** The codes of an item on its way back to its sender. */
export const CORREIOS_WAY_BACK: ReadonlySet<string> = new Set(['OEC/09', 'PAR/24']);

/** The stage of each recorded wording through its code, left out where two codes word it alike with different stages. */
const STAGE_BY_WORDING = new Map<string, Stage | undefined>();
for (const entry of statuses.entries) {
  const key = normalizeStatusWording(entry.wording);
  const stage = (entry.code ? classifyCorreiosStatus(entry.code) : classifyCorreiosWording(entry.wording))?.stage;
  STAGE_BY_WORDING.set(key, STAGE_BY_WORDING.has(key) && STAGE_BY_WORDING.get(key) !== stage ? undefined : stage);
}

// Correios's code and subtype, as the parser stores them (`BDE/01`).
const CORREIOS_CODE = /^[A-Z]{2,4}\/\d{2}$/;

/**
 * What the map says about one scan: its code, or, for a code not recorded, a wording documented
 * without one; for a universal provider's copy without Correios's code or under the provider's
 * own, the wording Correios gives a recorded code or documents without one.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code && CORREIOS_CODE.test(code) ? classifyCorreiosScan(code, wording)?.stage : STAGE_BY_WORDING.get(wording)),
  gaps: [{
    code: 'EST/11',
    note: 'Correios withdrawing the scan before it ("favor desconsiderar a informação anterior"), a second after a cancelled delivery run or an attempt: no step of its own. The adapter gives it the stage the item had before the scan it withdraws, until the next scan.',
  }],
};
