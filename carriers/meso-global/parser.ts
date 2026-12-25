import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { mesoGlobalEnglish, mesoGlobalStage, repeatsMesoGlobalRow } from './status.js';

export const PROVIDER = 'Meso-global';
export const MESO_GLOBAL_ORIGIN = 'http://www.mesoglobal.cc:8082';

// The platform's English for 墨城, Mexico City, whose first character is also the word for ink.
const MEXICO_CITY = /^ink city$/i;
const split = (content: string, location: string) => ({ content, location: location.trim().replace(MEXICO_CITY, 'Mexico City') });

// A town abroad on the line through Hong Kong's airport: "Los Angeles USA", "Example, Example Town, Ciudad de México".
const TOWN_ABROAD = / USA$|^Mexico City$|,\s*\p{L}/u;

/** The line's rows at a town abroad are on that town's clock; DHL's, which name a country alone ("DE"), and all others on the platform's. */
const clock = (row: HualeiRow) => TOWN_ABROAD.test(split(row.content, row.location).location) ? 'wall' : 'platform';

export const MESO_GLOBAL: HualeiTenant = {
  carrier: 'meso-global', provider: PROVIDER, origin: MESO_GLOBAL_ORIGIN, stage: mesoGlobalStage, english: mesoGlobalEnglish,
  repeats: repeatsMesoGlobalRow, split, clock,
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseMesoGlobalTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, MESO_GLOBAL, readAt);
export const parseMesoGlobalPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, MESO_GLOBAL, readAt);
