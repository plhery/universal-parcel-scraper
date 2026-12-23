import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** A sentence of the platform that names a hub, the courier or who took the parcel, by its fixed words. */
const SENTENCES: readonly (readonly [RegExp, Stage])[] = [
  [/^¡Recolección exitosa!/iu, 'accepted'],
  [/^Tu envío ha (?:llegado a|salido de)(?!\p{L})/iu, 'in_transit'],
  [/ está en camino para entregar tu envío\b/iu, 'out_for_delivery'],
  [/^¡Envío entregado!/iu, 'delivered'],
];
const STARTS_RETURN = normalizeStatusWording('La devolución del paquete ha comenzado');

export interface JAndTPhoneStages {
  /** A scan's stage: its label, else its sentence, else the shared wording rules for either, else nothing. */
  readonly stage: (wording: string, label?: string) => ClassifiedWording | null;
  readonly startsReturn: (wording: string) => boolean;
  readonly statusMap: CarrierStatusMap;
}

/**
 * The stages of a network's Spanish labels and sentences, as its `statuses.json` records them: J&T Express Mexico's
 * labels and J&T Express Germany's sentences in Spanish, whose trackers run on the same platform.
 */
export function jAndTPhoneStages(entries: readonly { readonly wording: string; readonly stage: string }[]): JAndTPhoneStages {
  const known: ReadonlyMap<string, Stage> = new Map(entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
  const mapped = (text: string): Stage | undefined => known.get(normalizeStatusWording(text)) ?? SENTENCES.find(([form]) => form.test(text))?.[1];
  const startsReturn = (wording: string) => normalizeStatusWording(wording) === STARTS_RETURN;
  return {
    stage: (wording, label = '') => {
      const stage = mapped(label) ?? mapped(wording);
      if (stage) return { stage, source: 'carrier_map' };
      return [label, wording].filter(Boolean).map((text) => classifyWording(text, 'in_transit')).find(({ source }) => source !== 'none') ?? null;
    },
    startsReturn,
    statusMap: {
      stage: (code, wording) => mapped(code ?? '') ?? mapped(wording),
      gaps: [],
      returnTrip: 'After the sentence that begins a return, the movements, rounds and delivery are the parcel on its way back '
        + 'to the sender, as the adapter reads them.',
      startsReturn: (_code, wording) => startsReturn(wording),
    },
  };
}

export const stages = jAndTPhoneStages(statuses.entries);
export const { statusMap } = stages;
