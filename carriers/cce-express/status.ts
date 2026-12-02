import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { CTTYEX_NOT_FOUND, cttyexMappedStage, cttyexStage } from '../cttyex/status.js';

/**
 * CCE Express's tracker is CTTYEX's system, which shows no codes. No CCE Express scan has been seen, so
 * its rows are read by the system's wording, as CTTYEX's map stages it, else by the shared
 * wording rules.
 */
export const cceExpressMappedStage = cttyexMappedStage;
/** A scan's stage: the system's map, else the shared wording rules, else nothing. */
export const cceExpressStage = cttyexStage;
/** The system's status for a number it does not know, in Chinese and in English. */
export const CCE_EXPRESS_NOT_FOUND = CTTYEX_NOT_FOUND;

/** What the map says about one scan or summary, by its wording: the tracker shows no codes. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : cceExpressMappedStage(wording)),
  gaps: CCE_EXPRESS_NOT_FOUND.map((wording) => ({ wording: normalizeStatusWording(wording),
    note: 'The tracker\'s status for a number it does not know, which the adapter reads as not found; never a scan.' })),
};
