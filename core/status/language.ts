import type { Stage } from '../../generated/catalog.js';
import type { CarrierStatus } from '../result/index.js';
import { stepBeforeForecast, transportForecast } from './forecast.js';
import { normalizeStatusWording } from './statusMap.js';

/** Where an English return goes back to. */
const ORIGIN = String.raw`(?:the |its |their )?(?:sender|shipper|origin)\b`;
/**
 * A return to come, under way, negated or uncertain. A UPU unsuccessful delivery names its reason, then
 * after a slash the action decided, which a later round can still overtake.
 */
const ENGLISH_RETURN_UNDER_WAY = new RegExp(String.raw`\bunsuccessful (?:item )?delivery\b[^/]*/ ?item returned to ${ORIGIN}|\breturn(?:ing)? (?:(?:the |your |this )?(?:package|parcel|shipment|item) )?(?:back )?to ${ORIGIN}|\b(?:will|would|should|shall|must|may|might|can|could|ought to|needs? to|to) (?:(?:not|never|yet|still|already|soon|shortly|eventually|possibly|probably) )*(?:be|have been) returned (?:back )?to ${ORIGIN}|\b(?:not|never)(?: yet| already| still)? (?:(?:have|has|be|been|being) )*returned (?:back )?to ${ORIGIN}|\bbeing returned(?! (?:back )?to (?!${ORIGIN}))|\ben ?route (?:back )?to (?:the )?(?:sender|shipper)\b|\bto be returned[.!]?$|\b(?:on (?:its|the) way|in transit|en route) back to ${ORIGIN}|\bback to ${ORIGIN}:? (?:in transit|on (?:its|the) way|en route)\b|\breturn (?:has been |was |is )?(?:initiated|requested|started|in progress|under ?way)\b|\b(?:start(?:s|ed|ing)?|begin(?:s|ning)?|began) (?:the |a )?return(?:ing)?\b`);

/** Instructions, uncertainty and a return in progress do not prove sender delivery. */
export function nonterminalEnglishReturn(description: string): boolean {
  const text = description.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ')
    .replace(/\bwon't\b/g, 'will not').replace(/\bshan't\b/g, 'shall not')
    .replace(/\bcan't\b|\bcannot\b/g, 'can not').replace(/\b([a-z]+)n't\b/g, '$1 not');
  // Bind the negative or modal to this sender-delivery phrase. A previous
  // failed recipient delivery does not negate an affirmative sender return.
  if (/\b(?:will|would|should|shall|must|may|might|can|could|ought to|needs? to|to) (?:(?:not|never|yet|still|already|soon|shortly|eventually|possibly|probably) )*(?:be|have been) delivered (?:back )?to (?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant|return address)\b|\b(?:not|never)(?: yet| already| still)? (?:(?:have|has|be|been|being) )*delivered (?:back )?to (?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant|return address)\b|\bbeing delivered (?:back )?to (?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant|return address)\b/.test(text)) return true;
  return ENGLISH_RETURN_UNDER_WAY.test(text);
}

/** A sentence of a longer notice that says what comes next or on a condition. */
const CONDITIONAL_SENTENCE = /(?<=[.!?] )(?:if|then|otherwise)\b[^.!?]*[.!?]?/gi;

/**
 * The stage of a scan with an English return still to come: a problem, unless the parcel waits at its pickup point and the
 * notice only adds what becomes of it if nobody comes ("… Then it will be returned to the Sender").
 */
export function englishReturnStage(description: string): 'exception' | 'ready_for_pickup' | undefined {
  if (!nonterminalEnglishReturn(description)) return undefined;
  const now = description.replace(CONDITIONAL_SENTENCE, ' ').trim();
  return now !== description && trackingLanguageStage(now) === 'ready_for_pickup' ? 'ready_for_pickup' : 'exception';
}

// Hyphens, dashes and underscores separate words alike: a non-breaking hyphen (U+2011) or Unicode's own (U+2010) as an ASCII one.
// The leg of a UPU event that results show, "(outbound)", is the postal systems' "(Otb)".
function comparable(description: string): string {
  return description.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[’‘]/g, "'").replace(/ł/g, 'l').replace(/[_–—\u2010\u2011-]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '')
    .replace(/\((?:(out)|in)bound\)$/, (_, outward?: string) => (outward ? '(otb)' : '(inb)'));
}

// One character of the same sentence: a dot inside a date or "a.m." does not end it.
const SENTENCE = String.raw`(?:[^.;!?]|\.(?=\S))`;
// The same in German, whose days and months close with a dot: "voraussichtlich am 12.12. zugestellt". A year or a
// time's minutes before a dot end the sentence.
const GERMAN_SENTENCE = String.raw`(?:${SENTENCE}|(?<=(?:^|[^\d:])\d{1,2})\.(?=\s|$))`;
// A courier on the way to the recipient's home, in the same sentence.
const COURIER_ON_THE_WAY_HOME = new RegExp(String.raw`\b(?:mensajero|repartidor|cartero|conductor)\b${SENTENCE}*?\besta en camino (?:a|hacia) (?:tu|su) (?:domicilio|direccion)\b`);
// A courier who has collected the parcel, or the collection announced as done.
const COURIER_COLLECTED = new RegExp(String.raw`(?:^|[\])】] ?)¡?recoleccion exitosa\b|\b(?:mensajero|repartidor)\b${SENTENCE}*?(?<!\bno )\brecolecto (?:tu|su|el) (?:envio|paquete|pedido)\b`);
/**
 * A delivery still to come: a forecast, a notice, an instruction or a
 * condition such as paying duties, from its verb to the end of the sentence.
 * Delivery back to the sender is a return and stays with the return rules.
 */
const DELIVERY_FORECAST = new RegExp(`${[
  // One that has not come yet, up to the reason it gives: "Your parcel has not yet been delivered", "The parcel hasn't
  // been delivered yet", "… has not yet been delivered because the recipient was not at home".
  String.raw`\b(?:(?:has|have|had|is|are|was|were)(?:n't| not)|not) (?:yet been delivered|been delivered yet)\b(?! (?:back )?to (?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant|return address)\b)(?:(?! (?:because|due to|as|since)\b|,)${SENTENCE})*`,
].join('|')}|(?:${[
  String.raw`\b(?:will|would|shall|should|may|might|must|won't|can(?! ?not\b)|could(?! not\b))(?: (?:not|now|then|still|also|likely|probably|possibly|hopefully|soon|shortly|only|normally|usually|again|today|tomorrow))* be (?:corrected and )?(?:re ?)?delivered\b(?! (?:back )?to (?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant)\b)`,
  // An estimate: "Your parcel is estimated to be delivered on: <date>".
  String.raw`(?:\b(?:is|are|was|were|has been|have been|had been) (?:now |still |also )?)?\b(?:estimated|expected|scheduled|planned|forecast(?:ed)?|projected|due) to be delivered\b(?! (?:back )?to (?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant)\b)`,
  // A condition: "Once the parcel is delivered to the selected machine, the Recipient will receive…".
  String.raw`\b(?:once|when|until|till|as soon as|if)(?: (?:the|your|this|it|its|[a-z]+))?(?: (?:parcel|package|shipment|item|order|consignment))? (?:is|gets|has been) (?:(?:successfully|finally|actually) )?delivered\b(?! (?:back )?to (?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant)\b)`,
  String.raw`\b(?:once|until|as soon as) delivered\b`,
  // One to act on if it does not come: "Out for delivery. If your parcel has not been delivered by 8pm, please contact us".
  String.raw`\bif(?: (?:the|your|this|it|its|[a-z]+))?(?: (?:parcel|package|shipment|item|order|consignment))? (?:has|is|was)(?:n't| not)(?: yet)?(?: been)? delivered\b`,
  String.raw`\b(?:sera|seront|serait|seraient|va etre|vont etre|doit etre|doivent etre|devrait etre|devraient etre|pourra etre|pourront etre|pourrait etre)(?: \w+){0,2}? livree?s?\b(?! a (?:l'|son |leur |votre )expediteur)`,
  String.raw`\b(?:wird|werden|soll|sollte|sollen|sollten)\b(?!${GERMAN_SENTENCE}*?\babsender\b)${GERMAN_SENTENCE}*?(?<!\bnicht )\bzugestellt\b`,
  // Its verb at the end of the clause: "Wir informierten Sie per E-Mail, dass Ihr Paket zugestellt wird zwischen …".
  String.raw`\bdass\b(?!${GERMAN_SENTENCE}*?\babsender\b)${GERMAN_SENTENCE}*?(?<!\bnicht )\bzugestellt (?:wird|werden (?:wird|soll|kann))\b`,
  String.raw`\b(?:voraussichtlich|wahrscheinlich)\w*\b(?:(?!\bwurden?\b)${GERMAN_SENTENCE})*?\b(?:zugestellt|zustellung)\b|\b(?:zustellung|zustelltermin) (?:(?:ist|erfolgt) )?(?:voraussichtlich|geplant)\b`,
  // Readiness at a pickup point still to come: "We will notify you when it is ready for pickup at the point", "We will send
  // you a collection code when your parcel can be collected".
  String.raw`\b(?:once|when|as soon as)(?: [\w'-]+){0,3}? (?:(?:is|are|becomes?|gets|can be|will be)(?: (?:now|then))? )?(?:ready|available|picked up|collected)\b`,
  String.raw`\b(?:sara'?|saranno|verra'?|verranno|(?:potra'?|potrebbe|dovrebbe|dovra'?|deve|per|in attesa di) essere)(?: \w+){0,2}? consegnat[oaie]\b(?! al mittente)`,
  String.raw`(?<!\bnao )\b(?:sera|seran|serao|va a ser|van a ser|vai ser|vao ser)(?: (?:hoy|manana|hoje|amanha|pronto|proximamente|brevemente|en breve|em breve))? (?:entregad[oa]s?|repartid[oa]s?|entregues?)\b(?! (?:al|ao|a la|a) (?:remitente|remetente|origen|origem)\b)|\bse (?:le |te |lo |la |les )?entregaran?\b`,
].join('|')})${SENTENCE}*`, 'g');

/**
 * Records that name a delivery, a round or customs and move nothing: a point's or a relay's delivery still to be
 * confirmed (Mondial Relay), an inquiry's outcome, what the recipient ordered (Swiss Post), a service the address
 * cannot have (GLS), a fee paid back and a shipment customs does not concern (Posti).
 */
const MOVES_NOTHING = new RegExp(`^(?:${[
  String.raw`declared delivered\b.*, ?to be confirmed`, String.raw`(?:declarado )?entregad[oa]\b.*, ?a confirmar`,
  String.raw`declarado entregue\b.*, ?a (?:ser )?confirma(?:r|do)`,
  'inquiry complete consignment delivered', 'order triggered by recipient: .*',
  'same day delivery is not possible for the indicated (?:zip|postal) code',
  String.raw`the (?:pre ?payment|processing|customs clearance) fee is refunded\b.*`,
  'the (?:shipment|item|parcel) does not require customs clearance',
  // A sea line's plan, "(Estimate) Gate In to Outbound Terminal": the scan itself comes without the word.
  String.raw`\(estimated?\) .*`,
].join('|')})$`);

/**
 * What a description reports besides the delivery it announces, in the
 * comparable form the language rules read, or undefined when it announces
 * none. Such a notice is no movement: "Arrived at the depot, will be
 * delivered tomorrow" is in transit and "Will be delivered tomorrow" has no
 * stage, so the previous one stands.
 */
export function deliveryForecastRemainder(description: string): string | undefined {
  const text = comparable(description);
  if (MOVES_NOTHING.test(text)) return '';
  const rest = text.replace(DELIVERY_FORECAST, ' ');
  return rest === text ? undefined : comparable(rest.replace(/^[\s,;:.!?]+|[\s,;:]+$/g, ''));
}

// A parcel its recipient took from the point the same scan names, after the point.
const COLLECTED_THERE = /(?:\b(?:and|und|e|ed|y)|[,;.:(]) ?(?:(?:then|later|already|was|has|been|is|wurde|bereits|e'|stat[oa]|ya|fue|ha sido|ja|foi) )*(?:collected|picked up|abgeholt|ritirat[oa]|recogid[oa]|retirad[oa]|levantad[oa]|recolhid[oa])\b/;

/** The sender a French, German, Italian, Dutch or Polish return goes back to, after its preposition. */
const SENDER = String.raw`(?:(?:a|chez|vers) (?:l'|son |leur |votre )expediteur|(?:an (?:den )?|zum |zu (?:den |dem )?|dem |den )absender|(?:al|verso il) mittente|(?:naar|bij|aan) (?:de )?afzender|do nadawcy)\b`;
/** The parcel or shipment, as an English scan opens with it. */
const THE_PARCEL = String.raw`(?:(?:the |your )?(?:parcel|package|shipment|item|order|consignment) )?(?:(?:is|was|has been) )?`;
/** A shop, point or locker the recipient collects from, by the names the rules for "delivered to a pickup point" leave out. */
const OTHER_PICKUP_PLACE = String.raw`(?:parcel ?point|parcelbox|parcel ?machine|post ?net|hive ?box|[\w-]+ point$|(?:drop ?off ?/ ?)?pick ?up cent(?:er|re))`;
/**
 * Scans that say "delivered" where the recipient has no parcel, or not the whole of it, and scans that say otherwise that
 * they have it. Each is read before the broad words for a delivery, a problem and a movement.
 */
const DELIVERY_IN_OTHER_WORDS: ReadonlyArray<readonly [RegExp, Stage]> = [
  // Denied, or taken back by the carrier.
  [/\bcan no longer be delivered\b/, 'exception'],
  [/^failed delivered$/, 'failed_attempt'],
  [/^recall "(?:delivered|delivery failed)"$|^delivery failed status withdrawn\b/, 'in_transit'],
  // A part of the shipment, the rest still on its way.
  [new RegExp(String.raw`^${THE_PARCEL}(?:partly|part) delivered$|^${THE_PARCEL}delivered in part$|\bfoi entregue parcialmente$|^only part of the (?:shipment|order) was (?:successfully )?delivered\b|\bwith exception partly delivered$`), 'in_transit'],
  // The papers of an air waybill, while the goods wait at the airport for their consignee.
  [/^(?:arrival )?documents delivered\b|^arrival documentation delivered\b|^awb delivered$/, 'ready_for_pickup'],
  // With damage, and delivered all the same.
  [new RegExp(String.raw`^${THE_PARCEL}delivered with (?:an )?(?:damage[ds]?|anomaly)\b|\bzostal[ao]? doreczon[aey] z anomalia$|^entregues? volumes danificados$`), 'delivered'],
  // To its sender, in the words the rules for a return leave out.
  [/^delivered (?:package|parcel|shipment) returned to (?:the )?(?:shipper|sender)$|\border rto delivered\b|^return & delivered$|\bconsegnat[oa] (?:al|a) mitt(?:ente)?\b/, 'returned'],
  // At a shop, a point or a locker, to be collected.
  [new RegExp(String.raw`(?<!\b(?:not|be) )\bdelivered (?:to|at|in(?:to)?) (?:the |a |your )?${OTHER_PICKUP_PLACE}|^delivered col\.? point$`), 'ready_for_pickup'],
  [/\bzugestellt (?:im|in (?:der|einer|einem)|an (?:der|einer|einem)) (?:[\w-]+ )?(?:packstation|paketshop|parcel ?shop|paketstation|postfiliale)\b|\b(?:ups access point™?|postempfangsbox) zugestellt$/, 'ready_for_pickup'],
  [/\bentregado (?:al|en(?: el| un)?) punto(?: de venta)?$|\bentregue pela \w+ no ponto de entrega$/, 'ready_for_pickup'],
  // In InPost's locker, in the long English notices Polish lines copy.
  [/\bthe parcel will wait for the collection in the parcel machine\b|^placed in the (?:\(collection\) )?parcel machine\b|\byou still have \d+ (?:hours|days) to collect the parcel\b/, 'ready_for_pickup'],
  // At a branch, or with the next carrier or courier.
  [/^delivered (?:to|at) (?:the )?(?:branch|depot)\b|\bconsegnata alla filiale$/, 'in_transit'],
  [/\bdelivered by (?:the )?airline$|\bdelivered from (?:the )?airline to (?:the )?operator$|\bdelivered to (?:the )?connecting line$|^entregado linea aerea$/, 'in_transit'],
  [/^out for delivery to (?:the |a )?(?:courier|carrier)$/, 'in_transit'],
  // Handed to the recipient, or sent on to them from the parcel centre in DHL's words.
  [new RegExp(String.raw`(?:^|, )${THE_PARCEL}handed over to (?:the )?(?:customer|recipient|consignee|addressee)$|^container handed over to consignee$`), 'delivered'],
  [/^(?:the )?shipment (?:has been )?sent directly from (?:the )?parcel cent(?:er|re) to (?:the )?business customer$/, 'delivered'],
  [/^zustellung erfolgt(?: \(vollstandig\))?$/, 'delivered'],
  [/^zustellung ausgefallen\b/, 'failed_attempt'],
  [/^已[签簽]收[（(]丰巢[签簽]收[)）]/, 'delivered'],
  // The round, with its courier or the recipient's address beside the Dutch "onderweg".
  [/^(?!.*\b(?:ophalen|op te halen|afhalen|af te halen)\b)(?:.*\b(?:bezorger|chauffeur|medewerker|koerier) is onderweg\b|onderweg met (?:de |onze )?(?:bezorger|chauffeur|koerier)\b|onderweg naar (?:het |uw |je )?(?:afleveradres|bezorgadres)\b)/, 'out_for_delivery'],
  // Not ready for collection yet, a return that failed, and a collection from the sender that did.
  [/^(?:return|rto) failed$/, 'exception'],
  [new RegExp(String.raw`^${THE_PARCEL}not (?:yet )?ready for (?:pick ?up|collection)\b`), 'in_transit'],
  [/^(?:pick ?up process: )?(?:failed|unsuccessful) (?:shipment )?(?:pick ?up|collection)(?: attempt)?$|^pick ?up of the item failed$/, 'registered'],
];

/**
 * A return announced, under way or negated in French, German, Italian, Dutch,
 * Polish, or Spanish and Portuguese instructions: the parcel is not back yet
 * ("Il va être retourné à l'expéditeur", "Retour en cours", "Die Sendung wird
 * an den Absender zurückgesendet", "Devolver a origen").
 */
const RETURN_UNDER_WAY = new RegExp([
  String.raw`\b(?:sera|seront|serait|seraient|va etre|vont etre|doit etre|doivent etre|devrait etre|devraient etre|pourra etre|pourront etre|pourrait etre|en train d'etre)(?: \w+){0,2}? (?:retourne|renvoye|reexpedie|restitue|rendu|livre|remis)e?s? ${SENDER}`,
  String.raw`\bn'(?:a|ont|est|sont)(?: toujours)? (?:pas|jamais)(?: encore)? (?:ete )?(?:retourne|renvoye|restitue|rendu|livre|remis)e?s? ${SENDER}`,
  String.raw`\b(?:va|vont|doit|doivent) (?:\w+ )?(?:retourner|repartir|revenir) ${SENDER}|\ben (?:cours de |cours d'acheminement )?(?:retour|renvoi|reexpedition)\b|\b(?:en (?:cours d'acheminement|route)|achemine) ${SENDER}|\bretour (?:a l'expediteur |vers l'expediteur |expediteur )?(?:en cours|initie|demande|programme|prevu)\b|\bretour (?:(?:a|vers|chez) l')?expediteur\b(?! (?:effectue|termine|livre|abouti|receptionne|distribue|remis)e?s?\b)`,
  String.raw`\b(?:wird|werden|soll|sollte|sollen|muss|kann)(?: (?!(?:und|oder|wurde|wurden|ist|sind|war|hat)\b)[\w'-]+){0,6}? (?:retourniert|zuruck(?:gesendet|gesandt|geschickt|gegeben|geleitet|befordert)|absender (?:\w+ )?(?:zugestellt|ubergeben|gesendet|geschickt))\b|\bauf dem (?:ruckweg|weg zuruck)\b|\b(?:sendung|paket|packchen)\b${SENTENCE}*? (?:befindet sich|ist)(?: \w+){0,2}? auf dem weg ${SENDER}|\b(?:rucksendung|retoure) (?:an (?:den )?absender )?(?:eingeleitet|veranlasst|beauftragt|angekundigt|unterwegs|in bearbeitung)\b|\b(?:zuruck|rucksendung|retoure) an (?:den )?absender\b(?! (?:\w+ )?(?:zugestellt|ubergeben|ausgehandigt|ausgeliefert|abgeschlossen|erfolgt)\b)|\ban (?:den )?absender zuruck\b`,
  String.raw`\b(?:sara|saranno|verra|verranno|deve essere|dovra essere|dovrebbe essere|potra essere|potrebbe essere|sta per essere)(?: \w+){0,2}? (?:restituit|res|rinviat|rispedit|ritornat|consegnat)[oaie] ${SENDER}|\bin (?:corso di |fase di )?(?:restituzione|rientro|res[oa]|ritorno)\b|\bres[oa] (?:al mittente )?(?:in corso|avviat[oa]|iniziat[oa])\b|\b(?:avviat|iniziat|richiest|autorizzat)[oa] (?:il |la )?res[oa]\b|\bin (?:viaggio|transito) ${SENDER}|\b(?:ritorno|restituzione) al mittente\b(?! (?:effettuat|completat|avvenut|conclus)[oa]\b)|\bper il ritiro da parte del mittente\b`,
  String.raw`\b(?:wordt|worden|zal|zullen|gaat)\b(?: \w+){0,4}? (?:(?:teruggestuurd|teruggezonden|geretourneerd|retour (?:gestuurd|gezonden)|terug (?:gestuurd|gezonden))\b|(?:afgeleverd|bezorgd) (?:bij|aan) de afzender\b|(?:bij|aan) de afzender (?:afgeleverd|bezorgd)\b)|\bonderweg (?:terug )?${SENDER}|\bretour (?:naar (?:de )?afzender )?(?:onderweg|in behandeling)\b|\b(?:retour|terug) (?:naar |aan )?(?:de )?afzender\b(?! (?:\w+ )?(?:afgeleverd|bezorgd|ontvangen)\b)`,
  String.raw`\b(?:zostanie|zostana|bedzie|beda)(?: \w+){0,2}? (?:zwrocon|odeslan|doreczon|zwracan)[aeyi] ${SENDER}|\bzwrot (?:przesylki )?do nadawcy\b(?! (?:zakonczon|doreczon|zrealizowan)\w*)|\bw drodze (?:powrotnej )?do nadawcy\b|\bprzekazan[aeyi] do zwrotu\b`,
  String.raw`\bdevolver (?:al|a|a la|ao) (?:remitente|remetente|origen|origem)\b|\b(?:retornando|regresando|volviendo) (?:al|a|ao) (?:remitente|remetente|origen|origem)\b`,
].join('|'), 'g');
/** A parcel back with its sender in those languages, also worded as a delivery to the sender. */
const RETURN_COMPLETED = new RegExp([
  String.raw`\b(?:retourne|renvoye|restitue|rendu|livre|remis|distribue)e?s? ${SENDER}`,
  String.raw`\b(?:an (?:den )?|dem )absender (?:\w+ )?(?:zugestellt|ubergeben|ausgehandigt|ausgeliefert)\b`,
  String.raw`\b(?:consegnat|restituit|recapitat|riconsegnat)[oaie] al mittente\b`,
  String.raw`\b(?:teruggestuurd|teruggezonden|geretourneerd|retour (?:gestuurd|gezonden)|terug (?:gestuurd|gezonden))(?: \w+){0,2}? (?:naar|aan) (?:de )?afzender\b|\b(?:afgeleverd|bezorgd|aangeboden) (?:bij|aan) de afzender\b`,
  String.raw`\b(?:zwrocon|doreczon|odeslan|wydan)[aeyio] (?:do )?nadawcy\b|\bodebran[aeyi] przez nadawce\b|\bzwrot (?:przesylki )?do nadawcy (?:zakonczon|doreczon|zrealizowan)`,
].join('|'));

/**
 * A return still to come or under way, unless the same scan also says the
 * parcel reached its sender ("Colis en retour, livré à l'expéditeur").
 */
function returnUnderWay(text: string): boolean {
  const rest = text.replace(RETURN_UNDER_WAY, ' ');
  return rest !== text && !RETURN_COMPLETED.test(rest);
}

/** What a carrier does once it has the parcel, or to take it. */
const CARRIER_STEP = String.raw`(?:dispatched|despatched|shipped|sent|received|accepted|processed|handed (?:over|in)|posted|picked up|collected)\b`;
/** A handover to a carrier or courier, not to the recipient's side or to customs. */
const HANDED_TO_CARRIER = String.raw`handed (?:over )?to (?!(?:the |a |an |your )?(?:recipient|addressee|consignee|customer|receiver|neighbou?r|customs|you|person)\b)`;
/** A carrier by its brand, as handovers to one are worded. */
const CARRIER_BRAND = String.raw`(?:gls|dpd|dhl|ups|fedex|tnt|hermes|colissimo|chronopost|brt|sda|inpost)\b`;
/** A place a carrier delivers to, worded after the brand or noun of its network: "DHL Packstation". */
const CARRIER_PLACE = String.raw`(?:packstation|paketstation|paketshop|parcelshop|shop|filiale|access point|pick ?up|locker|consigne|relais|restante|fermopoint|point|punto|box|station)\b`;
/** A carrier named on its own, not one of its places. */
const NOT_A_PLACE = String.raw`(?! ${CARRIER_PLACE})`;
/**
 * The same handover negated in French ("n'a pas encore été remis à GLS"),
 * German ("wurde noch nicht an GLS übergeben", or a heading such as "Paket
 * noch nicht an DPD übergeben") and Italian ("non è ancora stato affidato a
 * GLS"): one that has not happened, to a carrier or an operator, not one that
 * cannot or will not happen, nor one to the carrier's shop, locker or pickup
 * point.
 */
const NOT_HANDED_TO_CARRIER = [
  String.raw`(?:\bn'(?:a|ont)(?: toujours)? (?:pas|jamais)(?: encore)? ete|\bpas encore) (?:remis|confie)e?s? (?:a|au|aux) (?:(?:la|le|les) |l')?(?:(?:transporteur|livreur|coursier|messagerie|operateur|prestataire)s?|poste|${CARRIER_BRAND})\b${NOT_A_PLACE}`,
  String.raw`(?:\b(?:wurde|wurden|ist|sind|war|waren)\b(?: [\w'-]+){0,4}? |(?:^|[.;:] )(?:(?:das|die|der|ihr|ihre) )?(?:[\w-]+ )?(?:noch )?)nicht an (?:(?:den|die|das|dem|der|unseren|unsere|unserem) )?(?:[\w-]+ )?(?:zusteller|paketzusteller|paketdienst|kurier|kurierdienst|versanddienst|spediteur|post|${CARRIER_BRAND}) ubergeben\b(?! werden)`,
  String.raw`\bnon (?:(?:e|sono|ancora|stat[oaie]|mai) )*affidat[oaie] (?:(?:a|ad|al|allo|alla|ai|agli|alle) |all')(?:corrier[ei]|vettor[ei]|trasportator[ei]|spedizionier[ei]|operatore|posta|poste|${CARRIER_BRAND})\b${NOT_A_PLACE}`,
].join('|');
/**
 * A step the carrier has not taken yet ("not yet received", "not dispatched
 * yet") or a handover that has not happened ("has not been handed over to
 * GLS"), from the negation to the end of its sentence.
 */
const NOT_YET = new RegExp(String.raw`(?:\bnot (?:yet (?:been )?${CARRIER_STEP}|(?:been )?${CARRIER_STEP}(?: \w+){0,3}? yet\b)|(?:\bnot|n't)(?: been)? ${HANDED_TO_CARRIER}|(?:\bnot|n't) yet(?: been)? ${HANDED_TO_CARRIER}(?!(?:the |a |an |your )?(?:[\w-]+ )?${CARRIER_PLACE})|${NOT_HANDED_TO_CARRIER})${SENTENCE}*`, 'g');

/**
 * A parcel its sender has not given to a carrier yet, with the verb that also
 * says delivered, as GLS writes it in Spanish ("el paquete aún no fue
 * entregado a GLS"), Portuguese ("A encomenda não foi ainda entregue à GLS")
 * and Italian ("non è stato ancora consegnato a GLS").
 */
const NOT_YET_WITH_CARRIER = new RegExp(String.raw`\b(?:(?:aun|todavia) no (?:(?:ha|han|sido|fue) )+entregad[oa]s? a|no (?:(?:ha|han|sido|fue) )+(?:aun|todavia) entregad[oa]s? a|(?:ainda nao (?:foi|foram)|nao (?:foi|foram) ainda) entregues? (?:a|ao)|non (?:(?:e|sono|stat[oaie]) )*ancora (?:stat[oaie] )?consegnat[oaie] (?:a|ad|alla)) ${CARRIER_BRAND}$`);
/** The parcel's data given to a carrier by its brand, in German. */
const PARCEL_DATA_GIVEN = new RegExp(String.raw`^(?:(?:die|ihre) )?(?:paket|sendungs)(?:daten|infos?|informationen) (?:wurden? )?(?:elektronisch )?an (?:die )?${CARRIER_BRAND} (?:ubergeben|ubermittelt|ubertragen)$`);

/** A handover the carrier made, not a pickup order passed on or the sender's own hand-in. */
const HANDED_TO = String.raw`(?<!\b(?:(?:pick ?up|collection) (?:order|request)|sender|shipper|seller|merchant|consignor)(?: has| have)?(?: been)? )\bhanded (?:over )?to `;
/**
 * A courier no name or role sets apart: the one delivering the parcel. A
 * "SingPost courier", a "courier company" or The Courier Guy is another network.
 */
const COURIER = String.raw`(?:(?:the|a|an|our|your) )?(?:delivery )?couriers?\b(?! (?:compan|service|partner|network|supplier|provider|guy\b))`;
const HANDED_TO_COURIER = new RegExp(`${HANDED_TO}${COURIER}`);
/** A handover still to come: "as soon as it is handed over to the courier", "it will be handed to the courier". */
const HANDOVER_TO_COME = /\b(?:as soon as|once|when|after|until|before|will be|to be|would be)\b(?: \w+){0,3}? handed (?:over )?to\b/;
const HANDED_TO_NETWORK = new RegExp(String.raw`${HANDED_TO}(?!${COURIER})(?:the |a |an |our |your )?(?:[\w-]+ ){0,2}?(?:courier|carrier)s?\b`);

/** A Cyrillic word's start: no Cyrillic letter before it, once marks are stripped ("й" is "и", "ї" is "і"). */
const CYRILLIC_START = String.raw`(?<![а-яієґ])`;
/** Customs in Ukrainian and Bulgarian ("митниця", "митний"), Belarusian ("мытня") and Russian ("таможня", "таможенный"). */
const CYRILLIC_CUSTOMS = String.raw`${CYRILLIC_START}(?:митн|мытн|тамож)`;
/**
 * A post's movement in Ukrainian or Russian: arrived at a logistics centre, terminal or hub, left
 * or sent on from any facility or country, or processed at one. Arrival at a branch is left out:
 * there it may await pickup.
 */
const CYRILLIC_MOVED = new RegExp(String.raw`^(?:прибул[оаи]?|прибув|прибыл[оаи]?) (?:до|в|у|на) (?:[а-яієґ']+ ){0,2}(?:центр|термінал|терминал|хаб)|^(?:виіхал[оаи]?|виіхав|выехал[оаи]?|убыл[оаи]?|отправлен[оаы]?|відправлен[оаі]?) (?:з|із|зі|из|с|со) |^(?:оброблено|обработано|опрацьовано) (?:на|в|у) `);
/**
 * Russian Post's scans as universal providers relay them, "operation, attribute": processing ("Обработка"),
 * international processing, and the import or export of international mail, which move the item whatever
 * their attribute. A processing attribute is read only when it is listed, by Russian Post's operation list
 * (lapaygroup/RussianPost): arrival at or departure from a sorting centre, receipt by the office of exchange,
 * the hand-over to the carrier, arrival where the item is handed out, and the hand-over to the postman.
 */
const RUSSIAN_POST_OPERATION = /^(?:(?:международная )?обработка, ?|(?:импорт|экспорт) международнои почты(?:, ?|$))/;
const RUSSIAN_POST_ATTRIBUTES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['прибыло в сортировочныи центр', 'in_transit'], ['покинуло сортировочныи центр', 'in_transit'],
  ['поступило приписано', 'in_transit'], ['поступило не приписано', 'in_transit'], ['передано перевозчику', 'in_transit'],
  ['прибыло в место вручения', 'ready_for_pickup'], ['передано почтальону', 'out_for_delivery'],
]);

/**
 * Russian Post's labels as Ship24 relays them, without the operation: a listed processing attribute alone, sorting
 * (8.0) and the departure from the office that took the item in (8.1), the acceptance's simplified prepaid attribute
 * (1.8) and the number's assignment (28), each as Russian Post's own map reads its code.
 */
const RUSSIAN_POST_LABELS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ...RUSSIAN_POST_ATTRIBUTES, ['сортировка', 'in_transit'], ['покинуло место приема', 'in_transit'],
  ['упрощенныи предоплаченныи', 'accepted'], ['присвоен трек номер', 'registered'],
]);
/**
 * And its export's preparation (10), the destination country's registration of the item (9) and the start of its
 * processing there, which name the country: "Подготовлено к отправке из России", "Прошло регистрацию в Китае",
 * "Начата обработка в Нидерландах".
 */
const RUSSIAN_POST_BORDER = /^(?:подготовлено к отправке из|(?:прошло регистрацию|начата обработка) во?) [а-я]+(?: [а-я]+)?$/;

/**
 * Kazpost's labels as Ship24 relays them for an item it delivers, without their codes: the wait at the pickup point in
 * its page's Russian (STR, STRSC, SM_STR, EDF), the same scan at the same second in the English Ship24 gives beside it,
 * and the departure from a sorting centre beside the postal union's "Item out of sorting centre". Kazpost's own map
 * leaves one code worded as the wait (RETSCSTR) stageless; the label alone reads as what it tells the recipient.
 */
const KAZPOST_LABELS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['ожидает получателя в пункте выдачи', 'ready_for_pickup'], ['ожидает получателя в пункте выдачи страны назначения', 'ready_for_pickup'],
  ['ожидает адресата в пункте выдачи', 'ready_for_pickup'], ['pending the issuance of a destination', 'ready_for_pickup'],
  ['sent from the collection center', 'in_transit'],
]);

function russianPostRelayStage(text: string): Stage | undefined {
  const bare = RUSSIAN_POST_LABELS.get(text);
  if (bare) return bare;
  if (RUSSIAN_POST_BORDER.test(text)) return 'in_transit';
  const operation = RUSSIAN_POST_OPERATION.exec(text)?.[0];
  if (!operation) return undefined;
  const listed = RUSSIAN_POST_ATTRIBUTES.get(text.slice(operation.length).replace(/[.\s]+$/, ''));
  return listed ?? (operation.includes('почты') ? 'in_transit' : undefined);
}
/** Shipment data received from the sender, in Russian or Ukrainian: "Данные … получены", "Дані отримано". */
const CYRILLIC_DATA_RECEIVED = new RegExp(String.raw`${CYRILLIC_START}(?:данные|дані)(?: [а-яієґ']+){0,4}? (?:получены|отримано|отримані)`);
/** Customs or clearance named in any language. */
const CUSTOMS = new RegExp(String.raw`customs|clearance|\bclearing agen(?:cy|t)\b|douan|formalites (?:d')?(?:import|export)|zoll|dogan|\b(?:des)?aduan[ae]|alfandeg|\bceln|government agency|autorite gouvernementale|staatliche behorde|autorita governativa|${CYRILLIC_CUSTOMS}`);
/** The side of customs a scan may name: "import", "export", "import/export". */
const CUSTOMS_SIDE = String.raw`(?:(?:import|export)(?:\/(?:import|export))? |local |destination |origin )?`;
/**
 * Clearance that has not happened yet: negated, pending, announced or bound
 * to a condition ("once released from customs"). Each phrase names customs or
 * clearance itself, so a notice about something else passes on.
 */
const CUSTOMS_PENDING = new RegExp([
  String.raw`attend d'etre libere|attente de liberation|wartet auf.*freigabe|attesa di svincolo`,
  String.raw`(?:customs|clearance).*\bnot\b.*(?:clear|complet|releas)|customs (?:not cleared|clearance not completed)|not.*(?:released|allowed) by customs`,
  String.raw`(?:\bnot|n't|\bnever)\b(?: \w+){0,3}? allowed by (?:the )?${CUSTOMS_SIDE}customs\b`,
  String.raw`(?:\bnot|n't|\bnever|\byet to)\b(?: (?:yet|been|be|being|have|has|had|fully|still))* (?:released|cleared|left|exited|out of|passed)\b${SENTENCE}*?\bcustoms\b`,
  String.raw`\b(?:will|would|shall|should|may|might|must|can|could|once|when|until|till|before|unless|as soon as|needs? to|has to|have to|yet to|waiting to|expected to|about to)\b(?: \w+){0,3}? (?:be |been |get |gets |is |are |has been |have been )?(?:released|cleared)\b${SENTENCE}*?\bcustoms\b`,
  String.raw`\b(?:customs|clearance)\b${SENTENCE}*?\b(?:will|would|shall|should|may|might|must|can|could|once|when|until|till|before|unless|as soon as|needs? to|has to|have to|yet to|waiting to|expected to|about to|to)\b(?: \w+){0,2}? (?:be |been |get |gets |is |are |has been |have been )?(?:released|cleared|completed?|finished|done)\b`,
  String.raw`\b(?:be|being) (?:released|cleared|allowed) (?:from |by |through |out of )?(?:the )?${CUSTOMS_SIDE}customs\b|\bclearance (?:is )?(?:in progress|ongoing|under way|underway)\b|\b(?:be|being) customs cleared\b`,
  String.raw`(?:\bnot|n't|\bnever|\b(?:yet|need|needs|has|have) to|\b(?:will|would|shall|should|may|might|must|can|could|once|when|until|till|before|unless))\b(?: \w+){0,3}? (?:completed?|finished) (?:the |its )?${CUSTOMS_SIDE}customs clearance\b`,
  String.raw`dedouanement.*(?:non termine|pas termine)|\b(?:pas|non|jamais)\b(?: (?:encore|ete|etre|completement|totalement))* (?:dedouane|(?:sorti|libere)e?s? (?:de |par )?(?:la )?douane)|\b(?:sera|seront|serait|va etre|vont etre|doit etre|doivent etre|devra etre|devrait etre|pourra etre|en attente d'etre)(?: \w+){0,2}? (?:dedouane|libere)`,
  String.raw`zollabfertigung.*nicht abgeschlossen|nicht.*zoll.*freigegeben|\bnicht (?:\w+ )?verzollt\b|\b(?:wird|werden|muss|mussen|soll|sollen|kann|konnen)\b${SENTENCE}*?\bverzollt\b|\b(?:verzollung|zollabfertigung|zollfreigabe|zollkontrolle)\b${SENTENCE}*?\b(?:nicht|steht aus|ausstehend)\b`,
  String.raw`sdoganamento.*non completato|\bnon\b(?: \w+){0,3}? (?:sdoganat|uscit[oaie] dalla dogana|svincolat)|\b(?:sara|saranno|verra|verranno|deve essere|devono essere|dovra essere|in attesa di essere|attende di essere)(?: \w+){0,2}? sdoganat`,
  String.raw`\b(?:no|sin)\b(?: \w+){0,3}? (?:(?:liberad|despachad)[oa]s?|salido|salio|sale|salir) (?:por|de|en|desde) (?:la )?aduana|\b(?:sera|seran|va a ser|van a ser|debe ser|deben ser|pendiente de|en espera de|a la espera de|esperando)\b(?: \w+){0,2}? (?:(?:liberad|despachad)[oa]s?|liberacion|despacho|salida)\b${SENTENCE}*?\baduan[ae]`,
  String.raw`\bnao\b(?: \w+){0,3}? (?:desalfandegad[oa]s?|desembaracad[oa]s?|(?:liberad[oa]s?|saiu) (?:pela|na|da|de) (?:alfandega|aduana|fiscalizacao))\b|\b(?:aguardando|a aguardar|aguarda|em espera de|pendente de|sera|serao|vai ser|deve ser)\b(?: \w+){0,2}? (?:desalfandeg|(?:liberad|liberacao|desembarac)\w*${SENTENCE}*?\b(?:alfandeg|aduan[ae]|fiscalizacao))`,
  String.raw`\b(?:nie|oczekuje na|czeka na|w trakcie|przed)\b(?: \w+){0,2}? (?:odpraw|zwolnion)\w*${SENTENCE}*?\b(?:celn|urzad)`,
  // A release negated or awaited in Ukrainian or Russian: "не випущено з митниці", "ожидает выпуска".
  String.raw`${CYRILLIC_START}до завершения таможенного|${CYRILLIC_START}(?:не|ще не|еще не)(?: [а-яієґ']+)? (?:випущен|выпущен|пропущен|пройден|завершен|оформлен)|${CYRILLIC_START}(?:очіку\S* |ожида\S* )(?:\S+ )?(?:випуск|выпуск|митн|мытн|тамож)`,
].join('|'));
/** Clearance completed or the parcel released, in each language. */
const CUSTOMS_RELEASED = new RegExp([
  String.raw`\bclearance\b${SENTENCE}*?\b(?:complete|completed|finished|done|success|successful|successfully|concluded|granted|approved|obtained)\b`,
  // Verb first: "Shipment completed the customs clearance process at destination".
  String.raw`\b(?:completed|finished) (?:the |its )?${CUSTOMS_SIDE}customs clearance\b`,
  String.raw`\b(?:import|export) (?:procedures|formalities)\b${SENTENCE}*?\b(?:are|were|have been|has been) (?:now )?(?:complete|completed|finished|done)\b`,
  // An export declaration done, the parcel cleared to leave: "Export customs declaration completed". The same words
  // without a side are that step where lines write them, before the parcel leaves for its flight; an import declaration
  // only lodges the entry.
  String.raw`\bexport customs declaration (?:(?:has been|was|is) )?(?:complete|completed|finished|done|successful|passed)\b|^customs declaration completed$`,
  String.raw`(?:leaving|departed from|left|exited|exiting|out of|passed(?: through)?) (?:the )?${CUSTOMS_SIDE}customs\b(?! (?:to|for) (?:the )?(?:sender|shipper)\b)`,
  // An entry allowed: 17TRACK's "Import allowed by destination customs" after the parcel is held for inspection.
  String.raw`\ballowed by (?:the )?${CUSTOMS_SIDE}customs\b`,
  String.raw`completion of customs|released by (?:(?:the )?${CUSTOMS_SIDE}customs|(?:the |a )?government agency|(?:the |a )?clearing agen(?:cy|t))|\breleased (?:from|out of|at) (?:the )?${CUSTOMS_SIDE}customs\b|\breturned from (?:the )?${CUSTOMS_SIDE}customs\b(?! to\b)`,
  // The parcel handed back by customs, the postal operators' own event, and picked up from them, as providers relay both:
  // "Return item from customs (Otb)", "Renvoyer envoi de la douane (Srt)", "Parcel picked up from customs".
  String.raw`^return item from customs(?: \([a-z]{3}\))?$|^renvoyer envoi de la douane(?: \([a-z]{3}\))?$|^(?:(?:parcel|shipment|item|package) )?(?:(?:was|has been) )?picked up from (?:the )?${CUSTOMS_SIDE}customs$`,
  // A release as a bare label, China Post's "出口海关/放行" in English: "Export customs release", "Export customs/release [City]".
  String.raw`^(?:(?:import|export) )?customs ?\/? ?release(?: ?(?:\[[^[\]]{1,60}\]|【[^【】]{1,60}】))?$`,
  // The label of the clearance and the release that ends it, as TopYou words the step: "Import customs clearance and customs release".
  String.raw`^(?:(?:import|export) )?customs clearance and (?:customs )?release$`,
  // The release as a line, an airline's agent and SkyPostal word it, each as its own map reads it: "Release by Customs",
  // "Customs clearance to release", "Clearance authorized by customs".
  String.raw`^release by customs$|^customs clearance to release$|^clearance authorized by customs$`,
  // The release as one word, as providers relay a line's clearance row on a parcel bound for Germany: "Cleared".
  String.raw`^cleared$`,
  String.raw`customs (?:(?:import|export) )?(?:cleared|(?:has |have )?released)|\bcustoms[.:] released$|\bcustoms (?:release|inspection|examination|check|control) (?:has been |was |is )?(?:granted|completed?|finished|done|passed)\b|\bcleared (?:through |by |from |the )?${CUSTOMS_SIDE}customs\b`,
  String.raw`formalites.*(?:terminee|achevee)|dedouanement.*(?:termine|acheve)|fin du dedouanement|\bdedouanement (?:(?:du colis|de (?:votre |l'|ce )?(?:colis|envoi)) )?(?:(?:a ete|est) )?(?:effectue|realise|reussi|valide|finalise)e?s?\b|\bdedouane(?:e|s|es)?\b|libere.*(?:douane|autorite)|douane.*libere|\bsorti(?:e|s|es)? de (?:la )?douane\b`,
  String.raw`zollabfertigung.*abgeschlossen|(?:zoll|behorde).*freigegeben|\bverzollt\b|\b(?:verzollung|zollabfertigung|zollkontrolle|zollprufung|zollformalitaten)\b${SENTENCE}*?\b(?:abgeschlossen|erledigt|beendet)\b|\b(?:verzollung|zollfreigabe) (?:ist |wurde )?(?:erfolgt|erteilt)\b(?! durch)|\b(?:den zoll|das zolllager|die zollstelle|das zollamt) verlassen\b`,
  String.raw`sdoganamento.*completato|completamento.*sdoganamento|svincolat.*(?:dogana|autorita)|\bsdoganat[oaie]\b|\bsdoganamento\b${SENTENCE}*?\b(?:effettuato|concluso|avvenuto|terminato|ultimato)\b|\bsvincolo (?:doganale )?(?:e )?(?:avvenuto|effettuato|concesso|completato|ottenuto)\b|\busci(?:to|ta|ti|te) dalla dogana\b|\bcontrollo doganale (?:e )?(?:superato|completato|concluso|terminato)\b`,
  String.raw`\b(?:liberad|despachad)[oa]s? (?:por|de|en|desde) (?:la |las )?aduanas?\b|^aduanas? liberadas?$|\b(?:salida|salio|ha salido|sale) (?:de|desde) (?:la )?aduana\b|\b(?:tramites|despacho|liberacion|gestion(?:es)?|proceso)(?: (?:de|del|en))?(?: (?:la |las |los )?aduanas?| aduaner[oa]s?)+ (?:de (?:exportacion|importacion) )?(?:(?:ha sido|han sido|fue|fueron) )?(?:finalizad|completad|terminad|concluid|realizad)[oa]s?\b`,
  String.raw`\b(?:liberad|desembaracad)[oa]s? (?:pela|na|da) (?:alfandega|aduana|fiscalizacao(?: aduaneira)?|receita federal)\b|\bdesalfandegad[oa]s?\b|\b(?:desalfandegamento|desembaraco(?: aduaneiro)?|fiscalizacao aduaneira|tramites aduaneiros|processo aduaneiro) (?:(?:foi|esta|foram) )?(?:concluid|finalizad|terminad|realizad|efetuad|efectuad)[oa]s?\b|\b(?:saiu|saida) (?:da|de) (?:alfandega|aduana)\b`,
  String.raw`\bodprawa celna (?:\w+ )?(?:zakonczona|zakonczyla sie|ukonczona)\b|\bodprawion[aey] celnie\b|\bzwolnion[aey] (?:przez urzad celny|z urzedu celnego)\b|\bopuscil[aoy]? urzad celny\b`,
  // Ukrainian and Russian: released from customs, clearance, inspection or declaration completed in
  // either word order ("Митний догляд завершено", "Завершение таможенного контроля", "закончило
  // таможенное оформление"), customs passed or left ("Вибуло із митного терміналу"), or the parcel
  // back from customs ("Возвращено с таможни"), unless it goes back to the sender.
  String.raw`${CYRILLIC_START}(?:випущен|выпущен)[а-яієґ]*(?: [а-яієґ']+){0,3}? ${CYRILLIC_CUSTOMS}|${CYRILLIC_CUSTOMS}[а-яієґ]* (?:оформлення|оформление|контроль|очищення|очистка|догляд|досмотр|декларування|декларирование)(?: [а-яієґ']+)? (?:завершен|пройден|закінчен|успішно завершен|успешно завершен)|${CYRILLIC_START}(?:завершен[оа]?|завершени[ея]|завершення|пройден[оа]?|закінчен[оа]?|закінчення|закончил[оаи]?|закінчил[оаи]?|завершил[оаи]?)(?: [а-яієґ']+){0,2}? ${CYRILLIC_CUSTOMS}|${CYRILLIC_START}(?:прошл[оаи]|проишл[оаи]|покинул[оаи]?|залишил[оаи]?) ${CYRILLIC_CUSTOMS}|${CYRILLIC_START}(?:вибул[оаи]?|вибув|выбыл[оаи]?|убыл[оаи]?|возвращен[оаы]?|повернут[оаі]?|повернен[оаі]?) (?:з|із|зі|из|с|со) ${CYRILLIC_CUSTOMS}[а-яієґ]*(?![а-яієґ])(?!.*(?:отправител|відправник))`,
].join('|'));
const CUSTOMS_RELEASES = new RegExp(CUSTOMS_RELEASED.source, 'g');
/**
 * An inspection, examination or detention, in each language: the noun or the hold itself, not
 * "inspected" or "contrôlé", which may report one done.
 */
const CUSTOMS_CHECK = String.raw`(?:\b(?:inspection|inspecting|examination|examining|detained|detaining|detention|seized|seizure|confiscated|confiscation|(?:pour|en|au|sous|un|le|de|du) controle|kontroll?(?:e|en|a|i)|prufung|ispezione|controllo|inspeccion|inspecao)\b|${CYRILLIC_START}(?:досмотр|огляд))`;
/** A check still to come or under way: not one done before ("after inspection", "inspection completed") or spared. */
const CUSTOMS_CHECK_PENDING = new RegExp(String.raw`(?<!\b(?:after|following|upon|post|without|no|apres|sans|nach|ohne|dopo|senza|tras|despues de|sin|apos|sem|po|bez)(?: [\w'-]+){0,2} )${CUSTOMS_CHECK}(?!(?: (?:has|have|had|was|were|is|are|been|now|fully|a|ete|est|wurde|ist|e|stato|stata|ha|sido|fue|foi|zostala|zostal|zostaly))* (?:complete|completed|finished|done|passed|ended|lifted|successful|successfully|cleared|released|waived|not required|terminee?|achevee?|effectuee?|abgeschlossen|beendet|erledigt|completat[oa]|conclus[oa]|superat[oa]|terminat[oa]|completad[oa]|finalizad[oa]|concluid[oa]|realizad[oa]|zakonczon[aey])\b)`);

/**
 * Clearance completed or the parcel released, unless the line goes on to an inspection, examination
 * or detention after its last release: "Import allowed by destination customs, held for inspection".
 */
/** Customs inspecting, detaining or returning a parcel, or a failed clearance, in Chinese. */
function chineseCustomsHold(text: string): boolean {
  return (/海关|清关|报关/.test(text) && /查验|扣留|扣押|扣件/.test(text)) || /(?:海关|清关)滞留|(?:清关|报关)(?:异常|失败)|海关退运/.test(text);
}

/** An inspection ended or a release in Chinese ("查验完成", "已放行"), not one still to come ("暂未放行", "待放行"). */
const CHINESE_CUSTOMS_RELEASE = /查验(?:已)?(?:完成|完毕|结束|通过)|(?<![未不待])放行/g;
/** An inspection under way, a detention, a failed clearance or a release still to come in Chinese. */
const CHINESE_CUSTOMS_HELD = /查验(?!(?:已)?(?:完成|完毕|结束|通过))|扣留|扣押|扣件|滞留|(?:清关|报关)(?:异常|失败)|退运|[未不待]放行/g;

/**
 * Whether a Chinese customs line's last word on the parcel is its release or the end of its
 * inspection: "海关已放行，后被海关扣留" says customs released it and then detained it.
 */
function chineseCustomsReleasedLast(text: string): boolean {
  const released = [...text.matchAll(CHINESE_CUSTOMS_RELEASE)].at(-1);
  if (!released) return false;
  const held = [...text.matchAll(CHINESE_CUSTOMS_HELD)].at(-1);
  return !held || held.index < released.index;
}

function customsReleased(text: string): boolean {
  const last = [...text.matchAll(CUSTOMS_RELEASES)].at(-1);
  return last !== undefined && !CUSTOMS_CHECK_PENDING.test(text.slice(last.index + last[0].length));
}
/** An export clearance or declaration started or under way in the country the parcel leaves, in English and Chinese. */
const EXPORT_CLEARANCE_UNDER_WAY = new RegExp([
  String.raw`\bexport (?:customs? )?(?:clearance|declaration)(?: (?:has |is |was )?(?:started|commenced|begun|in progress|processing|under ?way|ongoing))\b`,
  String.raw`\b(?:started|commenced|began|begun) (?:the )?(?:export (?:customs? )?(?:clearance|declaration)|customs clearance process at origin)\b`,
  String.raw`(?:开始)?出口(?:报关|清关)(?:中|进行中)|开始出口(?:报关|清关)`,
  // At the origin's customs, before the export clearance: "邮件到达始发地海关，等待清关", as a provider relays China Post.
  String.raw`(?:到达|抵达)始发地海关`,
].join('|'));
/** Customs holding, inspecting or detaining a parcel, which an export clearance under way does not end. */
const EXPORT_HOLD = /\b(?:held|hold|holding|detain\w*|retain\w*|inspect\w*|examin\w*|seiz\w*|confiscat\w*)\b|\b(?:customs )?clearance (?:has )?failed\b|查验|扣留|扣押|滞留|留存/;
/** A parcel customs holds, detains or retains, in each language. */
const CUSTOMS_HOLD = new RegExp(String.raw`\bcustoms (?:hold|detention)\b|\b(?:held|on hold|detained|retained) (?:by|in|at|for) (?:the )?${CUSTOMS_SIDE}customs?\b|retenu en douane|vom zoll zuruckgehalten|fermo in dogana|retenido en aduana|retido na alfandega|zatrzyman[ay] przez (?:urzad celny|cel)`);
/** Import charges named on a scan: duties, import taxes or customs fees. */
const IMPORT_CHARGES = String.raw`(?:(?:import |customs )?dut(?:y|ies)(?: and (?:import )?tax(?:es)?)?|import tax(?:es)?|customs (?:charges|fees))`;
/** A parcel kept until the recipient pays its import charges: "held until duties and taxes are paid". */
const DUTIES_DUE = new RegExp([
  String.raw`\b(?:held|kept|on hold)\b(?: \w+){0,3}? (?:until|till|pending|for) (?:the )?(?:payment of )?(?:the )?${IMPORT_CHARGES}\b`,
  String.raw`\b(?:awaiting|waiting for|pending) (?:the )?(?:payment of )?(?:the )?${IMPORT_CHARGES}\b`,
  String.raw`\b${IMPORT_CHARGES} (?:are |is )?(?:due|owed|outstanding|unpaid|payable|to be paid|must be paid|payment (?:is )?(?:required|due|pending|outstanding))\b`,
].join('|'));
/**
 * Customs refusing the parcel entry, and the return it then allows: "Customs clearance: Refusal to release",
 * "Return: Refusal by customs", "Failed to clear at import customs", "Customs clearance: Return allowed", and
 * Russian Post's "Отказ в выпуске таможней" and "Таможенное оформление, Возврат разрешен".
 */
const CUSTOMS_REFUSED = new RegExp([
  String.raw`\brefusal (?:to release|of (?:release|entry|import))\b|\brefusal by (?:the )?${CUSTOMS_SIDE}customs\b`,
  String.raw`\bfailed to clear (?:at |through |in )?(?:the )?${CUSTOMS_SIDE}customs\b|\bcustoms clearance\b[\s,:;-]{1,4}return allowed\b`,
  String.raw`отказ в выпуске|таможенное оформление[\s,:;-]{1,4}возврат разрешен`,
].join('|'));
/** A customs problem or hold that has ended: the parcel moves on. */
const CUSTOMS_PROBLEM_ENDED = new RegExp([
  String.raw`\b(?:released|freed|cleared) (?:from|of) (?:the )?customs (?:hold|detention|inspection|examination)\b`,
  String.raw`\bcustoms (?:issue|problem|hold|detention)s? (?:(?:has|have) been |was |were |is |are )?(?:now )?(?:resolved|solved|lifted|released|cleared|removed|fixed)\b`,
  String.raw`\bprobleme (?:douanier|de douane) (?:a ete |est )?(?:resolu|regle|leve)e?\b|\bzollproblem (?:wurde |ist )?(?:behoben|gelost|geklart)\b|\bproblema doganale (?:e stato )?risolto\b|\bproblema (?:de|en la) aduana (?:ha sido |fue )?(?:resuelto|solucionado)\b|\bproblema (?:alfandegario|na alfandega) (?:foi )?resolvido\b`,
].join('|'));

/** A hold the recipient asked for, worded "at the recipient's request" in each language. */
const RECIPIENT_REQUEST = String.raw`(?:(?:at|per|by|upon|on|following|as per) (?:the )?(?:recipient|addressee|consignee|customer|receiver)(?:'s|s')? request|(?:at|per|by|upon|on|following) (?:the )?request of (?:the )?(?:recipient|addressee|consignee|customer|receiver)|requested by (?:the )?(?:recipient|addressee|consignee|customer|receiver)|(?:recipient|addressee|consignee|customer|receiver)(?: has)? requested\b|a la demande (?:du|de la) (?:destinataire|cliente?)|(?:auf|nach) (?:wunsch|anweisung|verlangen) (?:des|der) (?:empfangers|empfangerin|kunden|kundin)|auf (?:empfanger|kunden)wunsch|su richiesta del (?:destinatario|cliente)|(?:a|por) (?:peticion|solicitud|pedido) del (?:destinatario|cliente)|a pedido do (?:destinatario|cliente)|na (?:prosbe|zyczenie) (?:odbiorcy|adresata|klienta))`;
const HOLD = String.raw`\b(?:on hold|held|hold|holding|retenu(?:e|s|es)?|en attente|mise? en instance|zuruckgehalten|zuruckbehalten|angehalten|gelagert|trattenut[oaie]|fermo|in sosta|retenid[oa]s?|en espera|retid[oa]s?|zatrzyman[aey]|wstrzyman[aey])\b`;
const RECIPIENT_HOLD = new RegExp(`${HOLD}${SENTENCE}*?${RECIPIENT_REQUEST}|${RECIPIENT_REQUEST}${SENTENCE}*?${HOLD}`);
/** Where a held parcel waits for the recipient to collect it. */
const COUNTER = /post office|postal outlet|pick ?up|collection|counter|retail (?:location|outlet)|bureau de poste|point (?:de )?retrait|point relais|filiale|abholung|ufficio postale|ritiro|oficina|recogida|levantamento|agencia/;
/**
 * The recipient's request to collect at a parcel shop, before the parcel is there: "We've received your
 * request to deliver your parcel to a ParcelShop", "ParcelShop Divert Requested".
 */
const SHOP = String.raw`(?:parcel ?shop|pick ?up point|locker)`;
const SHOP_REQUEST = new RegExp(String.raw`\bwe(?: have|'ve)? received your request to deliver (?:your |the )?(?:parcel|package|item) to (?:a |an |the |your )?${SHOP}\b|^${SHOP} divert requested$`);
/**
 * A pickup point that is closed or unavailable, so the parcel is not waiting there and the carrier looks for another
 * way to deliver it, as La Poste words the point a recipient chose: "Vous aviez choisi une mise à disposition dans un
 * point de retrait, celui-ci est temporairement indisponible." A sentence that only says what would happen if the point
 * were closed ("si votre relais est fermé") is no such report, nor is a carrier's tracker named after its points ("Relais
 * Colis tracking page is unavailable"). Carriers whose courier finds the point closed map that scan as a failed attempt.
 */
const PICKUP_PLACE = String.raw`(?:point (?:de )?(?:retrait|collecte)|point relais|relais(?: pickup)?|consigne|bureau de poste|pick ?up (?:point|location)|parcel ?shop|service ?point|access point|relay point|collection point|(?:parcel )?locker|post office|packstation|paketshop|paketstation|filiale|abholstelle|punto (?:di ritiro|de recogida)|fermopoint|ufficio postale|ponto de (?:recolha|levantamento)|cacifo)`;
const PLACE_ADVERB = String.raw`(?:temporairement|momentanement|actuellement|exceptionnellement|definitivement|temporarily|currently|permanently|vorubergehend|derzeit|aktuell|dauerhaft|temporaneamente|momentaneamente|attualmente|temporalmente|actualmente|temporariamente)`;
const PLACE_CLOSED = String.raw`(?:indisponible|fermee?|closed|unavailable|not available|out of service|geschlossen|nicht (?:verfugbar|erreichbar)|ausser betrieb|chius[oa]|non disponibile|cerrad[oa]|no disponible|fechad[oa]|indisponivel)s?`;
const PICKUP_PLACE_CLOSED = new RegExp(String.raw`\b${PICKUP_PLACE}(?:,? (?!(?:tracker|tracking|page|site|website|system|portal|app|booking|api|online|server)\b)[\w'-]+){0,4}? (?:est|etait|reste|is|was|remains|has been|ist|war|bleibt|e|era|resta|esta|estaba|estava|se encuentra|se encontra) (?:${PLACE_ADVERB} )?${PLACE_CLOSED}\b|^(?:the |your |le |votre |die |ihre )?${PICKUP_PLACE} (?:${PLACE_ADVERB} )?${PLACE_CLOSED}\b`);
const PLACE_CONDITION = /\b(?:si|if|falls|wenn|en cas|in caso|en caso|caso|unless|sauf)\b/;

/** The recipient's side by its role, not a service desk or an agent acting for it. */
const RECIPIENT = String.raw`(?:recipient|addressee|consignee|customer|receiver)s?\b(?!'| (?:service|care|support)\b)`;
/**
 * Where only a recipient collects a parcel. Parcel shops, service points and
 * access points also take in the drop-offs a courier then collects ("Picked
 * up at parcelshop", "collected from the ServicePoint"), so a collection there
 * has to name the recipient.
 */
const COLLECTION_PLACE = String.raw`(?:pick ?up (?:point|station|parcel ?shop|locker)|collection point|(?:parcel )?lockers?|packstation|(?:post office |postal )?counter)\b`;
const COLLECTED = String.raw`(?:picked up|collected)`;
/**
 * A parcel collected from its pickup point: by the recipient, the consignee or
 * the customer, or from a pickup point, locker or counter, in each language.
 */
const RECIPIENT_COLLECTED = new RegExp([
  // DPD Slovakia's English scan, the whole of it: "Pickup from parcelshop by consignee".
  String.raw`^pick ?up (?:from|at) (?:the |a |your )?(?:dpd )?(?:pick ?up )?(?:parcel ?shop|${COLLECTION_PLACE}) by (?:the )?${RECIPIENT}\.?$`,
  String.raw`\b${COLLECTED}(?: [\w'-]+){0,6}? by (?:the |a |an |its |your )?${RECIPIENT}|^you(?: have|'ve)? (?:already )?${COLLECTED} (?:your|the) (?:parcel|package|shipment|item|order)\b|\b${RECIPIENT} (?:has |have )?(?:already )?${COLLECTED}\b|\b${COLLECTED} (?:from|at|in) (?:the |a |an |its |your |our )?(?:[\w-]+ ){0,2}?${COLLECTION_PLACE}`,
  String.raw`\bretire(?:e|s|es)?\b${SENTENCE}*? par (?:le |la |l'|son |sa )?(?:destinataire|cliente?)\b|\b(?:destinataire|cliente?) a retire\b|\bretire(?:e|s|es)? (?:au |en |dans (?:le |la |l'|un |une |votre |son )|a la |a l')(?:point (?:de )?retrait|point relais|relais|consigne|locker|bureau de poste)\b`,
  String.raw`\b(?:vom|von (?:der|dem)|durch (?:den|die)) (?:empfanger(?:in)?|kunden|kundin|adressaten|adressatin)\b${SENTENCE}*?\babgeholt\b|\b(?:empfanger(?:in)?|kunde|kundin) hat\b${SENTENCE}*?\babgeholt\b|\b(?:in|aus) (?:der|dem|einer|einem|ihrer|ihrem) (?:[\w-]+ )?(?:filiale|postfiliale|packstation|paketstation|abholstation|postamt)\b${SENTENCE}*?\babgeholt\b|^abholung(?: [\w-]+){0,4}? durch (?:den |die )?(?:empfanger(?:in)?|kunden|kundin|adressaten|adressatin)\.?$`,
  String.raw`\britirat[oaie]\b${SENTENCE}*? dal(?:la)? (?:destinatari[oa]|cliente)\b|\b(?:destinatari[oa]|cliente) ha ritirato\b|\britirat[oaie] (?:presso|in|al|nel|nella) (?:il |la |lo |l')?(?:punto (?:di )?ritiro|locker|ufficio postale)\b`,
  String.raw`\b(?:recogid|retirad)[oa]s? por (?:el |la )?destinatari[oa]\b|\bdestinatari[oa] (?:ya )?ha (?:recogido|retirado)\b|\b(?:levantad|retirad|recolhid)[oa]s? pel[oa] (?:destinatari[oa]|cliente)\b|\bodebran[aeoy] przez (?:odbiorce|adresata)\b`,
].join('|'));
const DELIVERED_AT_POINT = new RegExp(String.raw`^(?:(?:the |your )?(?:parcel|package|shipment|item|order) )?(?:(?:has been|was) )?delivered to (?:the )?${RECIPIENT} (?:at|from) (?:the |a |its |their )?(?:pick ?up location|(?:pick ?up )?parcel ?shop|${COLLECTION_PLACE})\.?$`);
const COLLECT_VERB = String.raw`(?:picked up|collected|retire|abgeholt|ritirat|recogid|retirad|levantad|odebran)`;
/** A collection negated, still to come or made a condition, in each language. */
const COLLECTION_PENDING = new RegExp(String.raw`(?:\b(?:not|never|nothing|non|pas|jamais|nicht|nao|nie)\b|n't)${SENTENCE}*?${COLLECT_VERB}|\bno (?:(?:ha|han|fue|sido|se) )*(?:recogid|retirad)|\b(?:be|being|once|when|until|till|if|unless|before|etre|sera|seront|serait|essere|sara|saranno|verra|verranno)(?: [\w']+){0,3}? ${COLLECT_VERB}|\babgeholt (?:werden|wird)\b|\b(?:wird|werden|kann|konnen|muss|soll)\b${SENTENCE}*?\babgeholt\b`);
/** A pickup or collection that did not happen, the negation within a few words of the verb. */
const NOT_COLLECTED = new RegExp(String.raw`(?:\b(?:not|never|nicht|non|pas|nao|nie)\b|n't)(?: [\w']+){0,3}? ${COLLECT_VERB}|\bno (?:(?:ha|han|fue|sido|se) )*(?:recogid|retirad)|\buncollected\b`);
/** A courier, a driver or the sender's side collecting it, in each language. */
const COLLECTED_BY_CARRIER = new RegExp(String.raw`\b(?:by|from|par|de|du|vom|von|beim|dal|dalla|dallo|por|del|pelo|przez) (?:the |a |an |our |your |le |la |l'|den |der |dem |il |lo |el |o )?(?:[\w-]+ )?(?:couriers?|drivers?|carriers?|senders?|shippers?|sellers?|merchants?|consignors?|chauffeur|livreur|transporteur|coursier|expediteur|\w*(?:fahrer|kurier|zusteller|boten?)|absender|corriere|autista|vettore|mittente|repartidor|mensajero|transportista|remitente|motorista|estafeta|remetente|kuriera|nadawcy)\b(?!')`);
/**
 * A waybill or label generated for the parcel ("Waybill generated for <id>",
 * "AWB created"), from the start of the scan: the sender's paperwork, not the
 * parcel.
 */
const WAYBILL_CREATED = /^(?:the |your |a |new )?(?:(?:air ?|e )?way ?bill|awb|(?:shipping |shipment )?label(?: for (?:the |your |this )?(?:parcel|package|shipment|item|order))?)(?: (?:number|no\.?|#))? (?:(?:has (?:now )?been|have (?:now )?been|was|is) )?(?:successfully )?(?:generated|created|issued|printed)(?: successfully)?(?: for [a-z0-9#&./]+)?(?=$|[\s,;:.!?])/;
/**
 * USPS's notice that it has the sender's data but not the parcel, as lines and other posts copy it: "Pre-Shipment, USPS
 * Awaiting Item", "Pre-Shipment Info Sent to USPS, USPS Awaiting Item", "Pre-Shipment Info Sent to Norway".
 */
const PRE_SHIPMENT = /^pre[ -]?shipment(?: info(?:rmation)? sent to [a-z][a-z .'-]{1,40})?(?:, [a-z][a-z .'-]{1,40} awaiting item)?\.?$/;
/**
 * The parcel ready for the courier to collect or the sender to post, after its label ("… and the package is ready for
 * collection or mailing"): still with the sender, not at a counter for the recipient.
 */
const SENDER_READY = /^and (?:the |your )?(?:package|parcel|shipment|item) is (?:now )?ready for (?:collection|pick-?up) or (?:mailing|posting|drop-?off)$/;
/**
 * A shipment, order or label cancelled, and nothing else in the scan, in each
 * language and Turkish ("İptal Edildi"), or with Česká pošta's reason after it. A cancelled return, pickup or hold,
 * which lets the parcel go on, is not one.
 */
const CANCELLED = new RegExp(String.raw`^(?:(?:the |your |this )?(?:shipment|parcel|package|order|consignment|item|delivery|(?:shipping )?label|envoi|colis|commande|livraison|sendung|paket|auftrag|bestellung|lieferung|spedizione|pacco|ordine|consegna|envio|paquete|pedido|entrega|encomenda|objeto|przesylka|paczka|zamowienie|gonderi|kargo|siparis) )?(?:(?:has been|was|is|a ete|est|wurde|ist|e stat[oa]|e|ha sido|fue|foi|zostal[ao]?) )?(?:cancell?ed(?: by (?:the )?(?:sender|shipper|merchant|seller|customer))?|annulee?s?|storniert|annulliert|annullat[oa]|cancelad[oa]|anulad[oa]|anulowan[aeoy]|iptal edildi)(?: expired time limit for data acceptance)?$`);

// The goods JD names before its parcels: fresh food (生鲜) and cold-chain medicines (医药冷链).
const ZH_GOODS = String.raw`(?:生[鲜鮮]|[医醫][药藥]冷[链鏈])`;
// A site's phone after a scan, "电话：…" or "联系电话：…", its digits masked or not.
const ZH_PHONE = String.raw`(?:联[系係])?电[话話][:：] ?[\d*＊-]{3,20}`;
// JD Express's arrival at a site and its departure from one (trackingLanguageStage).
const JD_ARRIVAL = new RegExp(String.raw`^(?:[您你]的)?${ZH_GOODS}?快件已到[达達](?:【[^【】]{1,80}】)?(?:[，,] ?准[备備]装[车車]|[，,] ?${ZH_PHONE}(?: ?${ZH_PHONE})?)?。?$`);
const JD_DEPARTURE = new RegExp(String.raw`^(?:[您你]的)?${ZH_GOODS}?快件已[离離][开開](?:【[^【】]{1,80}】)?(?:的?路上|[，,] ?正在[发發]往(?:【[^【】]{1,80}】|下一站)(?:的?路上)?)。?$`);
// The start of a Chinese scan: the place in brackets, then the item ("您的邮件", "快件"), in
// simplified or traditional characters.
const ZH_LEAD = String.raw`^(?:【[^【】]{0,80}】 ?)?(?:[您你]的)?(?:[邮郵]件|${ZH_GOODS}?快件|包裹|快[递遞]|[货貨]物|[订訂]单|[邮郵]包)? ?`;
// The end of its verb: the end of the scan, or a note after a comma or in brackets, such as who signed.
const ZH_END = String.raw` ?(?:$|[，,。;；:：（(【!！])`;
// Who signs for the recipient at the door.
const ZH_SIGNER = String.raw`(?:本人|收件人|家人|他人|同事|门卫|門衛|前台|物业|物業|保安|邻居|鄰居|收发室|收發室)`;
// A locker or a station the recipient collects the parcel from.
const ZH_COLLECTION_PLACE = String.raw`(?:快[递遞]柜|快[递遞]櫃|智能柜|智能櫃|快件箱|快[递遞]箱|包裹柜|包裹櫃|自提柜|自提櫃|丰巢|豐巢|[驿驛]站|自提点|自提點|代收点|代收點)`;
// A place that keeps the parcel for the recipient, a service station too, which can also be a courier's depot.
const ZH_PICKUP_PLACE = String.raw`(?:${ZH_COLLECTION_PLACE}|服[务務]站)`;
// An arrival at the place the brackets name, "抵达【…】", unless that place is a pickup point.
const ZH_ARRIVED_AT = new RegExp(String.raw`^抵[达達] ?【(?![^【】]*${ZH_PICKUP_PLACE})[^【】]{1,80}】$`);
// Yunda's movement with the city in brackets before it: "【…】已到达 …", "【…】已离开 … 发往 …", "【…】从 … 转运到 …".
const ZH_CITY_SCAN = /^【[^【】]{1,80}】 ?(?:已到[达達] ?[^，,。；;（(]{2,60}$|已[离離][开開] ?[^，,。；;（(]{2,60}? ?[发發]往 ?|[从從] ?[^，,。；;（(]{2,60}? ?[转轉][运運]到 ?)/;
// Signed for, by the recipient or someone for them: "已签收", "已由本人签收", "已在【…】签收", "他人代收".
const ZH_SIGNED = String.raw`(?:已[经經]?被?|已由|已在【[^【】]{0,80}】)?(?:${ZH_SIGNER}代?)?(?:成功)?(?:妥投|妥收|[签簽]收|代[签簽]收?|代收)(?:成功)?`;
// Sent back to the sender's side: the sender, its office or the seller, with or without "处".
const ZH_RETURN_TARGET = String.raw`(?:原?寄件人|[发發]件人|寄件方|寄件(?:网点|網點)|原寄地|原寄局|[卖賣]家|商家)(?:处|處)?`;
// YTO's arrival at a centre and its departure to the next, with the arrival it expects after a long way: "您的快件已经到达【…】",
// "您的快件离开【…】，已发往【…】。预计【…】到达【…】，因运输距离较远". The arrival can end with the hotline: "【物流问题请致电（…）更快解决】".
const YTO_MOVE = new RegExp(String.raw`^(?:[您你]的)?快件(?:已[经經]到[达達] ?【(?![^【】]*${ZH_PICKUP_PLACE})[^【】]{1,80}】(?:【[^【】]{0,20}(?:致[电電]|[热熱][线線])[^【】]{0,40}】)?|[离離][开開] ?【[^【】]{1,80}】[，,] ?已[发發]往 ?【[^【】]{1,80}】(?:。 ?[预預][计計] ?【[^【】]{1,20}】 ?到[达達] ?【[^【】]{1,80}】(?:[，,][^，,。]{1,20})?)?)[。，,]?$`);
/** China Post's and other Chinese carriers' final scans, as forwarders and providers relay them with no code. */
const ZH_FINAL: ReadonlyArray<readonly [RegExp, Stage]> = [
  // Returned to the sender ("已退回", "已退回寄件人"), delivered back to it ("退回妥投", "退件签收"),
  // signed for by the sender, or a clause saying so after the scan, whoever signed it named between
  // them or not ("已代签收，成功退回至商家", "已代签收【原收寄局收】，成功退回至寄件人",
  // "已在【…】签收；退回寄件人处"). A centre sending an item back ("【…】退回") and a return under way
  // ("退回中") are not.
  [new RegExp(String.raw`${ZH_LEAD}已[经經]?被?(?:退回|退[还還]|返[还還]|退件)(?:(?:至|给|給|到)?${ZH_RETURN_TARGET})?${ZH_END}`), 'returned'],
  [new RegExp(String.raw`${ZH_LEAD}(?:退回|退件|退[还還])件?已?[经經]?(?:妥投|妥收|[签簽]收)${ZH_END}|${ZH_LEAD}(?:${ZH_SIGNED}(?:【[^【】]{0,40}】)?[，,；;。] ?(?:已[经經]?|成功|已成功)?)?(?:退回|退[还還]|返[还還])(?:至|给|給|到)?${ZH_RETURN_TARGET}${ZH_END}|[签簽]收人 ?(?:是|为|為|[:：]) ?(?:原?寄件人|[发發]件人)`), 'returned'],
  // Sent back by the pickup point nobody collected the parcel from, after the failed delivery Jumppoint's
  // map words as "派送失敗:由自提點退件".
  [new RegExp(String.raw`${ZH_LEAD}(?:(?:派送|投[递遞]|配送)失[败敗] ?[:：，,]? ?)?由自提[点點]退件${ZH_END}`), 'exception'],
  // A centre or exchange office sending an item back to be dealt with before it is dispatched again, as China Post's map
  // reads it: a problem, not the way back to the sender.
  [/^【[^【】]{1,80}】退回(?:[，,] ?备注 ?[:：].+)?$/, 'exception'],
  // Stopped on its way at the sender's request and going back, as a provider relays JD's "您的快件已拦截成功，正在退回寄件人".
  [new RegExp(String.raw`${ZH_LEAD}已?[拦攔]截成功[，,] ?正在退回${ZH_RETURN_TARGET}${ZH_END}`), 'exception'],
  // JD's new round agreed with the recipient after a missed one or before the first ("已与收件人约定新的派送时间（…），待再次派送"),
  // as JD's own map reads it: the parcel is no longer out.
  [/^已与收件人约定(?:新|好|了)?的派送时间(?: ?[（(]|[，,。]|$)/, 'in_transit'],
  // and one JD sets itself when its courier could not reach the recipient ("快递员未成功联系上您，最新的派送时间是【…】").
  [/^快[递遞]员未成功联系上[您你][，,] ?最新的派送时间是/, 'in_transit'],
  // The round that found the recipient's address closed for a holiday names the next one ("收件人地址休假停止办公，预计下次派送时间：…"):
  // a failed attempt, as JD's map reads it.
  [/^收件人地址休假停止[办辦]公(?:[，,。]|$)/, 'failed_attempt'],
  // Not delivered after a try: "未妥投", "投递失败", China Post's "已试投/投递失败" and "快件派送未成功，待再次派送", and the
  // round that found no full address ("收件人详细地址待确认，待…与收件人再次联系"), which its English calls "Addressee not
  // available - Will attempt delivery on next working day".
  [new RegExp(String.raw`${ZH_LEAD}(?:未能?妥投|妥投失[败敗]|(?:投[递遞]|派送|配送|派件)(?:失[败敗]|未成功|不成功)|已[试試]投|收件人[详詳][细細]地址待[确確][认認])`), 'failed_attempt'],
  // A collection point signed for the parcel: the signer Deppon's map names on its delivery, "代收点签收".
  [new RegExp(String.raw`${ZH_LEAD}代收[点點][签簽]收 ?$`), 'delivered'],
  // A warehouse signed for the parcel on the recipient's behalf, as China Post words a delivery to a consolidation
  // warehouse ("您的快件已代收【…仓储中心】"): no pickup point keeps it for the recipient.
  [new RegExp(String.raw`${ZH_LEAD}已[经經]?代收【[^【】]{0,40}?(?:仓|倉)[^【】]{0,20}】`), 'delivered'],
  // Someone at the address signed for it, as China Post names the front desk or a neighbour ("您的快件已代收【前台】").
  [new RegExp(String.raw`${ZH_LEAD}已[经經]?代收【${ZH_SIGNER}[^【】]{0,40}】`), 'delivered'],
  // Held for the recipient by a collection point, as J&T China's and ZTO's maps read a bare "已代收".
  [new RegExp(String.raw`${ZH_LEAD}已[经經]?代收${ZH_END}`), 'ready_for_pickup'],
  [new RegExp(String.raw`${ZH_LEAD}已[经經]?被?(?:取走|[领領]取)${ZH_END}`), 'delivered'],
  // Taken out of the station or locker that kept it ("快件已从…驿站取出", "【…驿站】您的快件已出库"): the recipient
  // collected it. A courier taking it out for a round or a return is not, nor is a warehouse's "已出库", which
  // names no station.
  [new RegExp(String.raw`^(?!.*(?:快[递遞]员|快[递遞]員|小件员|小件員|[业業][务務]员|[业業][务務]員|派送|派件|配送|揽|攬|退回|退件|退[还還]|返[还還]|转运|轉運)).*${ZH_COLLECTION_PLACE}[^，,。；;]{0,40}?(?:取出|出[库庫])`), 'delivered'],
  // Kept in a locker or at a pickup point ("已投递至【…智能快件箱】", "已存放至【…驿站】，请您及时取件",
  // "已由【…驿站】代收", "暂由【代收点】为您代为保管", "已送達，請於7日內取件"), or waiting there for the recipient or
  // with a pickup code. A parcel waiting for a courier, sent out of a warehouse ("已出库待取件") or ordered by the sender ("预计取件时间"),
  // is no pickup point, nor is a pickup code the scan says has expired ("取件码已失效"), nor one the
  // recipient signed with ("签收人凭取件码签收", "包裹已签收！（凭取件码）"), the collection itself. A courier's round can end
  // with the parcel kept at the point ("快件已由…快递员…送达菜鸟驿站暂存，取件地址：…", "已暂存至【…驿站】"). A collection
  // from the sender (揽) is none, though China Post names its delivery office (揽投部) after the parcel left at a point, and
  // a service station that loads the parcel on a van ("准备装车") is JD's depot.
  [new RegExp(String.raw`^(?!.*(?:揽(?!投)|攬(?!投)|寄件人|下单|下單|预约|預約|上门|上門|预计|預計|出库|出庫|[准準][备備][装裝][车車]|[凭憑](?:取件|提[货貨])[码碼][签簽]收|已[签簽]收[！!]?[（(][凭憑](?:取件|提[货貨])[码碼])).*(?:(?:取件|提[货貨])[码碼](?![^，,。；;]{0,6}?(?:失效|过期|過期|作废|作廢|无效|無效))|[请請]您?(?:及时|及時|尽快|儘快)?(?:前往|到|凭|憑)?[^，,。；;]{0,20}?(?:取件|[领領]取|自取|取[货貨])|(?:待|等待)(?:客户|客戶|收件人|您)(?:到?(?:网点|網點|自提点|自提點))?(?:取件|[领領]取|自提)|到达待取|到達待取|(?:投[递遞]|放入|存入|存放|放置|投放|送达|送達|到达|到達|投入|暂存|暫存)(?:至|到|在|于|於|进|進)?[^，,。；;]{0,40}${ZH_PICKUP_PLACE}|${ZH_PICKUP_PLACE}[^，,。；;]{0,10}(?:代收|代[签簽]收?|[签簽]收)|${ZH_PICKUP_PLACE}[^，,。；;]{0,10}?(?:[为為]您)?(?:代[为為]|暂[为為]|暫[为為])保管|已投柜|已投櫃)`), 'ready_for_pickup'],
  // Delivered ("已妥投", "邮件已妥投", "【…】已妥投", STO's "您的快件已投递"), signed for ("已签收", "本人签收", "他人代收"), or
  // handed over ("已送达"). "未妥投", "请签收" and "签收后" are not deliveries, nor is an arrival at the
  // place in brackets ("已送达【…转运中心】").
  [new RegExp(String.raw`${ZH_LEAD}${ZH_SIGNED}${ZH_END}|${ZH_LEAD}已[经經]?送[达達](?! ?【)${ZH_END}|${ZH_LEAD}(?:投[递遞]|派送|配送)成功${ZH_END}|${ZH_LEAD}已[经經]?投[递遞]${ZH_END}`), 'delivered'],
  // Receipt confirmed on the order, by the buyer or by the shop's system after the delivery, as a provider relays
  // JD's "已确认收货". Receipt still to confirm ("待确认收货") is not one.
  [new RegExp(String.raw`${ZH_LEAD}(?:买家|買家|客户|客戶|收件人|系[统統])?已[经經]?(?:自[动動])?(?:确认|確認)收[货貨]${ZH_END}`), 'delivered'],
];

/** The stage of a Chinese final scan, or undefined for other wording. */
export function chineseFinalStage(text: string): Stage | undefined {
  return ZH_FINAL.find(([pattern]) => pattern.test(text))?.[1];
}

/** The traditional characters of the plain freight scans below, by their simplified form. */
const ZH_SIMPLIFIED: Readonly<Record<string, string>> = {
  飛: '飞', 達: '达', 離: '离', 開: '开', 裝: '装', 櫃: '柜', 倉: '仓', 庫: '库', 貨: '货', 轉: '转', 運: '运', 關: '关', 報: '报',
  單: '单', 訂: '订', 創: '创', 異: '异', 丟: '丢', 銷: '销', 毀: '毁', 發: '发', 國: '国', 際: '际', 機: '机', 場: '场', 進: '进',
  環: '环', 節: '节', 輸: '输', 設: '设', 驗: '验', 攔: '拦', 戶: '户', 啟: '启', 攬: '揽', 後: '后',
};
/**
 * The plain scans of Chinese forwarders' air, sea and rail lines, whole and with nothing but English after them
 * ("已装柜 Container loading"), in the stage the maps of unrelated lines give each: many forwarders share a tracking
 * platform on which their staff type these words, and only some have a map of their own. A forecast ("预计…开船"), a
 * delay or a container rolled to a later vessel moves nothing, and a scan that lines read differently ("已预报",
 * "已入仓", "已提货") stays unread.
 */
const ZH_FREIGHT: ReadonlyArray<readonly [RegExp, Stage]> = ([
  ['已?下单|订单创建|运单创建成功', 'registered'],
  ['已取件|货物揽收成功|开单入库', 'accepted'],
  // The flight, the vessel or the train, and the container's own way.
  ['(?:干线)?航班已?(?:起飞|飞|到达|抵达|落地|离港)|已?起飞|已?落地', 'in_transit'],
  ['已?(?:到港|离港|开船|靠港|卸船|装船|装柜|提柜|拆柜|卸柜|启运)|待提柜', 'in_transit'],
  // Out of a warehouse, on to the next one.
  ['已?(?:出仓|出库|出货)|(?:已|正在|准备)?转运中?|在途|途中|国际运输环节中|(?:到达|抵达|离开)(?:转运中心|设施)|抵达(?:目的港|目的地机场)', 'in_transit'],
  ['已清关|已?清关放行|报关已放行|出口放行|出口申报完成|出口报关完成|(?:货物)?已交机场', 'in_transit'],
  ['(?:开始|等待|进口)?清关|清关延误|(?:待|等待)?查验中?', 'customs'],
  ['派件|货物正在派送中', 'out_for_delivery'],
  ['派送完成', 'delivered'],
  ['(?:派送|转运)异常|包裹丢失|销毁|出货拦截|已取消|取消订单', 'exception'],
  // Sent back by the agent, from abroad or within China, then back with the forwarder's customer or in its warehouse.
  ['(?:代理|国[内外])退件', 'exception'],
  ['退返客户|退件入库', 'returned'],
] as const).map(([words, stage]) => [new RegExp(String.raw`^(?:${words})(?:[。！]?$| (?=[a-z\d])[^\u3040-\u30ff\u4e00-\u9fff]*$)`), stage]);

/** The stage of a plain freight scan in Chinese, or undefined for other wording. */
function chineseFreightStage(text: string): Stage | undefined {
  if (!/^[\u4e00-\u9fff]/.test(text)) return undefined;
  const simplified = text.replace(/[\u4e00-\u9fff]/g, (character) => ZH_SIMPLIFIED[character] ?? character);
  return ZH_FREIGHT.find(([pattern]) => pattern.test(simplified))?.[1];
}

const POCZTA_POLSKA_WORDS: Readonly<Record<string, Stage>> = {
  przygotowana: 'registered', nadana: 'accepted', 'w transporcie': 'in_transit', 'w doreczeniu': 'out_for_delivery', doreczona: 'delivered',
};

/**
 * INFERRED language rules, not captured carrier codes. EN/FR/DE/IT/ES/PT/PL equivalents
 * are intuitive and overridable: an adapter must resolve verified codes and
 * carrier-specific semantics before consulting this fallback. No fixture import.
 */
/**
 * The labels of Sagawa's tracker in Japan, whole, as lines and universal providers copy them: its hubs, the round, the
 * round that found nobody in, the parcel brought back to the office and kept there, and the next round asked for. Its
 * pickup (集荷) is left out: it opens a domestic parcel and follows the flight of one from abroad.
 */
const SAGAWA_LABELS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['輸送中', 'in_transit'], ['配達中', 'out_for_delivery'], ['ご不在', 'failed_attempt'], ['持戻り', 'failed_attempt'],
  ['保管中', 'in_transit'], ['再配達受付', 'in_transit'], ['配達完了', 'delivered'],
]);

export function trackingLanguageStage(description: string): Stage | undefined {
  const sagawa = SAGAWA_LABELS.get(description.trim().normalize('NFC'));
  if (sagawa) return sagawa;
  // The day a flight or a ship is expected moves nothing, and a freight scan that names it is that scan.
  const wording = normalizeStatusWording(description);
  if (transportForecast(wording)) return undefined;
  const text = comparable(description);
  const freight = chineseFreightStage(comparable(stepBeforeForecast(wording) ?? description));
  if (freight) return freight;

  if (/^(?:(?:ihr |das )?(?:paket|sendung) )?wird (?:gerade )?zugestellt$/.test(text)) return 'out_for_delivery';
  // DAI Post's scans in its own words, as universal providers relay them for a parcel not
  // filed under DAI Post. The delivery today is its out-for-delivery scan, not a forecast.
  if (/^we've received your delivery details\. we'll let you know as soon as your parcel is in our hands$/.test(text)) return 'registered';
  if (/^your parcel's checked in and being prepared for its journey$|^checked in at origin hub$/.test(text)) return 'accepted';
  if (/^your parcel is in the air and is heading your way$|^your parcel's left the transfer country and is back on the move$|^touchdown! your parcel has landed$|^collected from the airline for processing$|^your parcel's on an interstate journey\. we'll keep you updated as it travels$/.test(text)) return 'in_transit';
  if (/^it's happening, your parcel will be delivered today\. get ready$|^parcel out for final mile carrier delivery$/.test(text)) return 'out_for_delivery';
  if (/^parcel unsafe to leave at address$/.test(text)) return 'failed_attempt';
  // Forwarders' line-haul scans, as universal providers relay them: the parcel collected at the freight terminal and
  // flown out in French, released for or after its flight, or sent on from a transfer station. Some leave their place
  // unfilled ("LOCATION") or keep the step's name in front.
  if (/^parti de l'aeroport$|^collecte au terminal de fret$/.test(text)) return 'in_transit';
  if (/^(?:location, ?)?international shipment release (?:export|import)$/.test(text)) return 'in_transit';
  if (/^(?:first mile pick ?up ?: ?)?the package has left the (?:[^.,;:]{1,40} )?transfer station$/.test(text)) return 'in_transit';
  // A UK courier's trunk and depot scans, as universal providers relay them: the parcel leaving its hub, and its delivery
  // booked in at the delivering depot before the round.
  if (/^left the hub$|^delivery booked in$/.test(text)) return 'in_transit';
  // A courier's hub by its town ("Reached Nagpur Hub", "Left Rajkot Hub").
  if (/^(?:left|reached) (?!at\b)(?:the )?(?:[\p{L}.'-]{1,30} ){1,3}hub$/u.test(text)) return 'in_transit';
  // Next Level's scans in Bulgaria, as universal providers relay them: its hub taking the parcel in, and the round, whose
  // forecast is for the same day.
  if (/^received in hub$/.test(text)) return 'in_transit';
  if (/^in courier\. the parcel is expected to be delivered during the day$/.test(text)) return 'out_for_delivery';
  // PostNord's round, and the parcel kept at its terminal for the day booked, in its English as providers relay it.
  if (/^the delivery of the shipment item is in progress$/.test(text)) return 'out_for_delivery';
  if (/^the shipment item is being held at a distribution terminal awaiting the booked delivery date\b/.test(text)) return 'in_transit';
  // The round as providers relay it without the courier's code, each as its own map reads it: Amazon's "Entrega em curso",
  // Bring's and PostNord's way to the delivery address, DPD Poland's dispatch, Express One's van, and SF Express's courier.
  if (/^(?:entrega|reparto) e[mn] curso$|^(?:the |your )?(?:parcel|package|shipment) is (?:now )?on (?:its|the) way to (?:the|your) delivery address$|^parcel dispatched to be delivered$|^the shipment has been loaded (?:in)?to the van$|^the package was handed to [^.]{1,60}\.{1,2} it is currently on the way for delivery\b/.test(text)) return 'out_for_delivery';
  // A parcel its sender left at a point or a locker, waiting for the carrier and not for a recipient: InPost's in Italian,
  // Celeritas's for a return.
  if (/\b(?:locker o )?punto di partenza e presto il nostro corriere verra a ritirarlo$|^our celeritas pudo informs your return order is ready to be picked up and sent to the return center$/.test(text)) return 'accepted';
  // Poczta Polska's missed round, as a provider relays it hours before the post office has the item ready: a notice was left.
  if (/^notice package to pick up at the office$/.test(text)) return 'failed_attempt';
  // A line's parcel found again after it went missing, the line chasing the delivering carrier to handle it: on its way.
  // UPS's export scan and the export clearance, as lines relay them before the flight, and a parcel landed whose pallet waits
  // to be broken down or is.
  // And a parcel handed to the post abroad, before its first scan there.
  if (/^export scan$|^抵达待拆板$|^拆板中$|^export released$|^the shipment has been mailed and is awaiting scanning$/.test(text)) return 'in_transit';
  if (/^missing (?:item|parcel|package) found urging the carrier to process the goods$/.test(text)) return 'in_transit';
  // DHL's air leg of a parcel sent abroad, as a provider relays it beside the parcel's preparation for air transport
  // and its flight: the shipment booked onto an aircraft is on its way.
  if (/^the shipment was booked onto an aircraft$/.test(text)) return 'in_transit';
  // The same leg in German, with the flight and its landing, and the parcel handed to the post of the country it leaves.
  if (/^die sendung wurde auf ein flugzeug gebucht$|^die sendung ist mit flug [a-z0-9]{3,8} abgeflogen$|^das flugzeug ist am flughafen gelandet$/.test(text)) return 'in_transit';
  if (/^die sendung wurde an das postunternehmen im absendeland(?: \([^()]{2,40}\))? ubergeben$/.test(text)) return 'accepted';
  // DPD Poland's locker holding the parcel for the recipient, as lines relay it with the locker behind it, and GLS's
  // collection in Italian, each as its own map reads it; and Israel Post's delivery unit taking the parcel in before the round.
  if (/^the parcel has been placed in the dpd pickup station(?:, pickup point: .{1,80})?$/.test(text)) return 'ready_for_pickup';
  // iMile's notice of a parcel at a pickup point, which may name neither the point nor its address: "The parcel has been
  // delivered to … Please collect your parcel promptly at … using your pickup code."
  if (/(?:^|\. ?)please collect your parcel promptly\b.* using your pickup code\b/.test(text)) return 'ready_for_pickup';
  // SF Express's store that keeps the parcel for its recipient, as a provider words the row its map reads as one.
  if (/^your package has been handed over to a sf partner pickup point\b/.test(text)) return 'ready_for_pickup';
  if (/^spedizione ritirata da gls$/.test(text)) return 'accepted';
  if (/^item received at delivery unit$/.test(text)) return 'in_transit';
  // A network's record of a shipment the sender created, waiting for the carrier that brings it, as a provider relays
  // it for a GLS parcel before the first sorting scan.
  if (/^shipment was created\. waiting for (?:the )?carrier to deliver (?:it )?to our network$/.test(text)) return 'registered';
  // InPost's lines on a UK parcel, as universal providers relay them without their codes: the parcel on its way to
  // USPS's labels as its list of scan events explains them: an item it could neither deliver nor return, the round after a
  // missed one, the collection from a locker, and the item back from customs.
  if (/\bmail recovery center\b/.test(text)) return 'exception';
  if (/^out for redelivery$/.test(text)) return 'out_for_delivery';
  if (/^picked up, smart parcel locker$/.test(text)) return 'delivered';
  if (/^received by u\.s\. postal service from u\.s\. customs$/.test(text)) return 'in_transit';
  // InPost, before InPost or the sender's first carrier has it, then the parcel in InPost's hands.
  if (/^your parcel is on its way to inpost\. please check back for updates$/.test(text)) return 'registered';
  // A flight's cargo between its landing and its clearance, as `respelled` words the ground handlers' scans.
  if (/^the cargo (?:is being (?:unloaded and picked up|counted in the customs warehouse)|has been counted in the customs warehouse)$|^the goods have been collected at the destination port$/.test(text)) return 'in_transit';
  // Correos's round in English, as a provider relays it at the clock of its "Shipment is out for delivery".
  if (/^the shipment is on its way to be delivered$/.test(text)) return 'out_for_delivery';
  // Its Polish network's receipt at a branch on the way, "The parcel has been delivered to an InPost branch, from where it will soon set off…".
  if (/\bdelivered to an inpost branch, from where\b/.test(text)) return 'in_transit';
  if (/^we have your parcel(?:\. please check back for updates)?$/.test(text)) return 'accepted';
  // The sender's data before the hand-over, as providers relay it for a parcel not filed under its carrier: GLS Italy's
  // "La spedizione e' stata creata dal mittente, attendiamo che ci venga affidata per l'invio a destinazione." and
  // Magyar Posta's first row in English, both registered in their carriers' own maps.
  if (/^la spedizione (?:e'|e) stata creata dal mittente, attendiamo che ci venga affidata(?: per l'invio a destinazione)?$/.test(text)) return 'registered';
  if (/^the shipment has been predicted by the sender, we will start the processing after the handover$/.test(text)) return 'registered';
  if (NOT_YET_WITH_CARRIER.test(text)) return 'registered';
  for (const [words, stage] of DELIVERY_IN_OTHER_WORDS) if (words.test(text)) return stage;
  // A return delivered is back with the sender ("RTO Delivered", "Return delivered") unless it names a hub or a carrier,
  // and one on its way there is not the recipient's round ("In consegna al mittente"). A return that failed is no
  // failed delivery to the recipient.
  if (/^(?:rto|return)(?: (?:consignment|shipment|parcel|package))?(?: (?:is|was|has been))? delivered\b(?! (?:back )?(?:to|at|in(?:to)?|by) (?!(?:the |its |our )?(?:original )?(?:sender|shipper|seller|merchant|customer|consignor|origin|return address)\b))/.test(text)) return 'returned';
  if (/^in consegna al mittente$|^failed to return to (?:the )?(?:seller|sender|shipper)$/.test(text)) return 'exception';
  // Part of a shipment delivered leaves the rest on its way, unless the scan says what became of the rest; "Partially
  // Delivered - Final" does not.
  if (/^(?:(?:the |your )?(?:shipment|parcel|package|order|consignment) (?:was |has been )?)?partially delivered\b(?!.*\b(?:final|refused|rejected|returned|damaged|lost|missing|cancell?ed|(?:remaining|remainder|rest|other|balance)\b.*\bdelivered)\b)/.test(text)) return 'in_transit';
  if (/^partial delivered$|^consegnat[ao] parzialmente$|^teilweise zugestellt$|^parcialmente entregue$|^entregad[ao] parcialmente$|^partiellement livre$|^livre partiellement$/.test(text)) return 'in_transit';
  if (/^(?:the shipment has been |the item has been )?delivered partially$/.test(text)) return 'in_transit';
  // Deliveries to a place and not to the recipient, from the carriers' own lists: Posti's outlet, terminal in Åland and
  // notice of arrival, GLS's station, box, post office and parcel centre, Mondial Relay's site and driver.
  if (/^(?:the )?item (?:has been )?delivered to an outlet for pick ?up$/.test(text)) return 'ready_for_pickup';
  if (/^(?:the )?(?:parcel|package|shipment|item) has been delivered (?:to the (?:gls )?parcel station|to the parcel box|at a post office)$/.test(text)) return 'ready_for_pickup';
  if (/\bstored in the (?:final )?parcel cent(?:er|re) to be picked up by the consignee$/.test(text)) return 'ready_for_pickup';
  if (/^(?:the notice of arrival was not delivered|it was not possible to deliver the notice of arrival) to the recipient\b.*\bthe item can be picked up\b/.test(text)) return 'ready_for_pickup';
  if (/^the item has been delivered to the aland islands terminal$|^encomenda entregue nas instalacoes$|^entregad[oa] al chofer$/.test(text)) return 'in_transit';
  // And what became of a parcel that is not coming: neither delivered nor returned, damaged, or declared an anomaly.
  if (/^the item could not be delivered to the recipient or returned to the sender$/.test(text)) return 'exception';
  if (/\bdamaged and can(?:not| not|'t) be delivered\b|^paquete declarado con anomalia\b|^inquiry complete consignment not delivered$/.test(text)) return 'exception';
  // Correios's own list: the time to collect the parcel is over, the exit or the declaration refused, the parcel on its way to a
  // seizure or to an inspection.
  if (/^prazo de retirada pelo destinatario encerrado$|^objeto encaminhado para apreensao$|^objeto com declaracao aduaneira ausente ou incorreta$/.test(text)) return 'exception';
  if (/^a saida do objeto do brasil nao foi autorizada\b/.test(text)) return 'exception';
  if (/^objeto encaminhado para fiscalizacao\b/.test(text)) return 'customs';
  // Scans that speak of a delivery and are none: SF Express keeping a parcel after a failed one, Austrian Post's second notice of
  // a parcel nobody collected yet, a return that could not be delivered to the recipient, an order called off, a return received.
  if (/\bafter deliver(?:y|ed) failure$/.test(text)) return 'failed_attempt';
  if (/^zweite benachrichtigung zugestellt$/.test(text)) return 'ready_for_pickup';
  if (/^retour\b.{0,3}\bsendung konnte nicht zugestellt werden$|^cancell?ed before dispatched$|^return received at handling facility$/.test(text)) return 'exception';
  // FedEx's holds for the recipient, as its developer guide words them: the request, one no facility can keep, and the
  // parcel there. A trailer or truck its shipper loaded has not been picked up yet.
  if (/\bhold at location request (?:accepted|received)\b/.test(text)) return 'in_transit';
  if (/\bunable to hold at .*\bfor (?:recipient|customer) pick ?up\b/.test(text)) return 'exception';
  if (/\bheld at (?:[a-z]+ ){1,4}for (?:recipient|customer) pick ?up\b/.test(text)) return 'ready_for_pickup';
  if (/\bloaded in(?:to)? (?:an? |the )?(?:trailer|truck) by (?:the )?shipper\b/.test(text)) return 'registered';
  // The last call for a parcel that waits at its pickup point: "Final Notice; Item will be returned to sender if not
  // collected within 10 days".
  if (/^final notice\b.*\breturned to (?:the )?sender if not (?:collected|picked up) within\b/.test(text)) return 'ready_for_pickup';
  // The sender's carrier handing it to the one that delivers: "Your shipment has been accepted by delivery carrier",
  // "Accepted at USPS Destination Facility".
  if (/\baccepted by (?:the )?(?:delivery|last[- ]mile|destination) (?:carrier|courier|partner)\b|^(?:package |parcel |shipment )?accepted at [^.;]{1,40} destination (?:sort )?(?:facility|cent(?:er|re))$/.test(text)) return 'in_transit';
  // The vehicle loaded for the round, as many hauliers' trackers word it: "Loaded for delivery from Cape Town facility".
  if (/^(?:articles? |parcel |package |shipment )?loaded for delivery(?: from [^.;]{1,40} facility)?$/.test(text)) return 'out_for_delivery';
  // NZ Post's round, as a provider relays its title without the explanation: NZ Post's own map reads it out for delivery.
  if (/^with (?:the |our )?courier for delivery$/.test(text)) return 'out_for_delivery';
  // Royal Mail's delivery-round scans (EVGPD, EVKPD), as universal providers relay them, Postal
  // Ninja as "Due for delivery today": the delivery today is its out-for-delivery scan, not a forecast.
  if (/^due (?:to be delivered|for delivery) today(?: by\b.*)?$/.test(text)) return 'out_for_delivery';
  // DPD UK's delivery round, as universal providers relay it without its code, with or without its hour: DPD UK's
  // own map reads it out for delivery.
  if (/^your parcel will be with you today(?: between \d{1,2}:\d{2} and \d{1,2}:\d{2})?$/.test(text)) return 'out_for_delivery';
  // DHL eCommerce UK's row for the day it plans to deliver on, which follows the collection, as
  // universal providers relay it with the shipment's number: the carrier's map reads it in transit.
  // So is its day for a ServicePoint, its arrival at the delivery depot, and a round that could not reach the address.
  if (/^your shipment (?:\d{7,} )?is due to be delivered (?:to your servicepoint )?on (?:mon|tues|wednes|thurs|fri|satur|sun)day \d{2}(?:st|nd|rd|th) [a-z]+ \d{4}$/.test(text)) return 'in_transit';
  if (/^your shipment (?:\d{7,} )?is at the delivery location$/.test(text)) return 'in_transit';
  if (/^we['’]re sorry but we haven['’]t been able to deliver your shipment (?:\d{7,} )?as our driver was unable to gain access to the delivery address$/.test(text)) return 'failed_attempt';
  // Posta Slovenije's delivery round (N) and GLS's (INDELIVERY), as universal providers relay
  // them without the code: each carrier's map reads the sentence as out for delivery. GLS Italy's round says it in
  // Italian: delivery expected in the course of today.
  if (/^the item is expected to be delivered today\.?$|^(?:the )?parcel is expected to be delivered during the day\.?$/.test(text)) return 'out_for_delivery';
  if (/^consegna prevista nel corso della giornata odierna\.?$/.test(text)) return 'out_for_delivery';
  // Posti's transport label with its reason after it, joined by a comma or a dot as WanbExpress relays them: the
  // label is the scan, as Posti's map reads it; the reason's pick-up explains it and is no new acceptance.
  if (/^(?:the )?item is in transport[,.] ?(?:the )?item was picked up from the original location\b/.test(text)) return 'in_transit';
  // Hongkong Post's electronic export clearance and its processing for departure, as providers relay them: the
  // origin's processing centre before the hand-over to the carrier, as its map reads them, not the parcel at customs.
  if (/^electronic customs cleared$|^process completed for departure(?: \(electronic customs information submitted\))?$/.test(text)) return 'in_transit';
  // Quantium Solutions' receipt at the delivery branch, as Take Send relays it and providers read it: the last leg,
  // not the first handover.
  if (/^shipment received at (?:the )?delivery branch$/.test(text)) return 'in_transit';
  // Magyar Posta's posting, "A küldeményt a feladótól átvettük", as providers word it in English.
  if (/^(?:the )?shipment has been received from the sender$/.test(text)) return 'accepted';
  // Poczta Polska's one-word statuses, which Yanwen relays in Polish beside their English: the
  // sender's data, the posting, transport, the delivery round and the delivery.
  if (Object.hasOwn(POCZTA_POLSKA_WORDS, text)) return POCZTA_POLSKA_WORDS[text];
  // Correos's customs record of an item from abroad, made from the origin post's data before the item reaches Spain,
  // in its pre-admission phase, as providers relay it in Spanish or English: information only, whatever the customs
  // and the arrival it names.
  if (/^(?:pre admision, )?(?:generado envio aduanero[,.] )?se ha recibido la informacion del envio por parte del operador postal de origen,? aunque el envio todavia no ha (?:tenido llegada|llegado) a espana$|^shipment information has been received from the postal operator at the point of origin,? although the shipment has not yet arrived in spain$/.test(text)) return 'registered';
  // Every rule below reads only what happened, never a delivery still to come.
  const reported = deliveryForecastRemainder(text);
  if (reported !== undefined) return reported ? trackingLanguageStage(reported) : undefined;
  if (PRE_SHIPMENT.test(text)) return 'registered';
  // A waybill or label generated is registration, unless the rest of the scan
  // reports more: "Waybill generated, departed facility" is in transit. Postal Ninja opens Melhor Envio's label row
  // with "Added to the system.".
  const label = text.replace(/^added to (?:the )?system\. /, '');
  const paperwork = WAYBILL_CREATED.exec(label);
  if (paperwork) {
    const rest = label.slice(paperwork[0].length).replace(/^[\s,;:.!?]+/, '');
    return (rest && !SENDER_READY.test(rest) ? trackingLanguageStage(rest) : undefined) ?? 'registered';
  }

  // Specific negatives, future steps and handoffs precede broad delivery words.
  const comingBack = englishReturnStage(text);
  if (comingBack) return comingBack;
  if (returnUnderWay(text)) return 'exception';
  // BUFFALO's depot taking back a parcel its local courier gave up on ("Returned to BUFFALO warehouse[JHBDC]"), as
  // a provider relays it beside the courier's failed delivery: no round goes on, and the parcel waits at BUFFALO.
  if (/^returned to buffalo warehouse\[[a-z]{2,10}\]$/.test(text)) return 'exception';
  // Spanish and Portuguese returns still under way, announced or negated.
  if (/\b(?:en|em) (?:proceso de |processo de )?devolu(?:cion|cao)\b|^devolu(?:cion|cao)$|\bdevolu(?:cion|cao) (?:en curso|em curso|iniciada|solicitada|en transito|em transito)\b|\b(?:devolu(?:cion|cao)|retorno) (?:al|ao|a la|a) (?:remitente|remetente|origen|origem)\b(?! (?:completad|finalizad|concluid|entregad|entregue|realizad|efectuad|efetuad))|\ben camino (?:de vuelta |de regreso )?(?:al|hacia el) remitente\b|\b(?:a caminho (?:de volta )?(?:do|ao)|em transito para o) remetente\b|\b(?:siendo|sendo|a ser) (?:(?:devuelt|devolvid)[oa]s?|entregad[oa]s? al remitente|entregues? ao remetente)\b|\b(?:no|nao) (?:(?:ha|han|se|fue|foi|foram|sido|ser|sera|puede|pode|pudo|podido|todavia|aun|ainda|ya|ja) )*(?:(?:devuelt|devolvid)[oa]s?|entregad[oa]s? al remitente|entregues? ao remetente)\b|\b(?:sera|seran|serao|va a ser|vai ser|puede ser|pode ser|debe ser|deve ser|devera ser) (?:(?:pronto|proximamente|en breve|em breve|brevemente) )?(?:(?:devuelt|devolvid)[oa]s?|entregad[oa]s? al remitente|entregues? ao remetente)\b|\bse (?:le )?devolvera\b/.test(text)) return 'exception';
  if (RETURN_COMPLETED.test(text) || /\breturn (?:was |has been )?(?:successfully )?(?:handed (?:over|back)|delivered) to (?:the )?(?:sender|shipper)\b/.test(text)) return 'returned';
  if (/returned to (?:the )?sender|retour(?:ne)? a l'expediteur|zuruck an (?:den )?absender|an (?:den )?absender zuruck|retour a l'expediteur|reso al mittente|^resa al mittente$|restituit[oa] al mittente|(?<!\bnot )(?<!n't )\bdelivered(?: by (?:the |an? )?agent)?,? ?(?:back )?\(?(?:(?:to|at) )?(?:the )?(?:original )?(?:sender|shipper|consignor|seller|merchant|return address)\b(?! (?:warehouse|location|facility|store|shop)\b)/.test(text)) return 'returned';
  if (/^(?:(?:envio|paquete|pedido|objeto|encomenda|pacote|remessa) )?(?:devuelt|devolvid)[oa]$|\b(?:devuelt|devolvid|retornad)[oa]s? (?:al|ao|a la|a) (?:remitente|remetente|origen|origem)\b|\bentregad[oa]s? al? remitente\b|\bentregues? ao remetente\b|\bdevolu(?:cion|cao) (?:(?:al|ao|a la|a) (?:remitente|remetente|origen|origem) )?(?:completad|finalizad|concluid|entregad|entregue|realizad|efectuad|efetuad)/.test(text)) return 'returned';
  // A new attempt announced on its own reschedules the round; with the reason
  // the last one failed ("No payment, new delivery attempt") it stays a failed attempt.
  if (/^(?:a )?(?:new|next|another|further) (?:delivery )?attempt\b/.test(text)
    && !/\b(?:not|unable|fail(?:ed|ure)?|unsuccessful|missed|absent|closed|refused|nobody|no one)\b|n't\b/.test(text)) return 'in_transit';
  // La Poste's round put off for its own reasons, as consolidators relay it ("Votre envoi n'a pas pu être distribué ce jour
  // [en raison d'une situation indépendante de notre volonté]. Il sera remis en distribution au plus tôt.", PB1 in La Poste's
  // map): a delay, not an attempt at the door. Some relays drop the apostrophes.
  if (/\bn'?a pas pu etre distribue ce jour(?: en raison d'?une situation independante de notre volonte)?\. il sera remis en distribution au plus tot\b/.test(text)) return 'in_transit';
  // A collection from the sender that failed, whatever its reason ("Pickup failed: parcel not ready", "Collection attempted -
  // customer not available"): the parcel is still with its sender. One the recipient could not make, at a pickup point or
  // worded as theirs, and one that ends the order are left out.
  if (/^(?:shipment |parcel )?(?:(?:pick ?up|collection)(?: attempt)? (?:was )?(?:failed|failure|unsuccessful|attempted)|failed (?:pick ?up|collection)(?: attempt)?)(?=$|[\s:;,([])(?!.*\b(?:cancel|damage|lost|(?:collection|pick ?up|access|service|relay) point|parcel ?shop|post office|locker|pin\b|recipient|consignee|addressee|(?:did not|didn't) (?:collect|pick)))/.test(text)) return 'registered';
  // DHL's import its customs stopped, in the minute of the origin post's "Stop item import": no round went out, and the parcel
  // leaves the country again.
  if (/\bcannot be delivered in the destination country\b|\bk(?:ann|onnte) nicht im zielland\b[^.]*\bzugestellt werden\b/.test(text)) return 'exception';
  // The parcel's loss as the reason the delivery failed ("Your shipment delivery attempt failed [Parcel lost]"): no round
  // follows it.
  if (/\bdelivery (?:attempt )?failed ?\W*(?:parcel|package|shipment) (?:is |was )?lost\W*$/.test(text)) return 'exception';
  if (/not (?:yet )?delivered|(?:\bnot|n't) been delivered\b(?! to (?!(?:the |its |your |this )?(?:recipient|addressee|consignee|customer|receiver|you|address|home|door)\b)| by (?:the )?(?:sender|shipper|seller|merchant)\b)|\b(?:have|has|had) not been able to deliver\b|\bun ?delivered\b|undelivered|notdelivered|(?:could not|couldn't)(?! (?:send|e ?mail|text|notify|inform|tell) (?:you|(?:a |the |your )?(?:notification|message|e ?mail|sms|text))\b).*deliver|\bfailed to be delivered\b|\bdelivered to [^.;,]*\bfailure$|\bcan(?: ?not|'t) be delivered\b|unable to deliver|delivery (?:attempt|failed)|\bdelivery (?:was |is )?(?:not possible|impossible)\b|non livre|n'(?:a|avons) (?:pas )?pu.*(?:remis|remettre)|\bn'?a pas pu etre (?:distribue|livre)|\bne (?:peut|pourra|pourrait|pouvait) (?:pas )?etre (?:distribue|livre)|livraison (?:impossible|echouee)|\bechec (?:de (?:la )?)?livraison|tentative de livraison|nicht (?!(?:anwesend|da|zu ?hause|angetroffen|erreich(?:t|bar))\b[^.]*\b(?:nachbar|ersatzempfanger))(?:(?!(?:-|wurde) )(?:[\w-]+|\/) ){0,6}zugestellt|zustellung.*(?:fehlgeschlagen|nicht moglich)|zustellversuch|\bnon (?:(?:e|sono|stat[oaie]|ancora|mai|puo|possono|potra|potranno|potuto|potrebbe|essere|al|momento|oggi) )*consegnat[oaie]\b(?! al mittente)|\bmancata consegna\b|non e stato possibile (?:consegnare|effettuare la consegna)|consegna (?:fallita|non riuscita)|tentativo di consegna/.test(text)) return 'failed_attempt';
  if (/\bno (?:(?:ha|han|hemos|se|le|lo|la|fue|sido|ser|es|era|pudo|puede|podido|posible|todavia|aun) )*(?:entregad[oa]s?|entregar(?:lo|la|le|se)?|repartid[oa]s?|realizar la entrega|efectuar la entrega)\b|\bsin entregar\b|\b(?:intentamos|hemos intentado|se ha intentado|se intento) (?:entregar|realizar la entrega|efectuar la entrega)\b[^.;]*\b(?:pero|sin exito|no (?:fue|ha sido) posible)\b|\b(?:entrega|reparto) (?:fallid[oa]|imposible|no (?:(?:ha|han|se|fue|sido|ser|pudo|puede|podido) )*(?:realizad[oa]|efectuad[oa]|completad[oa]|posible|conseguid[oa]))\b|\bimposible (?:entregar|realizar la entrega|efectuar la entrega)\b|\bfallo (?:en la|de) entrega\b|\bintento fallido\b|\bintento de (?:entrega|reparto)\b(?! (?:programad|previst|para (?:hoy|manana|el)|manana|hoy))|\bnao (?:(?:foi|foram|ser|sera|pode|podemos|conseguimos|conseguiu|se|possivel|e|ainda|tem sido|esta|estava) )*(?:entregues?|entregar|efetuar a entrega|efectuar a entrega|realizar a entrega)\b|\bentrega (?:falhada|sem sucesso|impossivel|nao (?:(?:foi|pode|ser|sera|tem sido) )*(?:efetuada|efectuada|realizada|conseguida|concretizada|possivel))\b|\bfalha (?:na|de) entrega\b|\btentativa (?:de entrega|sem sucesso)\b(?! (?:agendada|prevista|programada|para (?:hoje|amanha)|amanha|hoje))|\bcarteiro nao atendido\b/.test(text)) return 'failed_attempt';
  // A recipient the round could not reach, as a provider relays a destination post's "Recipent uncontactable" (its
  // spelling) after the post received the item.
  if (/^(?:the )?(?:recipi?ent|addressee|consignee|receiver) (?:(?:is|was) )?(?:uncontactable|unreachable|not contactable|could not be (?:contacted|reached))$/.test(text)) return 'failed_attempt';
  // A last mile's case for a round that failed, with the reason: the courier did not find, reach or get to the recipient or the
  // address ("Case Fail,Unable to find recipient"). A refusal, a wrong address and damage are read by their own words below.
  if (/^case fail, ?(?:unable to (?:find|locate|reach|contact|access|enter) (?:the )?(?:recipient|addressee|consignee|receiver|customer|address|premises|building|property)|(?:the )?(?:recipient|addressee|consignee|receiver|customer|address) (?:(?:is|was|could) )?not (?:be )?(?:found|located|reached|contacted))$/.test(text)) return 'failed_attempt';
  // Missed rounds worded around the attempt, made or tried ("Delivery of the shipment has been attempted", as
  // a provider relays Bring), the card a missed round leaves, the absent recipient or a closed business, or its goods
  // receipt ("Information - Goods receipt dept. closed", as a provider relays Dachser's in English). A scheduled attempt
  // is not a missed one, nor is a sender pickup.
  if (!/\bpick ?up (?:attempt|was attempted|unsuccessful|failed)|attempted (?:to )?pick ?up/.test(text)
    && /(?:attempted|tried) to deliver|\bdelivery(?: of (?:the |your |this )?(?:shipment|parcel|package|item|consignment))? (?:has been|had been|was) attempted\b|\bcard(?:ed| left)\b|\bwe(?: have|'ve)? missed (?:you|each other)\b(?![^.;!?]*\bready for (?:pick ?up|collection)\b)|\battempted delivery\b(?! (?:is )?(?:scheduled|planned|expected|tomorrow|will)\b)|unsuccessful delivery|delivery (?:was )?(?:un|not )successful|unable to complete (?:the |your |this )?delivery|(?<!\bif (?:the |your )?)\b(?:recipient|addressee|consignee|customer|receiver|user)(?: was| is)? (?:not (?:at home|home|available|present)|unavailable|absent)\b|absence of (?:the )?(?:recipient|addressee|consignee)|\bbusiness (?:was |is )?closed\b|\bpremises (?:(?:was|were) )?closed\b|\bgoods (?:receipt|receiving|reception)(?: (?:dept\.?|department|area))? (?:was |is )?closed\b|destinataire absent|(?<!\ben cas d')\babsence du destinataire|(?:entreprise|societe) (?:etait |est )?fermee?\b|nicht angetroffen|(?:firma|betrieb|geschaft) (?:war |ist )?geschlossen|destinatario assente|(?:attivita|azienda|ditta) (?:era |e )?chiusa/.test(text)) return 'failed_attempt';
  // The same in Spanish and Portuguese ("Ausente"), where "recogida" and
  // "recolha" name the sender pickup and "si"/"caso" make absence a condition.
  if (!/\bintento de recogida\b|\brecogida (?:fallida|no realizada|no efectuada)\b|\btentativa de (?:recolha|coleta)\b|\b(?:recolha|coleta) (?:falhada|sem sucesso|nao (?:realizada|efetuada|efectuada))\b/.test(text)
    && !/\b(?:si|caso)\b[^.;:]*\b(?:ausen|nadie|ninguem|cerrad|fechad|no (?:esta|se encuentra)|nao (?:esta|se encontra))|\bse (?:o |a )?(?:destinatari[oa] |cliente )?(?:estiver|for|nao estiver)\b/.test(text)
    && /\bausen(?:te|tes|cia)\b|\b(?:destinatari[oa]|cliente|consignatari[oa]) (?:no (?:esta|estaba|se encuentra|se encontraba|disponible|presente)|nao (?:esta|estava|se encontra|se encontrava|disponivel|presente))\b|\bnadie en (?:casa|el domicilio)\b|\bninguem em casa\b|\b(?:establecimiento|negocio|empresa|comercio|tienda|local comercial) (?:esta |estaba |se encontraba )?cerrad[oa]\b|\b(?:estabelecimento|empresa|loja|comercio|negocio) (?:esta |estava |se encontrava )?fechad[oa]\b/.test(text)) return 'failed_attempt';
  // A hold the recipient asked for is a delivery choice, not a problem: the parcel
  // waits for its new date, or at the counter when the scan names one.
  if (RECIPIENT_HOLD.test(text)) return COUNTER.test(text) ? 'ready_for_pickup' : 'in_transit';
  // So is a new delivery date someone asked for, even under FedEx's "Delivery exception".
  if (/\ba request was made to change (?:this|the|your) delivery date\b/.test(text)) return 'in_transit';
  // And a delivery to a parcel shop the recipient asked for, as Evri acknowledges it and as its
  // tracking point names the request.
  if (SHOP_REQUEST.test(text)) return 'in_transit';
  // A change to the delivery details, relayed as just that (Cainiao's notice once the
  // local carrier has the parcel), moves no parcel back before transit.
  if (/^(?:the )?delivery (?:details|information) (?:(?:has|have) been |were |was )?updated$/.test(text)) return 'in_transit';
  // A local carrier's scan relayed as only "Package shipment", after its facility arrival.
  if (/^(?:package|parcel) shipment$/.test(text)) return 'in_transit';
  // Carrier-reported problems that are neither a missed attempt nor a return.
  if (text.split(/[.;!?](?=\s|$)/).some((sentence) => PICKUP_PLACE_CLOSED.test(sentence) && !PLACE_CONDITION.test(sentence))) return 'exception';
  if (/\b(?:damaged|broken in transit)\b|endommag|avarie|deterior|beschadigt|danneggiat|danad[oa]|danificad|uszkodzon/.test(text)) return 'exception';
  if (/\b(?:parcel|package|shipment|item) (?:has been|was|is) lost\b|^(?:the |your )?(?:parcel|package|shipment|item) (?:has gone|went|was|is) missing\.?$|\blost (?:in transit|package|parcel|shipment)?\b|colis perdu|envoi perdu|\begare(?:e|s|es)?\b|verloren|verlust der sendung|smarrit|(?:paquete|envio) perdid|extraviad|zagubion|zaginion/.test(text)) return 'exception';
  if (/refused by (?:the )?(?:recipient|consignee)|\brefused\b|rejected by (?:the )?recipient|refus(?:e|ee)? par le destinataire|refus du destinataire|(?:colis|envoi|pli) refuse|annahme verweigert|verweigert|rifiutat|rechazad|recusad|odmowa przyjecia|odmowiono przyjecia/.test(text)) return 'exception';
  if (/address (?:is )?(?:incomplete|incorrect|invalid|insufficient|unknown)|(?:incorrect|incomplete|insufficient|wrong|invalid|non[- ]?existent) addres|(?:updated|correct(?:ed)?|complete) (?:delivery )?address (?:is )?(?:required|needed)|address(?:ee)? (?:unknown|cannot be located)|recipient unknown|adresse (?:incorrecte|incomplete|erronee|invalide|inconnue)|destinataire inconnu|(?:adresse|anschrift) (?:unvollstandig|falsch|unbekannt)|empfanger unbekannt|indirizzo (?:errato|incompleto|insufficiente|sconosciuto)|destinatario sconosciuto|direccion (?:incorrecta|incompleta|erronea|desconocida)|destinatario desconocido|endereco (?:incorreto|incompleto|errado|desconhecido)|destinatario desconhecido|adres (?:niepelny|nieprawidlowy|bledny)|nieznany adresat/.test(text)) return 'exception';
  if (CUSTOMS_PROBLEM_ENDED.test(text)) return 'in_transit';
  // A customs problem is an exception; a customs hold is customs at work.
  if (/customs (?:issue|problem)|probleme de douane|zollproblem|problema doganale|problema de aduana|problema (?:alfandegario|na alfandega)|problem celny/.test(text)) return 'exception';
  // So is a refusal: the parcel will not be delivered, and goes back once customs allows it.
  if (CUSTOMS_REFUSED.test(text)) return 'exception';
  // So are import charges the recipient still owes: customs keeps the parcel until they are paid.
  if (CUSTOMS_HOLD.test(text) || DUTIES_DUE.test(text)) return 'customs';
  // A customs agent's step relayed under its name ("Customs agent: ready for pickup"): the parcel
  // waits for the agent at the airport, not for the recipient.
  if (/^customs (?:agent|broker)\s*:\s*ready (?:for|to be) (?:pick ?up|picked up|collect)/.test(text)) return 'customs';
  if (/(?:shipment|parcel|package) (?:is )?(?:held|blocked|on hold)|held pending|awaiting (?:your )?instructions|action required|(?:colis|envoi|pli) (?:bloque|retenu)|en attente d'instructions|action requise|sendung (?:blockiert|zuruckgehalten|angehalten)|wartet auf anweisungen|handlung erforderlich|spedizione (?:bloccata|trattenuta)|in attesa di istruzioni|envio (?:bloqueado|retenido)|en espera de instrucciones|accion requerida|encomenda (?:bloqueada|retida)|aguarda instrucoes|acao necessaria|przesylka (?:zatrzymana|wstrzymana)|oczekuje na instrukcje/.test(text)) return 'exception';
  // CTT Express's incident of a local holiday, "Incidencia en el reparto: Envío demorado por festivo local", as providers
  // relay it: the new round follows by itself, so the parcel is on its way.
  if (/\benvio demorado por festivo\b/.test(text)) return 'in_transit';
  if (/\bincident\b|\banomal(?:y|ie|ia)\b|delivery exception|shipment exception|irregularit|unregelmassigkeit|storung|vorfall|inconveniente|incidencia|nieprawidlowosc/.test(text)) return 'exception';
  // Carriers' own codes file a cancellation as an exception (17TRACK's
  // Exception_Cancel, Delhivery, Ninja Van, FedEx): it will not be delivered.
  if (CANCELLED.test(text)) return 'exception';
  // So is a forwarder's order cancelled and refunded, with the Chinese its tracker echoes ("Order cancellation. Refunded
  // (中文:订单取消。已退款)"), as a provider relays it for a Juxi Express parcel: the line will not carry the parcel on.
  if (/^order cancell?ation(?:[.,;]? ?refunded)?\.?(?: ?[(（]中文[:：][^()（）]*[)）])?$/u.test(text)) return 'exception';

  // Sender data, not the parcel: "Shipment recorded by sender (data delivered)".
  if (/\b(?:data|information|details) delivered\b|\bdaten (?:ubermittelt|erhalten)|donnees (?:transmises|recues)/.test(text)) return 'registered';
  // The same in Russian and Ukrainian, ahead of the customs words a shop's declaration data carries.
  if (CYRILLIC_DATA_RECEIVED.test(text)) return 'registered';
  // The same in Spanish and Portuguese, and DHL's Spanish "Datos del envío recibidos" as Track123 relays it.
  if (/\b(?:datos|informacion|dados|informacao|informacoes) (?:del envio |do envio |da encomenda )?(?:entregad[oa]s?|entregues?)\b|^datos del envio recibidos$/.test(text)) return 'registered';
  // Left with the carrier by the sender, as any drop-off: Correos's "Depositado para admisión", a parcel in a CityPaq
  // locker or at a point, which its office admits later. The wait for an admission alone is the sender's data.
  if (/\b(?:depositad[oa]|entregad[oa]|dejad[oa])\b(?: [\w']+){0,8}? para (?:su )?admision\b|\b(?:deposited|dropped off)\b(?: [\w']+){0,8}? for (?:admission|acceptance)\b/.test(text)
    && !/\b(?:no|not|pendiente|pending)\b/.test(text)) return 'accepted';
  if (/\bpara (?:su )?(?:admision|admissao)\b|\b(?:deposited|dropped off)\b(?: [\w']+){0,8}? for (?:admission|acceptance)\b/.test(text)) return 'registered';
  // The sender's label made, the parcel not handed over yet: Allegro One's "Przesyłka została przygotowana przez nadawcę"
  // as providers translate it.
  if (/^the (?:package|parcel|shipment) (?:has been|was) prepared by the sender\.?$/.test(text)) return 'registered';
  // Kazpost's acceptance of the item for sending ("Принято почтовое отправление для отправки") in a provider's machine
  // translation.
  if (/^adopted (?:mailing|postal item|item) (?:to|for) send(?:ing)?\.?$/.test(text)) return 'accepted';
  // The recipient collecting the parcel ends the delivery, ahead of the drop-off
  // at the pickup point the scan may also name; the courier's or the sender's
  // collection is an acceptance below.
  if (RECIPIENT_COLLECTED.test(text) && !COLLECTION_PENDING.test(text) && !COLLECTED_BY_CARRIER.test(text)) return 'delivered';
  // So is Hermes Germany's collection at the ParcelShop it names, in German and as providers relay it in English: its
  // driver's, from the sender's drop-off, is "von Hermes", or goes on its way.
  if (/^(?:die sendung|das gepack) wurde im hermes paketshop\b(?!.* (?:durch|nicht) ).*\berfolgreich abgeholt$|^the (?:shipment|package|luggage) was successfully picked up at the hermes (?:parcel ?shop|paketshop)\b(?!.*\b(?:on (?:its|the) way|in transit)\b)/.test(text)
    && !COLLECTION_PENDING.test(text) && !COLLECTED_BY_CARRIER.test(text)) return 'delivered';
  // The recipient handed the parcel at the pickup point, the whole scan: "Delivered to customer at pick up point".
  if (DELIVERED_AT_POINT.test(text)) return 'delivered';
  // "Delivered to" a pickup point or an intermediary is not delivery to the
  // recipient; a parcel already waiting at its pickup point outranks the
  // "sera remis" (will be handed over) that follows in La Poste's sentence.
  // The recipient told, or not told because the text or email failed, that the parcel waits at a relay point: either
  // way it waits there, as DPD France's own map reads "… de la disponibilité de son colis dans le relais Pickup".
  if (/\bdisponibili?te de (?:son|votre|leur) colis (?:en |au |dans (?:le |un |votre )?)(?:point (?:de )?retrait|point relais|relais|consigne|locker|bureau de poste)\b/.test(text)) return 'ready_for_pickup';
  // One already collected there is delivered: "Delivered to locker, collected", "Consegnata al locker e ritirata".
  const collected = COLLECTED_THERE.test(text);
  if (!collected && /delivered (?:by (?:the |a |our )?(?:courier|driver) |(?:the|your) (?:shipment|parcel|package|item) )?(?:to|at|in(?:to)?) (?:(?:the |a |your )?locker\b|[^.;,]*?(?:pick ?up (?:point|location)|pudo\b|parcel ?shop|access ?point|packstation|parcel ?locker|relay point|service ?point|collection point|retrieval point))|livre (?:au|en|dans (?:le|un|votre)) (?:point (?:de )?retrait|point de collecte|point relais|relais|consigne|locker)|(?:est|colis|envoi) disponible (?:dans|au|en) (?:votre |le |un )?(?:point (?:de )?retrait|point de collecte|point relais|relais|consigne|bureau de poste)/.test(text)) return 'ready_for_pickup';
  // The same in Italian ("Spedizione consegnata al parcel shop") and German ("Das Paket wurde im Paketshop zugestellt").
  if (!collected && /\bconsegnat[oa] (?:al|a|in|nel|presso) (?:il |un |lo )?(?:parcel ?(?:shop|box|locker)|punto (?:di )?ritiro|punto poste|locker|(?:brt\W{0,3})?fermopoint|access ?point|pudo)\b|\b(?:in|im|an|am) (?:(?:der|die|den|dem|das|eine[mnr]?|ihre[mnr]?) )?(?:[\w-]+ )?(?:packstation|paketshop|parcel ?shop|paketstation|abholstation|postfiliale) zugestellt\b/.test(text)) return 'ready_for_pickup';
  // DPD Slovakia's English scan for the parcel left at the shop the recipient collects it from, the whole scan:
  // "Delivery to parcelshop".
  if (/^deliver(?:y|ed) (?:to|at|in(?:to)?) (?:the |a |your )?(?:dpd )?(?:pick ?up )?parcel ?shop\.?$/.test(text)) return 'ready_for_pickup';
  // A driver handing the parcel to a pickup shop after an attempt, or the shop
  // taking it over, as DPD words them: "Takeover by Pickup parcel shop".
  if (/\b(?:handed over to|takeover by|taken over by) (?:the |a )?pick ?up parcel ?shop(?![a-z\d])/.test(text)) return 'ready_for_pickup';
  if (!collected && /(?<!\b(?:sera|seran|serao|ser|sea|seja|for|siendo|sendo) )\bentregad[oa]s? (?:en|a|al) (?:el |la |un |una |su |tu )?(?:punto (?:de )?(?:recogida|conveniencia)|punto concertado|pudo|punto (?:pack|celeritas|collectt|nacex|inpost|dpd|gls|seur|mrw|ups|correos)|locker|taquilla|consigna|citypaq|parcel ?(?:shop|box|locker)|buzon inteligente)\b|(?<!\b(?:sera|serao|ser|seja|for|sendo) )\bentregues? (?:no|num|na|numa|em|ao|a) (?:ponto (?:de )?(?:recolha|levantamento|pickup|entrega|conveniencia)|pudo|ponto (?:ctt|dpd|gls|inpost|ups|payshop)|cacifo|locker|parcel ?(?:shop|box|locker)|loja ctt|payshop)\b/.test(text)) return 'ready_for_pickup';
  // USPS's delivery to a mail agent, which it files as delivered ("Delivered to Agent, Left with Individual").
  if (/^delivered to agent,? left with individual\b/.test(text)) return 'delivered';
  if (/delivered to (?:the |a |an |our |another )?(?:local |destination |final |next |onward |interline |connecting |(?:last|final) mile )?(?:carrier|courier|broker|partner(?! (?:shop|store|point|locker|kiosk|outlet))|service provider|last mile (?:supplier|provider|partner)|airline|air carrier|airport|hub|depot|terminal|forwarder|(?:handling )?agent|(?:logistics|transport(?:ation)?|shipping|delivery|courier) (?:company|provider|partner|agent|service)|sorting (?:center|centre|facility)|(?:processing |distribution |transit |delivery |logistics )?(?:center|centre|facility)|post office(?! box)|postal (?:operator|service|office|agent)|destination country)\b|delivered to (?:the )?(?:\w+ )?(?:post|poste|posta)\b(?! box| office box)|delivered to (?:dhl|dpd|gls|ups|fedex|usps|tnt|hermes|evri|colissimo|chronopost|quickpac|planzer|(?:brt|bartolini|sda)(?!\W{0,3}(?:fermopoint|point|pudo|locker)))\b|handed (?:over )?to (?:the |a |an |our )?(?:local |last mile )?delivery partner|handed (?:over )?to (?:the |an )?(?:airline|air carrier)s?\b|en cours de livraison (?:au|en|vers (?:le|un|votre)) (?:point (?:de )?retrait|point relais|relais|consigne)|livre au transporteur|remis au transporteur local|an den lokalen zusteller ubergeben|consegnat[oa] (?:al (?:corriere|vettore|trasportatore)|a (?:brt|bartolini|sda|gls|dhl|dpd|ups|tnt|fedex|poste italiane)\b(?!\W{0,3}(?:fermopoint|point|pudo|locker|(?:service|access|parcel|pick) ?\w{2,5}\b)))/.test(text)) return 'in_transit';
  // A hand-over to the last-mile partner's regional centre, as 4PX relays iMile's: "Shipment delivered to iMile RDC or
  // lastmile vendor".
  if (/delivered to (?:the |a |an |our )?(?:[\w-]+ )?(?:rdc|regional distribution cent(?:er|re)|last[ -]?mile (?:vendor|carrier|courier|partner|provider|agent))\b/.test(text)) return 'in_transit';
  // Received at the terminal or depot that delivers it, as a last mile words its first scan: the parcel has come that
  // far, no carrier is accepting it.
  if (/\breceived at (?:the |our )?delivery (?:terminal|depot|hub|station|cent(?:er|re))s?\b/.test(text)) return 'in_transit';
  // Correos in English: the office that delivers taking the parcel in ("Alta en la unidad de reparto"), before its round.
  // And the parcel on its way there.
  if (/\b(?:the shipment has entered|your shipment is being sent to) the unit responsible for its delivery\b/.test(text)) return 'in_transit';
  // Mondial Relay in English: the locker's countdown, as its own map reads "jours restants pour retirer le colis en Locker".
  if (/\b\d{1,2} days? left to pick up the parcel from the locker\b/.test(text)) return 'ready_for_pickup';
  // GLS: the locker had no room, so the parcel goes to a ParcelShop, as GLS Germany's map reads it.
  if (/\bfailed locker booking: redirection to (?:the )?parcel ?shop\b/.test(text)) return 'in_transit';
  // Shadowfax's bag scan at a delivery centre ("Mumbai DC") or another of its facilities, named by town and code,
  // before the parcel's own scan there, as Ship24 relays it without Shadowfax's "In Transit:" milestone, which its own
  // map reads.
  if (/^bag containing (?:your|the) (?:shipment|parcel|package) is received at [a-z][\w .'()-]{0,60}$/.test(text)) return 'in_transit';
  // A hand-over to a warehouse on the way, as JCEX words its partner's depot: "Delivered to warehouse, waiting to be
  // scanned". A warehouse of the recipient's is a delivery.
  if (/delivered to (?:the |a |an |our )?(?:(?:origin|overseas|transit|destination|local|sorting) )?warehouse\b(?! of\b)/.test(text)) return 'in_transit';
  // A warehouse on the way taking the parcel in, the whole scan, as a provider relays a US shipping partner's "Received
  // at warehouse" beside USPS's arrival at that partner, after the partner's own receipt. A relayed "Received in
  // warehouse" or "Package received at warehouse" is a line's first scan, which providers read as its acceptance.
  if (/^received at (?:the )?warehouse$/.test(text)) return 'in_transit';
  if (/(?<!\b(?:sera|seran|ser|sea|for) )\bentregad[oa]s? (?:(?:el|su|tu) (?:paquete|envio|pedido|bulto) )?(?:a|al|en) (?:el |la |un |una |nuestr[oa] )?(?:transportista|agencia (?:de )?(?:transporte|colaboradora|destino|origen)|operador(?: postal| logistico)?|mensajer(?:o|ia)|courier|empresa de (?:transporte|mensajeria|paqueteria|ultima milla)|compania (?:aerea|de transporte)|aerolinea|distribuidora?|centro (?:de )?(?:clasificacion|distribucion|tratamiento|logistico|operaciones)|almacen|delegacion|plataforma|hub|correos|seur|mrw|nacex|tipsa|ctt|gls|dhl|dpd|ups|fedex|tnt|envialia|zeleris|paack|celeritas|inpost)\b|\bentregad[oa] por (?:el remitente|la aerolinea|aerolinea)\b|(?<!\b(?:sera|serao|ser|seja|for) )\bentregues? (?:(?:a|o) (?:encomenda|envio|objeto) )?(?:a|ao|aos|as|na|no|nos|em) (?:transportadora|transportador|operador(?: postal| logistico)?|parceiro|companhia aerea|centro (?:de )?(?:distribuicao|tratamento|triagem|operacional|logistico)|armazem|plataforma|hub|ctt|correios|dpd|gls|dhl|ups|fedex|tnt|seur|mrw|nacex|tipsa|inpost)\b|\bentregue pelo remetente\b/.test(text)) return 'in_transit';
  // A forwarder naming the last-mile carrier it handed the parcel to, and that carrier's number:
  // "LM Carrier: [DHL] , LM Tracking No.: [1234567890]".
  if (/^lm carrier ?: ?\[[^[\]]{1,60}\] ?, ?lm tracking no\.? ?: ?\[[a-z0-9]{4,40}\]$/.test(text)) return 'in_transit';
  // Cleared to leave the country of origin, whoever then carries it on.
  if (/\bready to leave (?:the )?foreign territory\b/.test(text)) return 'in_transit';
  // The destination's cargo terminal done with a post line's parcel after its import clearance, as Ship24 relays
  // TopYou's line: "Cargo handling completed, awaiting final delivery".
  if (/^cargo handling completed(?:, awaiting final delivery)?\.?$/.test(text)) return 'in_transit';
  // YunExpress's export declaration in China, read as its own map reads it wherever a provider relays it: the
  // parcel goes on its way, held by no customs, as the release that follows reads.
  if (/^the country of origin commences customs declaration\.?$/.test(text)) return 'in_transit';
  // The hub row many forwarders' tracking platform writes, as a provider relays one: "The shipment is being transshipped via the hub".
  if (/^(?:the )?(?:shipment|parcel|package) is being trans-?s?hipped (?:via|through|at) (?:the |a )?hub\.?$/.test(text)) return 'in_transit';
  // So is an export clearance or declaration started or under way, a routine step before the flight: "Export
  // customs clearance started", "出口报关中". Customs holding, inspecting or detaining the parcel there still counts.
  if (EXPORT_CLEARANCE_UNDER_WAY.test(text) && !EXPORT_HOLD.test(text)) return 'in_transit';
  // A carrier taking the parcel over, as Colis Privé words it: "Your package is taken care of by Colis Privé".
  if (/^(?:your |the )?(?:package|parcel|shipment) (?:is|has been|was) taken care of by\b/.test(text)) return 'in_transit';
  // A hand-over still to come to the delivery driver is not one to the carrier.
  if (/will (?:shortly |soon )?be handed(?! over to (?:your |the |a )?(?:delivery )?(?:driver|courier)\b)|bientot.*(?:confie|remis)|prochainement.*remis|wird.*(?:kurze|bald).*ubergeben|sara.*(?:breve|presto).*affidat/.test(text)) return 'registered';
  // A parcel on its way to the carrier from abroad is in transit, as CTT Express words its 3900:
  // "En tránsito internacional. Pendiente de recepción en CTT Express", in English as providers translate it.
  if (/\b(?:en transito internacional|in international transit)\b[^;]*\b(?:pendiente de (?:recepcion|admision|entrada)|awaiting (?:receipt|entry))\b/.test(text)) return 'in_transit';
  // SEUR's parcel still on its way to the destination's facility, filed under its delay group (LI511, which SEUR's own map
  // reads in transit), as providers relay it with the group or translate it: "EN DEMORA - El envío está pendiente de llegar a
  // destino.", "The shipment is pending to reach its destination".
  if (/^en demora el envio esta pendiente de llegar a destino\b|^the shipment is pending to reach its destination$/.test(text)) return 'in_transit';
  // The sender still has to hand the parcel over: "Pendiente de entregar a TIPSA", "Pendiente de entrada en red",
  // and CTT's "Aguarda entrada nos CTT" and CTT Express's "Pendiente de recepción en CTT Express" as providers
  // translate them, "Waiting for entry at CTT" and "Awaiting receipt at CTT Express".
  if (/\bpendiente de (?:entregar|entrega|recepcion|admision|recibir) (?:a|al|en|por) (?:la |el )?(?:agencia|transportista|operador|correos|seur|mrw|nacex|tipsa|ctt|gls|dhl|dpd|ups|fedex|envialia|zeleris|paack|inpost|celeritas)\b|\bpendiente de (?:recepcion|admision)\b|\bpendiente de entrada en (?:la )?red\b|\baguarda entrada\b|\bpendente de (?:rececao|recepcao|entrada)\b|\b(?:waiting|awaiting) (?:for )?(?:entry|receipt) at (?:the )?ctt\b/.test(text)) return 'registered';
  if (/or awaiting processing|ou en attente de traitement|oder wartet auf.*bearbeitung|o in attesa di elaborazione/.test(text)) return 'registered';
  // USPS's "Shipment Received, Package Acceptance Pending": USPS has the item before its acceptance scan, as USPS's map reads it.
  if (/^shipment received,? package acceptance pending\b/.test(text)) return 'accepted';
  // Its receipt of an item at a counter or a self-service kiosk, whose sentence calls it electronic: USPS has the item, as its map reads it.
  // "USPS in possession of item" is left unread: under a forwarder's scans it is a hand-over on the way.
  if (/^usps electronic receipt of item for mailing\b/.test(text)) return 'accepted';
  // SEKO's OmniParcel "Tracking number allocated & order ready", created but not dispatched, as SEKO's map reads it;
  // a provider relays it without the ampersand. NZ Post's "Tracking number allocated to parcel", as its own map reads
  // it, and the same notice as a sentence: "The sender has allocated a tracking number to your parcel.".
  if (/^tracking number allocated(?:,? (?:& |and )?order ready| to (?:the |your )?parcel)?\.?$/.test(text)) return 'registered';
  if (/^the sender has allocated a tracking number to (?:the |your )?parcel\.?$/.test(text)) return 'registered';
  if (/will be transported|\barrange (?:a )?(?:truck|train|rail|road) transfer\b|sera (?:transporte|achemine)|wird.*transportiert|sara trasportat/.test(text)) return 'in_transit';
  // "Available for pickup shortly", its German "In Kürze in Filiale abholbereit", "Ready for pickup next business day" and
  // "Vsl. am nächsten Werktag in Filiale abholbereit", as DHL words them, and La Poste's "il sera mis à disposition dans votre
  // point de retrait": the parcel is on its way to the outlet, not waiting there yet.
  if (/will (?:soon |shortly )?be available|\bavailable for (?:pick ?up|collection) (?:shortly|soon)\b|\b(?:in kurze\b|(?:voraussichtlich\w*|vsl\.) )[^.]*\b(?:abholbereit|zur abholung bereit)\b|\bready for (?:pick ?up|collection) (?:on )?(?:the )?next (?:business|working) day\b|sera disponible|(?:sera|va etre|doit etre) (?:distribue|remis|mis en (?:livraison|distribution)|mise? a disposition (?:au|en|dans|a)\b.*(?:point (?:de )?retrait|relais|consigne|locker|bureau de poste|agence))|wird.*verfugbar|sara disponibile|to be delivered|a livrer|noch zuzustellen|da consegnare|(?:once|when|as soon as) (?:(?:the |your )?(?:shipment|parcel|package|item) is|it(?:'s| is)) out for delivery|\bout for delivery soon\b/.test(text)) return 'in_transit';
  if (/\bestara disponi(?:ble|vel)\b|\b(?:en breve|pronto|proximamente) podr(?:a|as|an) recoger(?:lo|la)?\b|\bpor entregar\b|\bpendiente de (?:entrega|entregar|reparto)\b|\bpendente de entrega\b|\b(?:aguarda|aguardando|a aguardar) (?:a )?entrega\b|^in attesa di consegna(?: secondo i tempi previsti)?$|\bsera (?:enviad|transportad|expedid|encaminhad)[oa]s?\b/.test(text)) return 'in_transit';

  // "Order information has been received and ready for pickup", as SF Express words it: the
  // sender's parcel waits for the courier, not for the recipient.
  if (/\border (?:details|information|info|data) (?:(?:has|have) been |was |were )?received\b(?:[^.;]*)\bready (?:for|to be) (?:pick ?up|picked up|collect)/.test(text)) return 'registered';
  // "Package has been created and is ready for pickup at the shippers location. This is a pre-transit status event code.", as
  // YunExpress relays its American partner's label: the parcel waits at the sender's for the carrier, not for the recipient.
  if (/\bready for (?:pick ?up|collection) at (?:the )?(?:shipper|sender|seller|merchant)['’]?s?['’]? (?:location|premises|address|warehouse)\b|\bthis is a pre-transit status\b/.test(text)) return 'registered';
  // Royal Mail's "Available for Redelivery or Collection": kept at the office for the recipient to collect or book again.
  if (/ready for (?:pick ?up|collection)|ready (?:for you )?to collect|(?:ready to|can(?: now)?) be (?:picked up|collected)\b(?! (?:by|from) (?:the |a |an |our |your )?(?:courier|carrier|driver|sender|shipper|seller|merchant|warehouse)\b)|available for (?:redelivery or )?(?:pick ?up|collection)|(?<!\bnot (?:yet )?)\bavailable (?:at|in|from) (?:the |a |an |your |our )?(?:[\w-]+ )?(?:retrieval point|pick ?up (?:point|location|station)|parcel ?shop|service ?point|access point|collection point|relay point|parcel locker)\b|\bwaiting for you (?:at|in) (?:the |a |an |your )?(?:[\w-]+ )?(?:collection point|pick ?up (?:point|location|station)|parcel ?shop|service ?point|access point|relay point|parcel locker|locker|post office)\b|awaiting (?:customer |recipient |your |for you to )?(?:pick ?up|collection)\b(?! (?:by|from) (?:the |a |an |our |your )?(?:local |destination |last[- ]mile )?(?:courier|carrier|driver|sender|shipper|seller|merchant|warehouse)\b| ?(?:&|and|\+) (?:delivery|dispatch|transport)\b)|\ba?waiting for you to (?:pick (?:it )?up|collect)\b|pret.*(?:retrait|retire)|\bdisponible.*(?:retrait|collecte)|vous attend (?:au|en|dans|chez|a)\b|mise? a disposition (?:au|en|dans|a)\b.*(?:point (?:de )?retrait|relais|consigne|locker|bureau de poste|agence)|jours? restants? pour (?:le )?retirer|abholbereit|zur abholung bereit|pront[oa] per il ritiro|disponibile per il ritiro|(?:deposited|depose|hinterlegt|depositat[oa]).*mypost24/.test(text)) return 'ready_for_pickup';
  if (/(?<!\b(?:no|nao|ya no|ja nao) (?:(?:esta|estara|se encuentra|se encontra|e|era|foi) )?)\bdisponi(?:ble|vel) (?:para (?:su |ser )?(?:recoger|recogida|recogid[oa]|retirar|retiro|retirada|retirad[oa]|levantamento|levantar|levantad[oa]|recolha|recolher)|(?:en|no|na|num|numa|em) (?:el |la |un |una |su |tu |nuestr[oa] )?(?:punto|oficina|tienda|locker|taquilla|consigna|citypaq|parcel ?shop|buzon inteligente|agencia|delegacion|sucursal|ponto|loja|cacifo|estacao|balcao|payshop|posto|unidade))\b|\blist[oa] para (?:su |ser )?(?:recoger|recogida|recogid[oa]|retirar|retiro)\b|\bpront[oa] (?:para|a) (?:ser )?(?:levantamento|levantar|levantad[oa]|recolha|recolher|retirada|retirar)\b|\b(?:ya )?(?:puede|puedes|podra|podras) (?:pasar a )?recoger(?:lo|la)?\b|\b(?:aguarda|aguardando|a aguardar) (?:o |a )?(?:levantamento|retirada)\b|\besperando (?:su|tu) recogida\b|\b(?:pendiente de|esperando|a la espera de) (?:ser )?recogid[oa] por (?:el |la )?destinatari[oa]\b/.test(text)) return 'ready_for_pickup';

  // A customs declaration's data sent ahead of the parcel, as Asendia's summary words it once the parcel is on its master
  // air waybill ("Customs data sent"), and NZ Post's import data received or processed with the parcel on its way, as
  // Post Haste relays it ("Customs Data received – shipment on route to destination country"): paperwork, not customs
  // holding the parcel. Four PX's map leaves NZ Post's rows to the scan before them, a transit scan.
  if (/^(?:electronic )?customs (?:declaration (?:data )?|data |information |info )(?:(?:has|have) been |was |were )?(?:sent|submitted|transmitted)(?: electronically)?(?: to (?:the )?(?:destination |import )?customs)?$|^customs data (?:received|processed) shipment on route to (?:the )?destination country$/.test(text)) return 'in_transit';
  // The sender's data given to a carrier, not the parcel: "Paketinfo an DPD übergeben".
  if (PARCEL_DATA_GIVEN.test(text)) return 'registered';
  // Pre-advice can contain "data delivered", a recipient or a carrier handoff, and comes abbreviated:
  // "Elec Advice recd by carrier".
  if (/label (?:created|printed)|(?:created|generated) a (?:new )?(?:shipment |shipping )?label|etiquette.*(?:cree|imprime)|cree une etiquette|versandetikett.*(?:erstellt|gedruckt)|etikett erstellt|etichetta.*(?:creata|stampata)|\betiqueta (?:de envio )?(?:creada|generada|impresa)\b|creato un'etichetta|elektronisch|electroni(?:c|que|sch)|\belec advice\b|elettronic|pre.?advi[cs]|preannunciat|vorangemeldet|preannonce|data.*entered|donnees.*saisies|daten.*erfasst|dati.*inseriti|\bpre ?(?:registered|registration|registr?ad[oa]s?|registrat[oa]|enregistree?s?)\b|\bprerregistr(?:ad[oa]s?|o)\b|\bvorregistriert\b|\bwstepnie zarejestrowan[aey]\b/.test(text)) return 'registered';
  if (/\border (?:details|information|info|data) (?:(?:has|have) been |was |were )?(?:received|submitted|transmitted)\b|\breceived (?:your |the )?order (?:details|information|data)\b|\b(?:details|informations|donnees) de (?:la |votre )?commande (?:ont ete )?(?:recu|transmis)e?s?\b|\b(?:auftrags|bestell)daten (?:wurden |sind )?(?:erhalten|ubermittelt|eingegangen)\b|\b(?:dati|dettagli) (?:dell'ordine|ordine) (?:sono stati )?ricevuti\b|\b(?:datos|detalles|informacion) del pedido (?:han sido |fueron )?recibid[oa]s?\b|\b(?:dados|detalhes|informacoes?) d[oa] (?:pedido|encomenda) (?:foram )?recebid[oa]s?\b|\bdane zamowienia (?:zostaly )?(?:otrzymane|przyjete)\b|\botrzymano dane zamowienia\b/.test(text)) return 'registered';
  // Paquetexpress's label made through its web services or online ("Documentación En Línea"), with the account that made it
  // after "por", as providers relay it.
  if (/^documentacion (?:de servicios web|en linea)(?: por \S.*)?$/.test(text)) return 'registered';
  // The warehouse's departure on the Hualei platform, whatever tenant writes it: "货物离开操作中心", "已出库,货物离开操作中心".
  if (/^(?:已出库[,，] ?)?货物离开操作中心[。.]?$/.test(text)) return 'in_transit';
  // The first line of the rtb56 trackers and of the Hualei platform's, the parcel's or the goods' electronic data received.
  if (/^(?:快件|货物)电子信息已经?收到/.test(text)) return 'registered';
  // An order made, or its data received, before any carrier has the parcel, as providers relay a Chinese seller's or
  // forwarder's first line: "物流订单已创建", "订单信息已收到".
  if (/^(?:物流)?[订訂]单(?:信息)?已(?:经)?(?:创建|生成|收到)[。.]?$/.test(text)) return 'registered';
  // UPS's label notice in Chinese, as a provider relays a forwarder's UPS leg: "发件人已创建标签，但是 UPS 尚未收到包裹。"
  if (/^[发寄]件人已创建标签[，,] ?但是? ?ups ?尚未收到包裹[。.]?$/.test(text)) return 'registered';
  // GEODIS's notice that the sender's data reached it, as a provider relays it: "Transferred Data", and the same notice
  // worded the other way round, "Received data".
  if (/shipment (?:information|details) (?:received|sent to)|\binformation about the (?:shipment|parcel|package) (?:has been |was )?received\b|\bdata received\b|^(?:transferred|received) data$|(?:package|parcel|shipment) data (?:was |has been )?sent to|\bpre ?notification\b|informations d'expedition recues|sendungsinformationen erhalten|informazioni.*spedizione ricevute|(?:consignment|shipment|parcel|package) recorded by|envoi enregistre par|sendung.*absender.*erfasst|spedizione registrata dal/.test(text)) return 'registered';
  // wnDirect's first scan as Ship24 relays it, the sender's manifest: the data, before the parcel.
  if (/^manifest received$/.test(text)) return 'registered';
  // The shipment's data recorded, the whole scan, as a provider relays it with no carrier: "Data registered", "Data registered to DHL".
  if (/^(?:(?:shipment|parcel|package|order) )?data (?:(?:has been|was) )?registered(?: to dhl)?$/.test(text)) return 'registered';
  // DPD's notice that the sender's parcel data reached it, before the parcel: "Parcelinfo handed to DPD", as a provider relays it.
  if (/^parcel ?info(?:rmation)? (?:(?:has been|was) )?handed (?:over )?to\b/.test(text)) return 'registered';
  // A carrier's notice before it has the parcel: "We're expecting your parcel to arrive with us", or
  // "from your sender. We will provide updates here once we receive it", as a provider relays one.
  if (/\b(?:we're|we are) expecting (?:your|the) (?:parcel|package|item|shipment) (?:to arrive with us|from (?:your|the) (?:sender|shipper|seller|retailer)\b)/.test(text)) return 'registered';
  // The sender's notice that a parcel is coming, as Bring words its pre-advice in English: "We have received a
  // message from the sender that a shipment is on its way", "The sender has let us know that a parcel is on its way",
  // "The sender has notified us that a parcel is on its way to our terminal". What else the sender reports is not one.
  if (/^(?:(?:we have|we've) received (?:a )?(?:message|notice|notification) from the (?:sender|shipper)|the (?:sender|shipper) has (?:let us know|notified us|told us)) that (?:a|the|your) (?:parcel|shipment|package|item) is on its way\b/.test(text)) return 'registered';
  // Posti's pre-advice in English: "We have received information about an upcoming delivery from the sender".
  if (/^(?:we have|we've) received information about (?:an? |the |your )?(?:upcoming|incoming) (?:delivery|shipment|parcel|package|item) from the (?:sender|shipper)\b/.test(text)) return 'registered';
  // GLS's shipment the sender created and has not entrusted to it yet, as GLS Italy and relays word it.
  if (/\bcreated by the sender\b.*\bwaiting for it to be (?:entrusted|handed(?: over)?) to us\b/.test(text)) return 'registered';
  // The shipment's pre-alert, its electronic notice: "Pre-alerted shipment enriched by PostNL management", as `respelled` words that too.
  if (/^postnl has the shipment's data$|^pre[ -]?alerted (?:shipment|parcel|package|item|consignment)\b|^(?:the |your )?(?:shipment|parcel|package|item|consignment) (?:(?:has been|was|is) )?pre[ -]?alerted$/.test(text)) return 'registered';
  // A sender's notice, "Expected from <sender>"; a day or a time after "from" is a delivery window.
  if (/^expected from (?!\d{1,2}(?:[:.h]\d{2})?\s*(?:am|pm)?\b|(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b)\S/.test(text)) return 'registered';
  // Foxpost's new parcel, which the sender has not handed over yet.
  if (/\bletrejott a rendszerunkben\b.*\bfelado meg nem adta at\b/.test(text)) return 'registered';
  if (/preparation chez.*expediteur|preparation.*expediteur|preparazione.*mittente|being prepared.*sender|(?:shipper|sender)(?: that)? (?:they are|is|are) preparing|beim absender.*vorbereitet|warehouse of the sender|shippers warehouse|entrepot de l'expediteur|lager des absenders|magazzino del mittente|demande d'envoi.*prise en compte|collection request.*(?:received|recorded)|^(?:the |your )?collection (?:has been |was )?registered$|abholauftrag.*erfasst|richiesta.*ritiro.*registrata/.test(text)) return 'registered';
  // The sender's order or data reached the carrier, not the parcel: "Order submitted, pending to
  // receive", Royal Mail's "Sender preparing item" (or "parcel"), "Sender despatching item" and "Sender has despatched item", "Shipping info sent to BRT",
  // a line's "Shipping Order Created", and iMile's order, in its spelling: "Order Submited.".
  if (/\border submitted(?:,| and)? pending (?:to )?rece(?:iv|ipt)|^(?:your |the )?order (?:has been |was )?submit+ed\.?$|\bshipment data uploaded\b|^sender preparing (?:item|parcel)\b|^sender (?:has despatched|despatching) item$|^shipping info(?:rmation)? sent to (?!(?:the |your? )?(?:recipient|customer|consignee|addressee|buyer)\b)|\bwe have received your shipment information\b|\bhemos recibido la informacion de su envio\b|\bwe will pick up (?:the|your) (?:package|parcel) from the sender\b|^booked for collection$|\bpending shipping by (?:the )?(?:seller|sender|shipper|merchant)\b|\bship(?:ment|ping) order created\b/.test(text)) return 'registered';
  // XDP's first record, the consignment created from the sender's booking, relayed as its bare type: "CREATE".
  if (/^create$/.test(text)) return 'registered';
  // Aramex Australia's notice before its courier has the parcel, as UBI and YunExpress relay it: "The sender is now
  // completing the final steps to prepare your parcel for pick-up. We'll send another update when the parcel is in the
  // hands of an Aramex courier", or with "carrier" for the name.
  if (/^the sender is now completing the final steps to prepare (?:your|the) parcel for pick[- ]?up\b/.test(text)) return 'registered';
  // A marketplace's seller still packing the order, as Postal Ninja relays it: "Awaiting shipping confirmation.
  // The seller has already received your order and is preparing the packaging for shipping."
  if (/^awaiting shipping confirmation\b|\bseller has (?:already )?received your order and is preparing\b/.test(text)) return 'registered';
  // A Shenzhen forwarder's pre-advice from the shipper, before its warehouse has the parcel.
  if (/^forecast has been received$/.test(text)) return 'registered';
  // The carrier has not had the parcel yet: "Shipment not yet received or
  // processed". What else the scan reports still counts: "Arrived at hub; not
  // yet processed" is in transit, and a clearance delay stays with customs,
  // even worded within the step's own sentence ("Not handed over to the
  // carrier: awaiting customs clearance"), as a release there moves it on
  // unless it is still to come ("clearance not completed").
  if (!/\b(?:at|in|by) (?:the )?(?:destination|delivery|recipient|consignee|addressee|customer|customs|office of exchange)\b/.test(text)) {
    const rest = text.replace(NOT_YET, ' ');
    if (rest !== text) {
      return trackingLanguageStage(rest.replace(/^[\s,;:.!?]+|[\s,;:]+$/g, ''))
        ?? (CUSTOMS.test(text) ? (!CUSTOMS_PENDING.test(text) && customsReleased(text) ? 'in_transit' : 'customs') : 'registered');
    }
  }
  if (/^(?:reported|recorded|announced|item created|enregistre|annonce|erfasst|angekundigt|registrato|annunciato)$/.test(text)) return 'registered';
  // A shipment record the sender created ("Shipment created"), and nothing else, also waiting for the
  // carrier to register the parcel (DAO's "Shipment created, awaiting registration", as a provider relays it).
  if (/^(?:(?:the |your |a |new )?(?:shipment|parcel|package|consignment|order|envoi|colis|expedition|commande|sendung|paket|auftrag|spedizione|pacco|ordine|envio|paquete|pedido|encomenda|przesylka|paczka|zamowienie|gonderi|kargo|siparis) )(?:(?:has been|was|a ete|wurde|e stat[oa]|ha sido|fue|foi|zostal[ao]?) )?(?:created|creee?s?|erstellt|angelegt|creat[oa]|cread[oa]|criad[oa]|utworzon[aey]|olusturuldu)(?:,? awaiting registration)?$/.test(text)) return 'registered';
  // An order placed with the seller, before any shipment, also as a provider relays it in one word ("Ordered").
  if (/^(?:the |your |an? |new )?order (?:has been |was )?placed$|^ordered$/.test(text)) return 'registered';
  // The carrier recorded the shipment, in Spanish after a "notified" label ("Notificado - El envío ha sido
  // registrado") and in English.
  if (/^(?:notificado )?(?:el |la |su |tu )?(?:envio|paquete|pedido|encomienda) (?:ha sido|fue) registrad[oa]$/.test(text)
    || /^(?:the |your )?(?:shipment|parcel|package) (?:has been|was) registered$/.test(text)) return 'registered';

  // Correos de México's outward office of exchange, which names the destination's customs ahead of it ("En zona de
  // intercambio int. hacia el país destino, previo Aduana"), as a provider words it: in transit, as its own map reads it.
  if (/^in the international exchange area towards the destination country,? prior to customs$/.test(text)) return 'in_transit';
  // The parcel made ready for customs ("Preparing for customs handover"), as Nova Poshta Global words it at its warehouse
  // before the export flight: customs does not have it yet.
  if (/^preparing for (?:the )?customs hand-?over$/.test(text)) return 'in_transit';

  // A completed clearance or release moves the parcel on; holds, inspections,
  // submissions and clearance still pending or negated stay with customs.
  // Customs inspecting or holding a parcel in Chinese ("海关查验", "被海关扣留", "清关异常"), after a clearance
  // completed too, stays with customs until the inspection ends or customs releases it ("查验完成", "已放行", not
  // "暂未放行"). An inspection names customs: a warehouse's goods check (仓内货物查验) is no customs step.
  // UPS holding a parcel for its international documents ("Your shipment's international documents are needing commodity
  // classification. If you are the sender, please submit valid documents to resume the transit journey."): the
  // clearance waits for them, as for customs asking for documents.
  if (/\binternational documents\b.*\bsubmit valid documents\b/.test(text)) return 'customs';
  if (chineseCustomsHold(text)) return chineseCustomsReleasedLast(text) ? 'in_transit' : 'customs';
  // A clearance under way in Chinese ("清关中", or "快件正在清关" as Komon writes it after the landing), or begun at the
  // destination ("目的地清关开始"), or an express item from abroad at China's customs, in China Post's words.
  if (/(?:国内|出口|进口|目的国)?清关中|(?<!出口)正在(?:进行)?清关|^(?:目的[地国])?清关开始$|^(?:邮件|快件)到达中国海关$/.test(text)) return 'customs';
  // Waiting at customs for the clearance, with or without the place: "邮件到达【…】海关【…】，等待清关", as providers relay
  // China Post's scan at the destination's customs. At the origin's customs the item is on its way out, as above.
  if (/(?:到达|抵达)(?![^，,]*(?:始发地|出口))[^，,]*海关[^，,]*[，,] ?等待清关$/.test(text)) return 'customs';
  // A clearance completed in Chinese, as a provider relays "目的国清关完成" with the place in 【】, or customs releasing the
  // parcel ("进口海关放行", "出口海关/放行", "海关已经放行"), unless customs then holds it.
  if (/清关(?:已经?)?(?:完成|完毕|成功)|(?:清关|海关)\/?(?:已经?)?放行/.test(text) && !EXPORT_HOLD.test(text)) return 'in_transit';
  if (CUSTOMS_PENDING.test(text)) return 'customs';
  if (customsReleased(text)) return 'in_transit';
  if (CUSTOMS.test(text)) return 'customs';

  // The parcel put on the delivery round, in French, as Boxtal relays a carrier's round ("Mise en tournée (Distribution)").
  if (/^mise en tournee(?: \(distribution\))?$/.test(text)) return 'out_for_delivery';
  // FAN Courier's courier taking the parcel for the day's round, and the round under way, as a provider relays them:
  // FAN Courier's own map reads both as out for delivery.
  if (/^(?:shipment )?taken over for delivery$|^delivery in process$/.test(text)) return 'out_for_delivery';
  // Evri's courier on the round with the hour window it gives the recipient, as a provider relays it: "Your friendly local
  // courier will try to deliver between 12:30 and 14:30 today".
  if (/\bcourier will try to deliver (?:(?:it|the|your) (?:parcel|package|shipment|item) )?between \d{1,2}[:.]\d{2} and \d{1,2}[:.]\d{2} today\b/.test(text)) return 'out_for_delivery';
  // Evri's round, "Your parcel is on its way to you today", as a provider relays it: Ship24 relays the same scan, at the
  // same minute, as "Out For Delivery".
  if (/^your (?:parcel|package) is on its way to you today$/.test(text)) return 'out_for_delivery';
  // The parcel between two sites of its carrier, which the sentence does not name, as 17TRACK relays it.
  if (/^your (?:parcel|package|shipment) is moving within (?:the|our) network$/.test(text)) return 'in_transit';
  // Evri's notice after a round that did not deliver, "We've had an issue with delivering your parcel today. We'll try
  // again the next working day…", as a provider relays it at the same minute as its "haven't been able to deliver today":
  // Evri's map reads that family as in transit, out again the next working day.
  if (/^we've had an issue with delivering your (?:parcel|package) today\. we'll try again (?:on )?the next working day\b/.test(text)) return 'in_transit';
  if (/(?<!\bscheduled )out for (?:physical )?delivery|\bout with (?:the |a |our |your )?(?:delivery )?(?:courier|driver)s?\b(?! for (?:pick ?up|collection|return))|being delivered|(?<!\b(?:not|delays?|delayed) )\bin delivery\b(?! (?:terminal|depot|cent(?:er|re)|office|facility|hub|station|base|branch|site|area|point)s?\b)|(?<!\b(?:will|to|shall|should) be )(?:loading|loaded).*delivery vehicle|on (?:\w+ )?vehicle for delivery|\bon ?board for delivery\b|(?:courier|driver|delivery champion) has (?:the|your) (?:shipment|parcel|package|item)|\bcourier will deliver (?:the|your) (?:parcel|package|shipment|item) (?:soon|today)\b|^release (?:of (?:the )?(?:shipment|package|parcel) )?for delivery(?: abroad)?$|en cours de livraison|en livraison|de la livraison de (?:son|votre) colis ce jour|charg(?:e|ement).*vehicule de livraison|in zustellung|zustellfahrzeug.*(?:geladen|verladen)|(?:beladen|verladung).*zustellfahrzeug(?! vorbereitet)|(?<!\bnon )in consegna|caric(?:at|amento).*veicolo.*consegna/.test(text)) return 'out_for_delivery';
  // J&T Mexico's courier on the way to the recipient's home, as a provider relays its round. Its other
  // relayed rows are on the way only to a facility.
  if (COURIER_ON_THE_WAY_HOME.test(text)) return 'out_for_delivery';
  // "Reparto" alone is the round, but not the "unidad de reparto" it leaves from;
  // "distribuição" is the round, but not the "centro de distribuição".
  if (/^(?:en )?reparto$|\ben reparto\b|\b(?:siendo|sendo|a ser) (?:entregad[oa]s?|entregues?|repartid[oa]s?|distribuid[oa]s?)\b|\b(?:salida|salio|sale|ha salido) (?:a|para) (?:el )?reparto\b|\bruta de (?:reparto|entrega)\b|\ben camino para (?:la |su )?entrega\b|\ben proceso de entrega\b|\bvehiculo de reparto\b|\b(?:repartidor|mensajero|cartero|conductor) (?:ya )?(?:tiene|lleva) (?:tu|su|el|la) (?:paquete|envio|pedido|encomienda)\b|\bem distribuicao\b|\bsaiu para (?:a )?(?:entrega|distribuicao)\b|\bem (?:rota|processo|curso) de entrega\b|\bem entrega\b|\bveiculo de (?:entrega|distribuicao)\b|\b(?:carteiro|estafeta|motorista|entregador) (?:ja )?(?:tem|leva) (?:a|o) (?:sua |tua )?(?:encomenda|envio|objeto|pacote|volume)\b/.test(text)) return 'out_for_delivery';
  // Handed to the courier alone is the delivery round, as DHL eCommerce NL and
  // YunExpress file it, unless the scan names a pickup, a return or the sender, or the handover is still to come.
  if (HANDED_TO_COURIER.test(text) && !HANDOVER_TO_COME.test(text)
    && !/\b(?:pick ?up|collection|return|sender|shipper|seller|merchant|consignor)/.test(text)) return 'out_for_delivery';
  if (/\bdelivered\b|^final delivery$|delivery complete(?:d)?\b|delivery (?:was )?successful|(?:a ete|est) distribue|^(?:livre|livree)(?:$|[ ,])|(?:colis|envoi|est|a ete) livre|zugestellt|\bconsegnat[oa]\b|livraison effectuee|consegna completata/.test(text)) return 'delivered';
  // DHL's simplified delivery to a business customer, booked at the parcel center ("Vereinfachte Zustellung",
  // its "vereinfachte Firmenzustellung" as a provider relays it): DHL counts the parcel delivered there.
  if (/^vereinfachte (?:firmen)?zustellung$/.test(text)) return 'delivered';
  // A substitute delivery in German, the parcel handed to another person present at the address, after its reason as
  // a provider relays it without the carrier ("Andere Gründe / Zustellung an andere anwesende Person").
  if (/(?:^|\/ )zustellung an (?:eine )?andere anwesende person$/.test(text)) return 'delivered';
  // Left in the recipient's letterbox, as Postal Ninja relays PostNL's "Shipment in letterbox".
  if (/^(?:the |your )?(?:shipment|parcel|package|item) (?:(?:is|was|has been) )?(?:(?:placed|left|put) )?in (?:the |your |a )?(?:letter|mail) ?box$/.test(text)) return 'delivered';
  // GLS's ParcelShop handing the parcel to its recipient, as a provider relays it without the carrier: the GLS maps read
  // "Handing over the parcel to the recipient at the GLS ParcelShop." as the delivery.
  if (/^handing over the (?:parcel|package) to the (?:recipient|consignee) at the (?:gls )?parcel ?shop$/.test(text)) return 'delivered';
  // A delivery still to come ("una vez entregado", "que se entregue", "quando
  // for entregue") is not one; Spanish "entregue" is also a subjunctive.
  if (!/\b(?:una vez|cuando|hasta que|antes de que|para que|en cuanto|tan pronto como|uma vez|quando|assim que|ate que|logo que)\b[^.;:]*\bentreg/.test(text)
    && /(?<!\b(?:sea|sean|fuera|fuese|ser|seja|sejam|fosse|for|forem|que|se) )\b(?:entregad[oa]s?|entregues?)\b|\bentrega (?:realizada|efectuada|efetuada|completada|concluida|finalizada)\b/.test(text)) return 'delivered';

  // A handover to another network, a carrier or a courier set apart, takes the parcel on.
  if (HANDED_TO_NETWORK.test(text)) return 'in_transit';
  // The same handover seen from the network that delivers the parcel, not the first carrier's acceptance.
  if (/(?<!\bnot (?:yet )?(?:been )?)\b(?:picked up|collected|received) by (?:the |a |our )?(?:last|final)[- ]mile (?:carrier|courier|(?:delivery )?partner|provider)s?\b/.test(text)
    || /^hand(?:ed )?over to (?:the )?(?:last|final)[- ]mile(?: (?:carrier|courier|(?:delivery )?partner|provider))?$/.test(text)) return 'in_transit';
  // Česká pošta's delivery code on an item it hands to the destination's network, as providers relay it:
  // "Handed over to a partner for delivery abroad." The item goes on, as its own map reads it.
  if (/^handed over to (?:a |the )?partner for delivery abroad$/.test(text)) return 'in_transit';
  // And its item made ready at a depot to go out again, "The consignment is being prepared for redelivery.": no round yet.
  if (/^the consignment is being prepared for redelivery$/.test(text)) return 'in_transit';
  // The post abroad taking the item in for delivery, as Australia Post words it (INT-0035) and Ship24
  // relays it without the code: the item reached the destination's network, not yet its round.
  if (/^(?:(?:the |your )?(?:item|parcel|package|shipment) )?(?:(?:has been|was) )?received by (?:the |a |an )?(?:local |destination )?postal carrier for delivery$/.test(text)) return 'in_transit';
  // And worded by its place, as a provider relays China Post's "Received at Destination Post" after the import clearance.
  if (/^(?:(?:the |your )?(?:item|parcel|package|shipment) )?(?:(?:has been|was) )?received (?:at|by) (?:the )?destination post(?: office)?$/.test(text)) return 'in_transit';
  // Posting/collection by the carrier, not recipient pickup or data submission.
  if (/^(?:the |your )?(?:item|package|parcel|shipment) (?:has been |was |is )?(?:received for transport|(?:dropped off|deposited) by (?:the )?sender (?:at|with) (?:our |the |a )?postal partner)\b/.test(text)) return 'accepted';
  // Israel Post's English history of an item from abroad, as Ship24 relays it: the item posted abroad, "The EMS item
  // was sent by the sender via the postal unit in Japan.", and the origin post's notice that it is on its way,
  // "Notification has been received regarding the EMS item being shipped to Israel".
  if (/^the (?:ems |registered )?item was sent by the sender via the postal (?:unit|authority|service) in [a-z][a-z' ]{1,40}(?:\. for additional information regarding the (?:ems |registered )?item, please call customer relations at [\d ]+)?$/.test(text)) return 'accepted';
  if (/^notification has been received regarding the (?:ems |registered )?item being shipped to [a-z][a-z' ]{1,40}$/.test(text)) return 'in_transit';
  // A vehicle load and a gateway scan prove handling, but do not name the delivery round. So does an
  // office of exchange taking in mail from abroad, as a provider words Magyar Posta's "A bejövő
  // küldemény átvétele a kicserélőben".
  if (/^(?:load vehicle|scan ok gateway)$/.test(text)
    || /^(?:the )?item in process in office of exchange\b/.test(text)
    // A post's office of exchange taking the item in, as a provider relays the UPU event: "Item received at inbound office
    // of exchange". It is no acceptance from the sender.
    || /^(?:the )?item received at (?:the )?(?:inbound|outbound|inward|outward) office of exchange$/.test(text)
    // The mail bag holding the item taken in on arrival, as a provider relays it: "Bag received in destination country".
    || /^(?:the )?(?:bag|receptacle|item) received in (?:the )?destination country$/.test(text)
    || /^acceptance of (?:the )?incoming (?:shipment|item|mail) at the exchange office$/.test(text)
    // China Post's office of exchange as 17TRACK words it: "In exchange office. The shipment has reached …".
    || /^in (?:the )?exchange office\b/.test(text)
    // The destination post's office of exchange holding an item (UPU's EDA), as providers word it without a reason,
    // also a minute after customs released the item: the post has it, as Japan Post's map reads its own.
    || /^(?:(?:the )?item )?held at (?:the )?(?:inward office of exchange|destination import office)$/.test(text)) return 'in_transit';
  // Speedy's scans as providers relay them: its courier's collection, then an
  // office's receipt and a handover to a partner abroad, as its own map reads them.
  if (/^courier pick up$/.test(text)) return 'accepted';
  // A Chinese forwarder's collection from the sender, as a provider relays it.
  if (/^shipment pick ?up$/.test(text)) return 'accepted';
  // The first hand-over to a shipper, as BoxC's documentation words it (105) and a provider relays it with no carrier.
  if (/^shipment acceptance$/.test(text)) return 'accepted';
  // China Post collecting an express item, as providers relay it with no carrier. For a parcel a
  // consolidator took first it is a hand-over on the way, so it reads in transit and never moves a
  // parcel back, as YunExpress's and PFC Express's maps read China Post's receipt of mail.
  if (/^中国邮政 ?已收取快件$/.test(text)) return 'in_transit';
  // Its receipt of a mail item is the acceptance, as its own tracker's map reads it; a line that took the parcel first
  // keeps it on the way with its own map.
  if (/^中国邮政 ?已收取邮件$/.test(text)) return 'accepted';
  // China Post's arrival at the office it names in brackets, a processing centre or the delivery office, abroad too,
  // as providers relay it with no carrier: in transit, as YunExpress's, PFC Express's and DHLink's maps read it.
  if (/^邮件到达(?:处理中心|投递点)? ?【[^【】]{1,80}】$/.test(text)) return 'in_transit';
  // Its later scans in its own Chinese, as many lines and providers copy them: sorted at an office, sent on to the next,
  // sealed at the office of exchange, with the carrier and its aircraft, landed, and at the destination and its
  // processing centre: in transit; the hand-over to the export customs is at customs. The lines' own maps agree.
  if (/^邮件已在 ?【[^【】]{1,80}】 ?完成分拣[，,] ?准备发出$|^邮件离开 ?【[^【】]{1,80}】[，,] ?(?:正在|已|即将)发往(?:下一站|【[^【】]{1,80}】)$|^【[^【】]{1,80}】 ?已出口直封$|^已交承运商运输$|^航空公司(?:接收|启运)$|^飞机进港$|^到达寄达地(?:处理中心)?$/.test(text)) return 'in_transit';
  if (/^送交出口海关$/.test(text)) return 'customs';
  // A last mile's rows a line writes in Chinese after the centre in brackets, as DpdEx's to Italy: taken in, sent out, sent
  // on to a centre it may leave unnamed, and arrived; then a failed round and a refusal in angle brackets.
  if (/^【[^【】]{1,60}】(?:已收到货物|已到达|包裹已派出|包裹已发往【[^【】]{0,60}】)。?$/.test(text)) return 'in_transit';
  if (/^<(?:派件失败|客户拒收)>$/.test(text)) return 'failed_attempt';
  // The order placed, before any scan: "已成功下单", and YTO's or JD's with the site that will collect it ("您已下单成功，由【…】为您服务").
  if (/^已成功下单[。.]?$|^[您你]已下单成功[，,] ?由【[^【】]{1,60}】[为為][您你]服[务務]/.test(text)) return 'registered';
  // A sea line's container: handed out empty to the shipper, then taken in at the port it sails from.
  if (/^empty container release to shipper$/.test(text)) return 'registered';
  if (/^gate in to outbound terminal$/.test(text)) return 'in_transit';
  // USPS's forwarding with its explanation after an arrow, and NZ Post's allocated number and import clearance with theirs.
  if (/^forwarded ?> ?your item was forwarded to a different address\b/.test(text)) return 'in_transit';
  if (/^tracking number allocated to parcel(?:, the sender has allocated a tracking number to your parcel)?$/.test(text)) return 'registered';
  if (/^cleared for import(?:, your item has been cleared for import into its destination country)?$/.test(text)) return 'in_transit';
  // China Post handing the item to the carrier that flies it abroad, as Track123 relays it: "送交承运商".
  if (/^送交承运商$/.test(text)) return 'in_transit';
  // JD Express's collection from the sender, as providers relay it with no carrier, its slogan and the start of
  // its phone note after it: accepted, as JD's map reads its own state 200001.
  if (/^(?:叮咚[！!，,] ?)?京东快[递遞] ?已(?:收取快?件|取件)(?:[，,（(].*)?$|^[您你]的(?:生鲜|医药冷链)?快件已(?:由[^，,。；;]{0,40})?揽收完成[.。]?$/.test(text)) return 'accepted';
  // Before it, JD's courier assigned to collect, or a better one looked for, the sender changing the booking or still
  // packing, and a collection put off: the parcel is with its sender, as JD's map reads its own state 200034.
  if (/^[您你]的(?:生鲜|医药冷链)?快件(?:将由|已转由)(?:快[递遞]员|司机)[^，,。；;【】]{0,30}?上门取件|^寄件人已修改寄件信息[，,] ?预计取件时间|^正在为[您你]寻找更合适的快[递遞]员(?:$|[，,。])|^寄件人正在准备货物[，,] ?预计下次取件时间|^[您你]的快件因【[^【】]{1,40}】操作再取[，,] ?(?:预计)?下次(?:取件|揽收)时间/.test(text)) return 'registered';
  const chinese = chineseFinalStage(text);
  if (chinese) return chinese;
  // JD Express's arrival at a site, waiting to be loaded or not or with the site's phone, and its departure on the road
  // or towards the next site, as providers relay them without the sites' names, for fresh food too: in transit, as JD's
  // map reads its own states 200077 and 200000. A locker or a pickup point is read above.
  if (JD_ARRIVAL.test(text) || JD_DEPARTURE.test(text) || YTO_MOVE.test(text)) return 'in_transit';
  // China Post's arrival in the destination country, as 17TRACK relays it in Chinese with the country in
  // brackets: in transit, as China Post's own "Arrived in the destination country". A pickup point there is left unread.
  if (ZH_ARRIVED_AT.test(text)) return 'in_transit';
  // JD Express starting a long haul, with the distance to its next site, or under way on it, with the distance
  // covered, as providers relay them with no carrier: in transit, like its departures on the road.
  if (/^开始长途运[输輸](?:[，,] ?距[离離]下一站 ?\d+(?:\.\d+)? ?(?:km|公里))?[。.]?$/.test(text)) return 'in_transit';
  if (/^正在长途运[输輸]中(?:[，,] ?[当當]前位[于於] ?\d+(?:\.\d+)? ?(?:km|公里))?[。.]?$/.test(text)) return 'in_transit';
  // JD Express's delivery round (its state 11000), for fresh goods and cold-chain medicines too, as providers relay it
  // with no carrier and the courier's contact after it: out for delivery, as JD's map reads it.
  if (new RegExp(String.raw`^(?:【[^【】]{1,80}】 ?)?(?:[您你]的)?${ZH_GOODS}?快件正在派送中(?:[，,。].*)?$`).test(text)) return 'out_for_delivery';
  // A Chinese domestic courier's scans, as providers relay them with no carrier and its note on whom to call after
  // them: a sorting centre sending the parcel on to the next ("快件在…转运中心,开始发往…"), an arrival at a site
  // ("已到达…转运中心"), the round with its courier ("送货途中,送货人员:…") and the courier's delivery, signed for after the
  // courier's name and phone ("包裹已由派件员…，派件员电话:…，…签收。"). A pickup point is read above.
  if (/^快件在[^，,。（(]{1,40}[，,] ?(?:开始|正在|即将|准备|準備|已)?[发發]往[^，,。（(]{1,40}/.test(text)) return 'in_transit';
  if (/^已到[达達][^，,。；;（(]{1,40}(?:$|[ ，,。；;（(])/.test(text)) return 'in_transit';
  if (/^(?:送[货貨]|派送|派件)途中(?:$|[，,。（(:：])/.test(text)) return 'out_for_delivery';
  // The plainest forms of the same scans, as providers relay them with no carrier: the collection, by the courier too
  // ("已揽收", "…营业部 已揽收", "快递员已揽件", "揽收成功"), the round ("派送中", "…的派件员正在为您派件", STO's
  // "【…】…公司 快递员 正在为您派送", a network's "…快递员正在为您派送" or "…小哥正在为您派件"), an arrival
  // ("包裹已到达…仓库"), a departure ("快件已从…发出") and the way between ("运输中"). A collection still to come ("待揽收")
  // or that failed, a delivery centre ("派送中心") and a pickup point, read above, are not these. Some trackers put "正在派送"
  // as a label before every last-mile update ("正在派送 Processing at UPS Facility"), so the round's words end the scan or a clause.
  if (/^(?:【[^【】]{1,80}】 ?|[^，,。；;（(【】\s]{2,40} )?(?:[您你]的)?(?:快件|包裹|快[递遞]|[邮郵]件)?(?:在【[^【】]{1,80}】)?(?:(?:快[递遞]|[业業][务務]|揽收|攬收|揽件|攬件)[员員][^，,。；;（(]{0,20}?)?已被?(?:揽收|攬收|揽件|攬件)(?:成功)?(?:$|[ ，,。；;（(!！])|^(?:揽收|攬收|揽件|攬件)成功(?:$|[ ，,。；;（(!！])/.test(text)) return 'accepted';
  if (/^(?:【[^【】]{1,80}】 ?)?(?:[^，,。；;（(【】\s]{2,40} ?的(?=[^，,。；;（(]{0,4}[员員])|[^，,。；;（(【】\s]{2,40}? ?(?=(?:派件|派送|配送|快[递遞])[员員]|小哥))?(?:[您你]的)?(?:快件|包裹|快[递遞]|[邮郵]件)?(?:(?:(?:派件|派送|配送|快[递遞])[员員]|小哥)[^，,。；;（(]{0,12}?)?(?:正在(?:为[您你])?(?:派送|派件|配送)(?:途?中)?|(?:派送|派件|配送)中)(?:$|[，,。；;（(:：!！])/.test(text)) return 'out_for_delivery';
  if (/^(?:【[^【】]{1,80}】 ?)?(?:[您你]的)?(?:快件|包裹|[货貨]物|[邮郵]件)已?(?:到[达達]|抵[达達])[^，,。；;（(]{1,40}(?:$|[ ，,。；;（(])/.test(text)) return 'in_transit';
  if (/^(?:【[^【】]{1,80}】 ?)?(?:[您你]的)?(?:快件|包裹|[货貨]物|[邮郵]件)?已?从[^，,。；;（(]{1,40}?[发發]出(?:$|[ ，,。；;（(])/.test(text)) return 'in_transit';
  if (/^(?:【[^【】]{1,80}】 ?)?(?:[您你]的)?(?:快件|包裹|[货貨]物|[邮郵]件)?(?:正在)?运[输輸]途?中(?:$|[ ，,。；;（(])/.test(text)) return 'in_transit';
  // A line's shop or warehouse that took the parcel in, after its name: "… 快件门店已经揽收", "… 快件仓库已经揽收".
  if (/^[^，,。；;【】]{2,30} 快件(?:门店|仓库)已经揽收$/.test(text)) return 'accepted';
  // Chunghwa Post's labels in traditional characters, as a provider relays them: the line taking the item on its way
  // ("承運商已承攬，運輸途中"), the bag closed for dispatch ("封發") and the export ("出口").
  if (/^承[运運]商已承[揽攬][，,] ?[运運][输輸]途中$|^封[发發]$|^出口$/.test(text)) return 'in_transit';
  // A pickup station that brings the parcel to the door itself, as providers relay YTO's sentence ("您好，快件已到达[菜鸟驿站](…)，
  // 站点已安排…送货上门，快件…派送中"): the round, not a parcel to collect.
  if (/^(?:您好[，,] ?)?(?:[您你]的)?快件已到[达達] ?\[[^[\]]{1,40}\][^，,。；;]{0,160}[，,] ?站[点點]已安排[^，,。；;]{0,20}送[货貨]上[门門](?:$|[，,。；;])/.test(text)) return 'out_for_delivery';
  // YTO's round by its courier's name and phone, with the numbers it calls from after them ("【…市】的…（…）正在为您派件（95161和…"),
  // and the parcel checked in at a consolidation warehouse, which sends it on abroad under another number. A courier's
  // hand-over to a transit warehouse that does the same ("您的包裹已送达【…中转仓】，将由中转仓换单发往目的地") ends the courier's
  // part only. The clause of the new number says so: a parcel can also be addressed to a warehouse and end there.
  if (/^【[^【】]{1,80}】 ?的[^，,。；;（()）【】\s]{1,12} ?[（(][+\d*# -]{4,20}[)）] ?正在[为為][您你](?:派件|派送)(?:$|[，,。；;（(])/.test(text)) return 'out_for_delivery';
  if (/^(?:[您你]的)?包裹【[^【】]{1,80}】已[验驗]收成功[，,] ?将由(?:集运|中转)仓换单发往目的地/.test(text)) return 'in_transit';
  if (/^(?:[您你]的)?包裹已送[达達](?: ?【[^【】]{1,100}】|[^，,。；;（(【】]{1,40})[，,] ?将由中转仓换单发往目的地/.test(text)) return 'in_transit';
  // The domestic leg in China as forwarders relay it, its couriers' own words and no stage with them. SF Express and
  // China Post between two sites: the departure with the site it goes to, the sorting done before one, the towns passed
  // and the long haul with the distance left; then SF choosing its courier, not yet on the round.
  if (/^(?:[您你]的)?快件[离離][开開] ?【[^【】]{1,80}】 ?[，,] ?(?:已在|正在|即将|即將|准备|準備)?[发發]往/.test(text)) return 'in_transit';
  if (/^(?:[您你]的)?快件已在 ?【[^【】]{1,80}】 ?完成分[拣揀][，,] ?[准準][备備][发發]出/.test(text)) return 'in_transit';
  if (/^(?:[您你]的)?快件正?途[经經径]/.test(text)) return 'in_transit';
  // A line's flight landed, with its number and its days: "航班已到达，实际航班号XX000，实际起飞时间…".
  if (/^航班已到达[，,] ?实际航班号/.test(text)) return 'in_transit';
  if (/^(?:快件[开開]始[长長]途运[输輸]|快件正在安全运[输輸]中|[车車][辆輛]正在[长長]途运[输輸]中)(?:$|[，,。])/.test(text)) return 'in_transit';
  if (/^我们正在为您的快件分配最合适的快递员(?:$|[，,。])/.test(text)) return 'in_transit';
  if (/^顺丰速运 ?已收取快件(?:$|[，,。])/.test(text)) return 'accepted';
  if (/^(?:[您你]的)?快件已派送至本人(?:$|[，,。])/.test(text)) return 'delivered';
  // Yunda's scans, the city in brackets before them: the collection by a site, the arrival, the departure and the
  // transfer to the next site. A pickup point it arrives at is read above.
  if (/^【[^【】]{1,80}】 ?[^，,。；;（(【】\s]{2,40} 已(?:揽收|攬收)$/.test(text)) return 'accepted';
  if (ZH_CITY_SCAN.test(text)) return 'in_transit';
  // A road freight line's scans at its depots, the way between them, and its round.
  if (/^已进行(?:到货|卸车|装车)扫描(?:$|[，,。])|^装车完成[，,] ?下一站|^车辆已?(?:到达|离开) ?【|^货物在 ?【[^【】]{1,80}】 ?扫描[，,] ?正?发往/.test(text)) return 'in_transit';
  if (/^为您派件$/.test(text)) return 'out_for_delivery';
  // A forwarder's flight, landed in China or gone from the airport abroad.
  if (/^已离港$|^航班抵达中国(?:$|[ ，,。【])/.test(text)) return 'in_transit';
  // Hanrun's delivery, its Korean after it.
  if (/^快递派送完毕已签收(?:$|[（(])/.test(text)) return 'delivered';
  // An ocean container back empty at the line's depot: the consignee has taken the cargo out, so the goods are
  // delivered, not returned.
  if (/^(?:i\/b )?(?:empty container|container empty) (?:returned|received from consignee)\b/.test(text)) return 'delivered';
  // Pošte Srpske's rows in Serbian Cyrillic, as universal providers relay them for an international postal item: the item
  // taken in at a post office, dispatched from it and sent abroad on export ("… у иностранство - ИЗВОЗ").
  if (/^пошиљка примљена у пошти$/.test(text)) return 'accepted';
  if (/^пошиљка отпремљена (?:из поште|у иностранство(?: извоз)?)$/.test(text)) return 'in_transit';
  // DPD Romania's sorting at a terminal or in a warehouse, and Intelcom's customs clearance starting (its own
  // misspelling kept), as a provider relays them without their codes.
  if (/^parcel in (?:terminal|warehouse) handling$/.test(text)) return 'in_transit';
  // DHL Express handing the shipment to a partner that delivers it, as forwarders relay it without its code, the place in
  // brackets: in transit, as DHL's own map reads its code FD.
  if (/^forwarded to a third party agent(?: ?\[[^[\]]{1,60}\])?$/.test(text)) return 'in_transit';
  if (/^start customs clear[ae]nce$/.test(text)) return 'customs';
  // Intelcom holding a parcel until it has the shipping instructions it needs, relayed without its code.
  if (/^shipment delayed ?: ?waiting (?:for )?shipping instructions$/.test(text)) return 'exception';
  // The same courier's collection, the shop that takes the parcel in naming itself ("…店开始承运"), and its scan at a
  // shop or site with only the note after the place ("快件在…店"): accepted, then in transit.
  if (/^[^，,。；;（(]{1,40}(?:店|网点|營業部|营业部|分部)开始承运(?:$|[ ，,。；;（(])/.test(text)) return 'accepted';
  if (/^快件在[^，,。；;（(：:]{1,40}(?:店|网点|营业部|營業部|分部|转运中心|轉運中心|分拨中心)(?:$|[ （(])/.test(text)) return 'in_transit';
  if (/^(?:包裹|快件)已由派件[员員][^。]{0,200}?[，,] ?(?![^，,。；;]{0,6}?(?:未|拒|待|请|請)[签簽]收)[^，,。；;]{0,6}[签簽]收(?:$|[。，,])/.test(text)) return 'delivered';
  // Australia Post's lodgement and its landing in a country (INT-2144, INT-2164), as providers relay them
  // with no carrier: accepted and in transit, as Australia Post's map reads them.
  if (/^item lodged$/.test(text)) return 'accepted';
  // So are its sender's lodgement (AFC-ER36) and its approval of the shipping information (ADMIN-ER40).
  if (/^lodged by sender$/.test(text)) return 'accepted';
  // And its record of the post abroad accepting an item bound for Australia (INT-0001).
  if (/^received item from sender \(otb\)$/.test(text)) return 'accepted';
  // And its network receiving the item (AFC-ER31), worded with its name.
  if (/^received by australia post$/.test(text)) return 'accepted';
  if (/^shipping information approved by australia post$/.test(text)) return 'registered';
  if (/^landed in(?: [a-z][a-z .'-]{1,60})?$/.test(text)) return 'in_transit';
  // A hub identifying a parcel as bulky, as a provider relays Hermes's line into Germany at the second of the
  // hub's receipt: the parcel is in hand there, in transit.
  if (/^information\. parcel identified as bulky good(?: \(esi\))?$/.test(text)) return 'in_transit';
  // A forwarder relabelling a parcel under its next carrier's number, as a provider relays it with the carrier's
  // note: the parcel is in hand on its way. Without the note, a changed number may be data alone.
  if (/^tracking number changed, carrier note: (?:the )?package (?:was |has been )?relabell?ed$/.test(text)) return 'in_transit';
  // A Chinese courier's (业务员) collection from the sender, as providers translate it.
  if (/^(?:the )?salesperson (?:has )?(?:collects|collected|picks up|picked up) (?:the )?(?:package|parcel|shipment)$/.test(text)) return 'accepted';
  // Nova Poshta's English as providers relay it: the shipment registered, then its departure from the branch,
  // numbered or not.
  if (/^registered and being prepared$/.test(text)) return 'registered';
  if (/^left the branch(?: \d{1,3})?$/.test(text)) return 'in_transit';
  // nox's branch scans in Germany as Postal Ninja relays them, each followed by the remark nox's former
  // tracker showed beside it: arrival at a branch, then the branch loading it onward, in German or English.
  if (/^collo (?:in der nox niederlassung eingetroffen\. sendung eingetroffen|von der nox niederlassung weiterverladen\. sendung weiterverladen|is reloaded by the nox branch\. consignment reloaded)$/.test(text)) return 'in_transit';
  // TNT Italy's departure from the origin depot, and the US Postal Service's hand-off to the international
  // gateway after customs.
  if (/^la spedizione (?:e'|e) regolarmente partita$|^tendered to (?:the )?international gateway$/.test(text)) return 'in_transit';
  // A cross-border line handing the parcel to the destination's courier, as a provider relays SkyPostal's row: the
  // delivering carrier's scans follow. The Hualei platform's lines to Latin America word it "Delivery to local courier
  // company", days before the delivery.
  if (/^tendered to (?:the )?local carrier$|^delivery to local courier company$/.test(text)) return 'in_transit';
  // Singapore Post's despatch abroad (DO), as a provider relays it with the destination's country code.
  if (/^despatched to overseas(?: \(country code: [a-z]{2}\))?$/.test(text)) return 'in_transit';
  // Landmark Global's hub abroad receiving the parcel after it crossed the border, as providers relay it:
  // an international processing centre is never where a parcel is accepted.
  if (/^received at (?:the |an )?international processing cent(?:er|re)$/.test(text)) return 'in_transit';
  // Royal Mail's departure from the destination country's office of exchange, as Postal Ninja relays it without the
  // event code Royal Mail's own map reads it by.
  if (/^item has left the overseas international processing cent(?:er|re)$/.test(text)) return 'in_transit';
  // A Chinese line's own English, as universal providers relay it for a parcel filed under no carrier: the order's
  // data sent, the departure from its international processing centre, the pallets broken down at the airport, the
  // papers for the import inspection, the way on to the destination's warehouse and down to a branch.
  if (/^(?:\[[^[\]]{1,60}\] )?the order information has been sent$/.test(text)) return 'registered';
  if (/^the shipment leaves the international processing cent(?:er|re)(?: \[[^[\]]{1,60}\])?$/.test(text)
    || /^during the panel removal process$|^the cargo is being unloaded from its pallets$|^about to be sent to the (?:\[[^[\]]{1,60}\] )?warehouse$/.test(text)
    || /^move to the next lower level branch office$|^shipped from the origin site$/.test(text)) return 'in_transit';
  if (/^inspection documents are being submitted$/.test(text)) return 'customs';
  // A US line's processing at its origin facility, then at the destination's, with the place after it, as a provider
  // relays it with no carrier.
  if (/^(?:origin|destination) processing(?:, [^,]{1,60}){0,3}$/.test(text)) return 'in_transit';
  // A line's hub sending the parcel on to its last mile, as a provider relays it with no carrier: the last mile's
  // number follows in brackets, and the whole row is sometimes repeated in brackets after it.
  if (/^(?:the )?(?:package|parcel|shipment) (?:has )?left (?:the )?operations? hub\b/.test(text)) return 'in_transit';
  // DPD UK's whole sentences, as a provider relays them: the sender's drop-off at a Pickup shop, which a recipient's
  // chosen shop ("your chosen pickup shop") is not, and its security screening on the way, as DPD UK's map reads them.
  if (/^your parcel has been dropped off at a dpd pickup shop$/.test(text)) return 'accepted';
  if (/^we have x ?rayed your parcel as part of our normal security procedures$/.test(text)) return 'in_transit';
  // A German depot or parcel centre holding the parcel on its way, as Track123 relays DPD's "Paket im …zentrum".
  if (/^paket im [a-z]*(?:zustell|verteil|paket)[a-z]*zentrum$/.test(text)) return 'in_transit';
  // Bring's hold at its terminal.
  if (/^(?:the )?shipment has been temporarily placed in (?:a |the )?warehouse$/.test(text)) return 'in_transit';
  // Take Send's first scan, its distribution centre taking the parcel in, as its own map reads it.
  if (/^enter the distribution cent(?:er|re)$/.test(text)) return 'accepted';
  // InPost UK's scans as Ship24 relays them: the sender's drop-off in a locker or at a store, then a hub's
  // outbound scan.
  if (/^parcel stored by (?:the )?customer$/.test(text)) return 'accepted';
  if (/^scan out hub$/.test(text)) return 'in_transit';
  // Vinted Go's scan, as Postal Ninja relays it, for a sender who began a drop-off at a locker and did not
  // finish it: the parcel is still with the sender, between the label and the drop-off.
  if (/^attempted but unfinished drop[- ]?off at (?:the |a )?locker$/.test(text)) return 'registered';
  // A partner network taking the parcel over mid-journey, as a provider relays it between a post's export
  // scans and the destination's freight scans, and a line's US hub after the flight ("Parcel received by in
  // JFK01.").
  if (/^(?:(?:the |your )?(?:item|parcel|package|shipment) )?(?:(?:has been|was) )?received by (?:the |a |our )?partner carrier$|^(?:(?:the |your )?(?:item|parcel|package|shipment) )?received by (?:in )?[a-z]{3}\d{2}\.?$/.test(text)) return 'in_transit';
  // MeiHoo Pegasus's scans at its operation centre, as 17TRACK relays them after the order: the centre handling
  // the package's data, which does not say it has the parcel, then the parcel about to leave the centre. The
  // Hualei platform's lines word the departure "Goods leave the operation center", and DHLink's lines through
  // Postal Ninja "Goods leave the operations center".
  if (/^operation cent(?:er|re) is processing (?:the )?(?:package|parcel|shipment) information$/.test(text)) return 'registered';
  if (/^(?:preparing to leave|(?:the )?goods leav(?:e|ing)) (?:the )?(?:[a-z]+ ){0,3}operations? cent(?:er|re)$/.test(text)) return 'in_transit';
  // PostNL's international scans as providers relay them without its categories, read as Spring GDS's map reads
  // them: the item prepared before its bulk handover, then PostNL's acceptance centre taking it in.
  if (/^(?:the )?item is ready for shipment$/.test(text)) return 'registered';
  if (/^consignment received at (?:the )?postnl acceptance cent(?:re|er)$/.test(text)) return 'accepted';
  // PostNL's domestic labels as a provider relays them: the shipment announced but not yet at PostNL, then,
  // after its sorting, the parcel linked to a packaging tool for the journey abroad and crossing the border.
  if (/^shipment expected,? but not yet arrived or processed at postnl$/.test(text)) return 'registered';
  if (/^parcel linked to (?:a |the )?packaging tool$|^(?:your |the )?(?:parcel|package|shipment|item) has crossed the border$/.test(text)) return 'in_transit';
  // La Poste's import moving on in the destination territory (ET3, "Votre envoi poursuit son acheminement sur
  // son territoire de destination"), as a provider words it.
  if (/^(?:your |the )?(?:shipment|parcel|package|item) continues its journey to (?:its|the) destination country$/.test(text)) return 'in_transit';
  // Its parcel and Chronopost's entering the destination country (EI), as a provider relays them with no code: in
  // transit, as Chronopost's map reads it.
  if (/^(?:le |votre )?(?:colis|envoi) (?:est )?entre dans (?:le|son) pays de destination$/.test(text)) return 'in_transit';
  // Chronopost's and DPD France's parcel held for the recipient's delivery instructions (SK), as a provider relays it
  // with no code and with its request for instructions after it: an exception, as Chronopost's map reads it.
  if (/^colis en attente d'informations complementaires de votre part\b/.test(text)) return 'exception';
  // UPS's scans as providers relay them without its activity codes, read as UPS's own map reads them: a delivery
  // change the receiver asked for, carried out, and a wrong company or receiver name holding the delivery.
  if (/^as requested, (?:the )?(?:ups my choice®? )?delivery change (?:was|has been) completed$|^(?:the )?(?:delivery )?address (?:was|has been) changed as (?:the )?(?:receiver|recipient) requested$/.test(text)) return 'in_transit';
  if (/^the company or receiver name is incorrect\. this will delay delivery\b/.test(text)) return 'exception';
  // ePost Global's row a minute after the shipping data, as providers relay it, read as its own map reads it:
  // the label, not a scan.
  if (/^shipment in transit to (?:the )?epost global processing cent(?:er|re)$/.test(text)) return 'registered';
  if (/^(?:received in office|export to foreign provider)$/.test(text)) return 'in_transit';
  // An address fixed after a problem with it, as FedEx and GOFO word it ("Address corrected."): the parcel moves on.
  if (/^address corrected\b/.test(text)) return 'in_transit';
  // ECMS's hand-over to the last-mile carrier, as providers relay it without ECMS's code.
  if (/^shipment is tendering to (?:a |the )?third[ -]?party carrier for final delivery$/.test(text)) return 'in_transit';
  // The UPU's mail events as posts word them for providers: the despatch abroad, marked "(EDI-received)" by a
  // post that has it from the sending post's electronic data, and the despatch to the destination country.
  if (/^send item (?:abroad|to (?:the )?destination country)(?: \(edi received\))?$/.test(text)) return 'in_transit';
  // Its events with the side in brackets, as posts' IPS trackers name them: an office of exchange receiving the
  // item, bound abroad (Otb) or from abroad (Inb), bagging it, alone or with the despatch, and the destination's
  // office sending it on to its own network.
  if (/^(?:receive item|item received) at (?:the )?office of exchange \((?:inb|otb)\)$|^send item to domestic location \(inb\)$/.test(text)
    || /^insert item into bag \((?:inb|otb)\)(?: and send item abroad)?$/.test(text)) return 'in_transit';
  // The same events of Correos de El Salvador as a provider translates them from its Spanish, "(entrada)" now as
  // "(inbound)", "(inb)" here, now as "(entrance)", read as its own map reads them.
  if (/^(?:receive shipment at (?:exchange|delivery) office|insert shipment into bag|send shipment to national location) \((?:inb|entrance|otb|exit)\)$/.test(text)
    || /^insert shipment into national bag$|^send shipment abroad \(received by edi\)$/.test(text)) return 'in_transit';
  // Pakajo's first rows as a provider relays them, before it has the parcel: its number made, the sender still to hand
  // the parcel over, and the shipment booked with the carrier that takes it on.
  if (/^the pakajo tracking number has been generated and the sender has packed the parcel\b|^the booking of the shipment has been confirmed$/.test(text)) return 'registered';
  // Correos de México's scans as a provider words them, read as its own map reads them: the posting at a post
  // office ("Depósito en Oficina de Correos", which 17TRACK relays as it is), then an office receiving the item on
  // its way and the item bagged for the destination's office. Not a delivery.
  if (/^post office drop ?off$|^deposito en oficina de correos$/.test(text)) return 'accepted';
  if (/^received at (?:the |a )?post office$/.test(text)
    || /^(?:piece|item) deposited in a bag and sent to (?:the )?destination country(?:'s)? office$/.test(text)) return 'in_transit';
  // Sent on to another country: "Sent abroad".
  if (/^(?:(?:the )?(?:shipment|parcel|package|item) )?(?:(?:has been|was) )?(?:sent|dispatched|forwarded) abroad$/.test(text)) return 'in_transit';
  // A post's departure from its country, as a provider words Poczta Polska's:
  // "Sending the package from Poland". Not a sender's drop-off at a point or shop.
  if (/^sending (?:the )?(?:package|parcel|item|shipment) from (?!.*\b(?:point|locker|shop|sender|branch)\b)[a-z][a-z .'-]{1,40}$/.test(text)) return 'in_transit';
  // Russian Post's operations as a provider words them: the item leaving the office that took it in or the office
  // of exchange, its export or import as international mail, and its release from the country it leaves. A release
  // names the country alone, not a place or a hold.
  if (/^processing: left (?:the )?(?:pickup|international exchange) location$|^(?:export|import) of international mail$/.test(text)) return 'in_transit';
  // Russian Post's notice of the day until which the branch keeps the item for its recipient, as a provider words it
  // beside the arrival where the item is handed out: "Kept at the branch until and including December 27th".
  if (/^kept at the branch until (?:and including )?[a-z]+ \d{1,2}(?:st|nd|rd|th)?$/.test(text)) return 'ready_for_pickup';
  if (/^released from (?!(?:the|a|an|our|your)\b)(?!.*\b(?:customs|hold|storage|warehouse|office|branch|depot|hub|facility|cent(?:er|re)|point|locker|quarantine|inspection|sender|shipper)\b)[a-z][a-z .'-]{1,40}$/.test(text)) return 'in_transit';
  // Deutsche Post's posting in a history dated by the day, "Die Sendung wurde am <day> eingeliefert.", in DHL's
  // English, which DHL gives and universal providers relay.
  if (/^the item was posted on \d{2}\.\d{2}\.\d{4}$/.test(text)) return 'accepted';
  if (/^(?:posting\/collection|posted|origin scan)$|received at (?:our |the )?(?:[a-z]+ )?origin (?:office|facility|hub)|dropped off (?:after|before) (?:the )?latest drop ?off time/.test(text)) return 'accepted';
  // Turned away rather than taken in: "Package not accepted by sorting center", which a provider words
  // "Inbound failure in sorting center" (Cainiao's SC_INBOUND_FAILURE).
  if (/(?:\b(?:not|never)|n't)(?: (?:be|been|being))? accepted\b|^inbound failure (?:in|at) (?:the )?sorting cent(?:er|re)$/.test(text)) return 'exception';
  // Nor is a pickup that did not happen. A parcel left uncollected or one the courier failed to collect is an
  // exception, as the carriers' own maps file it. One yet to be collected waits for the carrier or the recipient,
  // whichever the scan names, and one that may not happen ("if not collected") names no stage.
  // XDP's notice to the sender that a consignment it manifested has not been collected: the sender still has it.
  if (/^manifested but not collected (?:e-?mail|sms)\b/.test(text)) return 'registered';
  if (NOT_COLLECTED.test(text)) {
    if (/\b(?:if|unless|wenn|falls|si|qualora|caso)\b/.test(text)) return undefined;
    if (!/\b(?:yet|noch|encore|ancora|todavia|aun|ainda|jeszcze)\b/.test(text)) return 'exception';
    return COLLECTED_BY_CARRIER.test(text) ? 'registered' : new RegExp(RECIPIENT).test(text) ? 'ready_for_pickup' : undefined;
  }
  // A forwarder or its last-mile partner collecting a flight's parcels from the destination airport: "Picked up at
  // destination airport", as a provider relays Juxi Express's line after the flight landed.
  if (/^picked up (?:at|from) (?:the )?destination airport$/.test(text)) return 'in_transit';
  // BUFFALO's local courier collecting a parcel from BUFFALO's depot in South Africa, as Yanwen relays it after the
  // depot's receipt: "The parcel has been picked up from Buffalo. Site: <courier and depot>". The round follows.
  if (/^(?:the |your )?(?:parcel|package|shipment) (?:has been |was )?picked up from buffalo\b/.test(text)) return 'in_transit';
  // BUFFALO's warehouse in China taking in the seller's parcel, then sending it to the airport, as a provider relays them
  // after the order and before the flight: BUFFALO's tracker calls them "Enter Warehouse" and "Out of Warehouse".
  if (/^scanned in at buffalo china warehouse(?:: ?\[[^\]]{1,40}\])?$/.test(text)) return 'accepted';
  if (/^outbound from buffalo china warehouse$/.test(text)) return 'in_transit';
  // A Shenzhen forwarder's warehouse taking in the seller's parcel, then sending it off to wait for a flight, as
  // a provider relays JTHQ's warehouse and the partner feed WhatsShip carries ("scanned in Warehouse", "The Package Is
  // Ready for Shipped Out", "Waiting for flight loading information"); SFC's driver collecting the parcel from the shop.
  if (/^scanned in warehouse$|^sfc driver pick ?-?up$/.test(text)) return 'accepted';
  // JiaYou's, Techlink's and TipTop's warehouse in China taking the seller's parcel in, after the order and before it
  // leaves for the airport.
  if (/^the package has arrived at the warehouse and scanning is complete$/.test(text)) return 'accepted';
  if (/^the package is ready for shipped out$|^waiting for flight loading information$/.test(text)) return 'in_transit';
  // A consolidator's order before its warehouse has every parcel, and the last-mile carrier's label sent back for it,
  // as providers relay its first lines in Chinese and in their English ("Order successful, waiting for all packages to
  // arrive at the warehouse"; "Carrier has returned the waybill": the label, not the parcel); then the parcel sent off,
  // "The package has been shipped out".
  if (/^下单成功[,，] ?(?:等待包裹全部到仓|包裹待入库)$|^order successful[,，.]? ?waiting for (?:all )?(?:the )?packages? to arrive at (?:the )?warehouse$|^服务商回传面单$|^carrier has returned the waybill$/.test(text)) return 'registered';
  if (/^the package has been shipped out$/.test(text)) return 'in_transit';
  // A parcel at the last-mile courier's warehouse in the destination country, as a provider relays a forwarder's line
  // after the import clearance: "Local courier warehouse".
  if (/^local courier warehouse$/.test(text)) return 'in_transit';
  // A courier's own depot keeping the parcel between its unloading there and the round, as a provider relays FAN
  // Courier's "Shipment in the warehouse" (its H12, H13 and H15) for a parcel it delivers from abroad.
  if (/^shipment in the warehouse$/.test(text)) return 'in_transit';
  // A consolidator's hub putting the parcel into its bag for the destination country after the import clearance, with
  // the bag's id in brackets, as a provider relays HuaHan's: "Grouped when client bag scanned".
  if (/^grouped when client bag scanned(?: \([a-z0-9 ]{1,40}\))?$/.test(text)) return 'in_transit';
  // The pallets broken down after that pickup, before clearance, as DHLink's map reads its own and a provider relays them
  // for a Juxi Express parcel on that US line: "Pallet deconsolidation in progress".
  if (/^(?:flight arrived, )?pallet (?:breakdown|deconsolidation) in progress\.?$/.test(text)) return 'in_transit';
  // A forwarder's warehouse weighing and consolidating a parcel it holds, or giving it another last-mile carrier for
  // its weight, as a provider relays it: "Weighed at Warehouse", "Consolidation Completed".
  if (/^weighed at (?:the )?warehouse\.?$|^consolidation completed\.?$|^the warehouse changed the last mile vendor\b/.test(text)) return 'in_transit';
  // UniUni's local warehouse taking a parcel for delivery, and a driver given it shortly before the round goes out,
  // as Ship24 relays them for a parcel UniUni does not answer for: in transit, as UniUni's map reads its own transit to
  // the local warehouse (255).
  if (/^(?:the |your )?parcel (?:has been |was )?sent to (?:the )?local [a-z][a-z&' ]{0,40} warehouse for delivery$/.test(text)
    || /^(?:the |your )?parcel (?:has been |was )?assigned to (?:a |the |your )?delivery driver$/.test(text)) return 'in_transit';
  // Mondial Relay's English, as a provider relays it for a parcel filed under no carrier: its sender preparing the parcel
  // ("Colis en préparation chez l'expéditeur"), a logistics site taking it in, logged at every site it passes ("Aceite na
  // Agência …" in its Portuguese), and a site sending it on ("Colis expédié depuis le site …"), as its map reads them.
  if (/^parcel in preparation at the sender$/.test(text)) return 'registered';
  if (/^parcel (?:taken over by agency|shipped from the site) \S/.test(text)) return 'in_transit';
  // A carrier's receipt of a request about the parcel takes up the request, not the parcel, and moves nothing:
  // Mondial Relay's "Nous avons bien pris en charge de votre demande, une réponse vous sera apportée …".
  if (/\bprise? en charge (?:de )?votre demande\b/.test(text)) return undefined;
  // A pickup still to come ("will be picked up") is not one either.
  // A sender's despatch to Couriers Please, as a provider relays it hours before Couriers Please's first facility scan, is
  // its hand-over to that carrier, as one to DPD or GLS is.
  if (/accepted|(?<!\b(?:be|being) )picked up|pick up was successful|^drop off$|pick ?up scan|prepared the package for return to ups or pickup by ups|handed (?:over )?to (?:dpd|gls)|(?<!\b(?:be|being) )despatched to couriers ?please\b|package received at dhl|item booked|consignment was mailed|posted at (?:a |the )?(?:postal point|post office)|pris en charge|prise en charge|collecte.*(?:reussi|effectue)|recupere.*boite aux lettres|depose.*point postal|remis a (?:dpd|gls)|envoi.*depose|abholung.*erfolgreich|^(?:die sendung wurde )?erfolgreich abgeholt$|eingeliefert|an (?:dpd|gls) ubergeben|paket.*(?:angenommen|ubernommen)|ritiro.*(?:riuscito|effettuato)|pres[oa] in carico|affidat[oa] a (?:dpd|gls)|depositat.*punto postale|spedizione.*impostata/.test(text)) return 'accepted';
  // Taken in by the carrier: Royal Mail's "Item received by Royal Mail", a parcel shop's or a warehouse's
  // receipt, a forwarder's ("<company> has received the goods, <town>, <country>."), the sender's drop-off at a
  // SEUR pickup point, a collection carried out, and its English "Has been put into storage". A bare "Item
  // received" names no receiver and stays unread. The Hualei platform's arrival at a line's receiving point
  // (到达收货点) is a receipt too.
  if (/^到达(?:[a-z]{2,4})?收货点|^item received by royal mail$|\btaken over by one of our operators\b|\bwe've received your (?:parcel|package|item) at the parcel ?shop\b|^(?:(?:the |your )?(?:item|parcel|package|shipment) )?(?:was|has been) dropped off at (?:the |a )?parcel ?shop$|^(?![^,]*\b(?:recipient|consignee|receiver|customer|addressee|buyer|pick ?up point|parcel ?shop|locker|destination)\b)[a-z][\w&' -]{0,40} has received the goods(?:, [^,]{1,40}){0,2}\.?$|^the shipment has been deposited at a seur pickup point$|^(?:the |your )?collection (?:has been |was )?(?:carried out|completed)$|^已入库|^(?:(?:the |your )?(?:item|parcel|package|shipment) )?(?:has been |was )?put into storage$/.test(text)) return 'accepted';
  // The sender handing a parcel in at a shop that takes parcels, named after it, as a provider relays a Nordic carrier's
  // "Shipment has been handed in to <shop>": the carrier's collection follows.
  if (/^(?:the )?(?:shipment|parcel|package|item) (?:has been|was) handed in (?:to|at) (?!.*\breturn)[^.;]{1,80}$/.test(text)) return 'accepted';
  // DAO's "Handed in at daoSHOP", accepted in its own map, as providers relay it without a subject.
  if (/^handed in at (?:(?:a|the) )?[a-z]{0,12} ?shop$/.test(text)) return 'accepted';
  // Sender drop-offs at a parcel locker and a postbox, as providers relay Royal Mail's and another network's.
  if (/^sender advised item dropped off at parcel locker$|^sender dropped off (?:an |the )?item at (?:a |the )?parcel locker$|^dropped off at postbox$/.test(text)) return 'accepted';
  // Poste Italiane's drop-off at a Punto Poste or a Punto Poste-Locker in English ("presa in carico presso il Punto Poste").
  if (/^(?:the )?shipment has been taken over at the post (?:office|locker) point$/.test(text)) return 'accepted';
  // TNT Italy's drop-off at a FedEx Location, awaiting the courier, as providers relay it.
  if (/^spedizione affidata a una fedex location\b/.test(text)) return 'accepted';
  // The sender's drop-off at a parcel shop in German, which names the shop and its address before the verb:
  // "Die Sendung wurde vom Absender im PaketShop <shop>, <address> abgegeben", or "Das Gepäck …" for luggage.
  if (/^(?:die sendung|das gepack) wurde vom absender (?:im|in der|in einem|in einer) (?:[\w-]+ )?(?:paketshop|parcelshop|filiale)\b(?!.*\bnicht\b).*\babgegeben$/.test(text)) return 'accepted';
  // Hermes collecting the parcel from that shop, as Hermes Germany's own map reads it.
  if (/^(?:die sendung|das gepack) wurde von hermes aus dem paketshop abgeholt$/.test(text)) return 'accepted';
  // A Hermes hub preparing the parcel to go on, the hub before the verb or the country after it: "Die Sendung wurde in
  // <hub> für den Weiterversand vorbereitet", "… vorbereitet (<country>)".
  if (/^(?:die sendung|das gepack) wurde (?:in [^.;]{1,80}? )?fur den weiterversand vorbereitet(?: \([^()]{1,40}\))?$/.test(text)) return 'in_transit';
  // The same row in English, as Hermes Germany's English route words it: "The package was dropped off by the
  // sender at the PaketShop <shop>, <address>", and "The luggage was dropped off …" for its luggage service.
  if (/^(?:the |your )?(?:package|parcel|shipment|luggage) (?:was|has been) dropped off by the sender at (?:the |a )?(?:hermes )?(?:paketshop|parcel ?shop)\b/.test(text)) return 'accepted';
  // The hub's preparation in English, as Postal Ninja relays it: "The luggage was prepared for onward shipment in <town>".
  if (/^(?:the |your )?(?:package|parcel|shipment|luggage) (?:was|has been) prepared for onward shipment in [^.;]{1,80}$/.test(text)) return 'in_transit';
  // DPD Poland's scans as a provider words them: the sender's drop-off at a pickup point, and the pickup
  // point handing the parcel to DPD's courier, not a delivery round.
  if (/^sending the (?:package|parcel) at the pick ?up point$|^handing over the (?:package|parcel) to the courier$/.test(text)) return 'accepted';
  // DPD Portugal's depot scan after the collection (PEC, "Entrada em armazém"), in Ship24's words.
  if (/^warehouse reading$/.test(text)) return 'in_transit';
  // Its arrival at the delivering branch of the DPD country it was sent to, after the sorting centre there.
  if (/^acceptance of the (?:package|parcel) at the delivery branch abroad$/.test(text)) return 'in_transit';
  // The recipient's pickup point taking the parcel in, "Parcel collected by pickup point" on DPD Poland's own page.
  if (/^acceptance of the (?:package|parcel) at the pick ?up point$/.test(text)) return 'ready_for_pickup';
  // The UPU's event for an item reaching the office or point where its recipient collects it (EDH), as posts and
  // aggregators word it: "Item arrival at collection point for pick-up", "Receive item at collection point for pick-up (Inb)",
  // and La Poste's "Item arrived at the collection point waiting for your collect".
  if (/^(?:(?:the )?item )?(?:arrival|arrived|receive item) at (?:the )?collection point (?:for pick ?up|waiting for (?:your |the )?collect(?:ion)?)\b/.test(text)) return 'ready_for_pickup';
  // Royal Mail's mail centre scans as providers relay them, "Inward MC - Handheld Acceptance": the mail centre (MC)
  // taking the item in on its way, as Royal Mail reads its mail centre receipts.
  if (/^(?:inward|outward) (?:mc|mail centre) (?:[a-z]+ )?acceptance$/.test(text)) return 'in_transit';
  // PasarEX's import steps in Spanish, as a provider relays them: the order on record with the parcel still to come
  // ("Orden de pedido recibida - paquete no …"), then the consolidated cargo received for import and the parcel
  // taken into a warehouse after customs ("Ingresó a bodega"; its customs warehouse, "bodega aduanera", is customs).
  if (/^orden de (?:pedido|compra) recibida\b/.test(text)) return 'registered';
  if (/^carga consolidada para importacion recibida$|^ingreso a (?:la )?bodega$/.test(text)) return 'in_transit';
  // A forwarder's receipt at its warehouse in the sending country, as 17TRACK relays it before the
  // parcel departs that warehouse.
  if (/^(?:package|parcel) received (?:&|and) scanned at (?:the )?carrier's domestic warehouse$/.test(text)) return 'accepted';
  // The goods reaching the forwarder's receiving point, its first scan, before that warehouse receipt.
  if (/^(?:the )?goods (?:arrive|arrived|have arrived) at (?:the )?receiving point$/.test(text)) return 'accepted';
  // Admitted by the carrier: Correos's "Admitido", Correos Express's "Admitido en
  // oficina", a post's "Admisión país de origen". Admission still to come is registered above.
  if (/(?<!\b(?:no|nao) )\badmitid[oa]s?\b|\badmision (?:en origen|pais de origen)\b/.test(text)) return 'accepted';
  // The same in Correos's English, as a provider relays it.
  if (/^your shipment has been received at the point of origin$/.test(text)) return 'accepted';
  // J&T Mexico's courier collecting the parcel, as a provider relays it: "¡Recolección exitosa! El mensajero … recolectó tu envío".
  if (COURIER_COLLECTED.test(text)) return 'accepted';
  // Accepted by CTT: its "Aceite" state, and "O envio foi aceite" in its scans. A return request accepted is no parcel.
  if (/^aceite(?:\.|$)|\b(?:envio|objeto|objecto|encomenda|remessa) foi aceite\b/.test(text)) return 'accepted';
  // A cross-dock transfer, a flight taking off, gone or landing, a tally in a bonded
  // warehouse, a hand-over to the last mile being prepared or to an airline, a
  // parcel bagged, unbagged or consolidated onto a master air waybill (MAWB), a parcel
  // ready for a facility's outbound dispatch, leaving a warehouse or shipped out of it, and a
  // forwarder's inbound scan at a facility, which may follow in brackets, move
  // the parcel on.
  if (/\bcross ?dock(?:ed|ing)?\b|\bready for outbound\b|^(?:(?:item|parcel|package|shipment) )?inbound scan(?:ned|ning)?\b|\b(?:un)?bagg(?:ed|ing)\b|\b(?:master (?:air ?way ?bill|awb)|mawb)(?: (?:number|no))? (?:received|assigned|allocated)\b|^the flight's air waybill has been received$|\bhand ?over to (?:the |an )?(?:airline|air carrier)\b|^(?:(?:the |your )?(?:item|parcel|package|shipment) )?(?:(?:has )?left|(?:has been |was )?shipped out of) (?:the|our) warehouse$|\b(?:flight|leg)\b[^.;]*\b(?:is taking off|took off|has taken off|has left|landed)\b|\bflight (?:take ?off|landing)\b|^(?:initial|final) landing$|\bcargo tally in the supervised warehouse\b|\bprepared for (?:the )?last[- ]mile hand ?over\b/.test(text)) return 'in_transit';
  // A forwarder's leg to the next hub, as TipTop words it days or weeks before the delivery.
  if (/^send it to the next stop$/.test(text)) return 'in_transit';
  // CTT holding an item at an operations centre on its way, state and sentence, as a provider relays them: CTT's own map
  // reads its state 8 so.
  if (/^(?:em espera )?o envio encontra se em espera$/.test(text)) return 'in_transit';
  // The airline's notice of arrival (NOA) reaching the destination agent, after the landing and
  // before clearance, as Shouwu, JRT and the ground handlers word it, or as `respelled` words that.
  if (/^(?:the )?(?:noa|notice of arrival) (?:has been |was )?received$|^noa-notification of arrival\b|^the airport's cargo handler has announced the arrival$/.test(text)) return 'in_transit';
  // The destination airport's cargo terminal calling the agent to collect the goods, Cainiao's 目的港货站通知提货, as Ship24
  // relays it in English ("The destination port cargo terminal notifies the delivery"): the same notice, before clearance.
  if (/^(?:the )?destination (?:air)?port cargo terminal (?:notifies|notified|has notified) (?:the )?(?:delivery|pick ?up|collection)$/.test(text)) return 'in_transit';
  // A linehaul is the trunk haul between hubs, whatever was handed over.
  // A parcel at a distribution centre, the whole scan, as Lietuvos paštas words it. Other scans naming
  // such a centre, a courier's origin scan or a retailer's order sent to its store, say less.
  if (/^(?:the |your )?(?:parcel|package|shipment|item) is (?:now )?at (?:the |a )?distribution cent(?:er|re)$/.test(text)) return 'in_transit';
  // An item handed on to the local delivery network, the whole sentence, in French: on its way, not yet out.
  if (/^l'envoi est dans le reseau de livraison local$/.test(text)) return 'in_transit';
  // A delay notice that names no hold, the whole sentence, "There has been a delay with your delivery": the parcel
  // still moves. Wording that says it is held or blocked is an exception above.
  if (/^there (?:has|have) been (?:a |an )?(?:slight |short |small |unexpected )?delay (?:with|to|in) (?:your |the )?(?:delivery|parcel|package|shipment|order)\.?$/.test(text)) return 'in_transit';
  // A centre sending the parcel on to a station it names, as iMile's Italian centres word it:
  // "Parcel has been sent to AST 03". It comes after the rules above, so a sentence that goes on
  // to a pickup point, a delivery round or a return is read by them; a parcel sent back, or to
  // customs, is not one.
  if (/\b(?:parcel|package|shipment|item) has been sent to (?!(?:the |your |a )?(?:recipient|customer|consignee|addressee|buyer|customs|sender|shipper|seller|merchant|origin|return\w*)\b)/.test(text)) return 'in_transit';
  // wnDirect's scans as Ship24 relays them, the whole scan: the parcel scanned into the container or the vehicle that carries it on,
  // and a misroute, a parcel sorted to the wrong depot and sent on, which the right depot's arrival follows. A provider
  // also relays the misroute as "Item misrouted", and DHL's sentence in full: "The shipment was misrouted. The shipment
  // will be redirected and forwarded to the recipient. …".
  if (/^scanned (?:in)?to (?:a |the )?(?:container|vehicle)$|^(?:(?:item|parcel|package|shipment) )?mis ?rout(?:e|ed)$|^the shipment was mis ?routed(?:\. the shipment will be redirected and forwarded to the recipient\b.*)?\.?$/.test(text)) return 'in_transit';
  // Swiss Post's sort in a logistics centre as Ship24 relays it in English: "Classified, shipment has been classified in the
  // logistics centre". Only a sort in a centre: goods classified for customs or as dangerous are not.
  if (/\bclassified (?:in|at) (?:the |a )?(?:logistics|sorting|distribution|parcel|mail) cent(?:re|er)\b/.test(text)) return 'in_transit';
  // A parcel's air and sea legs and its arrival in the destination city, as a provider relays them in German: "An die
  // Fluggesellschaft übergeben", "Abgefahren vom Ursprungsport", "Am Zielhafen angekommen", "Ankunft in der Zielstadt, …".
  if (/^an (?:die )?fluggesellschaft ubergeben$|^abgefahren (?:vom|aus dem) (?:ursprungs|abgangs|ziel)(?:port|hafen)$|^am (?:ziel|ursprungs)(?:port|hafen) angekommen$|^ankunft in der zielstadt\b/.test(text)) return 'in_transit';
  // The local courier holding the parcel before it books the delivery, as a provider relays it in German: "Der Kurier hat
  // dieses Paket zur Zustellung erhalten und wird bald eine Lieferzeit festlegen". No round has started.
  if (/^der kurier hat (?:dieses|das|ihr) paket zur zustellung erhalten und wird bald eine (?:liefer|zustell)zeit festlegen$/.test(text)) return 'in_transit';
  if (/transit|\bline ?haul\b|en route|on (?:its|the) way|\bfacility\b|airport|\bleaving\b|\bdispatched\b|^delay(?:ed)?$|received by (?:the )?(?:local )?(?:delivery|logistics) company|\btransfer to (?:the |a |an )?(?:local |destination )?(?:acting |delivery |logistics |courier )?(?:company|agent|carrier|partner)\b|received by (?:postnl|uniuni)\b|notification.*sent to the recipient|notification of (?:the )?(?:delivery )?time ?(?:frame|slot|window) (?:has been |was )?sent$|delivery option requested|instruction de livraison recue|cambio (?:delle )?disposizioni di consegna|expedie (?:depuis|du|de)\b|acheminement|unterwegs|\bin viaggio\b|\bw drodze\b|\bonderweg\b|transport|trasport|arriv|depart|processed|processing completed|processing at (?:the )?(?:origin |destination )?branch\b|\breceipt of (?:the )?(?:package|parcel|shipment) at (?:the )?dpd branch\b|sorted|sorting|\btri\b|\btriee?s?\b|traitement|traite|sortier|bearbeitet|bearbeitung|elaborat|elaborazion|smistat|parcel cent(?:er|re)|delivery cent(?:er|re)|centre.*(?:colis|distribution)|paketzentrum|verteilzentrum|centro.*(?:pacchi|distribuzione)|\bcentro di consegna\b|depot|import scan|scan.*import|importscan|scansione.*import|delivery.*delayed|livraison.*(?:retard|report)|zustellung.*verzogert|consegna.*ritard|transferred|transfere|weitergeleitet|inoltrato|left.*(?:point|center)|quitte|verlassen|raggiunto|close bag|fermeture du sac|sack.*geschlossen|chiusura.*sacco|scanned into|scanned at (?:a |the )?checkpoint|dismantling the board|scanne dans|eingescannt|scansionat|\b(?:un)?loaded\b|^(?:item|parcel|shipment) distributed$|charg.*vehicule de transport|transportfahrzeug.*geladen|caric.*veicolo.*trasporto/.test(text)) return 'in_transit';
  // A consolidator's warehouse and air steps before the flight, as a provider relays them in Spanish: "Escaneo en almacén,
  // embolsado", "Escanear el recibo", "Salir del almacén", "Número de guía aérea maestra recibido", "Llegando al
  // aeropuerto de salida, en proceso de organizar", "Salió a tiempo del aeropuerto de origen". The shipment's data comes
  // first: "Se recibió la información del envío".
  if (/^escaneo en almacen\b|^escanear el recibo$|^salir del almacen$|^numero de guia aerea maestra recibido$|^llegando al aeropuerto de (?:salida|origen)\b|^salio a tiempo del aeropuerto de (?:origen|salida)$/.test(text)) return 'in_transit';
  if (/^se recibio la informacion del envio$/.test(text)) return 'registered';
  // An airline's receipt of the freight off a flight, as a provider relays it with the pieces and weight: "Received from
  // Flight, qty: 2, weight: 328".
  if (/^received from flight\b/.test(text)) return 'in_transit';
  // The same airline's freight papers taken in, with the pieces and weight: "Documents Received, qty: 6, weight: 984".
  if (/^documents received, qty: \d+(?:, weight: [\d.]+)?$/.test(text)) return 'in_transit';
  // A provider's flight-leg steps without their stage before them ("In transit to destination country. Flight"): "Flight",
  // "Transshipment - Transfer"; a Japanese customs bonded area's carry-in and carry-out as it words them, "Move in" and
  // "Move out"; and a consolidator's warehouse bagging the parcel, "Scanned for bundling".
  if (/^flight$|^transshipment\W+transfer$|^move (?:in|out)$|^scanned for bundling$/.test(text)) return 'in_transit';
  // A post's first steps as Postal Ninja relays them in English: the item announced before it is posted ("PRE-IMPOSITION"),
  // taken into the post ("ENTRY TO THE MAIL"), then sorted ("IN THE CLASSIFICATION PROCESS").
  if (/^pre\W*imposition$/.test(text)) return 'registered';
  if (/^entry to the mail$/.test(text)) return 'accepted';
  if (/^in the classification process$/.test(text)) return 'in_transit';
  // A forwarder's city legs as a provider relays them: "arrival city", then "leave the city" on the way to the round.
  if (/^(?:leave|left) the city$/.test(text)) return 'in_transit';
  // A last-mile depot readying the parcel for a later round, as a provider relays GOFO's "Preparing for delivery" after its
  // arrival at the regional facility: no round yet. DHLink, JS Express, YunExpress and others map the same words so.
  if (/^preparing for delivery$/.test(text)) return 'in_transit';
  if (/^enviad[oa]$|\bclasificad[oa]s?\b|\bclasificacion\b|\ben ruta\b|\ben camino\b|\bcargad[oa]s? (?:en (?:el )?|al )vehiculo\b|\bllegad[oa]s? (?:a|al|en)\b|\bllegada (?:a|al|en|de)\b|\bha llegado\b|\bllego (?:a|al)\b|\bsalida (?:de|del|desde)\b|\b(?:ha )?salido (?:de|del)\b|\bsalio (?:de|del)\b|\ben destino\b|\b(?:agencia|delegacion|plataforma|oficina|franquicia) (?:de )?destino\b|\b(?:unidad|centro|oficina|delegacion|base|agencia|plataforma) de reparto\b|\bcentro (?:de )?(?:clasificacion|distribucion|tratamiento|logistico|operaciones|operativo)\b|\blectura\b|\bleid[oa]s?\b|\brecepcionad[oa]s?\b|\bprocesad[oa]s?\b|\bexpedid[oa]s?\b|\btriagem\b|\btriad[oa]s?\b|\bem tratamento\b|\btratad[oa]s?\b|\bcentro (?:de )?(?:distribuicao|tratamento|triagem|operacional)\b|\bchegad[ao] (?:a|ao|no|na|em)\b|\bchegou (?:a|ao|no|na|em)\b|\bsaida (?:do|da|de|dos|das)\b|\bsaiu (?:do|da|de|dos|das)\b|\bem rota\b|\ba caminho\b|\bencaminhad[oa]s?\b|\b(?:em )?transferencia\b|\btransferid[oa]s?\b|\bprocessad[oa]s?\b|\brecebid[oa] (?:no|na|em) (?:centro|armazem|unidade|plataforma)\b|\brecibid[oa] en (?:el |la |nuestr[oa] )?(?:almacen|centro|delegacion|plataforma|hub|agencia)\b/.test(text)) return 'in_transit';
  // Accepted by a post, the whole scan, in Ukrainian ("Прийнято") or Russian ("Принято").
  if (/^(?:приинято|принято)$/.test(text)) return 'accepted';
  if (CYRILLIC_MOVED.test(text)) return 'in_transit';
  const relayed = russianPostRelayStage(text) ?? KAZPOST_LABELS.get(text);
  if (relayed) return relayed;
  // Russian Post's import or export of international mail as a provider translates it: "International mail import: …".
  if (/^international mail (?:import|export)\b/.test(text)) return 'in_transit';
  return undefined;
}

export function languageStageStatus(stage: Stage): CarrierStatus {
  if (stage === 'registered' || stage === 'pending') return 'pending';
  if (stage === 'delivered') return 'delivered';
  if (stage === 'out_for_delivery' || stage === 'ready_for_pickup') return 'out_for_delivery';
  if (stage === 'returned' || stage === 'failed_attempt' || stage === 'exception') return 'exception';
  return 'in_transit';
}
