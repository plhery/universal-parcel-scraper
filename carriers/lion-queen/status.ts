/**
 * Lion Queen's own rows are its tracking page's steps, in English or Chinese, and the destination's
 * carrier's are that carrier's sentences, read after their country's code. A text the map does not
 * know goes through the shared wording rules.
 */
import { statusWordings } from '../../core/status/english.js';
import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/** A row's stage: the map, else the shared wording rules, else none. */
export function lionQueenStage(description: string): ClassifiedWording | null {
  const mapped = WORDINGS.stage(normalizeStatusWording(description));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

// Lion Queen's steps in the origin country, up to the flight's take-off, by their English.
const ORIGIN_STEPS = new Set(['Order Created.', 'Goods Receipt.', 'Warehouse operations completed and scheduled for shipment.',
  'Flight Manifested.', 'Delivery of warehouses for customs clearance.', 'Customs clearance has been released.',
  'Receipt of goods at the cargo terminal.', 'Departed from the airport.'].map(normalizeStatusWording));
// Its steps after the flight: the landing and the notice to the customs broker who clears the import.
const ARRIVAL_STEPS = new Set(['Arrived at the airport.', 'Notified customs broker for pickup.'].map(normalizeStatusWording));

/** Where one of Lion Queen's own steps happens, by its English: in the origin country, on arrival, or neither. */
export function lionQueenLeg(description: string): 'origin' | 'arrival' | undefined {
  const wording = normalizeStatusWording(description);
  return ORIGIN_STEPS.has(wording) ? 'origin' : ARRIVAL_STEPS.has(wording) ? 'arrival' : undefined;
}

/** The English the tracking page shows for one of its steps written in Chinese. */
export const lionQueenEnglish = (description: string): string | undefined => WORDINGS.english(normalizeStatusWording(description));

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDINGS.stage(wording), gaps: [] };
