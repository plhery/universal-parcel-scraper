import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { classifyDpdUkWording } from '../dpd-uk/status.js';
import { ficStage } from '../fedex-international-connect/status.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * 17FEIA's own status labels. Each row carries one in Chinese whatever the
 * reply's language, so the label is the row's code and its English text only
 * a translation. The tracking page's progress rail names the older labels
 * (飞机起飞, 飞机落地, 成功签收).
 */
/** The broker taking the shipment to its warehouse, which follows the clearance at some airports. */
export const BROKER_LABEL = '清关行提货到仓';
/** The delivery, which the partner makes. */
export const DELIVERED_LABEL = '成功签收';
/** Customs releasing the shipment. */
export const CLEARED_LABEL = '清关完成';

const LABELS: ReadonlyMap<string, Stage> = new Map([
  // Written twelve hours after the order data: the parcel travels to 17FEIA's
  // warehouse, which does not have it yet.
  ['包裹在去设施路上', 'registered'],
  ['仓库收货', 'accepted'],
  // The warehouse has the parcel and waits for 17FEIA's customer, who booked the shipment, to confirm the order:
  // a routine step that "Order Confirmed." (订单已确认) follows by itself, usually overnight, so it asks the reader nothing.
  ['订单待客户确认', 'accepted'],
  ['订单已确认', 'accepted'],
  ['订单已出库', 'in_transit'],
  // Export declaration under way, a routine step before the flight: the parcel goes on its way, held by no customs.
  ['出口报关中', 'in_transit'],
  // The road to Europe by truck: the domestic leg, whose wording carries an estimated arrival at
  // the exit port, not the row's time; export customs released; the border crossings.
  ['国内运输中，预计到达出境口岸时间', 'in_transit'],
  ['到达出境口岸', 'in_transit'],
  ['出口报关放行', 'in_transit'],
  ['卡车已出境', 'in_transit'],
  ['卡车到达哈萨克斯坦', 'in_transit'],
  ['卡车到达俄罗斯', 'in_transit'],
  ['卡车到达白俄', 'in_transit'],
  // The truck waiting in line at the EU's border: its wording carries an estimated entry, not the row's time.
  ['卡车到达欧盟边境，排队入欧中，预计入欧时间', 'in_transit'],
  ['卡车进入欧盟境内', 'in_transit'],
  ['卡车到达波兰', 'in_transit'],
  ['卡车到达拉脱维亚', 'in_transit'],
  ['卡车到达立陶宛', 'in_transit'],
  // Into the United Kingdom on the same road, after Poland and before import clearance; this label names no truck.
  ['进入英国境内', 'in_transit'],
  // The truck reaching the place of import clearance, as a flight lands at the clearance port, before the broker has it.
  ['卡车抵达清关地', 'in_transit'],
  ['航班已起飞', 'in_transit'],
  ['飞机起飞', 'in_transit'],
  ['航班到达中转地', 'in_transit'],
  // Waiting at the transit hub for the connecting flight, after the first one left.
  ['航班等待中转', 'in_transit'],
  ['航班在中转地起飞', 'in_transit'],
  ['航班抵达清关港', 'in_transit'],
  // The ship carrying the order, loaded after the export declaration.
  ['已装船', 'in_transit'],
  // The ship at the destination port, before it unloads.
  ['抵达目的港，待卸船中', 'in_transit'],
  ['飞机落地', 'in_transit'],
  // The broker takes the shipment to its warehouse for clearance; the shared
  // rules would read "delivered to warehouse" as a delivery.
  [BROKER_LABEL, 'customs'],
  ['清关中', 'customs'],
  // The airport's freight terminal is slow to count the cargo, which holds up its clearance.
  ['因货站理货缓慢，导致清关延缓', 'customs'],
  // The declaration filed and the clearance begun, days before the ship reaches the port.
  ['资料已提交，开始清关', 'customs'],
  // Customs inspect the shipment and have not released it, or have not given the inspection's result yet.
  ['海关查验，暂未放行', 'customs'],
  ['海关查验中，等待海关通知查验结果', 'customs'],
  // That inspection done and the shipment released, on the road line before the export release and the border.
  ['查验已放行', 'in_transit'],
  [CLEARED_LABEL, 'in_transit'],
  // Customs released the shipment, and the forwarder, not the recipient, has yet to fetch it or its container.
  ['清关放行，等待提取', 'in_transit'],
  ['清关完成，预约提柜中', 'in_transit'],
  // Handed in at the partner's depot, before the partner's own first scan.
  ['已交仓，等待上网', 'in_transit'],
  // The delivering partner has the order's data and no scan yet, while the truck is still on its way.
  ['未上网', 'registered'],
  [DELIVERED_LABEL, 'delivered'],
  // The parcel goes back to the sender in China instead of leaving the country.
  ['国内退回', 'returned'],
]);

/** The label on rows relayed from the delivering partner: their wording is the partner's. */
export const RELAYED_LABEL = '运输途中';
/** The same label left untranslated, on some deliveries the partner relays. */
const UNTRANSLATED_RELAYED_LABEL = 'IN_TRANSIT';
const isRelayed = (label: string | null): boolean => label === RELAYED_LABEL || label === UNTRANSLATED_RELAYED_LABEL;
/** An estimate 17FEIA writes before the flight: no scan, so the adapter drops the row. */
export const ESTIMATE_LABEL = '预计起飞日期';
/** The same estimate under an older label. */
export const OLDER_ESTIMATE_LABEL = '预计起飞时间';
/** The same estimate for a ship, written with the export declaration before it sails. */
export const SAILING_ESTIMATE_LABEL = '预计开船时间';
/** The estimated landing at the clearance port, written while the flight is in the air. */
export const ARRIVAL_ESTIMATE_LABEL = '预计到达清关港时间';
/** The ship's estimated arrival at the destination port, written while it sails. */
export const PORT_ESTIMATE_LABEL = '预计到达目的港时间';
/** The estimates the adapter drops. */
export const ESTIMATE_LABELS: ReadonlySet<string> = new Set([ESTIMATE_LABEL, OLDER_ESTIMATE_LABEL, SAILING_ESTIMATE_LABEL, ARRIVAL_ESTIMATE_LABEL, PORT_ESTIMATE_LABEL]);
/** A delayed flight, written between the estimate and the take-off: the row keeps the stage of the one before it. */
const FLIGHT_DELAY_LABEL = '航班延误';
/** The truck's exit from China delayed, with the new estimate in its wording: the row keeps that stage too. */
const TRUCK_DELAY_LABEL = '出境口岸卡车出境延误，预计出境时间';
/** A scan put off over Christmas, with its new date in the wording. */
const CHRISTMAS_DELAY_LABEL = '因圣诞假期导致上网延迟';
/** The delays that move nothing. */
export const DELAY_LABELS: ReadonlySet<string> = new Set([FLIGHT_DELAY_LABEL, TRUCK_DELAY_LABEL, CHRISTMAS_DELAY_LABEL]);
/** The order data, the one row that comes without a label. */
const DATA_WORDING = 'item information received.';

/** The stage 17FEIA's map gives a row's label, or its wording when it has none. */
export function seventeenFeiaLabelStage(label: string, wording: string): Stage | undefined {
  if (!label) return normalizeStatusWording(wording) === DATA_WORDING ? 'registered' : undefined;
  return LABELS.get(label);
}

/** The partners' wordings the map records under the relayed label, such as UPS's milestone before its scan. */
const RELAYED: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => isRelayed(entry.code ?? null) && entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));

/** FedEx International Connect's event code, in brackets before its wording on a relayed row: "[222] DEPARTED SITE". */
const FIC_ROW = /^\[(\d{2,4})\]\s*(\S.*)$/;

/**
 * A relayed row's stage: the map's own for a partner wording it records, FedEx
 * International Connect's map's for a row that starts with its event code, DPD
 * UK's for a row in one of its own sentences, else from the partner's wording
 * through the shared rules. The partner takes the
 * parcel after 17FEIA flew it out, so its receipt or announcement is the
 * journey going on, and so is wording no rule reads.
 */
function relayedStage(wording: string): ClassifiedWording {
  const recorded = RELAYED.get(normalizeStatusWording(wording));
  if (recorded) return { stage: recorded, source: 'carrier_map' };
  const fic = FIC_ROW.exec(wording.trim());
  const dpdUk = classifyDpdUkWording(wording);
  const scan = (fic && ficStage(fic[1]!, fic[2]!)) || (dpdUk.source === 'carrier_map' ? { stage: dpdUk.stage, source: dpdUk.source } : null);
  if (scan) return ['registered', 'accepted'].includes(scan.stage) ? { ...scan, stage: 'in_transit' } : scan;
  const worded = classifyWording(wording, 'pending');
  return worded.source === 'none' || ['pending', 'registered', 'accepted'].includes(worded.stage)
    ? { stage: 'in_transit', source: 'carrier_map' } : worded;
}

/**
 * A row's stage: 17FEIA's own label, a relayed row's partner wording, else
 * the shared rules on the wording. Null when nothing reads it.
 */
export function seventeenFeiaStage(label: string, wording: string): ClassifiedWording | null {
  if (DELAY_LABELS.has(label)) return null;
  const mapped = seventeenFeiaLabelStage(label, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (isRelayed(label)) return relayedStage(wording);
  const worded = classifyWording(wording, 'pending');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => seventeenFeiaLabelStage(code ?? '', wording)
    ?? (isRelayed(code) ? relayedStage(wording).stage : undefined),
  gaps: [
    { code: ESTIMATE_LABEL, note: 'An estimated departure date written before the flight: no scan, so the adapter drops the row and the parcel keeps the stage of the scan before it.' },
    { code: OLDER_ESTIMATE_LABEL, note: 'The estimated departure under an older label, written with the export declaration: no scan, so the adapter drops the row and the parcel keeps the stage of the scan before it.' },
    { code: SAILING_ESTIMATE_LABEL, note: 'An estimated sailing date written with the export declaration, before the ship sails: no scan, so the adapter drops the row and the parcel keeps the stage of the scan before it.' },
    { code: ARRIVAL_ESTIMATE_LABEL, note: 'An estimated landing at the clearance port written while the flight is in the air: no scan, so the adapter drops the row and the parcel keeps the stage of the scan before it.' },
    { code: PORT_ESTIMATE_LABEL, note: 'An estimated arrival at the destination port written while the ship sails: no scan, so the adapter drops the row and the parcel keeps the stage of the scan before it.' },
    { code: FLIGHT_DELAY_LABEL, note: 'A delayed flight, not a movement: the parcel keeps the stage it had.' },
    { code: TRUCK_DELAY_LABEL, note: "The truck's exit from China delayed, with a new estimate: not a movement, so the parcel keeps the stage it had." },
    { code: CHRISTMAS_DELAY_LABEL, note: 'A scan put off over the Christmas holiday, with its new date: not a movement, so the parcel keeps the stage it had.' },
  ],
};
