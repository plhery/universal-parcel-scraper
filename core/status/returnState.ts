/**
 * Whether a scan says that the parcel goes back to its sender.
 *
 * What it is: a scan's `return_state`, beside its stage. The way back is an `exception` until the sender has the parcel
 * (`returned`), and so is any other problem: the state tells the two apart. `withReturnStates` reads it into every
 * adapter's and provider's answer, from the leg an adapter followed (`provider_leg`) and the wordings below. What it is
 * not: a stage. A refusal, a missed delivery, a hold or a return somebody asked for says nothing here until the carrier
 * says that the parcel goes back.
 */
import { endEstimate } from '../result/final.js';
import type { CarrierEvent, CarrierResult } from '../result/index.js';

/** `under_way`: the carrier takes the parcel back to its sender. `called_off`: it no longer does. */
export type ReturnState = 'under_way' | 'called_off';

export const RETURN_STATES: readonly ReturnState[] = ['under_way', 'called_off'];

export function isReturnState(value: unknown): value is ReturnState {
  return typeof value === 'string' && (RETURN_STATES as readonly string[]).includes(value);
}

/** Lower case, without accents, with words apart by one space: "Rückgabe – Absender" is "ruckgabe absender". An apostrophe a carrier escaped is one. */
export function comparable(wording: string): string {
  return wording.slice(0, 2_000).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').replace(/\\?[’‘`']/g, "'")
    .replace(/[łıđ]/g, (letter) => ({ ł: 'l', ı: 'i', đ: 'd' })[letter]!)
    .replace(/[_∗*–—‐‑-]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The parcel, as English scans name it. */
const PARCEL = '(?:(?:the|this|your) )?(?:item|package|parcel|shipment item|shipment|consignment|order)';
export const ITS = '(?:the |its |your |our |their |original )*';
/** Who sent the parcel, as English scans name them. */
export const SENT_BY = String.raw`(?:sender|shipper|consignor|seller|merchant|retailer|vendor|shop|e ?commerce|return address)\b`;
/** Where a parcel sent back goes. */
const SENDER = String.raw`${ITS}(?:${SENT_BY}|(?:point of |country of )?origin\b)`;

interface Wordings {
  /** Words that say the parcel goes back. */
  says: string[];
  /** Words of the same sentence that keep it from saying so: a condition, a deadline, a request, a denial. */
  unless: string[];
}

/**
 * Words of a scan that already is a problem (`exception`, `failed_attempt`) and say with any carrier that the parcel goes
 * back, language by language. "Returned to sender" is among them: a scan that means the sender has the parcel is `returned`.
 */
const ENGLISH: Wordings = {
  says: [
    String.raw`\b(?:return(?:ed|ing|s)?|back)(?: ${PARCEL}| it)? (?:back )?(?:do|to) ${SENDER}`,
    String.raw`\b(?:out for delivery|(?:on|in|en) ?(?:the |its |their )?(?:way|route)|${PARCEL}(?: is| was| has been| is being)? sent) (?:back )?(?:do|to) ${ITS}${SENT_BY}`,
    String.raw`^(?:${PARCEL} return$|return \((?:on|in)\b)|^(?:${PARCEL})?(?: is| was| has been)? ?return(?:(?:ed|ing)(?:$|[:.]? ?\()|(?:ed|ing)?(?: due to\b| received (?:by|at)\b|[:.]? (?:arriv|depart|in transit|at sorting|refus)))`,
    String.raw`\b(?:is being|was|has been|will(?: now)? be|must be|release to be) returned(?:$|[.!]| due to\b| because\b| upon\b)|^on return$|\breturn allowed\b|^forreturn$`,
    String.raw`\breturn(?:ing|s)?(?: (?:of|for) [\w' ]{1,30}| process| shipment| parcel)? (?:has |have |was |is |been |now )*(?:initiated|started|begun|in progress|under ?way|in transit|on (?:its|the) way|out for delivery|outbound|inbound)\b`,
    String.raw`\b(?:start(?:s|ed|ing)?|begin(?:s|ning)?|began|initiated) (?:of |the |a |its |your )*return(?:ing)?\b(?! (?:label|request))`,
    String.raw`\b(?:in|on|under|for) (?:the )?(?:return (?:transit|process|leg|trip)|process of return(?:ing)?)\b|\b(?:processed|out|released?) for return$|\bneeds? to (?:be )?return(?:ed)?\b|\bwe'll return your parcel\b|\bparcel process for returning\b`,
    String.raw`\byour return shipment (?:arrived|is|has been processed)\b|\breturn package scan\b|\breturn cent(?:er|re)(?:】|\.?$)|\bon (?:its|the) way back to\b|\bfrom the country return$`,
    String.raw`\b(?:is|was|been|being) sent back\b|\S sent back$|^return (?:marked|shipment reached)\b`,
    String.raw`\brto (?:initiated|in transit|started|out for delivery|undelivered|ofd|handover)\b|\bfor rto\b|\bmarked (?:as )?rto\b`,
    String.raw`\bin return cycle\b|\bentered the return flow\b|^returning order\b|\bin route to return\b|\b(?:registered|confirmed) to be returned\b|\breturn ready to collect\b|^returned and arrived at\b`,
    // A Chinese forwarder's parcel sent back before it left the country, in English ("国内退件").
    '^domestic return$',
  ],
  unless: [
    String.raw`\b(?:if|unless|otherwise|in case|until|to avoid|to prevent|on expiry|after which|then (?:it |the \w+ )?(?:will|is))\b|\b(?:return\w*|sent back)\b.* after \d+ (?:\w+ )?(?:days?|hours?|weeks?)\b`,
    String.raw`\bafter \d+ (?:\w+ )?(?:days?|hours?|weeks?)\b.*\bwill (?:then )?be (?:return|sent back)|\bbefore (?:(?:being|it's|(?:it|the \w+|we|they) (?:is|will be|gets)) )?return|\b(?:hours|days) to (?:collect|pick)\b`,
    String.raw`\b(?:may|might|could|can|should) (?:also |still |now |then |have to |need to )*(?:be )?(?:return|sent back)|\bor (?:will |shall |to )?(?:be )?(?:return|sent back)|(?<!\b(?:release|registered|confirmed) )\bto be returned\b`,
    String.raw`(?:\b(?:no|not|never|cannot|unable to|fail(?:ed|ure)? to|failed)|n't) (?:yet |been |be |being )*(?:return|rto|sent back|delivered back)`,
    String.raw`\breturn(?:ing)?(?: to \w+)? (?:has |have |was |is |been )*(?:failed|requested|required|cancell?ed|refused|rejected|declined|denied|on hold|pending|awaiting|request)\b`,
    String.raw`\b(?:await(?:ing|s)?|pending|wait(?:ing|s)? for|requests?|requested|requesting|asked|asks)(?: by [\w ]{1,20}| for| to| us| a| the| you)* return`,
    // Words, papers or money sent to the sender, not the parcel.
    String.raw`\b(?:e ?mail|sms|message|letter|notification|notice|info(?:rmation)?|enquiry|inquiry|documents?|proof(?: of delivery)?|pod|cod|amount|money|payment|funds|label|invoice)(?: has| have| was| were| is| are| been| being| will| be)* (?:sent|return)`,
    // Back in the carrier's own hands, AliExpress's parcel missorted at the last mile among them.
    String.raw`\breturned due to reasons such as \(misplaced\b`,
    String.raw`\b(?:return\w*(?: it)?|back) (?:back )?to (?!${SENDER})(?:(?:the|our|a|your|local) )*(?:[\w']+ ){0,4}?(?:warehouse|depot|facility|hub|office|branch|station|cent(?:er|re)|stock)\b(?<!\breturn cent(?:er|re))`,
  ],
};

const OTHER_LANGUAGES: Wordings[] = [
  { // French.
    says: [
      // An apostrophe lost on the way leaves "à lexpéditeur".
      String.raw`\b(?:en |cours de |choix client : )?(?:retour|retourne|renvoye|renvoi|reexpedie|restitue)e?s? (?:au |a l'? ?|vers (?:l'? ?|son )|chez l'? ?)?(?:expediteur|vendeur)\b`,
      String.raw`\ben (?:cours de )?retour$|\bretour en (?:cours|transit)\b|\ble retour du colis a commence\b|\brenvoyer (?:le |votre )?colis a l'expediteur\b`,
    ],
    unless: [String.raw`\b(?:si|s'il|s'ils|sinon|a defaut|passe ce delai|au dela|apres (?:ce delai|\d+ jours)|afin d'eviter|pour eviter|en attente|demande(?:r)? (?:de|le|un)|avant (?:le |son |d'etre )?(?:retour|renvo)\w*|(?:peut|pourra|pourrait|risque d'?) ?(?:etre )?(?:retourn|renvoy)\w*|pas (?:ete )?(?:retourn|renvoy)\w*|retour (?:a l'expediteur )?(?:demande|refuse|annule))\b`],
  },
  { // German, with the sender's gendered forms ("Versender∗in").
    says: [
      String.raw`\b(?:geht|wird|wurde|ist|befindet sich)\b[^.;]*\bzuruck (?:an|zum|zur) (?:den |die |das )?(?:ab|ver)sender|\b(?:geht|wird|wurde|ist|befindet sich)\b[^.;]*\b(?:an|zum|zur) (?:den |die |das )?(?:ab|ver)sender\w*(?: in\b)?(?: \w+)? (?:zuruck|retour)\w*|\bauf dem (?:ruck)?weg (?:zuruck )?zu(?:m|r) (?:ab|ver)sender`,
      String.raw`\b(?:zuruck|retoure|rucksendung) (?:an|zu|zum) (?:den )?(?:ab|ver)sender|\berfolgt (?:die|eine) rucksendung\b|\brucksendung (?:der lieferung hat begonnen|wurde bei\b.* erfasst|sendung|zustellversuch|eingeleitet)|\bwird\b[^.;]* (?:retourniert|zuruckgeschickt|zuruckgesandt|zuruckgesendet)\b|\bim ruckversand\b|\bauf dem ruckweg\b`,
    ],
    unless: [String.raw`\b(?:wenn|falls|sofern|sonst|andernfalls|nach ablauf\b.*\b(?:wird|erfolgt)|wird nach ablauf|beantragt|angefordert|storniert|abzuholen|(?:kann|konnte|nicht) (?:an den (?:ab|ver)sender )?(?:zuruck|retour)\w*|(?:e ?mail|information|nachricht|benachrichtigung|nachnahme\w*|betrag)\b.*\b(?:an|zuruck)|(?:depot|filiale|zustellbasis|lager|niederlassung) (?:zuruck|retour)\w*)\b`],
  },
  { // Italian.
    says: [String.raw`\b(?:in restituzione|in fase di restituzione|in ritorno|in rientro|reso|restituit[oa]|rinviat[oa]|rispedit[oa]|di ritorno) al mittente\b|^reso mittente$|\bin restituzione$|\b(?:rientro|in consegna) al mittente\b|\binviata a mittente\b|\bil reso del pacco e iniziato\b`],
    unless: [String.raw`\b(?:se|qualora|altrimenti|in caso|trascors[oi]|dopo \d+ giorni|richiest[ao](?: di| il| la)*|prima d\w*|(?:puo|potra|potrebbe|non)(?: e| sara)?(?: essere| stat[oa])? (?:res[oa]|restitu\w*|rinvi\w*)|(?:reso|restituzione) (?:al mittente )?(?:richiest[ao]|annullat[ao]))\b`],
  },
  { // Spanish and Portuguese.
    says: [
      String.raw`\b(?:devolver|devolvera|devuelt[oa]|devolvid[oa]|devolv[ie]ndo|devolucion|devolucao|retorno|retornando|retornad[oa]|regresando)(?: del envio| do envio)? (?:al?|a la|ao|a sua|ao endereco do) (?:remitente|remetente|expedidor|vendedor|origen?|origem)\b`,
      String.raw`\b(?:en|em|inicio(?: de)?|inicia la|ha comenzado la|en ruta de|recibido para|bodega(?: para)?|ordenada|para iniciar el) (?:proceso (?:de )?|processo de )?(?:devolucion|devolucao)\b|\bdevolu(?:cion|cao) (?:(?:en|em) (?:andamento|camino|curso|transito|almacen|ruta)|recebida)\b|\bprogramado la devolucion\b|\bnotificacion de devolucion\b|\bla devolucion del paquete ha comenzado\b|\bprocedera a (?:su devolucion|devolverlo)\b|^devolu(?:cion|cao)$|^pieza devuelta por`,
      String.raw`\bpedido (?:de devolucao (?:esta a caminho|chegou)|sera devolvido)\b|\bpara devolucao\.?$|^retorno (?:\[|pedidos)`,
      String.raw`\bdevolucao iniciada\b|\b(?:pedido|objeto|pacote|encomenda|produto|envio|ele|ela) sera devolvid[oa]\b|\bretornara (?:ao|para o) remetente\b|\ben despacho al remitente\b|\bdevolucion en (?:bodega|proceso)\b|\bde regreso al negocio de origen\b|\bdevolver el paquete al origen\b|\bpara entrega ao remetente\b|^devolucion disponible en\b`,
    ],
    unless: [
      String.raw`\b(?:si|de lo contrario|de no|en caso|em caso|caso (?:o|a|nao|contrario)|se nao|senao|proximamente|antes de|para evitar|(?:apos|despues de|tras) (?:\d+ dias|(?:este|esse|o) (?:prazo|plazo)))\b|\b(?:ao|no) cd\b`,
      String.raw`\b(?:puede|podra|podria|pode|podera|poderia|no|nao)(?: ha sido| fue| foi| sera| ser)* (?:devuel|devolv|retorna)|\b(?:solicitud|solicitacao|solicitad[oa]|pendiente|pendente|a la espera|cancelad[oa])(?: de| la| a)* (?:devolu|devolv|retorno)|\b(?:devolu(?:cion|cao)|retorno)(?: a\w* \w+)?(?: ha sido| fue| foi)? (?:solicitad|pendiente|pendente|cancelad|rechazad|recusad)`,
    ],
  },
  { // Dutch.
    says: [String.raw`\b(?:retour|terug|teruggestuurd|teruggezonden|geretourneerd|onderweg) (?:naar |aan )?(?:de )?(?:afzender|verzender)\b`],
    unless: [String.raw`\b(?:als|indien|anders|wanneer|na \d+ dagen|verzoek|aangevraagd|geannuleerd|(?:kan|niet) (?:retour|terug)\w*)\b`],
  },
  { // Polish, Czech and Slovak.
    says: [String.raw`\bzwracan[aeoy] do wysylajacego\b|\b(?:zwrocon[aeoy]|zwracan[aeoy]|wraca|zwrot(?: przesylki)?|zwrotu|odeslan[aeoy]|drodze(?: powrotnej)?) (?:ona )?do nadawcy\b|\bvracen[aoiy]\b(?! na depo| u magacin)|\bvratenie$|\bodoslan[aey] spat\b|\bzpet (?:k )?odesilateli\b|\bse vraci (?:k )?odesilateli\b|\bspat odosielatelovi\b`],
    unless: [String.raw`\b(?:jesli|jezeli|gdy|w przypadku|po uplywie\b.*\bzostanie|w przeciwnym|moze (?:zostac |byc )?zwroc\w*|nie (?:\w+ )?zwroc\w*|zwrot (?:przesylki )?(?:zostal )?anulowan\w*|pokud|v pripade|ak|jinak|inak|(?:nebyl|nebol)\w* vracen\w*)\b`],
  },
  { // Ukrainian, Russian and Bulgarian.
    says: [
      String.raw`(?:повертається|прямує до|повернуте|возвращается|возвращена?|возврат) (?:до )?(?:відправник|отправител)|^повернення (?:помістили|передано|отримано|прямує)|на підрозділ повернення$|^возврат(?:$|,)|возврат разрешен|отправлен\p{L}* на возврат|подготовлен\p{L}* для возврата|очікує відправника`,
      'връща се към подател',
    ],
    unless: [String.raw`(?<!\p{L})(?:якщо|у разі|інакше|запит|если|в случае|иначе|запрос|не (?:возвращ|поверн)\p{L}*|ако)(?!\p{L})`],
  },
  { // Greek.
    says: [String.raw`(?<!\p{L})επιστρ(?:οφη|εφεται|αφηκε) (?:δεματος |αποστολης )?(?:στον |προς (?:τον )?)?αποστολεα`],
    unless: [String.raw`(?<!\p{L})(?:εαν|αν|αιτημα|ακυρ\p{L}*)(?!\p{L})`],
  },
  { // The Balkans, Hungary, Romania, the Nordic countries, Lithuania.
    says: [
      String.raw`\b(?:povrat|vracen[ao]|vraca se|vratiti) (?:posiljke )?posiljaocu\b|\bretur(?:nat)? catre expeditor\b|\bse vraca posiljaocu\b|\bvissza(?:kuldes(?:e)?|kuldjuk| lett kuldve) (?:a )?(?:csomagot )?(?:a )?feladonak\b|\b(?:tilbake|tilbage|tillbaka|retur|retur(?:n)?eres|returneras|palautetaan) (?:till? |til )?(?:avsender|avsandaren?|afsender|lahettajalle)\b|^returneres$|^retur$`,
      String.raw`\bgrazinama siuntejui\b`,
    ],
    unless: [String.raw`\b(?:hvis|dersom|om (?:den|det|du|pakken|paketet)|annars|ellers|ikke retur\w*|inte retur\w*|ako|ukoliko|ha nem|daca|in caz|jos|muuten)\b`],
  },
  { // Turkish, Vietnamese, Indonesian.
    says: [
      String.raw`\biade (?:edilmek uzere yolda|sureci(?:nde| basladi| icin)|olarak (?:teslim alindi|yonlendirildi)|ediliyor|yolunda)\b|\bgondericiye iade\b|^kesin iade$`,
      String.raw`\bdang (?:chuyen hoan|giao hang hoan|tra hang|hoan hang)\b|(?<!\bkhach )\bhang tra$|\buntuk di ?kembalikan\b|\b(?:di ?kembalikan|kembali) ke (?:alamat )?(?:pengirim|penjual)\b|\bpaket retur\b|\bretur pusat\b`,
    ],
    unless: [String.raw`\b(?:aksi|halinde|durumunda|neu|jika|apabila|kalau|dapat di ?kembalikan|belum di ?kembalikan)\b`],
  },
  { // Chinese and Japanese. China Post's centre or exchange office sending an item back ("【…】退回") deals with it before
    // it is dispatched again: no way back to the sender, which 退回寄件人 tells.
    says: [
      String.raw`(?:正在|开始|開始|已[经經]?|被|海关)(?:退回|退件|退运|返回)|(?:退件|退回)中|退件(?:扫描|掃描)|(?:代理|国外|国内|由自提[点點])退件|退回(?:件扫描|寄件人|发件人|發件人|商家|卖家)|返回商[戶户]|発送元へ返送(?!済)|返送中|返品|差出人(?:に|へ)返(?:送|還|却)`,
      // JD's parcel that its sender calls back.
      '应寄件人的?要求[，,] ?快件将退回',
    ],
    unless: [String.raw`(?:如果?|若)(?:未|不|无|無|超|逾|无人)|未退|可能|申[请請]退|退[件回]申[请請]|逾期|将于|安检|包裹已退件|退(?:回)?[仓倉]|返品(?:不可|依頼|受付|申請)|場合`],
  },
];

const compiled = ({ says, unless }: Wordings) => ({ says: new RegExp(says.join('|'), 'u'), unless: new RegExp(unless.join('|'), 'u') });
const WORDINGS = [ENGLISH, ...OTHER_LANGUAGES].map(compiled);

const SENTENCE_END = /(?<!\d)[.;!?](?= )|[。；！？]/u;

/** Whether a wording says in one language that the parcel goes back, and its sentence nothing that takes that back. */
function saysReturn({ says, unless }: (typeof WORDINGS)[number], text: string): boolean {
  const found = says.exec(text);
  if (!found) return false;
  const end = found.index + found[0].length;
  return !unless.test(`${text.slice(0, found.index).split(SENTENCE_END).at(-1)}${found[0]}${text.slice(end).split(SENTENCE_END)[0]}`);
}

/** A return the carrier gave up. */
const CALLED_OFF = new RegExp([
  String.raw`\b(?:return|rto)(?: to ${SENDER})?(?: has been| was| is)? (?:cancell?ed|called off|stopped|aborted|revoked|withdrawn)\b|\brecall return\b`,
  String.raw`\bretour (?:a l'expediteur )?(?:a ete |est )?annule\b|\b(?:rucksendung|retoure)(?: wurde| ist)? (?:storniert|abgebrochen|gestoppt)\b`,
  String.raw`\bdevolu(?:cion|cao)(?: a\w* \w+)?(?: ha sido| fue| foi)? cancelada\b|\b(?:reso|restituzione)(?: al mittente)?(?: e stat[oa])? annullat[oa]\b|\bzwrot (?:przesylki )?(?:zostal )?anulowany\b`,
  String.raw`撤[销銷](?:申[请請])?退|ανακληση επιστροφης`,
].join('|'), 'u');

/** The sender by name, in those languages: what a scan that is no problem yet must say to be the way back. */
const NAMES_SENDER = new RegExp([
  String.raw`\b(?:sender|shipper|consignor|rto|expediteur|(?:ab|ver)sender\w*|mittente|remitente|remetente|expedidor|afzender|verzender|nadawcy|odesilatel\w*|odosielatel\w*|posiljaocu|avsender|avsandaren?|afsender|lahettajalle|pengirim)\b`,
  '寄件人|发件人|發件人|差出人|відправник|отправител|αποστολεα',
].join('|'), 'u');

/** The return itself out or waiting: that round and that wait are the sender's, though no sender is named. */
const RETURN_ITSELF = /^(?:your )?return(?: shipment| parcel| package)? (?:is )?(?:out for delivery|ready (?:to collect|for (?:pick ?up|collection)))\b|^devolucion disponible en\b/u;

/**
 * What a carrier says of a parcel it destroys, loses or looks for, or, as iMile's return centre, gives up, which then goes
 * back to nobody.
 */
const GONE = new RegExp([
  String.raw`\b(?:item|package|parcel|shipment|order|was|is|been|being|be) (?:disposed of+|destroyed|discarded|scrapped)\b|\breturn parcel already been abandoned\b`,
  String.raw`\b(?:detruit|vernichtet|destruid[oa]|distrutt[oa]|zniszczon[aeoy])\b|(?:已|被)销毁|廃棄`,
  String.raw`\blost\b(?! (?:and|&) found)|\b(?:colis|envoi) perdu\b|\bverloren\b|\b(?:perdid|extraviad|smarrit)[oa]\b|\bzagubion[aeoy]\b|丢失|遗失|紛失`,
  // UPS, once it no longer finds the parcel.
  String.raw`\binvestigation to locate the package\b|\bclaim has been issued\b`,
].join('|'), 'u');

/** What a problem's wording says of a return in words that mean it with any carrier, or undefined when it says nothing. */
export function wordedReturnState(wording: string | null | undefined): ReturnState | undefined {
  if (!wording) return undefined;
  const text = comparable(wording);
  if (CALLED_OFF.test(text)) return 'called_off';
  return WORDINGS.some((wordings) => saysReturn(wordings, text)) ? 'under_way' : undefined;
}

/** 17TRACK's code for the scans of a return, its routine legs included. */
const PROVIDER_RETURNING = 'Exception_Returning';
/** Its code for a return at its end, which a scan read as an exception has not reached: the parcel waits for its sender. */
const PROVIDER_RETURNED = 'Exception_Returned';
const MOVEMENT: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery', 'ready_for_pickup']);
/** The stages a scan can have when its wording says that the parcel goes back, though no rule reads the scan as a problem. */
const WORDED: ReadonlySet<string> = new Set(['failed_attempt', 'in_transit', 'customs', 'out_for_delivery']);

/** A scan as it is read here: a `CarrierEvent`, or what an application stored of one. */
export interface ReturnScan {
  stage?: string | null;
  description?: string | null;
  provider_code?: string | null;
  provider_leg?: unknown;
  return_state?: unknown;
}

/**
 * What one scan says of a return: its `return_state` where the adapter gave one, the return leg it is on, 17TRACK's code
 * for it, or its wording. A scan `returned` or `delivered` says nothing of a return under way.
 */
export function returnState(scan: ReturnScan): ReturnState | undefined {
  const stage = scan.stage ?? '';
  if (stage === 'returned' || stage === 'delivered') return undefined;
  if (isReturnState(scan.return_state)) return scan.return_state;
  const worded = wordedReturnState(scan.description);
  if (worded === 'called_off') return worded;
  if (stage === 'exception' && (worded || scan.provider_leg === 'return' || scan.provider_code === PROVIDER_RETURNED)) return 'under_way';
  if (scan.provider_code === PROVIDER_RETURNING && (stage === 'exception' || stage === 'in_transit')
    && !WORDINGS[0]!.unless.test(comparable(scan.description ?? ''))) return 'under_way';
  if (!worded) return undefined;
  const text = comparable(scan.description!);
  return WORDED.has(stage) && NAMES_SENDER.test(text) || MOVEMENT.has(stage) && RETURN_ITSELF.test(text) ? worded : undefined;
}

/** The stages that call the recipient to act. On the way back the round and the wait are the sender's. */
const FOR_RECIPIENT: ReadonlySet<string> = new Set(['out_for_delivery', 'ready_for_pickup']);

/** A stage on the way back, where a round or a wait that would call the recipient is an `exception`. */
export function stageGoingBack<S extends string>(stage: S): S | 'exception' {
  return FOR_RECIPIENT.has(stage) ? 'exception' : stage;
}

/** A scan that only says somebody asked for the return: the parcel has not turned back. */
const ASKED = /\b(?:request\w*|asked)\b/;

/**
 * An answer whose scans say what the carrier says of a return (`returnState`), in `return_state`, read with the scans
 * before them. On a leg back to the sender (`provider_leg`), every movement and missed round goes on with the return, and a
 * notice that repeats the stage before it (`stage_source` `none`) repeats its state. A parcel destroyed or lost on that way ends it.
 * A customer's own return to a shop is such a leg too, but it is the whole trip or follows a delivery: its scans say
 * nothing of a return under way unless their words do. A carrier's own status can say it before a scan does, in the
 * answer's `return_state` or its wording: the newest scan carries it then, and an answer without scans keeps it itself.
 * The delivery date estimated for the recipient ends with the start of the way back, and a round or a wait at a pickup point
 * on it is an `exception`: an application would call the recipient to it.
 */
export function withReturnStates({ return_state: said, ...result }: CarrierResult): CarrierResult {
  const stated = result.current_stage === 'exception' ? said ?? wordedReturnState(result.last_status_text) : undefined;
  if (!Array.isArray(result.events) || !result.events.length) {
    if (stated !== 'under_way') return result;
    const summary: CarrierResult = { ...result, return_state: stated };
    endEstimate(summary);
    return summary;
  }
  const events: CarrierEvent[] = [...result.events];
  const back = (event: CarrierEvent) => event.provider_leg === 'return';
  // The scans before the way back; events are newest first.
  const out = events.slice(events.map(back).lastIndexOf(true) + 1);
  const ownReturn = events.some((event) => back(event) && MOVEMENT.has(event.stage ?? ''))
    && (!out.some(({ stage }) => MOVEMENT.has(stage ?? '')) || out.some(({ stage }) => stage === 'delivered'));
  let going = false;
  for (let index = events.length - 1; index >= 0; index--) {
    const { return_state: given, ...event } = events[index]!;
    const stage = event.stage ?? '';
    const text = comparable(event.description ?? '');
    const leg = back(event) && !ownReturn && (going || !ASKED.test(text));
    let state = returnState({ ...event, return_state: given, provider_leg: leg ? 'return' : undefined });
    if (leg && (MOVEMENT.has(stage) || (going && stage === 'failed_attempt'))) state ??= 'under_way';
    const before = events[index + 1];
    if (event.stage_source === 'none' && before?.return_state === 'under_way' && before.stage === stage) state ??= 'under_way';
    if ((going || before?.return_state === 'called_off') && stage === 'exception' && GONE.test(text)) state = 'called_off';
    if (state) going = state === 'under_way';
    events[index] = state ? { ...event, return_state: state } : event;
  }
  const read: CarrierResult = { ...result, events };
  for (const [index, event] of events.entries()) {
    if (event.return_state !== 'under_way' || !FOR_RECIPIENT.has(event.stage ?? '')) continue;
    events[index] = { ...event, stage: stageGoingBack(event.stage!) };
    if (index === 0 && result.current_stage === event.stage) Object.assign(read, { status: 'exception', current_stage: 'exception' });
  }
  const newest = events[0]!;
  if (stated === 'under_way' && !newest.return_state && newest.stage !== 'returned' && newest.stage !== 'delivered') events[0] = { ...newest, return_state: stated };
  if (events[0]!.return_state === 'under_way') endEstimate(read);
  return read;
}
