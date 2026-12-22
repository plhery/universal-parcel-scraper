import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The `action` codes of EWE's delivery system, which HOMEXPRESS's tracker
 * returns with each scan, and which EWE's histories read from its trace
 * tracker carry. Only codes seen in replies are mapped.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['create_order', 'registered'], // The order is in; a depot is to collect the parcel.
  ['collect_order', 'accepted'], // First scan in an EWE warehouse.
  ['out_warehorse_2', 'out_for_delivery'], // Left the warehouse with the driver who delivers it.
  ['sign_in', 'delivered'],
  ['sign_image', 'delivered'], // The delivery's proof photo, a moment after `sign_in`.
]);

/** The stage the delivery system's map gives an `action` code, in any case. */
export function traceCodeStage(code: string | null): Stage | undefined {
  return code ? CODES.get(code.toLowerCase()) : undefined;
}

/**
 * The wordings of the tracking page's lookup, which carry no code: those
 * of eMetro, EWE's delivery arm whose consignments it answers too, and those
 * it relays from EWE's delivery system, which name the depot or warehouse and
 * so are read by their opening words, as are those of its parcels to China.
 */
const WORDINGS: readonly (readonly [RegExp, Stage])[] = [
  [/^package processed at warehouse\b/, 'accepted'],
  // eMetro collects the parcel from the warehouse, assigns it to a run and loads it.
  [/^pick-up by emetro\b/, 'in_transit'],
  [/^assigned$/, 'in_transit'],
  [/^pending on delivery$/, 'in_transit'],
  [/^on delivery$/, 'out_for_delivery'],
  [/^delivered$/, 'delivered'],
  [/^order created by\b/, 'registered'],
  [/^parcel arrived at warehouse\b/, 'accepted'],
  [/^parcel has left warehouse\b.*\bdriver\b/, 'out_for_delivery'],
  [/^(?:the|your) parcel has been delivered\b/, 'delivered'],
  // A parcel to China: the warehouse abroad, named, then the airline, the flight, the port and customs.
  [/^订单已创建$/u, 'registered'],
  [/^订单已在.+仓库?接收并入库$/u, 'accepted'],
  [/^订单已完成(?:分拣|打包|打托)/u, 'in_transit'],
  [/^订单已在.+仓库?出库$/u, 'in_transit'],
  [/^订单已交航空公司发往机场/u, 'in_transit'],
  [/^订单(?:转关)?航路货物积压/u, 'in_transit'],
  [/^订单已登上.*航班/u, 'in_transit'],
  [/^订单航班已抵达中国/u, 'in_transit'],
  [/^订单已抵达中国口岸/u, 'in_transit'],
  [/^订单已提货至海关监管场所/u, 'customs'],
  [/^订单清关中/u, 'customs'],
  [/^订单清关已完成/u, 'in_transit'],
  [/^订单已签收/u, 'delivered'],
  [/^【中国】干线航班已到达/u, 'in_transit'],
  // China Post leaves the parcel at a collection point, whose code the rest of the text asks for.
  [/^您的快件已派送至【/u, 'ready_for_pickup'],
];

// The courier that takes the parcel over in China, given while customs still holds it.
const ONWARD_COURIER = '国内转运公司';

// eMetro closes the consignment after its delivery: it moves nothing.
const CLOSED = normalizeStatusWording('Fully Complete');

/**
 * The stage EWE's map gives an `action` code of its delivery system, else a
 * wording in `normalizeStatusWording` form. Another code falls to the
 * wordings, then to the shared wording rules.
 */
export function eweMappedStage(code: string | null, wording: string): Stage | undefined {
  return traceCodeStage(code) ?? WORDINGS.find(([pattern]) => pattern.test(wording))?.[1];
}

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function eweStage(code: string, wording: string): ClassifiedWording | null {
  const normalized = normalizeStatusWording(wording);
  const mapped = eweMappedStage(code || null, normalized);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (!code && normalized === CLOSED) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => eweMappedStage(code, wording),
  gaps: [
    { wording: CLOSED, note: 'eMetro closes the consignment after its delivery scan; it moves nothing.' },
  ],
  gapNote: (code, wording) => !code && wording.startsWith(ONWARD_COURIER)
    ? 'Names the courier in China and its number, while customs still holds the parcel.' : undefined,
};
