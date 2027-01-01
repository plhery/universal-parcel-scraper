import { DateTime } from 'luxon';
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { statusWordings, type WordedStatus } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryOfStep, stepInPlace } from '../../core/result/stepPlace.js';
import { countryCode } from '../../core/time/index.js';
import { mainZone } from '../../places/zones.js';
import statuses from './statuses.json' with { type: 'json' };

const IN_TRANSIT: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };
const CUSTOMS: ClassifiedStatus = { status: 'in_transit', stage: 'customs' };
const OUT_FOR_DELIVERY: ClassifiedStatus = { status: 'out_for_delivery', stage: 'out_for_delivery' };
const DELIVERED: ClassifiedStatus = { status: 'delivered', stage: 'delivered' };
const RETURNED: ClassifiedStatus = { status: 'exception', stage: 'returned' };
const EXCEPTION: ClassifiedStatus = { status: 'exception', stage: 'exception' };

// Scan codes (`operationCode`) as the EMS app's trace service returns them for
// China Post international mail. statuses.json records the wording of each.
const CODES: Readonly<Record<string, ClassifiedStatus>> = {
  // Awaiting collection by the post (待揽收): the sender has booked the item, which China Post has not taken in yet.
  '001': { status: 'pending', stage: 'registered' },
  '713': IN_TRANSIT,
  '954': IN_TRANSIT,
  '989': IN_TRANSIT,
  '404': IN_TRANSIT,
  '500': IN_TRANSIT,
  '457': IN_TRANSIT,
  '505': IN_TRANSIT,
  // Arrived in the destination country (到达寄达地).
  '516': IN_TRANSIT,
  // Arrived at a port (到达口岸), and left the border port (离开口岸) after the dispatch to the carrier.
  '520': IN_TRANSIT,
  '521': IN_TRANSIT,
  // Handed to the carrier that takes the item abroad (送交承运商), after the exchange office's departure and before the
  // item leaves the border port.
  '950': IN_TRANSIT,
  // Presented to import customs abroad (送交境外进口海关), and held there for inspection (境外进口海关留存待验).
  '486': CUSTOMS,
  '493': CUSTOMS,
  // Its taxes or duties to pay before import customs release it (需支付税款和/或关税).
  '562': CUSTOMS,
  // Closed into an export dispatch at an exchange office (已出口直封).
  '423': IN_TRANSIT,
  // A centre sending the item back to be dealt with before it is dispatched again, as after a failed security
  // check (【…】退回，备注:安检退回), under the state label 运送中. Not a return to the sender, which 711 and its
  // labels give.
  '447': EXCEPTION,
  // The international exchange office sending the item back into China after its export dispatch.
  '482': EXCEPTION,
  // Arrived at the destination's processing centre (到达寄达地处理中心).
  '459': IN_TRANSIT,
  '460': IN_TRANSIT,
  '461': IN_TRANSIT,
  // The origin post's own office of exchange, on an item from abroad: arrived (到达境外出口互换局) and left (离开境外出口互换局).
  '465': IN_TRANSIT,
  '494': IN_TRANSIT,
  // Arrived at and left a transit office abroad (到达境外经转局, 离开境外经转局).
  '488': IN_TRANSIT,
  '489': IN_TRANSIT,
  // Held at the delivery office abroad (境外投递点留存), under the state label 运送中: a round can follow.
  '490': IN_TRANSIT,
  // Arrived at a pickup point abroad (到达境外自提点): the destination post's own ready-for-pickup scan.
  '491': { status: 'in_transit', stage: 'ready_for_pickup' },
  // Domestic flight legs: departed (已起飞) and landed (已落地).
  '911': IN_TRANSIT,
  '912': IN_TRANSIT,
  // The EU's customs passed the item's advance declaration, and it goes on (您的邮件已通过欧盟海关的审核，发往下环节处理).
  '556': IN_TRANSIT,
  // China's customs on an item from abroad, all under the state label 清关中: the import taxes the recipient is to pay
  // (等待用户缴税), the declaration the recipient is to hand in (待收件人向海关提交申报材料), one that was not approved (申报审核未通过)
  // and one that needs the formal declaration, as goods, or a return (需提交货物报关材料或办理退运手续). The release (已放行) and the way on
  // (运输中) end it, whatever the label still reads.
  C_005: CUSTOMS,
  C_006: CUSTOMS,
  C_007: CUSTOMS,
  C_010: CUSTOMS,
  C_008: IN_TRANSIT,
  C_003: IN_TRANSIT,
  EXA: CUSTOMS,
  EXB: CUSTOMS,
  // Export customs released the item; like other carriers' releases, transit resumes.
  EXC: IN_TRANSIT,
  // The web preview's scan of the same, whose state label still reads 清关中.
  O_046: IN_TRANSIT,
  // The preview's arrival at and departure from a processing centre (邮件到达处理中心, 邮件离开处理中心).
  O_033: IN_TRANSIT,
  O_034: IN_TRANSIT,
  '462': OUT_FOR_DELIVERY,
  '702': OUT_FOR_DELIVERY,
  '463': DELIVERED,
  '542': { status: 'exception', stage: 'failed_attempt' },
  '711': RETURNED,
};

// Coarse state labels (`stateDesc`): the server's, and those the app's own
// state table prints. Only consulted for scan codes without a mapping above.
const STATES: Readonly<Record<string, ClassifiedStatus>> = {
  '已揽收': { status: 'in_transit', stage: 'accepted' },
  '已揽件': { status: 'in_transit', stage: 'accepted' },
  '运送中': IN_TRANSIT,
  '到达目的地': IN_TRANSIT,
  '到达境外目的地': IN_TRANSIT,
  '启运': IN_TRANSIT,
  '交运输商': IN_TRANSIT,
  '已起飞': IN_TRANSIT,
  '已落地': IN_TRANSIT,
  '清关中': CUSTOMS,
  '出口清关': CUSTOMS,
  '进口清关': CUSTOMS,
  '预报关中': CUSTOMS,
  // What the web preview gives in the scan's text alone (`chinaPostPreviewLabel`): the end of a clearance, a processing
  // centre's scans and a transfer in the destination country.
  '出口清关完成': IN_TRANSIT,
  '目的国清关完成': IN_TRANSIT,
  '邮件到达处理中心': IN_TRANSIT,
  '邮件离开处理中心': IN_TRANSIT,
  '目的地转运': IN_TRANSIT,
  '派送中': OUT_FOR_DELIVERY,
  '正在安排派送': OUT_FOR_DELIVERY,
  '等待客户网点取件': { status: 'in_transit', stage: 'ready_for_pickup' },
  '待取件': { status: 'in_transit', stage: 'ready_for_pickup' },
  '已签收': DELIVERED,
  // Under the delivery's own code (704), left where the text says: "您的快件已投至【家门口】"
  // (`chinaPostStandingLabel` for a place to collect it from).
  '已投至': DELIVERED,
  // Under that code too, taken in for the recipient by the station the text names, where it waits:
  // "您的邮件已代收【示例邮站签收】". Somebody who took it at the door stands under 已签收.
  '已代收': { status: 'in_transit', stage: 'ready_for_pickup' },
  '派件异常': EXCEPTION,
  // The web preview's label for a failed delivery, which the relayed feeds give as 投递失败.
  '派送异常': { status: 'exception', stage: 'failed_attempt' },
  '邮件异常': EXCEPTION,
  // On its way back to its sender, and waiting to be sent back; 已退回 has arrived.
  '退回寄件人': EXCEPTION,
  '待退回': EXCEPTION,
  '已退回': RETURNED,
};

export function chinaPostCodeStatus(code: string): ClassifiedStatus | undefined {
  return Object.hasOwn(CODES, code) ? CODES[code] : undefined;
}

export function chinaPostStateStatus(label: string): ClassifiedStatus | undefined {
  const key = label.trim();
  return Object.hasOwn(STATES, key) ? STATES[key] : undefined;
}

// A text that says an item was left where its recipient collects it: at a parcel station, in a locker, at a shop or a post
// office, or anywhere with a code to collect it with. A shoe, meter or fire cabinet (鞋柜, 表柜, 消防柜) or another (柜子) is at the door.
const LEFT_TO_COLLECT = /已投至【(?:[^【】]*(?:驿站|(?<![鞋表防])柜(?!子)|丰巢|代收|自提|服务站|超市|便利店|支局|邮站)|[^【】]+】.*(?:自提|取件|领取))/u;

/** A scan's state label, or the one of an item to collect (待取件) where the text says it was left at such a place. */
export function chinaPostStandingLabel(state: string, text: string): string {
  return state.trim() === '已投至' && LEFT_TO_COLLECT.test(text) ? '待取件' : state;
}

// The clause of a web preview's text that says more than its state label: "SHENZHEN，出口清关完成【SHENZHEN】".
const PREVIEW_CLAUSE = /(?:^|，)(出口清关完成|目的国清关完成|邮件到达处理中心|邮件离开处理中心|目的地转运)(?=【|$)/u;
// The same by the web preview's own codes, where it gives a scan without its text. The import clearance's code covers its
// start too, so it stays out.
const PREVIEW_CODES: Readonly<Record<string, string>> = {
  O_046: '出口清关完成',
  // At a processing centre abroad, then at one in China.
  O_008: '邮件到达处理中心',
  O_009: '邮件离开处理中心',
  O_033: '邮件到达处理中心',
  O_034: '邮件离开处理中心',
  O_051: '目的地转运',
};

/**
 * The label of a scan whose state label in the web preview says less than its text or code, or something else: a finished
 * clearance still reads 清关中, and every processing centre passed abroad reads 到达境外目的地, the arrival in the
 * country (O_037). Undefined for any other scan.
 */
export function chinaPostPreviewLabel(code: string, text: string): string | undefined {
  return PREVIEW_CLAUSE.exec(text.trim())?.[1] ?? (Object.hasOwn(PREVIEW_CODES, code) ? PREVIEW_CODES[code] : undefined);
}

/**
 * Whether a scan's state label says the item is on its way back to its sender: read where the map does not have
 * the scan's code, or where it is one of the web preview's (O_…), which tell the step and not its direction.
 */
export function chinaPostReturning(code: string, state: string): boolean {
  return (!chinaPostCodeStatus(code) || code.startsWith('O_')) && state.trim() === '退回寄件人';
}

/** A scan's stage: its code first, then its coarse state label. */
export function chinaPostStatus(code: string, state: string): ClassifiedStatus | undefined {
  return (chinaPostReturning(code, state) ? undefined : chinaPostCodeStatus(code)) ?? chinaPostStateStatus(state);
}

// China Post words its scans in Chinese only. A state label's English is its
// entry's in statuses.json. A scan text's places, in 【】, are left out of its
// key (`chinaPostLabel`): the scan keeps its place as its location. The English
// is China Post's own where its relayed feed gave one (17TRACK passes it on
// where the place belongs, "Arrival at Processing Center【…】"), else
// a provider's translation of the label, else a plain rendering.
const WORDINGS = statusWordings(statuses.entries.filter((entry): entry is typeof entry & WordedStatus => 'wording' in entry));
const LABELS: ReadonlyArray<readonly [label: string, english: string]> = [
  // China Post's own English.
  ['邮件到达处理中心…', 'Arrival at processing center'],
  ['邮件离开处理中心…', 'Departure from processing center'],
  // The same for an express item (快件), as a forwarder's feed relays them.
  ['快件到达处理中心…', 'Arrival at processing center'],
  ['快件离开处理中心…', 'Departure from processing center'],
  ['出口清关完成…', 'Export customs clearance completed'],
  ['目的国清关完成…', 'Import customs clearance completed'],
  ['出门投递…', 'Out for delivery'],
  ['承运商接收', 'Received by carrier'],
  ['抵达', 'Arrival'],
  ['干线中转', 'In transit'],
  ['邮件在该国内转运中', 'In transit'],
  ['中转站转运中', 'In transit'],
  ['目的地转运…', 'In transit'],
  // A provider's translations.
  ['中国邮政已收取邮件', 'China Post has received the mail'],
  ['飞机进港', 'Plane has landed'],
  ['航空公司接收', 'Received by airline'],
  ['航空公司启运', 'Airline departure'],
  ['出口海关/放行', 'Export customs release'],
  ['到达寄达地', 'Arrive at the place of destination'],
  // The departure from the office of posting, and a provider's rendering of it that keeps 收寄点 in Chinese:
  // "Departed from 收寄点【…】".
  ['离开收寄点…', 'Departed from the office of posting'],
  ['Departed from 收寄点…', 'Departed from the office of posting'],
  // Plain renderings of the scan texts.
  ['邮件到达…', 'Arrival'],
  ['邮件离开…', 'Departure'],
  ['邮件离开…，正在发往下一站', 'Departed for the next stop'],
  ['邮件离开…，正在发往…', 'Departed for the next office'],
  ['邮件离开…，正在发往航站准备安检', "Departed for the airport's security check"],
  ['邮件已在…完成分拣，准备发出', 'Sorted and ready to leave'],
  ['邮件已完成分拣，准备发出', 'Sorted and ready to leave'],
  ['邮件已在…完成分拣', 'Sorted'],
  // China Post words the same scans with 快件 for an express item: `expressAsMail`.
  ['中国邮政已收取快件', 'China Post has received the item'],
  ['邮件到达…，准备发往…', 'Arrived, to leave for the next office'],
  ['邮件到达投递点…', 'Arrived at the delivery point'],
  ['邮件已乘机由…飞往…', 'Left on a flight'],
  ['邮件已搭乘邮航专机由…飞往…', 'Left on a China Post Airlines flight'],
  // An item from abroad, before China Post has it.
  ['邮件到达中国海关', "Arrived at China's customs"],
  // The destination's customs, by its country and airport, as Track123 and 17TRACK relay the scan.
  ['邮件到达…海关…，等待清关', 'Arrived at customs, awaiting clearance'],
  ['邮件到达…海关，等待清关', 'Arrived at customs, awaiting clearance'],
  // The export clearance, with the country, the city or no place in 【】.
  ['邮件到达始发地海关…，等待清关', 'Arrived at origin customs, awaiting clearance'],
  ['邮件到达始发地海关，等待清关', 'Arrived at origin customs, awaiting clearance'],
  ['您的邮件正途经…', 'Passing through'],
  ['…已出口直封', 'Closed into an export dispatch'],
  ['已交承运商运输', 'Handed to the carrier for transport'],
  // The hand-over to the carrier that takes the item abroad, then the port it leaves from and the port it reaches.
  ['送交承运商', 'Handed to the carrier'],
  ['已送交承运商', 'Handed to the carrier'],
  ['离开口岸', 'Left the border port'],
  ['到达口岸', 'Arrived at the port'],
  ['送交出口海关', 'Presented to export customs'],
  ['出口海关/留存待验', 'Held by export customs for inspection'],
  ['送交境外进口海关', 'Presented to import customs abroad'],
  ['境外进口海关留存待验', 'Held by import customs abroad for inspection'],
  // Import customs abroad approved the item, its taxes or duties still to pay.
  ['境外进口海关批准，需支付税款和/或关税', 'Approved by import customs abroad, taxes or duties to pay'],
  ['需支付税款和/或关税', 'Taxes or duties to pay'],
  // China's own import customs, on an item from abroad.
  ['等待用户缴税', 'Waiting for the recipient to pay the import taxes'],
  ['待收件人向海关提交申报材料', 'Waiting for the recipient to submit the customs declaration'],
  ['申报审核未通过', 'Customs declaration not approved'],
  ['需提交货物报关材料或办理退运手续', 'Formal customs documents or a return to the sender needed'],
  ['已放行', 'Released by customs'],
  ['运输中', 'In transit'],
  ['境外进口互换局留存', 'Held at the import office of exchange abroad'],
  ['境外投递点留存', 'Held at the delivery office abroad'],
  ['寄达地海关允许进口', 'Import allowed by destination customs'],
  // The declaration the EU's customs ask for before the item reaches it, and their approval.
  ['根据欧盟海关的要求，您的邮件正在预报关', "Being declared in advance to the EU's customs"],
  ['您的邮件已通过欧盟海关的审核，发往下环节处理', "Passed the EU customs' review, sent on"],
  ['境外进口海关放行', 'Released by import customs abroad'],
  // Import customs' approval on condition, and the office it names to clear the item.
  ['境外海关批准进口，但需转关清关', 'Import approved by customs abroad, to clear at another customs office'],
  ['到达海关指定机构', 'Arrived at the office customs designated'],
  ['到达寄达地处理中心', 'Arrival at processing center in the destination country'],
  ['离开…处理中心', 'Departure from processing center'],
  ['到达境外经转局', 'Arrived at a transit office abroad'],
  ['离开境外经转局', 'Departed from a transit office abroad'],
  ['到达境外自提点', 'Arrived at a pickup point abroad'],
  // The origin post's own exchange scans, which China Post mirrors on an item from abroad.
  ['到达境外出口互换局', "Arrival at the origin post's office of exchange"],
  ['离开境外出口互换局', "Departure from the origin post's office of exchange"],
  ['已到达…投递局', 'Arrived at the delivery office'],
  ['…安排投递', 'Out for delivery'],
  ['邮件正在派送中', 'Out for delivery'],
  ['…已妥投', 'Delivered'],
  ['…已收寄', 'Accepted'],
  // The same on an item from abroad, as providers copy it with the country in brackets: "【英国】已收件".
  ['…已收件', 'Accepted'],
  // An attempt, with what was done after it in brackets: "已试投/投递失败（/已通知客户）".
  ['已试投/投递失败', 'Delivery attempted, not delivered'],
];

/**
 * A label without its places: each 【…】 it holds, nested or cut off by the
 * feed, becomes "…", and a note in brackets after it goes. A place after the
 * label is optional, so a label that ends with one is also kept without it.
 * A label given twice is kept once.
 */
export function chinaPostLabel(wording: string): string {
  let label = wording.replace(/\s+/g, ' ').trim();
  for (let previous = ''; previous !== label;) {
    previous = label;
    label = label.replace(/【[^【】]*】/g, '…');
  }
  // A departure's boast of the electric lorry that takes it on: "…，该运输环节由绿色低碳新能源车辆承运，绿色邮政，绿动未来！".
  label = label.replace(/，该运输环节由绿色低碳新能源车辆承运.*$/u, '').replace(/【[^【】]*$/, '…').replace(/(?:（[^（）]*）|\([^()]*\))$/, '').trim();
  // Track123 can give a label twice, the second time with a note: "飞机进港，飞机进港（到达中转地）".
  return /^(.+)，\1$/u.exec(label)?.[1] ?? label;
}

const ENGLISH: ReadonlyMap<string, string> = new Map(LABELS);
// The notice that the weather, or another cause, may delay the item, whatever it asks the reader after that.
const DELAY_MESSAGE = /^受([^，,。]{1,30})影响[，,]\s*(?:邮件(?:投递)?|快件)时限可能(?:有所)?延长/u;
const DELAY_ENGLISH = 'Delivery may take longer than usual';
const WEATHER_DELAY_ENGLISH = 'Delivery may take longer because of bad weather';
const delayMessage = (label: string): string | undefined => {
  const cause = DELAY_MESSAGE.exec(label)?.[1];
  return cause && (cause.includes('天气') ? WEATHER_DELAY_ENGLISH : DELAY_ENGLISH);
};
const DELAY_MESSAGES: ReadonlySet<string> = new Set([DELAY_ENGLISH, WEATHER_DELAY_ENGLISH].map(normalizeStatusWording));
// The acceptance a forwarder's feed relays with the office out of its 【】: "示例处理中心已收寄".
const OFFICE_ACCEPTED = /^\p{Script=Han}{2,30}(?:中心|局|部|站|所|厅)已收寄$/u;
// The estimate of the next arrival, "预计【10月16日】到达【…】，两地距离…km，将在【…】更新邮件状态，请您放心。".
const ESTIMATE = /^预计【(\d{1,2})月(\d{1,2})日】到达/u;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The estimate's English, with its date and without its places and note. */
function estimate(wording: string): string | undefined {
  const match = ESTIMATE.exec(wording.replace(/\s+/g, ''));
  const month = match ? MONTHS[Number(match[1]) - 1] : undefined;
  const day = Number(match?.[2]);
  return month && day >= 1 && day <= 31 ? `Expected to arrive at the next stop on ${month} ${day}` : undefined;
}

/** A label for an express item (快件) as China Post words it for mail (邮件): the scans are the same. */
const expressAsMail = (label: string): string => label.replace(/^(您的)?快件/u, '$1邮件');

/** The English shown for one China Post label, its places aside, or undefined when none is known. */
export function chinaPostEnglish(wording: string): string | undefined {
  const label = expressAsMail(chinaPostLabel(wording));
  const bare = label.replace(/…$/, '');
  return estimate(wording) ?? ENGLISH.get(label) ?? ENGLISH.get(bare) ?? ENGLISH.get(`${label}…`)
    ?? WORDINGS.english(normalizeStatusWording(label)) ?? WORDINGS.english(normalizeStatusWording(bare))
    ?? (OFFICE_ACCEPTED.test(bare) ? 'Accepted' : delayMessage(label));
}

// China Post's domestic scans as a forwarder or a provider relays them in Chinese: an arrival at an
// office or a departure from one, whether its office is still in the wording or has become the scan's
// place, a sorting or a dispatch to the delivering office, a flight between two cities, the closing of
// an export dispatch, its hand-over to the carrier that flies it, the airline's receipt and
// departure, the flight's landing (飞机进港) and the arrival in the destination country or at a
// transit office abroad, the carrier's receipt and an arrival as 17TRACK words them, the round, and export customs' presentation,
// hold for inspection and release, and import customs' abroad, as China Post's own codes 486, 493 and 487
// read them. Also China Post's
// receipt of the mail, and a centre sending the parcel back, as the airport's security check does
// ("【广州市处理中心】退回，备注:安检退回"): a problem the centre deals with before dispatching it
// again, not a return to the sender.
const RELAYED_STAGES: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/^中国邮政已收取(?:邮件|快件)$/u, 'accepted'],
  [/^【[^【】]+】退回(?:[，,]备注[:：].+)?$/u, 'exception'],
  [/^出口海关\/留存待验$/u, 'customs'],
  // At the destination's customs, before the clearance, as Track123 and 17TRACK relay it with the country and the airport:
  // no arrival at an office.
  [/^(?:邮件|快件)到达【[^【】]+】海关(?:【[^【】]*】)?[，,]\s*等待清关$/u, 'customs'],
  // At the origin's, before the export clearance.
  [/^(?:邮件|快件)到达始发地海关(?:【[^【】]*】)?[，,]\s*等待清关$/u, 'customs'],
  // Where the place belongs in an arrival's row (`chinaPostRelayedRow`).
  [/^Import declaration in progress$/iu, 'customs'],
  [/^(?:邮件|快件)(?:到达|离开)(?:$|[【，])/u, 'in_transit'],
  // Track123 words a domestic parcel's sorting at the collecting office with 快件 ("快件已在【…】完成分拣，准备发出").
  [/^(?:邮件|快件)已在【[^【】]+】完成分拣，准备发出$/u, 'in_transit'],
  // A flight between two cities, on an airline's or on China Post's own (邮航专机).
  [/^(?:邮件|快件)已(?:乘机|搭乘邮航专机)由【[^【】]+】飞往【[^【】]+】$/u, 'in_transit'],
  // An item from abroad presented to China's customs, before China Post receives it.
  [/^(?:邮件|快件)到达中国海关$/u, 'customs'],
  [/^【[^【】]+】已出口直封$/u, 'in_transit'],
  [/^(?:已交承运商运输|已?送交承运商|揽投配发)$/u, 'in_transit'],
  // The EU's pre-declaration of air mail bound for it, as Track123 relays it: under way, as the code table reads 预报关中,
  // then passed, and the item sent on to the next step.
  [/^根据欧盟海关的要求，您的邮件正在预报关(?:[（(][^()（）]*[)）])?$/u, 'customs'],
  [/^您的邮件已通过欧盟海关的审核，发往下环节处理$/u, 'in_transit'],
  // The destination's customs cancelling the import for its documents, with the reason in brackets: the item goes back.
  [/^境外进口取消(?:[（(][^()（）]*[)）])?$/u, 'exception'],
  // Leaving an office of exchange abroad for China, before China Post has the item, on its way to China.
  [/^离开境外出口互换局(?:[（(][^()（）]*[)）])?$/u, 'in_transit'],
  // A delivery left where the text says, such as the front door, or at a place to collect it from.
  [new RegExp(`^您的(?:邮件|快件)${LEFT_TO_COLLECT.source}`, 'u'), 'ready_for_pickup'],
  [/^您的(?:邮件|快件)已投至【[^【】]+】/u, 'delivered'],
  [/^航空公司(?:接收|启运)$/u, 'in_transit'],
  // Track123 can give the landing twice, the second time with where it landed: "飞机进港，飞机进港（到达中转地）".
  [/^飞机进港(?:，飞机进港[（(][^()（）]{1,20}[)）])?$/u, 'in_transit'],
  [/^(?:到达(?:寄达地|境外经转局)|离开境外经转局|境外投递点留存)$/u, 'in_transit'],
  // A transfer on the way, which China Post's own English gives as In transit: on the trunk route, at a transit
  // station, within the country, or at the destination with where ("目的地转运【…】", as Track123 relays it), or with
  // the destination courier's own scan, its centre in 【】 within ("目的地转运【Received， 【… center】Your order has been
  // received】").
  [/^(?:干线中转|中转站转运中|邮件在该国内转运中|目的地转运(?:【(?:[^【】]|【[^【】]*】)+】)?)$/u, 'in_transit'],
  [/^(?:承运商接收|抵达)$/u, 'in_transit'],
  // The city a parcel passes, and the estimate of its next arrival, with the distance left and the time of the next
  // update: between two centres either way.
  [/^您的(?:邮件|快件)正途经【[^【】]+】。?$/u, 'in_transit'],
  [/^预计【\d{1,2}月\d{1,2}日】到达【[^【】]+】，两地距离\d+(?:\.\d+)?km，将在【[^【】]+】更新(?:邮件|快件)状态，请您放心。?$/iu, 'in_transit'],
  // Leaving the border port, after the dispatch to the carrier, and arriving at a port, as China Post's codes 521 and
  // 520 read them.
  [/^(?:离开|到达)口岸$/u, 'in_transit'],
  // The departure from the office of posting, after the acceptance, as Track123 relays it with the office in brackets,
  // or as a forwarder relays it with China Post's own label and the town within: "离开收寄点【离开收寄机构【…】】".
  [/^离开收寄点(?:【(?:[^【】]|【[^【】]*】)+】)?$/u, 'in_transit'],
  // The round, as Track123 relays it with its own code, the English and the place after the label, the outer bracket
  // left open: "出门投递【XX Dispatching【…】".
  [/^出门投递(?:【.+)?$/u, 'out_for_delivery'],
  [/^送交出口海关$/u, 'customs'],
  [/^出口海关\/放行$/u, 'in_transit'],
  [/^送交境外进口海关$/u, 'customs'],
  [/^境外进口海关留存待验(?:[(（][^()（）]*[)）])?$/u, 'customs'],
  // Approved by import customs abroad, held until its taxes or duties are paid.
  [/^(?:境外进口海关批准，)?需支付税款和\/或关税$/u, 'customs'],
  [/^寄达地海关允许进口$/u, 'in_transit'],
  [/^境外进口海关放行$/u, 'in_transit'],
];

/** Whether a label of several clauses that names no office is one the table holds whole. */
export function chinaPostWholeLabel(text: string): boolean {
  return /[，,]/.test(text) && chinaPostKnownLabel(text);
}

/** Whether the table holds these very words, which so name nobody, whoever they speak of ("待收件人向海关提交申报材料"). */
export const chinaPostKnownLabel = (text: string): boolean => ENGLISH.has(text);

const relayedPatternStage = (text: string): Stage | undefined => RELAYED_STAGES.find(([pattern]) => pattern.test(text))?.[1];

/** The stage of one of China Post's scans relayed in Chinese, or undefined for other wording. */
export function chinaPostRelayedStage(wording: string): Stage | undefined {
  const text = wording.trim();
  return relayedPatternStage(text) ?? (chinaPostAcceptedAbroad(text) ? 'accepted' : undefined);
}

const ACCEPTANCE = new Set(['…已收寄', '…已收件']);

/**
 * The country whose post accepted an item from abroad, which China Post brackets in its copy of that scan
 * ("【英国】已收件"). It keeps that post's wall clock: read on China's, an acceptance in Britain came eight hours before
 * Royal Mail's own row of it, and one in Japan an hour after Japan Post's.
 */
export function chinaPostAcceptedAbroad(wording: string): string | undefined {
  const place = ACCEPTANCE.has(chinaPostLabel(wording)) ? chinaPostLabelPlace(wording) : undefined;
  const country = place === undefined ? undefined : chinaPostCountry(place);
  return country === 'CN' ? undefined : country;
}

// The export customs of an item from abroad, in words that name no place: the item sent to them, and their release.
const EXPORT_CUSTOMS = new Set(['发送到境外海关部门', '海关放行']);

/**
 * The rows of the origin country's customs on an item from abroad, with that country: those between the acceptance
 * there (`chinaPostAcceptedAbroad`) and the first scan placed in China. They too keep the origin post's wall clock: read on
 * China's, Japan's came an hour after Japan Post's own rows of them and Ukraine's six hours before Ukrposhta's.
 */
export function chinaPostExportCustomsRows(rows: readonly { wording: string; wall: number; place: string }[]): Map<number, string> {
  const found = new Map<number, string>();
  let origin: string | undefined;
  for (const [index, { wording, place }] of [...rows.entries()].filter(([, { wall }]) => Number.isFinite(wall)).sort(([, a], [, b]) => a.wall - b.wall)) {
    const accepted = chinaPostAcceptedAbroad(wording);
    if (accepted) origin = accepted;
    else if (place || chinaPostLabelPlace(wording) !== undefined) origin = undefined;
    else if (origin && EXPORT_CUSTOMS.has(chinaPostLabel(wording))) found.set(index, origin);
  }
  return found;
}

// The destination post's own scans, which China Post copies on that post's wall
// clock (its parser reads them by code): the arrival in the country and at its
// processing centre and import customs' presentation, hold, approval and release.
// Those that bracket a place count when it is a country: the departure from the processing centre, the
// arrival at the delivery office, the round and the delivery.
const DESTINATION_LABELS = new Set(['到达寄达地', '到达寄达地处理中心', '送交境外进口海关', '境外进口海关留存待验', '寄达地海关允许进口', '境外进口海关放行',
  '境外进口海关批准，需支付税款和/或关税', '需支付税款和/或关税', '境外海关批准进口，但需转关清关']);
const DESTINATION_PLACED_LABELS = new Set(['离开…处理中心', '已到达…投递局', '…安排投递', '…已妥投']);

/** Whether a label, as a forwarder's feed relays it, is one of the destination post's own scans. */
export function chinaPostDestinationScan(wording: string): boolean {
  const label = chinaPostLabel(wording);
  if (DESTINATION_LABELS.has(label)) return true;
  const place = chinaPostLabelPlace(wording);
  return DESTINATION_PLACED_LABELS.has(label) && place !== undefined && chinaPostCountry(place) !== undefined;
}

// Scans of the destination post that China Post words with no place, unlike its round and delivery:
// the attempt, "已试投/投递失败（/已通知客户）", the hold at the delivery office, a transit office, a
// pickup point, the office of exchange's hold and the office customs sends the item to.
const DESTINATION_UNPLACED_LABELS = new Set(['已试投/投递失败', '境外投递点留存', '到达境外经转局', '离开境外经转局',
  '到达境外自提点', '境外进口互换局留存', '到达海关指定机构']);

/**
 * The rows of a forwarder's China Post feed that are the destination post's own scans: those
 * `chinaPostDestinationScan` names, and from the first of them on, by the clock as written, those
 * that name no place, such as an attempt or a pickup point's arrival, until a scan placed at a
 * Chinese office has the item home again.
 */
export function chinaPostDestinationRows(rows: readonly { wording: string; wall: number }[]): Set<number> {
  const found = new Set(rows.flatMap((row, index) => (chinaPostDestinationScan(row.wording) ? [index] : [])));
  const order = rows.flatMap((row, index) => (Number.isFinite(row.wall) ? [index] : []))
    .sort((a, b) => rows[a]!.wall - rows[b]!.wall);
  let abroad = false;
  for (const index of order) {
    const { wording } = rows[index]!;
    const place = chinaPostLabelPlace(wording);
    if (found.has(index)) abroad = true;
    else if (place !== undefined && /^\p{Script=Han}+$/u.test(place) && chinaPostCountry(place) === undefined) abroad = false;
    else if (abroad && place === undefined && DESTINATION_UNPLACED_LABELS.has(chinaPostLabel(wording))) found.add(index);
  }
  return found;
}

const LANDING = '飞机进港';
const AIRLINE_DEPARTURE = '航空公司启运';
const OCEANIA = new Set(['AU', 'NZ']);
/** Less than any flight to Australia or New Zealand from China, more than one from China to a stop on the way. */
const OCEANIA_FLIGHT_MS = 5 * 3_600_000;

/**
 * The landings of an item bound for Australia or New Zealand that are on that country's clock, with
 * its zone. Read on China's, hours behind it, one came after the history that already showed it,
 * and others after a flight hours longer than the direct one. A landing that the country's clock
 * puts too soon after the departure before it is a stop on the way, as is one noted as a transit
 * (到达中转地), and stays on China's. For an item bound elsewhere the airlines follow either
 * clock, so none is returned.
 */
export function chinaPostLandings(rows: readonly { wording: string; wall: number }[], destination: string | null | undefined): Map<number, string> {
  const zone = destination && OCEANIA.has(destination) ? mainZone(destination) : null;
  if (!zone) return new Map();
  const instant = (wall: number, clock: string) => DateTime.fromMillis(wall, { zone: 'UTC' }).setZone(clock, { keepLocalTime: true }).toMillis();
  const labels = rows.map(({ wording, wall }) => (Number.isFinite(wall) ? chinaPostLabel(wording) : ''));
  const departures = rows.flatMap(({ wall }, index) => (labels[index] === AIRLINE_DEPARTURE ? [wall] : []));
  return new Map(rows.flatMap(({ wording, wall }, index) => {
    if (labels[index] !== LANDING || wording.includes('中转')) return [];
    const departed = departures.filter((departure) => departure <= wall).sort((a, b) => b - a)[0];
    const stop = departed !== undefined && instant(wall, zone) - instant(departed, 'Asia/Shanghai') < OCEANIA_FLIGHT_MS;
    return stop ? [] : [[index, zone] as const];
  }));
}

// The stages of the destination leg's labels, which China Post's parser reads by code, for a
// forwarder that relays them in Chinese without China Post's codes. The import office of
// exchange keeps the item (境外进口互换局留存) between customs' hold and its presentation.
const DESTINATION_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['到达寄达地', 'in_transit'],
  ['到达寄达地处理中心', 'in_transit'],
  ['送交境外进口海关', 'customs'],
  ['境外进口海关留存待验', 'customs'],
  ['境外进口互换局留存', 'customs'],
  ['寄达地海关允许进口', 'in_transit'],
  ['离开…处理中心', 'in_transit'],
  ['到达境外经转局', 'in_transit'],
  ['到达境外自提点', 'ready_for_pickup'],
  ['境外投递点留存', 'in_transit'],
  ['已到达…投递局', 'in_transit'],
  ['…安排投递', 'out_for_delivery'],
  ['…已妥投', 'delivered'],
]);

/** The stage of a destination leg's label relayed in Chinese, its places and closing note aside, or undefined. */
export function chinaPostDestinationStage(wording: string): Stage | undefined {
  return DESTINATION_STAGES.get(chinaPostLabel(wording));
}

/**
 * The name a label gives in its only 【】, "启运【香港】", which its English
 * leaves out, or the country code a partner's scan abroad gives before its
 * English cut short, "【ZZ Arriyal at Processin】"; undefined when it brackets
 * anything else, a step included ("【Shipment Received in Depot】").
 */
export function chinaPostLabelPlace(wording: string): string | undefined {
  const named = /^[^【】]*【([^【】]+)】[^【】]*$/u.exec(wording.trim())?.[1]?.trim();
  const abroad = named && /^([A-Z]{2}) \p{L}/u.exec(named)?.[1];
  if (abroad) return isCountry(abroad) ? abroad : undefined;
  return named && /^\p{L}[\p{L}\p{M} .'·-]{0,39}$/u.test(named) && !stepInPlace(named) ? named : undefined;
}

// Labels that say no more than that the item moved, in English.
const BARE_LABELS: ReadonlySet<string> = new Set(['Arrival', 'In transit']);

/**
 * A label's row as a provider relays it, `location` its place there and `destination` the recipient's country where the provider
 * names it: the label's English, and the place, or the one the label's 【】 gives where the row has none. The delivering carrier
 * can put its step where the place belongs ("Shipment Received in Depot", "Arrived 澳大利亚 Import declaration in progress"): the
 * step says what a bare label leaves out, with its stage where the map has one, and the country in it is the place unless the
 * recipient's is another. Undefined for a wording without English.
 */
export function chinaPostRelayedRow(label: string, location: string, destination?: string | null): { description: string; place: string; stage?: Stage } | undefined {
  const english = chinaPostEnglish(label);
  if (!english) return undefined;
  const step = stepInPlace(location);
  const place = (step ? '' : location) || chinaPostLabelPlace(label)
    || (step && (!destination || step.country === destination) ? countryOfStep(step) : undefined) || '';
  if (!step || !BARE_LABELS.has(english)) return { description: english, place };
  const stage = chinaPostRelayedStage(step.step);
  return { description: step.step, place, ...(stage ? { stage } : {}) };
}

// The notice of the day the item is to be delivered (705), "邮件于…月…日投递", logged the day before that delivery.
const DELIVERY_DAY_CODE = '705';
const DELIVERY_DAY = /^邮件于(?:\d{4}年)?\d{1,2}月\d{1,2}日投递$/u;
const DELIVERY_DAY_NOTE = 'A notice of the day the item is to be delivered (705), logged before that delivery: it moves nothing, '
  + 'so the parcel keeps the stage of the scan before it.';

const DELAY_NOTE = 'A notice that the weather or another cause may delay the item: it moves nothing, so the parcel keeps the stage of the scan before it.';

// A scan 17TRACK relays under a code of its own keeps the English shown for its label ("Received by airline"): the
// label's stage, unless two labels with the same English differ.
const RELAYED_ENGLISH: ReadonlyMap<string, Stage | undefined> = LABELS.reduce((stages, [label, english]) => {
  const stage = relayedPatternStage(label.replaceAll('…', '【示例】'));
  const key = normalizeStatusWording(english);
  return stage ? stages.set(key, stages.has(key) && stages.get(key) !== stage ? undefined : stage) : stages;
}, new Map<string, Stage | undefined>());

/**
 * What the map says about one scan by its code and wording. A mapped code
 * decides. Otherwise the scan was staged by its state label, which is its
 * wording, in Chinese or in the English the adapter shows, only when the label
 * replaced the text or dates the acceptance, or by its relayed label; other
 * wording leaves the stage to the rest of the reply.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => chinaPostCodeStatus(code ?? '')?.stage ?? WORDINGS.stage(wording) ?? RELAYED_ENGLISH.get(wording),
  gaps: [],
  gapNote: (code, wording) => (code === DELIVERY_DAY_CODE && DELIVERY_DAY.test(wording) ? DELIVERY_DAY_NOTE
    : DELAY_MESSAGE.test(wording) || DELAY_MESSAGES.has(wording) ? DELAY_NOTE : undefined),
};

const CHINESE_REGIONS = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'QO', 'UN', 'ZZ']);

/** Whether a code is a current ISO country, not a grouping, the unknown region or a private-use code. */
function isCountry(code: string): boolean {
  return countryCode(code) === code && !NOT_COUNTRIES.has(code) && !code.startsWith('X');
}

// Current ISO regions by their Simplified Chinese name, plus the short forms
// of the special administrative regions and of the countries China Post shortens.
const COUNTRY_BY_NAME: ReadonlyMap<string, string> = new Map([
  ...Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)))
    .filter(isCountry)
    .map((code) => [CHINESE_REGIONS.of(code) ?? code, code] as const)
    .filter(([name, code]) => name !== code),
  ['香港', 'HK'], ['中国香港', 'HK'], ['澳门', 'MO'], ['中国澳门', 'MO'], ['中国台湾', 'TW'],
  // The names China Post writes for a destination, shorter or longer than Intl's: 阿拉伯联合酋长国 as 阿联酋, 俄罗斯 as 俄罗斯联邦.
  ['阿联酋', 'AE'], ['俄罗斯联邦', 'RU'],
  // The recipient's country on an item it carries within China.
  ['中华人民共和国', 'CN'],
]);

export function chinaPostCountry(name: string): string | undefined {
  return COUNTRY_BY_NAME.get(name.trim());
}

/** A country's English name by its code. */
export const chinaPostCountryName = (country: string): string => ENGLISH_REGIONS.of(country) ?? country;

/** A place, with a country China Post names in Chinese (日本) in English. */
export function chinaPostPlace(place: string): string {
  const country = chinaPostCountry(place);
  return country ? ENGLISH_REGIONS.of(country) ?? place.trim() : place.trim();
}

// An airline handover can name the airline as its office (邮政航空, China
// Postal Airlines), which is no place. Airports (机场) and the post's air mail
// centres (航空中心) end otherwise.
const AIRLINE = /航空(?:公司)?$/;

/** Whether an office names an airline, which is no place. */
export const chinaPostAirline = (office: string): boolean => AIRLINE.test(office.trim());
