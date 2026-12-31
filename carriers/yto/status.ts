import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const STATUS = new Map<string, ClassifiedStatus>([
  ['123', { status: 'in_transit', stage: 'in_transit' }],
  ['756', { status: 'in_transit', stage: 'in_transit' }],
  ['310', { status: 'in_transit', stage: 'accepted' }],
  ['311', { status: 'in_transit', stage: 'accepted' }],
  ['111', { status: 'in_transit', stage: 'in_transit' }],
  ['131', { status: 'in_transit', stage: 'in_transit' }],
  ['171', { status: 'in_transit', stage: 'in_transit' }],
  ['136', { status: 'in_transit', stage: 'in_transit' }],
  ['176', { status: 'in_transit', stage: 'in_transit' }],
  ['710', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['741', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['746', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['745', { status: 'delivered', stage: 'delivered' }],
  ['835', { status: 'exception', stage: 'exception' }],
  // A security check in the network, seen for a winter sports event: the parcel moves on.
  ['996', { status: 'in_transit', stage: 'in_transit' }],
  // YTO's overseas centres, on a YTO Global waybill.
  ['PU_PICKUP_SUCCESS', { status: 'in_transit', stage: 'accepted' }],
  ['DEBUS', { status: 'in_transit', stage: 'in_transit' }],
  // The same centre bagging the parcel after its receipt, loading the bag onto a vehicle and sending it out, each
  // stored under its own label: "已建包", "已上车", "已发出". Another centre sends it out under `GETON`.
  ['SETBAG', { status: 'in_transit', stage: 'in_transit' }],
  ['DDS', { status: 'in_transit', stage: 'in_transit' }],
  ['WHSM', { status: 'in_transit', stage: 'in_transit' }],
  ['GETON', { status: 'in_transit', stage: 'in_transit' }],
  ['SENT_SCAN', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // The centre's delivery, "<centre>,签收成功": signed for.
  ['SIGN_01', { status: 'delivered', stage: 'delivered' }],
]);

/**
 * A code of words, as YTO's overseas centres scan under, such as its Sydney centre on a YTO
 * Global waybill, numbered after its word at times (`SIGN_01`). The domestic network's codes are numbers.
 */
export function isYtoOverseasCode(code: string): boolean {
  return /^[A-Z]+(?:_[A-Z0-9]+)*$/.test(code);
}

/** The locker or station code, read with its sign type. */
const STATION = '751';

/** Exact operation codes from the domestic website; unfamiliar codes stay unmapped. */
export function ytoStatus(code: string, signType?: unknown): ClassifiedStatus | undefined {
  if (code === STATION) return signType === '1'
    ? { status: 'in_transit', stage: 'in_transit' } : { status: 'in_transit', stage: 'ready_for_pickup' };
  return STATUS.get(code);
}

// The label of each operation code that has one, for a scan the feed sends with its code and
// description but no label: the website's scan labels, those its client maps a code to, and
// those a provider relays with the code.
const LABELS = new Map<string, string>([
  ['310', '揽收扫描'], ['131', '装件入车扫描'], ['171', '下车扫描'], ['710', '派件扫描'], ['745', 'PDA正常签收扫描'],
  ['311', '已取件'], ['111', '运输中'], ['136', '运输中'], ['176', '运输中'], ['741', '派件中'], ['746', '派件中'],
  ['123', '快件城市信息'], ['756', '小件员取出'], ['835', '退回件扫描'], ['996', '冬运会安检'],
  // An overseas centre's description, "<centre>,已揽收", ends with the label.
  ['PU_PICKUP_SUCCESS', '已揽收'], ['DEBUS', '已收入'], ['SENT_SCAN', '派送扫描'], ['SIGN_01', '签收成功'],
]);

/**
 * The label the website gives an operation code, where the code has one. The locker or station
 * code has two, told apart by its sign type as `ytoStatus` reads it: the courier taking the parcel
 * back out, or the parcel stored for collection ("您的快件已存放至【…驿站…】，请您及时取件").
 */
export function ytoCodeLabel(code: string, signType?: unknown): string | undefined {
  if (code === STATION) return signType === '1' ? '小件员取出' : '入柜|入库';
  return LABELS.get(code);
}

/** The wording of a warehouse checking in a parcel addressed to it, which YTO files under its locker and station code. */
export const YTO_AT_WAREHOUSE = "At the recipient's warehouse, being checked in";

/** The wording of a parcel brought to a transit warehouse that sends it on, which YTO files under that code too. */
export const YTO_AT_TRANSIT_WAREHOUSE = 'At the transit warehouse, which sends it on under a new number';

/**
 * A forwarder's warehouse done with that check-in, or a transit one, which YTO files under the code and label of a signature: the
 * clauses of its description that say the warehouse sends the parcel on to its destination under another waybill, and its wording.
 */
export const YTO_SENT_ON_CLAUSES = ['已验收成功，将由集运仓换单发往目的地', '已验收成功，将由中转仓换单发往目的地'] as const;
export const YTO_SENT_ON = 'Accepted at the forwarding warehouse, which sends it on under a new number';

/**
 * A parcel on its way to such a warehouse after the branch's round, which YTO files under a signature's code too and 17TRACK relays
 * as a delivery: "您的包裹已由【<branch>】发出，正在发往下一站" and "您的包裏运输中，正在发往【<warehouse>】，由该仓发往目的地".
 */
export const YTO_MOVING_ON = /^您的包[裹裏](?:已由【[^【】]{1,100}】发出|运输中)[，,]\s*正在发往(?:下一站|【[^【】]{1,100}】)(?:[，,。]|$)/u;
/** That step in the label's place, and its wording. */
export const YTO_MOVING_ON_CLAUSE = '正在发往下一站';
export const YTO_ON_ITS_WAY = 'On its way to the next stop';

/** The wording of a signature on the way back: the sender took the parcel. */
export const YTO_RETURNED = 'Returned to the sender';

/** The wording of a wait at a locker or station on the way back. */
export const YTO_LOCKER_BACK = 'In a parcel locker or station on its way back';

/** The wording of a round on the way back, followed by its courier in brackets. */
export const YTO_ROUND_BACK = 'Out for delivery back to the sender';

/** YTO's name for the sender in the place of whoever signed, "收件人: 退回": the signature ends the trip back. */
export const YTO_SIGNED_BACK = /(?:收件人|签收人)\s*[:：]\s*退回(?:[，。,]|$)/u;
/**
 * YTO's last sentence, which its copies relay without the operation code: "您的快件已投递，收件人:<who or where>",
 * "您的快件已投递，收件人在[<point>]取件（凭取件码签收）" and "您的快件已领取". One that tells the recipient to collect the
 * parcel with a code ("已投递，收件人凭取件码在…领取") is a parcel still waiting.
 */
const LAST_SENTENCE = /^(?:您的)?快件已(?:领取(?:$|[，,。])|投递(?:$|。|[，,](?!收件人[^。]*领取)))/u;

/** A centre's security check the parcel passed, as Ship24 copies it: "【<centre>】 安检扫描，安检通过，安检机（<machine>）". */
const SECURITY_PASSED = /^【[^【】]{1,100}】\s*安检扫描[，,]\s*安检通过(?:[，,。]|$)/u;

const SENT_ON: ReadonlySet<string> = new Set([YTO_SENT_ON, ...YTO_SENT_ON_CLAUSES, YTO_ON_ITS_WAY, YTO_MOVING_ON_CLAUSE]
  .map(normalizeStatusWording));

/**
 * What the map says about one scan by its operation code, where a signature
 * worded as the trip back is the return, a round worded so is the return under way, and one a forwarder's warehouse gave, or
 * that says the parcel moves on, is a parcel still on its way. Code 751 is read by a sign type the code does not carry, so the code alone gives it no stage.
 * Without a code, as a provider relays it, a scan is read by its sentence (`YTO_MOVING_ON`, `LAST_SENTENCE`) or by its label.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (YTO_MOVING_ON.test(wording) || (!code && SECURITY_PASSED.test(wording))) return 'in_transit';
    if (!code) return !LAST_SENTENCE.test(wording) ? ytoScan(wording)?.stage : YTO_SIGNED_BACK.test(wording) ? returnLegStage('delivered') : 'delivered';
    const stage = code !== STATION ? ytoStatus(code)?.stage : undefined;
    if ((stage === 'delivered' || code === STATION) && SENT_ON.has(wording)) return 'in_transit';
    return (stage === 'delivered' && wording === normalizeStatusWording(YTO_RETURNED))
      || (stage === 'out_for_delivery' && wording.startsWith(normalizeStatusWording(YTO_ROUND_BACK))) ? returnLegStage(stage) : stage;
  },
  gaps: [],
  wholeWording: true,
};

export interface YtoScan {
  stage: Stage;
  wording: string;
}

// English is a provider's translation of the label, where one was seen.
const SCANS: ReadonlyArray<readonly [chinese: string | null, english: string | null, stage: Stage, wording: string]> = [
  ['揽收扫描', 'Pickup scan', 'accepted', 'Picked up'],
  // The courier's own pickup, under the same code as the pickup scan.
  ['业务员收件', null, 'accepted', 'Picked up'],
  ['装件入车扫描', 'Load scan into vehicle', 'in_transit', 'Loaded for transport'],
  ['下车扫描', 'Get off scan', 'in_transit', 'Unloaded at a sorting centre'],
  ['快件城市信息', 'Package city information', 'in_transit', 'In transit'],
  ['退回件扫描', 'Return package scan', 'exception', 'Return to the sender started'],
  ['派件扫描', 'Delivery scan', 'out_for_delivery', 'Out for delivery'],
  ['入柜|入库', 'In cabinet | In storage', 'ready_for_pickup', 'In a parcel locker or pickup station'],
  // The courier took the parcel back out of the locker or station.
  ['小件员取出', 'Small item handler takes out.', 'in_transit', 'Taken out of the locker by the courier'],
  // The Japanese partner's round on YTO's line to Japan: 17TRACK files both rounds of one parcel as out for delivery at the same minutes.
  [null, 'On the way to be delivered', 'out_for_delivery', 'Out for delivery'],
  ['PDA正常签收扫描', 'PDA normal delivery scan', 'delivered', 'Delivered'],
  // A security check in the network for a winter sports event: the parcel moves on.
  ['冬运会安检', null, 'in_transit', 'Security check'],
  // An overseas centre takes the parcel into YTO's network, receives it, sends it out for delivery and delivers it.
  ['已揽收', null, 'accepted', 'Picked up'],
  ['已收入', null, 'in_transit', 'Received at a sorting centre'],
  ['派送扫描', null, 'out_for_delivery', 'Out for delivery'],
  ['签收成功', null, 'delivered', 'Delivered'],
  // 17TRACK's copy of a warehouse's check-in, which it files as available for pickup.
  ['您的包裹即将到达商家仓库，正在验收中', null, 'in_transit', YTO_AT_WAREHOUSE],
  [YTO_SENT_ON_CLAUSES[0], null, 'in_transit', YTO_SENT_ON],
  [YTO_SENT_ON_CLAUSES[1], null, 'in_transit', YTO_SENT_ON],
  [YTO_MOVING_ON_CLAUSE, null, 'in_transit', YTO_ON_ITS_WAY],
];

function key(label: string): string {
  return label.trim().replace(/\s*\|\s*/g, '|').replace(/[.。]+$/, '').toLowerCase();
}

const BY_LABEL = new Map(SCANS.flatMap(([chinese, english, stage, wording]) => {
  const entry: YtoScan = { stage, wording };
  return [chinese, english].filter((label) => label !== null).map((label) => [key(label), entry] as const);
}));

/** The stage and stored wording of one YTO scan label, Chinese or translated. */
export function ytoScan(label: string): YtoScan | undefined {
  return BY_LABEL.get(key(label));
}
