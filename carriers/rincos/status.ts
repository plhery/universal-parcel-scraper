import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { classifyStatus } from '../colis-prive/status.js';
import { COLIS_PRIVE_SENTENCE } from './clock.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map(entry => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** What Colis Privé's sentence tells over the label it stands under: "In Transit (Nous avons tenté de livrer …)". */
const OUTCOMES: ReadonlySet<Stage | undefined> = new Set<Stage>(['out_for_delivery', 'delivered', 'ready_for_pickup', 'failed_attempt', 'exception', 'returned']);

function colisPriveOutcome(remark: string | undefined): Stage | undefined {
  const stage = remark && COLIS_PRIVE_SENTENCE.test(remark) ? classifyStatus(remark).stage : undefined;
  return OUTCOMES.has(stage) ? stage : undefined;
}

/** The mapped stage of a scan's wording: whole, by the outcome Colis Privé's sentence in brackets tells, or without the remark in them. */
function mapped(wording: string): Stage | undefined {
  const whole = normalizeStatusWording(wording);
  const [, label = whole, remark] = /^(.*?) \((.*)\)$/.exec(whole) ?? [];
  return WORDINGS.get(whole) ?? colisPriveOutcome(remark) ?? WORDINGS.get(label);
}

/** A scan's stage by its wording, and by the wording as shown, which holds the remark in brackets. */
export function rincosStage(wording: string, shown = wording): ClassifiedWording | null {
  const stage = mapped(shown);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? undefined : mapped(wording),
  gaps: [],
};
