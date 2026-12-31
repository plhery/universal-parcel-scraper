/**
 * Wording rules that hold for one carrier only, or for the copies one universal provider relays of
 * that carrier's scans: a word the carrier uses in a sense of its own, which the shared rules leave
 * open, or read otherwise, for everyone else.
 */
import type { Stage } from '../../generated/catalog.js';
import { normalizeStatusWording } from './statusMap.js';

export interface ScopedWordingRule {
  /** The catalog carrier whose scans the rule reads. */
  readonly carrier: string;
  /** The universal providers whose copies of the carrier's scans the rule reads; every source when absent. */
  readonly providers?: readonly string[];
  /**
   * The whole wording, as `normalizeStatusWording` writes it. An ellipsis stands for a run the carrier fills in, such as a
   * town, a name or a clock, so that none of them enters the rule.
   */
  readonly wording: string;
  readonly stage: Stage;
  /** Why the carrier's word reads so. */
  readonly note: string;
  /**
   * Whether the rule also outranks the stage a provider's own status code gives the copy, where that code misreads the
   * carrier's word. A carrier's map that reads the word stages it otherwise only when it agrees.
   */
  readonly overProviderCode?: boolean;
}

export const SCOPED_WORDINGS: readonly ScopedWordingRule[] = [
  {
    carrier: 'buffalo-ex', wording: 'returns', stage: 'failed_attempt',
    note: "BUFFALO's parcel back at its depot undelivered after a round, as BUFFALO's own map reads it: each came the evening after a "
      + "vehicle departure, the parcel left again the next morning, and after four such rounds it went back to the sender. "
      + "Elsewhere the bare word can name a return to the sender.",
  },
  {
    carrier: 'buffalo-ex', wording: 'collected', stage: 'in_transit',
    note: "The local courier collecting a BUFFALO parcel from BUFFALO's depot, as a provider relays it: it came after the "
      + "customs release and the hubs, before the courier's first round. Elsewhere the word is the acceptance from the sender.",
  },
  {
    carrier: 'buffalo-ex', wording: 'scan vehicle departure', stage: 'out_for_delivery',
    note: "The local courier's delivery round on a BUFFALO parcel, as BUFFALO's own map reads it: each departure came early in the "
      + "morning, the parcel was back at the depot that evening, and no round ran on the Sunday. Elsewhere a vehicle can leave for another depot.",
  },
  {
    carrier: 'buffalo-ex', wording: 'returned not verified', stage: 'failed_attempt',
    note: "The local courier's trip back at the depot without a delivery on a BUFFALO parcel, as a provider relays it: each "
      + "came the afternoon after an \"In trip\", and further trips followed. Elsewhere a parcel "
      + "returned can be on its way back to the sender.",
  },
  {
    carrier: 'buffalo-ex', wording: 'in trip', stage: 'out_for_delivery',
    note: "The local courier's delivery trip on a BUFFALO parcel, as BUFFALO's own map reads it: it came after the parcel was scanned "
      + "into the vehicle's cage and before the delivery. Elsewhere a trip can run between depots.",
  },
  {
    carrier: 'yimi-supply-chain', wording: 'arrived at the pickup point', stage: 'accepted',
    note: "Yimi's first scan after the order's data, at the point in China where the shipper hands the parcel over, before "
      + 'it leaves the operation centre: the 到达收货点 of its platform. Elsewhere the point is the recipient\'s.',
  },
  {
    carrier: 'ock-cn', wording: 'your package has been handed over to the courier supplier', stage: 'in_transit',
    note: "OCK's hand-over to the delivery company in the destination country, after the import release and the warehouse's "
      + 'hand-over: the row can come again a day later from another town of that company. Elsewhere a hand-over to a courier '
      + 'reads as the delivery round.',
  },
  {
    carrier: 'poste-italiane', providers: ['Ship24'], wording: 'processing at warehouse', stage: 'in_transit',
    note: "A warehouse's handling of a Poste Italiane parcel, as Ship24 relays it: it came between the warehouse's receipt and "
      + "its departure, which read in transit, as do the same rows Poste's own tracking shows.",
  },
  {
    carrier: 'buffalo-ex', wording: 'international shipping', stage: 'in_transit',
    note: "BUFFALO's own status for a parcel that has left China, as its tracker shows it and providers relay it.",
  },
  {
    carrier: 'buffalo-ex', wording: 'dispatching', stage: 'in_transit',
    note: "BUFFALO's own status at its depot minutes before a driver takes the parcel, as its tracker shows it and providers "
      + "relay it: not the round itself. Elsewhere a seller can be dispatching an order no carrier has.",
  },
  {
    carrier: 'four-px', wording: 'pickup completed', stage: 'in_transit',
    note: "4PX's line-haul partner collecting a parcel that had left 4PX's facility for it, as a provider relays it, a day "
      + "before the hand-over to the airline. Elsewhere the words can be the sender's collection or the recipient's.",
  },
  {
    carrier: 'four-px', wording: 'shipment picked', stage: 'in_transit',
    note: "The same collection by 4PX's line-haul partner in another wording, hours before the hand-over to the "
      + "airline and two days after 4PX's own \"Shipment picked up\" at the sender's.",
  },
  {
    carrier: 'wmyc', wording: 'delivery task assigned', stage: 'in_transit',
    note: "The delivering partner in Canada assigning the delivery of a Yanwen parcel, as a provider relays it under WMYC: it "
      + "came after the arrival at the partner's transit hub and before its sorting, as JS Express, JCH and YYPost show the "
      + "same step. 4PX's partners relay the words without saying whose task it is.",
  },
  {
    carrier: 'ctt-express', wording: 'almacenado temporalmente', stage: 'exception',
    note: "CTT Express's status 1700, as providers relay its wording without the code: the parcel held at the depot after a "
      + "failed delivery, until a new round or a return, as CTT Express's map reads the code. Elsewhere a parcel can be stored on its way.",
  },
  {
    carrier: 'ctt', wording: 'cancelado - a exportação do envio não foi autorizada.', stage: 'exception',
    note: "CTT's state 3 on an item for abroad whose export was refused, as Ship24 relays it, its title before the sentence and "
      + "without the code: the return follows, as CTT's own map reads the code with this sentence.",
  },
  // PTT's Turkish statuses in a provider's English, as 17TRACK relays them: each as PTT's own map reads the Turkish.
  {
    carrier: 'ptt', wording: 'ptt in the workplace', stage: 'ready_for_pickup',
    note: "PTT's \"PTT İŞYERİNDE\": the item waits at the PTT office the scan names, after a failed delivery.",
  },
  {
    carrier: 'ptt', wording: 'in intrastate transfer', stage: 'in_transit',
    note: "PTT's \"İL İÇİ AKTARMADA\": the item sent on within a province.",
  },
  {
    carrier: 'ptt', wording: 'transfer process', stage: 'in_transit',
    note: "PTT's \"TRANSFER SÜRECİNDE\": the item sent on between offices.",
  },
  {
    carrier: 'ptt', wording: 'distribution', stage: 'out_for_delivery',
    note: "PTT's \"DAĞITIMDA\": the item out with the postman. Elsewhere the word can name a distribution centre.",
  },
  {
    carrier: 'ptt', wording: 'undeliverable, address not found / left a notice', stage: 'failed_attempt',
    note: "PTT's \"TESLİM EDİLEMEDİ\" with its reason, nobody at the address and a notice left (\"Adreste Yok/Kapalı-Haber "
      + "Kağıdı Bırakıldı\"): a missed delivery. Elsewhere an address not found is a problem with the address.",
  },
  {
    carrier: 'imile', wording: 'route not completed', stage: 'in_transit',
    note: "iMile's driver's round that ended before it reached the parcel, as its tracker shows it under the delivery code and "
      + "providers relay it without the code: no door was tried, as iMile's own map reads it.",
  },
  {
    carrier: 'correios-br', wording: 'objeto em correção de rota', stage: 'in_transit',
    note: "Correios's FC/03, as providers relay its wording without the code: a missorted item Correios has caught and "
      + "forwards again, with transfers after it, as Correios's own map reads the code. The shared rules leave the words open.",
  },
  {
    carrier: 'correios-br', wording: 'objeto coletado', stage: 'accepted',
    note: "Correios's CO/01, as providers relay its wording without the code: the item collected from its sender, before its "
      + "posting at the unit, as Correios's own map reads the code. The shared rules leave the words open.",
  },
  {
    carrier: 'correios-br', wording: 'análise concluída - importação autorizada', stage: 'in_transit',
    note: "Correios's PAR/07, as providers relay its wording without the code: customs has finished its analysis and lets the "
      + "import through, so the parcel moves on, as Correios's own map reads the code. The shared rules leave the words open.",
  },
  // Loggi's titles as 17TRACK and Track123 copy them, staged as Loggi's own map stages them on its page.
  {
    carrier: 'loggi', wording: 'coletado', stage: 'accepted',
    note: 'Loggi collecting the parcel from its sender. The shared rules leave the word open: a last mile can collect a parcel too.',
  },
  {
    carrier: 'loggi', wording: 'em rota', stage: 'out_for_delivery',
    note: "Loggi's round, the scan just before the delivery. The shared rules read the words as any leg on the way.",
  },
  {
    carrier: 'loggi', wording: 'imprevisto na entrega', stage: 'failed_attempt',
    note: 'A delivery attempt Loggi could not finish; another follows. The shared rules leave the words open.',
  },
  {
    carrier: 'topyou', wording: 'customs clearance warehouse entry', stage: 'in_transit',
    note: "TopYou's clearance warehouse taking the parcel in hours after its import clearance and release, as TopYou's own map "
      + "reads it and universal providers relay it. Elsewhere a parcel entering a clearance warehouse can be held for customs.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'order successful, waiting for all packages to arrive at the warehouse',
    stage: 'registered',
    note: "Alibaba.com's notice that the buyer booked the shipping order, as universal providers relay it: the packages have "
      + "still to reach the line's warehouse. The shared rules read the arrival in it as a movement.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'carrier has returned the waybill', stage: 'in_transit',
    note: "Alibaba.com's notice that the line's carrier confirmed the order and sent its waybill back to the platform, as "
      + "universal providers relay it: it came after the warehouse took the package in, weighed it and was paid, in the "
      + "minute of the line's order confirmation, and before the warehouse sent the package on. The label for a parcel "
      + "the warehouse holds, not a parcel sent back.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: '下单成功，等待包裹全部到仓', stage: 'registered',
    note: "The same order notice in Alibaba.com's Chinese, as 17TRACK relays it untranslated, under "
      + "generic transit: the packages have still to reach the line's warehouse.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: '服务商回传面单', stage: 'in_transit',
    note: "The same waybill notice in Alibaba.com's Chinese, as a provider relays it untranslated: the line's label for a "
      + "package the warehouse holds, minutes before the warehouse sends it on.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'the package has been shipped out', stage: 'in_transit',
    note: "Alibaba.com's warehouse sending the package on to the line, as universal providers relay it: it came hours after "
      + "the warehouse's outbound and dispatch scans and before the line's receipt the next day.",
  },
  // Alibaba.com's own status keys, which providers relay untranslated beside the notices above. The first leg ("head")
  // brings the supplier's packages to the line's warehouse in China.
  {
    carrier: 'alibaba-com-logistics', wording: 'head_wait_pickup', stage: 'registered',
    note: "The first leg waiting to collect the packages from the supplier, in the minute of the order notice: nothing moved yet.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'head_pickup', stage: 'accepted',
    note: "The first leg collecting the packages from the supplier, hours after the order: the first movement.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'head_sign', stage: 'in_transit',
    note: "The line's warehouse signing for the first leg's delivery, before its own arrival scan: the parcel reached the "
      + "warehouse, not the buyer.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'confirm', stage: 'in_transit',
    note: "The line confirming the order, in the minute its carrier returned the waybill, for a package the warehouse holds.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'pay_online', stage: 'in_transit',
    note: "The shipping paid online, an hour after the line confirmed the order and before the warehouse sent the package "
      + "on: the package stays at the warehouse meanwhile.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'shipping paid online', stage: 'in_transit',
    note: 'The same payment in the words results show for its key.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'leave warehouse', stage: 'in_transit',
    note: "The line's warehouse sending the package on, hours after the payment.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'carrier_pickup', stage: 'in_transit',
    note: "The line's carrier collecting the package, as 17TRACK relays Alibaba.com's key: a day after the warehouse sent "
      + 'it on and hours before the flight.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'center_charge_confirm_success', stage: 'in_transit',
    note: "The consolidation centre holding the package with its charge confirmed, as a provider relays Alibaba.com's key: "
      + 'the package waits there to be sent on.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'shipping charge confirmed', stage: 'in_transit',
    note: 'The same confirmed charge in the words results show for its key.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'line_deliver_mainline_success', stage: 'in_transit',
    note: "The line's mainline leg handing the package on, as a provider relays Alibaba.com's key: the package moves on.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: '航班起飞', stage: 'in_transit',
    note: "The line's flight taking off, in Alibaba.com's Chinese as a provider relays it untranslated.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: '航班到达', stage: 'in_transit',
    note: "The line's flight landing, in Alibaba.com's Chinese as a provider relays it untranslated.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'customs clearance completed', stage: 'in_transit', overProviderCode: true,
    note: "The line's import clearance done (清关完成): the package goes on to its last mile. 17TRACK can file it under its code "
      + 'for a clearance still under way.',
  },
  // The line's last steps, in the words results show for their Chinese.
  {
    carrier: 'alibaba-com-logistics', wording: 'the package has been booked on a flight', stage: 'in_transit',
    note: "The package assigned to the line's flight (包裹已配载航班), a day after its carrier took it in and a day before the take-off.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'the package is waiting for transfer', stage: 'in_transit',
    note: 'The package waiting in the destination country for its hand-over to the last-mile carrier (货物等待中转), days after the clearance.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'the last-mile carrier has picked up the package', stage: 'in_transit',
    note: 'The destination carrier taking the package over (末端承运商已提取), after the flight and the clearance: a movement, not '
      + "the parcel's acceptance.",
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'the last-mile carrier has picked up the package, which awaits delivery', stage: 'in_transit',
    note: "The same with the delivery still to come (末端承运商已提取，待送达). It copies each of La Poste's scans at its platforms, "
      + 'days before the round.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'arranged for delivery', stage: 'out_for_delivery',
    note: "The last-mile carrier's round (安排投递), which 17TRACK files as out for delivery: it copies La Poste's scan at the delivery "
      + 'office on the morning of the delivery.',
  },
  // The first leg's courier, as a provider relays its Chinese untranslated around HEAD_WAIT_PICKUP and HEAD_PICKUP.
  {
    carrier: 'alibaba-com-logistics', wording: '揽收异常：经客户同意,更改收派时间', stage: 'registered',
    note: "The first leg's collection moved to another time with the supplier's consent, after the order and before the "
      + 'courier took the packages: nothing moved yet.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'pickup exception: the delivery time has been changed with customer approval.',
    stage: 'registered',
    note: "The same collection moved to another time, in Alibaba.com's English as a provider relays it beside the Chinese: "
      + 'nothing moved yet.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: '顺丰速运 已收取快件，您的期待，我们定竭诚守护，不负所托。', stage: 'accepted',
    note: "SF Express collecting the packages from the supplier for the first leg, in the half hour after HEAD_PICKUP: the "
      + "first movement, on its way to the line's warehouse.",
  },
  // The first leg's notices in Alibaba.com's English, as universal providers relay them, 17TRACK under generic transit:
  // a clock and a day, the pickup courier's name and phone, and a town stand as ellipses.
  {
    carrier: 'alibaba-com-logistics', wording: 'courier information is expected to be provided at … on …', stage: 'registered',
    note: "Alibaba.com's notice of when the first leg will name the courier collecting the packages from the supplier, in "
      + 'the minute of the order notice: nothing moved yet.',
  },
  {
    carrier: 'alibaba-com-logistics',
    wording: "first mile pickup: a courier has been assigned to pick up the goods. the courier's name is …, and contact information is …",
    stage: 'registered',
    note: "The first leg's courier assigned to collect the packages from the supplier, before any transfer station has them: "
      + 'nothing moved yet.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'first mile pickup: the package has left the … city transfer station', stage: 'in_transit',
    note: "The first leg's package leaving a town's transfer station hours after its arrival there, on its way to the line's "
      + 'warehouse. The shared rules leave the words open.',
  },
  {
    carrier: 'alibaba-com-logistics', wording: 'first mile pickup: carrier starts delivery', stage: 'in_transit',
    note: "The first leg's courier setting out to deliver the package to the line's warehouse, which signs for it within the "
      + "hour: a delivery to the warehouse, not the buyer's round.",
  },
  // SpeedX's round leaving the parcel at a parcelshop (57204), as providers relay it without the code, bare or with the
  // spot the driver chose: the shop then checks the parcel in and the recipient collects it there. The shared rules read
  // the words as the delivery.
  ...['delivered to pudo', 'delivered to pudo. position: front door', 'delivered to pudo. position: receptionist',
    'delivered to pudo. position: meet customer'].map((wording): ScopedWordingRule => ({
    carrier: 'speedx', wording, stage: 'ready_for_pickup', overProviderCode: true,
    note: "SpeedX's drop at a parcelshop, as its own map reads the code: the shop's check-in and the recipient's collection "
      + "come after it. Ship24 files it under its delivered code.",
  })),
  // The parcelshop's own scans after the drop (57701 to 57703), relayed without the code: the shared rules read the
  // collection as a pickup from the sender and the others as movement.
  {
    carrier: 'speedx', wording: 'waiting for collection from parcelshop', stage: 'ready_for_pickup',
    note: "SpeedX's parcelshop checking the parcel in after the drop (57701): it waits there for the recipient.",
  },
  {
    carrier: 'speedx', wording: 'self picked up from parcelshop', stage: 'delivered',
    note: "The recipient collecting the parcel from the parcelshop (57702), the day after its check-in.",
  },
  {
    carrier: 'speedx', wording: 'parcel expired in parcelshop', stage: 'exception',
    note: "The parcelshop's hold running out with no collection (57703); a return to the shipper follows.",
  },
  {
    carrier: 'topyou', wording: 'customs clearance warehouse outbound', stage: 'in_transit',
    note: "The parcel leaving TopYou's clearance warehouse, cleared and released, for the delivering carrier, as TopYou's own map "
      + "reads it and universal providers relay it.",
  },
  // SkyPostal's Miami hub steps, which its own map stages by their codes and universal providers relay without them. The
  // shared rules read its papers, the bag's arrival, the X-ray, the bagging and the customs declaration whole for every carrier.
  {
    carrier: 'skypostal', wording: 'received', stage: 'accepted',
    note: "SkyPostal's REC: its Miami hub receiving the parcel. Elsewhere the bare word can be any facility's receipt.",
  },
  {
    carrier: 'skypostal', wording: 'shipment verified', stage: 'in_transit',
    note: "SkyPostal's SHV: a check at the Miami hub, at the second of its receipt and X-ray.",
  },
  {
    carrier: 'skypostal', wording: 'customer failed to pick up package', stage: 'exception',
    note: "SkyPostal's UCL: the pickup point's hold ending with nobody collecting the parcel. No attempt follows, so a problem, "
      + "not the missed delivery its wording reads as.",
  },
  {
    carrier: 'skypostal', wording: 'package not received', stage: 'exception',
    note: "SkyPostal's NRC: the bag that should hold the parcel reached the Miami hub without it, so SkyPostal does not have "
      + 'it. Elsewhere a carrier can say so of a parcel it still expects.',
  },
  {
    carrier: 'skypostal', wording: 'shipped', stage: 'in_transit',
    note: "SkyPostal's MNF: the bag manifested for export from Miami, before the flight. Elsewhere a seller can mark an order "
      + "shipped before any carrier has it.",
  },
  // Valmo's steps and hub scans, which its own map stages by their codes and universal providers relay without them. The
  // shared rules read the seller's parcel ready for Valmo's collection as one waiting for the recipient, and leave the rest open.
  {
    carrier: 'valmo', wording: 'ready for pickup', stage: 'registered',
    note: "Valmo's ORDER_READY_FOR_PICKUP: the seller's parcel ready for Valmo to collect, before it is shipped. Elsewhere the "
      + 'words name a parcel waiting for its recipient.',
  },
  {
    carrier: 'valmo', wording: 'shipped', stage: 'accepted',
    note: "Valmo's ORDER_SHIPPED: Valmo collecting the parcel from the seller, before its hub scans. Elsewhere a seller can "
      + 'mark an order shipped before any carrier has it.',
  },
  {
    carrier: 'valmo', wording: 'reached … hub', stage: 'in_transit',
    note: "Valmo's ORDER_REACHED_HUB, with the hub's town: a hub on the way to the buyer.",
  },
  {
    carrier: 'valmo', wording: 'left … hub', stage: 'in_transit',
    note: "Valmo's ORDER_LEFT_HUB, with the hub's town: the parcel leaving a hub for the next one or the round.",
  },
  // InPost UK's sentences on a parcel in Yodel's layouts, which providers relay under Yodel's or InPost's name and InPost's
  // own trackers do not hold past its creation. SXW Express's and Techlink's maps read the same rows in their copies.
  {
    carrier: 'inpost', wording: 'your parcel is at our national hub', stage: 'in_transit',
    note: "InPost UK's national hub taking the parcel in, after the flight landed and before its delivery depot.",
  },
  {
    carrier: 'inpost', wording: 'your parcel is with one of our drivers for delivery', stage: 'out_for_delivery',
    note: "InPost UK's driver's round from the depot that delivers the parcel, to the door or to a locker.",
  },
  {
    carrier: 'inpost', wording: 'your parcel is with one of our drivers for delivery (due between … - …)', stage: 'out_for_delivery',
    note: 'The same round with the two hours the parcel is due between.',
  },
  {
    carrier: 'inpost', wording: 'your parcel has been collected', stage: 'delivered',
    note: "The recipient taking the parcel out of an InPost locker, hours after InPost said it was ready to collect there. "
      + 'Elsewhere a parcel collected is one a courier took from its sender.',
  },
  // FAR International's line to Britain, which 17TRACK relays whole under FAR's name, InPost's sentences included, as FAR's
  // own page shows it and its map reads it.
  {
    carrier: 'far-international', wording: 'clearance proceseeing compeletd-import', stage: 'in_transit',
    note: "The end of the import clearance in Britain, spelt as FAR writes it: the parcel is no longer held.",
  },
  {
    carrier: 'far-international', wording: 'delivery to local carrier', stage: 'in_transit',
    note: "FAR's hand-over to its last mile in Britain, hours to a day before the first depot. Elsewhere the words can name the delivery round.",
  },
  {
    carrier: 'far-international', wording: 'we have your parcel. please check back for updates', stage: 'in_transit',
    note: "A depot of FAR's last mile taking the parcel in after the flight and the hand-over. Elsewhere it is a carrier's first acceptance.",
  },
  {
    carrier: 'far-international', wording: 'your parcel is at our national hub', stage: 'in_transit',
    note: "InPost UK's national hub on a FAR parcel, before the depot that delivers.",
  },
  {
    carrier: 'far-international', wording: 'your parcel is with one of our drivers for delivery', stage: 'out_for_delivery',
    note: "InPost UK's driver's round on a FAR parcel.",
  },
  {
    carrier: 'far-international', wording: 'your parcel is with one of our drivers for delivery (due between … - …)', stage: 'out_for_delivery',
    note: 'The same round with the two hours the parcel is due between.',
  },
  {
    carrier: 'geodis', wording: 'delivery in progress', stage: 'out_for_delivery',
    note: "GEODIS's round, as GEODIS's own map reads it. Lines from China, JS Express and Huayutong among them, write the words when the "
      + 'delivering network takes the parcel over, days before its round.',
  },
  {
    carrier: 'starintlship', wording: '… delivery in progress', stage: 'in_transit',
    note: "The recipient's town before the words: the delivering network takes the parcel over. An arrival at a facility follows, so it is "
      + 'not the round.',
  },
  {
    carrier: 'starintlship', wording: '… leave it to the airline', stage: 'in_transit',
    note: 'The hand-over to the airline at the origin, between the export release and the departure, after the place.',
  },
];

// A rule whose wording has ellipses reads any wording that fills each of them with a short run.
const TEMPLATES = new Map(SCOPED_WORDINGS.filter((rule) => rule.wording.includes('…')).map((rule) => [rule, new RegExp(
  `^${rule.wording.split('…').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.{1,80}?')}$`)]));

const readsWording = (rule: ScopedWordingRule, wording: string): boolean =>
  rule.wording === wording || TEMPLATES.get(rule)?.test(wording) === true;

/** The carrier behind a scan and the provider that relayed it, when one did. */
export interface WordingScope {
  readonly carrier?: string | null;
  readonly provider?: string | null;
}

/**
 * The stage a rule scoped to the scan's carrier, and to its provider where the rule names some, gives its whole wording;
 * with `overProviderCode`, only a rule that outranks the provider's own status code answers.
 */
export function scopedWordingStage(description: string, scope: WordingScope, overProviderCode = false): Stage | undefined {
  if (!scope.carrier) return undefined;
  const wording = normalizeStatusWording(description);
  return SCOPED_WORDINGS.find((rule) => rule.carrier === scope.carrier && readsWording(rule, wording)
    && (!rule.providers || (!!scope.provider && rule.providers.includes(scope.provider)))
    && (!overProviderCode || rule.overProviderCode === true))?.stage;
}
