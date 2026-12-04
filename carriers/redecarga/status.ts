import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The wordings of one firm's Gelotra tracker, keyed in `normalizeStatusWording` form. */
export type GelotraWordings = ReadonlyMap<string, Stage>;

/** A firm's wordings from the entries of its `statuses.json`. */
export function gelotraWordings(entries: readonly { wording: string; stage?: string | null }[]): GelotraWordings {
  return new Map(entries.filter(({ stage }) => stage).map(({ wording, stage }) => [normalizeStatusWording(wording), stage as Stage]));
}

/**
 * The wordings every Gelotra firm seen so far shows in the same place of its timeline: the guide
 * checked in at the origin office, and the delivery the page also gives as its delivery date.
 */
const PLATFORM = gelotraWordings([
  { wording: 'Mercancía aforada', stage: 'accepted' },
  { wording: 'Recibido en destino', stage: 'delivered' },
]);

/** The stage a firm's own wordings, then the platform's, give an event's wording. */
export function gelotraStage(wording: string, own?: GelotraWordings): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  return own?.get(normalized) ?? PLATFORM.get(normalized);
}

/** A firm's map: events carry wording only, read whole. */
export function gelotraStatusMap(own?: GelotraWordings): CarrierStatusMap {
  return { stage: (_code, wording) => gelotraStage(wording, own), gaps: [], wholeWording: true };
}

/** The platform's map, for every firm on it without wordings of its own. */
export const gelotraPlatformStatusMap: CarrierStatusMap = gelotraStatusMap();

/** Redecarga's wordings. */
export const redecargaWordings = gelotraWordings(statuses.entries);

export function redecargaStage(wording: string): Stage | undefined {
  return gelotraStage(wording, redecargaWordings);
}

export const statusMap: CarrierStatusMap = gelotraStatusMap(redecargaWordings);
