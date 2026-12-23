import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The words of Orian's e-commerce tracker, in English and in Hebrew: its
 * milestones' names, the event names it lists beside them and the labels its
 * statuses page explains. A milestone's code is the tenant's milestone id,
 * which differs between the tracker's lists, so its name decides. A customs
 * release, early or not, puts the parcel back in transit. The domestic
 * tracker's wordings are mapped too, for the providers that relay them.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  // Milestones.
  ['Created', 'registered'],
  ['משלוח נוצר', 'registered'],
  ['Destination Warehouse', 'in_transit'], // Stored at the destination port.
  ['אחסנה בנמל יעד', 'in_transit'],
  ['Arrived at Destination', 'in_transit'], // In Israel, before customs.
  ['המשלוח הגיע ליעד', 'in_transit'],
  ['Payment Requested', 'customs'], // Duties or fees before release.
  ['נשלחה בקשת תשלום', 'customs'],
  ['Payment Received', 'customs'],
  ['התקבל תשלום', 'customs'],
  ['Clearance', 'in_transit'], // The customs release milestone of the earlier list.
  ['Cleared from Customs', 'in_transit'],
  ['התרת מכס', 'in_transit'],
  ['Delivery on the way', 'out_for_delivery'],
  ['Out for Delivery', 'out_for_delivery'],
  ['יצא להפצה', 'out_for_delivery'],
  ['Delivered', 'delivered'],
  ['נמסר ללקוח', 'delivered'],
  // Events.
  ['Data Received', 'registered'],
  ['התרה מוקדמת', 'in_transit'], // Customs released the parcel early, on its declaration.
  ['המשלוח הגיע לישראל', 'in_transit'], // The shipment arrived in Israel.
  ['המשלוח במרכז המיון של אוריין', 'in_transit'], // The shipment is at Orian's sorting centre.
  ['המשלוח על שליח בדרך ליעד', 'out_for_delivery'], // The shipment is with a courier on the way to its destination.
  // The statuses page's labels.
  ['Shipment data received', 'registered'],
  ["Didn't arrive to Israel yet", 'in_transit'],
  ['Held by customs for inspection', 'customs'],
  ['Hold: payment required', 'customs'],
  ['Shipment released from customs', 'in_transit'],
  ['Hold-clarification is required', 'customs'],
  ['Approval from MOH is required', 'customs'],
  ['Approval from MOT is required', 'customs'],
  ['Agriculture permit is required', 'customs'],
  ['Hold-needed an import license', 'customs'],
  ['Hold-Missing invoice', 'customs'],
  ['Required by power of attorney', 'customs'],
  // The domestic tracker.
  ['חבילה נוצרה', 'registered'],
  ['חבילה חדשה', 'registered'],
  ['הזמנה נקלטה ואושרה לביצוע', 'registered'],
  ['הזמנה בטיפול', 'in_transit'],
  ['הזמנה בוצעה', 'delivered'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/** The tracker's event type ids, which name an event whatever its wording. */
const EVENT_TYPES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['1-366306', 'registered'], // Data Received
  ['1-353486', 'in_transit'], // התרה מוקדמת, an early customs release
  ['1-309584', 'in_transit'], // RSG, in the minute of the customs release
  ['1-309631', 'in_transit'], // המשלוח הגיע לישראל, arrived in Israel
  ['1-309585', 'in_transit'], // המשלוח במרכז המיון של אוריין, at Orian's sorting centre
  ['1-309586', 'out_for_delivery'], // המשלוח על שליח בדרך ליעד, with a courier, in the minute of the Out for Delivery milestone
  ['1-353498', 'delivered'], // POD - Package Delivered, the proof of delivery, at the instant of the Delivered milestone
]);

// The milestones these event types record again, in the same minute, by their names in the tracker's two lists.
const REPEATED_MILESTONES: ReadonlyMap<string, readonly string[]> = new Map([
  ['1-366306', ['Created']],
  ['1-309584', ['Cleared from Customs', 'Clearance']],
  ['1-309631', ['Arrived at Destination']],
  ['1-309586', ['Out for Delivery', 'Delivery on the way']],
  ['1-353498', ['Delivered']],
]);

/** The names of the milestones an event type records a second time. */
export const orianRepeatedMilestones = (type: string): readonly string[] | undefined => REPEATED_MILESTONES.get(type);

// An event's notes in brackets follow its name.
const NOTES = /\s*\([^()]*\)$/;

/** The stage the map gives a code and wording. */
export function orianMappedStage(code: string | null, wording: string): Stage | undefined {
  const name = normalizeStatusWording(wording);
  return (code ? EVENT_TYPES.get(code.trim()) : undefined) ?? WORDINGS.get(name) ?? WORDINGS.get(name.replace(NOTES, ''));
}

/**
 * A milestone's or an event's stage: its event type or one of its wordings
 * in the map, else the shared rules on its first wording, else nothing.
 */
export function orianStage(code: string | null, ...wordings: string[]): ClassifiedWording | null {
  for (const wording of wordings) {
    const mapped = orianMappedStage(code, wording);
    if (mapped) return { stage: mapped, source: 'carrier_map' };
  }
  const first = wordings.find(Boolean);
  if (!first) return null;
  const worded = classifyWording(first, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: orianMappedStage,
  wholeWording: true,
  gaps: [],
};
