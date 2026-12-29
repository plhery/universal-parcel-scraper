/** Beijing's clock, on which Cainiao dates its leg in mainland China and Hong Kong. */
export const CAINIAO_CHINA_ZONE = 'Asia/Shanghai';

/**
 * The wordings of Cainiao's steps in China, from the seller's to the
 * departing flight, and of its return warehouse. Its feed dates them on
 * China's clock wherever the parcel goes. So is the order's cancellation:
 * on any clock west of UTC+7:36 it came after the check that first returned
 * it, on a parcel to Portugal. So is the closed pickup order, "Shipment
 * cancelled", whose epoch in Cainiao's own feed matches Beijing's digits.
 * The warehouse's packing, "Product sorting is completed" in a provider's
 * words, is AliExpress's "Warehouse packaging complete" at the same digits +08:00.
 * Its later steps are on their site's clock, which varies by parcel, so they
 * are not listed: "Arrived at linehaul office" came at China's digits on one
 * parcel and Europe's on another. The list holds Cainiao's English, as
 * a provider relays it, in the words Cainiao's tracker shows today for some
 * parcels ("Departed from departure country/region") and older ones for others
 * ("Left from departure country/region"), and Postal Ninja's translation of it,
 * which keeps Cainiao's digits.
 */
const CAINIAO_CHINA_LEG: readonly string[] = [
  'pending shipping by the seller', 'order received successfully', 'order has been cancelled', 'shipment cancelled', 'package finished', 'leave the warehouse',
  // The consolidation warehouse's arrival, receipt and processing, which Cainiao states +08:00 on a parcel Postal Ninja reads elsewhere.
  'arrived at (?:the )?warehouse', 'received by warehouse', 'processing at (?:the )?warehouse',
  'departed from warehouse', 'accepted by carrier', 'shipment information received by warehouse electronically',
  'product sorting is completed', 'package ready for shipping from warehouse', 'package shipped out from warehouse',
  '(?:inbound|outbound) in sorting center', 'processing at sorting center', 'processing delay at (?:the )?sorting center', 'departed from sorting center',
  'package not accepted by sorting center', 'inbound failure in sorting center', 'package (?:received by|left) sorting center of transit',
  'last-mile delivery forecast',
  'arrived at departure transport hub', 'export customs clearance started', 'export clearance success',
  'export customs clearance complete(?: successfully)?', '(?:leaving|left|departed) from departure country/region', 'cross-solution reroute', '质检真假鉴定',
  'return warehouse inbound success\\.?', 'parcel has been destroyed in return warehouse\\.?',
  // Postal Ninja's translation.
  'shipment information received electronically by the warehouse', 'package shipped from the warehouse', 'received by carrier',
  'inbound processing in sorting center', 'departed from the sorting center', 'forecast of last-mile delivery by carrier',
  'arrived at the departure transport hub',
  'leaving the origin country or region', 'departed from the departure country or region',
  'received by logistics company', 'package is ready for shipping from the warehouse', 'processing at the sorting center',
  'arrived at the departure transport hub and received by linehaul', 'leaving from departure country or region',
  'export customs clearance is complete', 'departed from the origin country or region',
];

/** The countries Cainiao's European hub serves, the UK and Portugal included. */
export const CAINIAO_HUB_EUROPE: ReadonlySet<string> = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE',
  'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK', 'IS', 'LI', 'NO', 'CH', 'GB']);

// Postal Ninja follows the step's wording with the scan's own text: "… by the warehouse. Order received successfully".
// Cainiao names the sorting centre's town before some, in brackets: "[Town] Package not accepted by sorting center".
const CHINA_LEG = new RegExp(`^(?:\\[[^[\\]]{1,60}\\]\\s*)?(?:${CAINIAO_CHINA_LEG.join('|')})(?:\\.\\s.*)?$`, 'is');

/** Whether a Cainiao scan's wording, or the step's wording before the scan's own text, names a step of its leg in China. */
export function cainiaoInChina(wording: string): boolean {
  return CHINA_LEG.test(wording.trim());
}

/**
 * The destinations whose import customs Cainiao opens on China's clock: its own feed states "Import customs clearance
 * started" +08:00 on every parcel to them, and the clearance's end and the rest of the way on theirs. Elsewhere the
 * start is on the destination's clock, as the end is.
 */
export const CAINIAO_CHINA_CUSTOMS_START: ReadonlySet<string> = new Set(['AU', 'NZ']);
