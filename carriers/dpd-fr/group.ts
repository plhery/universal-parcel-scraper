import type { CarrierResult } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';

/**
 * DPD's group-wide milestones and the trace page's row of the same scan: the page words it so, in the
 * same minute. The other milestones (ready for collection, a missed round, a return) keep DPD's own
 * label and stage: the page words each in several ways, at a Pickup point or a depot for instance.
 */
const STEPS: Readonly<Record<string, { readonly fr: string; readonly stage: Stage }>> = {
  ORDER_CREATED: { fr: "Votre colis est en préparation chez l'expéditeur", stage: 'registered' },
  PARCEL_HANDED: { fr: 'Votre colis a été pris en charge dans notre réseau', stage: 'accepted' },
  IN_TRANSIT: { fr: 'Votre colis est en transit dans notre réseau', stage: 'in_transit' },
  AT_DELIVERY_CENTER: { fr: 'Votre colis est en transit dans notre réseau', stage: 'in_transit' },
  PARCEL_OUT_FOR_DELIVERY: { fr: 'Votre colis est en cours de livraison', stage: 'out_for_delivery' },
  DELIVERED: { fr: 'Votre colis est livré', stage: 'delivered' },
};

/** The page's clock: the milestone's without its seconds. */
const toTheMinute = (time: string) => time.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}(?:\.\d+)?(?=Z|[+-]\d{2}:?\d{2}$)/, '$1:00');

/**
 * The parcel's current state from DPD's group guest service, standing in for a trace page that does not
 * answer. The service gives each milestone once and without its place, where the page lists every scan
 * with its depot: the newest one alone is given, as a summary, so the milestones do not stand beside or
 * replace the page's own rows of the same scans. A reader of English gets DPD's label, any other the
 * page's French.
 */
export function dpdFranceGroupState(result: CarrierResult, english: boolean): CarrierResult {
  const newest = result.events?.[0];
  const step = newest?.provider_code && Object.hasOwn(STEPS, newest.provider_code) ? STEPS[newest.provider_code] : undefined;
  const stage = result.current_stage ?? step?.stage;
  const text = (!english && stage === step?.stage && step?.fr) || result.last_status_text;
  return {
    status: result.status,
    ...(stage ? { current_stage: stage } : {}),
    ...(text ? { last_status_text: text } : {}),
    last_update: typeof result.last_update === 'string' ? toTheMinute(result.last_update) : null,
    expected_delivery: result.expected_delivery ?? null,
    ...(typeof result.delivered_at === 'string' ? { delivered_at: toTheMinute(result.delivered_at) } : {}),
    ...(result.sender_name ? { sender_name: result.sender_name } : {}),
    ...(result.weight_kg !== undefined ? { weight_kg: result.weight_kg } : {}),
    summary_only: true,
    events: [],
  };
}
