import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);
// A row names its branch, sorting centre, manager or phone in 【】, which its wording is listed without.
const NAMED = /【[^】]*】/gu;

const listed = (wording: string) => WORDINGS.stage(normalizeStatusWording(wording.replace(NAMED, '【…】')));

/** Jańa Post's rows carry wording without codes: the map lists the ones seen, and the shared rules stage the others. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => listed(wording), gaps: [] };

/** A row's stage: the map, else the shared wording rules, else nothing. */
export function janaPostStage(wording: string): ClassifiedWording | null {
  const mapped = listed(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
