import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The scan told a second time in brackets: "Shipment departed from facility(:Depart from facility to service provider)".
const TOLD_TWICE = /^(.*[^\s(（])\s*[(（][:：].*[)）]$/s;
// The forwarder's own initials, written where a row's place stands.
const OWN_NAME = /^YTT$/i;

/** A row's words told once, and its place without the forwarder's own initials. */
export function splitYatatongRow(content: string, location: string): { content: string; location: string } {
  return { content: TOLD_TWICE.exec(content.trim())?.[1] ?? content, location: OWN_NAME.test(location.trim()) ? '' : location };
}

/**
 * The stage Yatatong International Logistics's map gives a row, by its `normalizeStatusWording` wording. The
 * warehouse's receipt (`ARRIVAL`) and departure (`SHIPMENT`) share no wording with the rest, so a kind code decides
 * nothing. A row told twice is listed by its first words. A row the map does not list falls to the shared wording rules.
 */
export function yatatongStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(splitYatatongRow(wording, '').content);
}

export const statusMap: CarrierStatusMap = { stage: yatatongStage, gaps: [] };
