/**
 * The carriers that never say that the sender has the parcel they sent back.
 *
 * Their maps keep the start of the way back in `returned`: as an `exception`, the return would never end. For them that
 * stage means "sent back", and `sentBack` tells such a scan from one whose words do say that the sender has the parcel.
 * A carrier leaves this list in the change that reads its start as an `exception` and its arrival as `returned`.
 */
import { comparable, returnState, type ReturnScan } from './returnState.js';
import { wordingStage } from './wording.js';

/** The return ends at its start: under a new number, out of the carrier's own network, or without another word. */
const NEVER_SAY: readonly string[] = [
  '17feia', 'aks-express', 'anteraja', 'arrow-xl', 'asap-couriers', 'bluecare-express', 'bombino', 'burd-delivery',
  'bussgods', 'citymail', 'correo-argentino', 'cse-russia', 'ctl-group-pl', 'deppon', 'dpd-pl', 'fedex-pl',
  'flash-express', 'gls-it', 'gobolt', 'greenway-vn', 'gs-postbox', 'hr-parcel', 'icl-express', 'interrapidisimo',
  'jne', 'kimigo', 'messenger-cz', 'mng-kargo', 'ncs-courier', 'pack-man', 'pathao-courier', 'precision-deliveries',
  'qianxiang-box', 'runbail', 'sendle', 'speedex', 'steadfast', 'the-human-express', 'tirupati-courier', 'wooliiporter',
  'yandex-delivery',
];

/** No status list, public number or scan seen shows what an arrival at the sender would read. */
const NONE_SEEN: readonly string[] = [
  '360lion', '4sides', 'aeropost', 'ampm', 'australia-post', 'best-transport', 'buho-logistics', 'ccfs', 'ciblex',
  'colis-prive', 'correos-express', 'correos-guatemala', 'couriersplease', 'deprisa', 'dpd-cn',
  'dragon-star-curier', 'e-pick', 'emole-express', 'exelot', 'four-px', 'gaash', 'gebrueder-weiss', 'geis',
  'geodis', 'ghtk', 'gls-pl', 'go-rush', 'gofo-it', 'gofo-nl', 'gta-airskip', 'hey-couriers', 'huahan',
  'huanyi-international', 'iran-post', 'kargoist', 'kazpost', 'kuayuan-express', 'l-post', 'latam-you',
  'lion-parcel', 'maltapost', 'mongol-infinity-post', 'newpackets', 'pakistan-post', 'pigeon-express',
  'posta-faroe', 'professional-couriers', 'redur', 'rohlig-suus', 'seko', 'shipentegra', 'skynet-in',
  'slovak-parcel-service', 'south-african-post-office', 'south-post', 'spc-worldwide-express', 't-cat', 'takesend',
  'teleport', 'teleship', 'tforce-logistics', 'tocinda', 'today-kr', 'veho', 'vnpost', 'wedo', 'xp-courier',
  'yes-speed', 'yongma-logis', 'zajil', 'ziegler',
];

export const WITHOUT_ARRIVAL: ReadonlySet<string> = new Set([...NEVER_SAY, ...NONE_SEEN]);

/** Whether the carrier is not known to say when the sender has a parcel it sent back. */
export function neverTellsArrival(carrier: string): boolean {
  return WITHOUT_ARRIVAL.has(carrier);
}

const SENDER = String.raw`(?:(?:the|its|your|original|return) )*(?:sender|shipper|consignor|seller|merchant|address)\b`;
const NOT = String.raw`(?<!\b(?:not|never|cannot|un|to|be|being|if|until|for|before) (?:yet |been |successfully )?)`;

/** Words of a scan of a return that say the sender has the parcel: handed to them, taken by them, or the return done. */
const WITH_SENDER = new RegExp([
  String.raw`${NOT}\b(?:delivered|handed(?: over| back)?|given back|arrived(?: back)?|successfully returned)(?:,? (?:back|and returned|returned))? (?:to|at|with) ${SENDER}`,
  String.raw`${NOT}\b(?:received|collected|picked up|accepted|signed(?: for)?) (?:back )?(?:by|at) ${SENDER}|\b(?:sender|shipper) (?:has )?(?:received|collected|picked up)\b`,
  String.raw`^(?:(?:the |your )?(?:item|parcel|package|shipment|consignment|order) (?:was |has been )?)?delivered\b`,
  String.raw`\b(?:return|rto)(?:ed)?(?: (?:parcel|package|shipment|item|consignment))?(?: (?:is|was|has been))?(?: successfully)? (?:delivered|completed?|signed|received)\b(?! (?:at|in|by) (?!${SENDER}))`,
  String.raw`\b(?:livre|remis|distribue|rendu)e?s? (?:a l'|au |chez l')(?:expediteur|vendeur)\b|\bretour (?:a l'expediteur )?(?:effectue|termine|livre|receptionne|distribue)\b`,
  String.raw`\b(?:an (?:den )?|dem )(?:ab|ver)sender (?:\w+ ){0,4}?(?:zugestellt|ubergeben|ausgehandigt|ausgeliefert)\b|\b(?:rucksendung|retoure)\b.* (?:zugestellt|abgeschlossen)\b`,
  String.raw`\b(?:ri)?(?:consegnat|recapitat)[oaie] al mittente\b|\bentregad[oa]s? al? remitente\b|\bentregues? ao remetente\b`,
  String.raw`\bdevolu(?:cion|cao) (?:(?:al|ao) (?:remitente|remetente) )?(?:completad|finalizad|concluid|entregad|entregue|realizad|efectuad|efetuad)`,
  String.raw`\b(?:afgeleverd|bezorgd) (?:bij|aan) de (?:af|ver)zender\b|\b(?:doreczon|wydan)[aeyio] (?:do )?nadawcy\b|\bodebran[aeyio] przez nadawce\b|\bzwrot (?:przesylki )?(?:do nadawcy )?(?:zakonczon|doreczon)`,
  String.raw`(?:вручен|получен|выдан)\p{L}* отправител|(?:вручен|отриман|видан)\p{L}* відправник`,
  String.raw`(?:退回|退件|退[还還])件?已?[经經]?(?:妥投|妥收|[签簽]收)|(?:寄件人|[发發]件人|商家|[卖賣]家)已?[经經]?[签簽]收|[签簽]收人 ?(?:是|为|為|:|：) ?(?:原?寄件人|[发發]件人)`,
].join('|'), 'u');

/** What `withReturnTrip` writes for the delivery that ends a provider's copy of a return. */
const ENDED_LEG = 'returned to the sender';

/** Whether a scan's words say that the sender has the parcel. */
function withSender({ description, provider_leg: leg }: ReturnScan): boolean {
  const text = comparable(description ?? '');
  return WITH_SENDER.test(text) || (leg === 'return' && text === ENDED_LEG) || (!!text && wordingStage(description!) === 'delivered');
}

/**
 * Whether a scan says that the parcel goes back to its sender with a carrier that is not known to say when it gets there:
 * the start of the way back, whether its map calls it `returned` or its words an `exception`, and every scan that goes on
 * with it. Not the scan whose words say that the sender has the parcel, nor one that calls the return off.
 */
export function sentBack(carrier: string, scan: ReturnScan): boolean {
  if (!neverTellsArrival(carrier)) return false;
  return scan.stage === 'returned' ? !withSender(scan) : returnState(scan) === 'under_way';
}
