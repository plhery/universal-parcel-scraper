import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Anjun's scan codes (`stateCode`), which the tracker spells with stray spaces
 * and mixed case, as `LM _has _collected`: the map reads them in lower case
 * without spaces. The first group came in replies; the second is named by the
 * tracking page's script, which sorts parcels by them. Another code falls to
 * the wording rules. Anjun Express's codes (`statusCode`) follow.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['forecast', 'registered'], // The sender's data, before the parcel.
  ['arrive_at_warehouse', 'accepted'], // "The goods have arrived at Anjun", at its warehouse in China.
  ['leave_warehouse', 'in_transit'],
  ['leave_orgin_place', 'in_transit'], // Sic: departed the origin city.
  ['arrived_at_airline', 'in_transit'],
  ['air_take_off', 'in_transit'],
  ['arrival_at_destination_airport', 'in_transit'],
  ['custody_receipt', 'in_transit'], // Received at the courier terminal in the destination country.
  ['tfk_has_been_scanned', 'customs'], // Entered the bonded warehouse for clearance.
  ['customs_detention', 'customs'], // Held for, or sent to, customs review.
  ['in_customs_clearance', 'customs'],
  ['customs_clearance_completed_and_released', 'in_transit'],
  ['clearance_successful', 'in_transit'],
  ['post_office_of_destination_country', 'in_transit'], // Received by the destination post.
  ['released_for_collection', 'in_transit'], // Collected from customs by the last-mile network.
  ['lm_has_collected', 'in_transit'],
  ['transit_warehouse_arrived', 'in_transit'],
  ['transit_warehouse_is_packed', 'in_transit'],
  ['transit_warehouse_sent', 'in_transit'],
  ['delivering', 'in_transit'], // On the way to, or between, sorting centres; see ROUND.
  ['delivery_point_reception', 'in_transit'], // At the delivery station the courier leaves from.
  ['to_be_delivered', 'out_for_delivery'],
  ['delivery_failed', 'failed_attempt'],
  // Back to a sorting centre after failed deliveries; the parcel can still go out again.
  ['returns_being_shipped_to_warehouse', 'exception'],
  ['back_send', 'exception'], // On its way to the transit centre for the return ("O pacote está a caminho do centro de trânsito para devolução").
  // Back at the transit centre after a delivery that failed, before the return to the sender's address ("O pacote foi
  // devolvido ao centro de trânsito"): the parcel is not on its way to the recipient.
  ['returns_to_warehouse', 'exception'],
  // On its way back to the sender's address ("O pacote está devolvendo ao endereço do remetente"), after the transit
  // centre took the return: the return under way, as the shared rules read one.
  ['reverse_delivery', 'exception'],
  ['reverse_signing', 'returned'], // The sender signed for it ("O pacote foi assinado [devolução assinada]").
  ['delivered', 'delivered'],
  ['transport', 'in_transit'],
  ['clearance_start', 'customs'],
  ['customs_buckle', 'customs'], // Held by customs.
  ['tax_to_be_paid', 'customs'],
  ['customs_pay_tax', 'customs'],
  ['customs_paid', 'customs'],
  ['clearance_failed', 'exception'],
  ['tax_failure', 'exception'],
  ['arrive_to_collect', 'ready_for_pickup'], // The page files it as arrived and waiting for collection.
  ['return_to_sender', 'returned'],
  ['send_back', 'returned'],
  ['parcel_damaged', 'exception'],
  ['lost', 'exception'],
  ['destroy', 'exception'],
  ['abnormal', 'exception'],
  // Anjun Express's own lookup in Brazil spells its scans' codes apart. The first group came in
  // replies; the second is named by its tracking page's script. Another code falls to the wording rules.
  ['collected', 'accepted'], // "Objeto coletado": collected from the sender, the first scan of a parcel sent within Brazil.
  ['collect_failed', 'registered'], // "Coleta falhou: …": the collection from the sender failed, so Anjun does not hold the parcel yet.
  ['transfer_in_storage', 'in_transit'],
  ['transfer_out_storage', 'in_transit'],
  ['collect_in_storage', 'in_transit'],
  ['collect_out_storage', 'in_transit'],
  ['delivery_site_in_storage', 'in_transit'], // At the delivery station the courier leaves from.
  ['retained_item', 'in_transit'], // Kept at a point of the network for further handling, then sent on.
  ['pack_bag', 'in_transit'],
  ['customs_inspection', 'customs'],
  ['customs_fastener', 'customs'], // Held by customs.
  ['signed', 'delivered'],
  ['return_completed', 'returned'],
  ['problem', 'exception'],
]);

/**
 * A failed delivery whose reason says the parcel reached a delivery base that does not serve its address, a sorting
 * misroute ("A entrega falhou: Pacote não pertence à Base"). Nobody tried the recipient's door: the parcel goes back to
 * a transit centre, so the scan is in transit.
 */
const MISROUTED = /:\s*pacote n[aã]o pertence [aà] base\b/i;

/**
 * A failed delivery whose reason says the parcel was stopped on its way ("A entrega falhou: O pacote foi interceptado").
 * Nobody tried the recipient's door: the parcel goes back to a transit centre and then to the sender.
 */
const INTERCEPTED = /:\s*o pacote foi interceptado\b/i;

/**
 * `delivering` mostly files moves between transit centres, but Anjun Express also files the courier's round to the
 * recipient under it ("Objeto saiu para entrega ao destinatário"), after the delivery station's receipt.
 */
const ROUND = /\bsaiu para entrega\b/i;

/**
 * `security_anomaly` also files Brazil's X-ray screening at the courier's warehouse ("Fiscalização Raio X"), a customs
 * check after the landing and before the bonded warehouse, not an anomaly found.
 */
const XRAY = /^fiscaliza[cç][aã]o raio[ -]?x$/i;

/** The stage a scan's wording gives over its code's. */
function wordingStage(code: string, wording: string): Stage | undefined {
  const key = anjunCodeKey(code);
  if (key === 'delivery_failed' && MISROUTED.test(wording)) return 'in_transit';
  if (key === 'delivery_failed' && INTERCEPTED.test(wording)) return 'exception';
  if (key === 'security_anomaly' && XRAY.test(wording.trim())) return 'customs';
  if (key === 'delivering' && ROUND.test(wording)) return 'out_for_delivery';
  return undefined;
}

/** A code as the map reads it: lower case, without spaces. */
export function anjunCodeKey(code: string): string {
  return code.replace(/\s+/g, '').toLowerCase();
}

/** The stage Anjun's codes give a scan code. */
export function anjunMappedStage(code: string): Stage | undefined {
  return CODES.get(anjunCodeKey(code));
}

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function anjunStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = wordingStage(code, wording) ?? anjunMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  codeKey: anjunCodeKey,
  stage: (code, wording) => (code ? wordingStage(code, wording) ?? anjunMappedStage(code) : undefined),
  gaps: [],
};
