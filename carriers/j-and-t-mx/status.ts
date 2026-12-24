import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The labels J&T Express Mexico lists its scans under, as `statuses.json` records them. Only labels
 * seen in replies are mapped; another label falls to the wording rules.
 */
const LABELS: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly { wording: string; stage: string }[])
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The labels of a Spanish or Chinese reply and those of an English one for the same scans, as the tracker lists them at one
// instant and place; all in `normalizeStatusWording` form.
const ENGLISH: ReadonlyMap<string, string> = new Map(([
  ['Recolectado', 'Pick-up'], ['En tránsito', 'Shipped'], ['En ruta de entrega', 'Delivery'], ['Entregado', 'Delivered'],
  ['Paquete con problema', 'Unusual package'], ['已揽件', 'Pick-up'], ['运送中', 'Shipped'], ['派件中', 'Delivery'], ['已签收', 'Delivered'],
] as const).map(([other, english]) => [normalizeStatusWording(other), normalizeStatusWording(english)]));

/** A scan's label in English, or as the tracker gives it when no English one is known, in `normalizeStatusWording` form. */
export function jAndTMxEnglishLabel(label: string): string {
  const normalized = normalizeStatusWording(label);
  return ENGLISH.get(normalized) ?? normalized;
}

/** The label of a scan worded with its sentence after it: "Entregado (Tu envío fue entregado)". */
export const jAndTMxLabel = (wording: string): string => wording.replace(/ \(.*$/s, '');

/** The stage J&T Express Mexico's labels give a scan, whether or not its sentence follows. */
export function jAndTMxMappedStage(wording: string): Stage | undefined {
  return LABELS.get(normalizeStatusWording(jAndTMxLabel(wording)));
}

/** A scan's stage: its label, else the shared wording rules, else nothing. */
export function jAndTMxStage(label: string): ClassifiedWording | null {
  const mapped = jAndTMxMappedStage(label);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(label, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

// A scan told by its sentence has its label as its code; one described by its label has none.
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => jAndTMxMappedStage(code ?? wording),
  gaps: [],
};
