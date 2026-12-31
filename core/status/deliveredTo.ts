/**
 * How a parcel was handed over, as the words of its delivery tell it: to the recipient, somebody else at the address, a
 * neighbour or a reception, into a mailbox or a locker, at the door, in a safe place, or collected by the recipient.
 *
 * Carriers write it inside sentences no list of wordings holds whole: with a place before it, a name, an hour or a hotline
 * after it, or as the receiver's type at the end. `scanTemplate()` asks here for a delivery that no entry of a carrier's
 * `statuses.json` says more of than that the parcel is delivered. A pattern says no more than its words do: a sentence
 * that leaves it open, as "collected or delivered", tells nothing.
 */
import type { ScanTemplate, TemplatedScan } from './templates.js';

const LETTER = String.raw`\p{L}`;
/** The words between others, not a part of one: "Tür" is no part of "Türkei". `\b` only knows the letters of English. */
const word = (words: string) => new RegExp(`(?<!${LETTER})(?:${words})(?!${LETTER})`, 'iu');

/**
 * Where a sentence stops telling the delivery: at the hotline, the courier's name, the card left in the mailbox, the advice to ask a
 * neighbour. "Delivered … from the Sender to the Recipient" is one carrier's farewell.
 */
const AFTERWORDS = new RegExp(String.raw`如有|如遇|如未|如需|若有|有事|快递员|投诉|感谢|`
  + String.raw`(?<!${LETTER})(?:if you|if there|for delivery issues|for further|carrier note|thank you for|please|check (?:your|with|the)|(?:all|more) (?:delivery )?details|`
  + String.raw`you can|the journey of|(?:son|leur) nom|(?:un )?avis (?:de|d['’]|a|dépos)|si vous|merci|veuillez|si tiene|si requier|por favor|se (?:você )?tiver|caso|`
  + String.raw`per favore|bitte|bei problemen|falls|wenn sie|eine benachrichtigung)(?!${LETTER})`, 'iu');

/** Words that leave open which of two ways it was. */
const OPEN = word(String.raw`(?:or|ou|oder|o|and/or)(?: that)? (?:the )?(?:(?:parcel|package|shipment|item) (?:is|was|has been) )?(?:collected|picked up|authori[sz]ed|autorizado|representative|abgeholt|retiré)`);

/** Something else that is collected at a delivery. */
const DUES = word(String.raw`(?:cash|cod|payment|signature|fees?|dut(?:y|ies)|tax(?:es)?|amount|money|charges?)[^.]{0,20}collected`);

/** English words for where a parcel is left, which street and town names hold too. */
const SPOT = String.raw`neighbou?rs?|(?:front|back|side|rear) ?(?:door|porch)|porch|doorstep|(?:mail|letter|post) ?box(?:es)?|(?:parcel )?lockers?|reception|concierge`;

/**
 * Words of a handover that tell of none: a way it was not ("not left with a neighbour"; "no" alone is also Portuguese for "in the"),
 * a mailbox too small, a street or town by such a name ("Porch Street"), and the collection from the sender.
 */
const ASIDE = new RegExp(String.raw`(?<!${LETTER})(?:`
  + String.raw`(?:not|never)(?: been)?(?: (?:left|delivered|given|handed(?: over)?|placed))?(?: (?:with|to|at|in|by|on))?(?: (?:an?|the|your))? (?:${SPOT})`
  + String.raw`|no neighbou?rs?|(?:nicht|niet) (?:beim?|an|bij|aan|in|im|vor|voor) (?:${LETTER}+ )?${LETTER}+`
  + String.raw`|(?:mail|letter|post) ?box (?:is |was )?(?:too small|full)`
  + String.raw`|(?:${SPOT}) (?:street|st|road|rd|avenue|ave|lane|ln|drive|hills?|town|city|village|square|county|creek|valley|heights)`
  + String.raw`|(?:collected|picked up) (?:from|at|by) (?:the |your )?(?:sender|shipper|seller)|(?:retirée?|récupérée?) (?:chez|auprès de) l['’]expéditeur`
  + String.raw`|ritirat[oa] (?:dal|presso il) mittente|(?:recogid[oa]|retirad[oa]) (?:del|en el|por el) remitente`
  + String.raw`|(?:levantad[oa]|recolhid[oa]|retirad[oa]) (?:no|do|pelo) remetente|(?:afgehaald|opgehaald) bij (?:de )?afzender)(?!${LETTER})`, 'giu');

const COLLECTED = 'collected_by_recipient';
const NEIGHBOR = 'delivered_neighbor';
const RECEPTION = 'delivered_reception';
const MAILBOX = 'delivered_mailbox';
const LOCKER = 'delivered_locker';
const DOOR = 'delivered_door';
const SAFE_PLACE = 'delivered_safe_place';
const NO_HANDOVER = 'delivered_no_handover';
const RECIPIENT = 'delivered_to_recipient';
const SOMEONE = 'delivered_at_address';

type Told = readonly [template: string, language: string, words: RegExp];

const TOLD: readonly Told[] = [
  // English, also as the lines that copy a local carrier's scans translate them.
  [COLLECTED, 'en', word(String.raw`(?:parcel|package|packed|shipment|item|order|consignment|receiver|recipient|consignee|customer|individual|successfully|been|today),? (?:has |have |is |was |been |successfully )*(?:collected|picked up)`
    + String.raw`|(?<!to be |can be |be )(?:collected|picked[ -]?up|pickup) (?:by|at|from) (?:the |your |a |an )?(?:[\w.-]+ ){0,2}?(?:recipient|receiver|consignee|customer|client|agent|locker|parcel ?shop|parcel ?station|packstation|service ?point|outlet|post office|postal facility|shop|store|hub|hive box)`
    + String.raw`|customer collection|to (?:the )?recipient at (?:a |the )?(?:fedex|ups|dhl|gls|parcel ?shop)`)],
  [COLLECTED, 'en', /^(?:delivered[,.]? )?(?:picked up|collected)(?: today)?\.?$/iu],
  [NEIGHBOR, 'en', word(String.raw`neighbou?rs?`)],
  [RECEPTION, 'en', word(String.raw`(?:at|to|in|with|by|is|type:?|position:?) (?:the |a )?(?:front desk|reception(?:ist)?(?! of)|concierge|mail ?room|gatehouse|security guard)|(?:front desk|mail ?room)(?= ?(?:/|$|[.,)\]】]))|concierge(?=$|[.,)\]】])`)],
  [RECEPTION, 'en', /[([【/,]\s*(?:reception(?:ist)?|front desk)\s*(?:$|[)\]】/.,])/iu],
  [MAILBOX, 'en', word(String.raw`(?:mail|letter|post) ?box(?:es)?|mail slot`)],
  [LOCKER, 'en', word(String.raw`(?:parcel )?lockers?`)],
  [DOOR, 'en', word(String.raw`(?:front|back|side|rear) ?(?:door|porch)|porch|doorstep|door/yard|(?:at|to|near|by|outside|in front of) (?:the |your |my )door`)],
  [SAFE_PLACE, 'en', word(String.raw`(?:safe|secure) ?(?:place|location|spot)`)],
  [NO_HANDOVER, 'en', word(String.raw`(?:left|position:?|type is|to|in|at) (?:at |in |on |the |your )*(?:garage|side door|lobby|storage unit|gated driveway|outbuilding|yard)|unattended`)],
  [NO_HANDOVER, 'en', /[(【]\s*garage\s*[)】]|garage\s*\/\s*other door/iu],
  [SOMEONE, 'en', word(String.raw`left with (?:an )?individual|(?:someone|an individual) at (?:the|your) (?:address|business|home|household)|directly to you or someone|self or family|family member|member of (?:the|your) (?:family|household)|colleague|co-?worker|roommate|housemate|spouse|in person \(to proxy\)`)],
  [SOMEONE, 'en', /(?:receiver type:?|received by)\s*【?\s*(?:family|familiar)\s*(?:$|[】.,)])/iu],
  [RECIPIENT, 'en', word(String.raw`(?:deliver(?:ed|y)|hand(?:ed)?(?: over)?|given|signed(?: for)?)[^.,;:]{0,40}? (?:to|by) (?:the |your )?(?:recipient|receiver|addressee|consignee)(?!(?:['’]?s)? address|['’]s|\s*/)|in person(?! \(to proxy)|against (?:the |a )?(?:PIN|QR)(?: or QR)? code`)],
  [RECIPIENT, 'en', /(?:receiver type:?|received by)\s*【?\s*self\s*(?:$|[】.,)])|delivered ?\(addressee\)/iu],
  // German.
  [COLLECTED, 'de', word(String.raw`(?:vom Empfänger|in der Filiale|im (?:Paketshop|GLS PaketShop)|aus (?:der |Ihrer )?(?:Packstation|Paketbox|Postempfangsbox))[^.]{0,40}? (?:abgeholt|entnommen)|wurde abgeholt`)],
  [NEIGHBOR, 'de', word(String.raw`(?:beim|bei (?:einem|einer|Ihrem|Ihrer|deinem|deiner)|an|an (?:einen|eine|Ihren|Ihre|deinen|deine|den|die)|Ihrem|Ihrer|deinem|einem|einer|zum|mit) Nachbar(?:n|in|schaft)?`)],
  [RECEPTION, 'de', word(String.raw`(?:am|beim|an der|an die|im|der|bei der|zum|vom) (?:Empfang|Rezeption|Pförtner|Portier|Poststelle|Pforte)`)],
  [NO_HANDOVER, 'de', word(String.raw`abgestellt ?/ ?eingeworfen`)],
  [MAILBOX, 'de', word(String.raw`Briefkasten|Postkasten|Hausbriefkasten`)],
  [LOCKER, 'de', word(String.raw`(?:in|an) (?:die |der |eine |einer |einem |ein |Ihre |Ihr )?(?:Packstation|Paketbox|Paketfach|Paketkasten|Schließfach|Empfangsbox|Paketstation)`)],
  [DOOR, 'de', word(String.raw`(?:vor|an) (?:der|die|Ihrer|Ihre|deiner|deine) (?:Haus|Wohnungs|Eingangs)?tür`)],
  [SAFE_PLACE, 'de', word(String.raw`Ablageort|Wunschort|Wunsch-Ablageort`)],
  [NO_HANDOVER, 'de', /Zustellart ist\s*【?\s*Garage/iu],
  [SOMEONE, 'de', word(String.raw`(?:an|von|durch) (?:(?:eine[mnr]?|Ihre[mnr]?|deine[mnr]?|die|den|der) )?(?:Kolleg(?:e|en|in|innen|[∗*:_]in)|Mitbewohner(?:in|[∗*:_]in)?|Mitarbeiter(?:in|[∗*:_]in)?|Familienmitglied|Angehörigen?|Hausbewohner)`)],
  [RECIPIENT, 'de', word(String.raw`(?:an (?:den|die) |dem |der |den )Empfänger(?:in)? (?:persönlich )?(?:übergeben|zugestellt|ausgehändigt|ausgeliefert)`)],
  // French.
  [COLLECTED, 'fr', word(String.raw`(?:colis|envoi|article|client|destinataire)[^.;]{0,20} (?:a été |est |l['’]a |a )?(?:retirée?|récupérée?)|(?:retirée?|récupérée?) (?:par|en|au|aujourd)`)],
  [NEIGHBOR, 'fr', word(String.raw`(?:un|une|votre|vos|le|la|au|des) voisine?s?`)],
  [RECEPTION, 'fr', word(String.raw`(?:au|à la|à l['’]|à votre|le|la|votre) ?(?:gardien(?:ne)?|accueil|concierge|loge|réception(?! d))`)],
  [MAILBOX, 'fr', word(String.raw`bo[iî]tes? (?:aux|à) lettres`)],
  [LOCKER, 'fr', word(String.raw`(?:en|dans (?:une|la|votre)) consigne|casier`)],
  [DOOR, 'fr', word(String.raw`(?:devant|à|sur le pas de|près de) (?:la|votre) porte|porte d['’]entrée|porche`)],
  [SAFE_PLACE, 'fr', word(String.raw`(?:lieu|endroit) s[uû]r`)],
  [SOMEONE, 'fr', word(String.raw`(?:un|une|votre) collègue|membre de (?:la|votre) famille|une personne (?:présente )?à (?:l['’]adresse|votre domicile)`)],
  [RECIPIENT, 'fr', word(String.raw`(?:livrée?|remise?|distribuée?|signée?)[^.;:]{0,40}? (?:au|par le) destinataire(?! ou)|(?:sur présentation|contre)(?: du| le)? (?:code PIN|QR code|code sécurisé|Chrono Pass)`)],
  // Italian. "Vicino alla porta" is near the door.
  [COLLECTED, 'it', word(String.raw`(?:pacco|spedizione|collo|destinatario|cliente)[^.;]{0,20} (?:è stat[oa] |ha )?ritirat[oa]|ritirat[oa] (?:da|dal|presso|in)|al destinatario presso un`)],
  [NEIGHBOR, 'it', word(String.raw`(?:a un|ad un|al|dal|da un|un|tuo|suo) vicin[oa](?: di casa)?(?! (?:a|al|alla|allo|agli|alle|all))`)],
  [RECEPTION, 'it', word(String.raw`portineria|portinai[oa]|(?:al|dal) portiere|(?:alla|in|dalla) reception`)],
  [MAILBOX, 'it', word(String.raw`cassett[ae] (?:postal[ei]|delle lettere|per le lettere|della posta)`)],
  [LOCKER, 'it', word(String.raw`(?:nel|in un|al) locker`)],
  [DOOR, 'it', word(String.raw`(?:vicino|davanti|accanto) all[ao] (?:tua |sua )?porta|(?:alla|sulla) porta|portico d['’]ingresso`)],
  [SAFE_PLACE, 'it', word(String.raw`(?:luogo|posto) sicuro`)],
  [SOMEONE, 'it', word(String.raw`(?:un )?familiare|(?:un |una )?collega|convivente`)],
  [RECIPIENT, 'it', word(String.raw`(?:consegnat[oa]|firmat[oa])[^.;:]{0,30}? (?:al|dal) destinatario(?! o)`)],
  // Spanish and Portuguese, which share some words: those that tell which of the two it is come first.
  [COLLECTED, 'pt', word(String.raw`(?:levantad[oa]|recolhid[oa]|retirad[oa]) (?:pel[oa]|no|na|do|da|num|numa|hoje)`)],
  [COLLECTED, 'es', word(String.raw`(?:recogid[oa]|retirad[oa]) (?:por|en|hoy|del?)|(?:cliente|destinatario) ha (?:recogido|retirado)`)],
  [NEIGHBOR, 'pt', word(String.raw`vizinh[oa]s?`)],
  [NEIGHBOR, 'es', word(String.raw`vecin[oa]s?`)],
  [RECEPTION, 'pt', word(String.raw`portaria|porteir[oa]|(?:na|à|pela) rece[pç]*[cç][aã]o`)],
  [RECEPTION, 'es', word(String.raw`conserjer[ií]a|conserje|porter[ií]a|(?:en|a la|por la) recepci[oó]n`)],
  [MAILBOX, 'pt', word(String.raw`caixa (?:de |do )correio`)],
  [MAILBOX, 'es', word(String.raw`buz[oó]n`)],
  [LOCKER, 'pt', word(String.raw`(?:num|no|ao) (?:cacifo|locker|armário)|em um (?:locker|armário)`)],
  [LOCKER, 'es', word(String.raw`(?:en|a) (?:un |la |una )?(?:taquilla|casillero|locker)`)],
  [DOOR, 'pt', word(String.raw`(?:à|na) (?:sua )?porta`)],
  [DOOR, 'es', word(String.raw`(?:en|junto a|cerca de|frente a) (?:la|su|tu) puerta|puerta (?:de entrada|principal)`)],
  [SAFE_PLACE, 'pt', word(String.raw`local seguro`)],
  [SAFE_PLACE, 'es', word(String.raw`lugar seguro`)],
  [NO_HANDOVER, 'pt', word(String.raw`quintal|garagem`)],
  [SOMEONE, 'pt', word(String.raw`membro da família|(?:signatário é|recebido por|received by)\s*[\[【]?\s*(?:o |um )?familiar|colega`)],
  [SOMEONE, 'es', word(String.raw`familiar|compañer[oa]`)],
  [RECIPIENT, 'pt', word(String.raw`(?:entregue|assinad[oa]|recebid[oa])[^.;:]{0,30}? (?:ao|pelo) (?:próprio |destinat[aá]rio(?! ou))|recebid[oa] por proprietário`)],
  [RECIPIENT, 'es', word(String.raw`(?:entregad[oa]|firmad[oa]|recibid[oa])[^.;:]{0,30}? (?:al|por el) destinatario(?! o)`)],
  // Dutch and Polish.
  [COLLECTED, 'nl', word(String.raw`(?:pakket|zending|ontvanger|klant)[^.;]{0,30} (?:afgehaald|opgehaald)`)],
  [NEIGHBOR, 'nl', word(String.raw`(?:bij|aan) (?:de |je |uw )?(?:buren|buurman|buurvrouw)`)],
  [MAILBOX, 'nl', word(String.raw`brievenbus`)],
  [DOOR, 'nl', word(String.raw`(?:voor|bij) de (?:voor)?deur`)],
  [RECIPIENT, 'nl', word(String.raw`(?:bezorgd|overhandigd|afgeleverd) (?:bij|aan) (?:de )?(?:ontvanger|geadresseerde)`)],
  [COLLECTED, 'pl', word(String.raw`odebran[aey] (?:przez (?:klienta|odbiorcę|adresata)|w punkcie|z (?:automatu|punktu|paczkomatu))`)],
  [NEIGHBOR, 'pl', word(String.raw`sąsiad(?:a|ki|owi|ce|em)?`)],
  [RECEPTION, 'pl', word(String.raw`recepcj[iaięą]|portierni?[aięą]?|portier(?:a|owi)?`)],
  [MAILBOX, 'pl', word(String.raw`do skrzynki(?: pocztowej| na listy)?`)],
  [DOOR, 'pl', word(String.raw`pod drzwiami`)],
  [RECIPIENT, 'pl', word(String.raw`(?:doręczon|dostarczon|wydan)[aey] (?:do )?(?:odbiorcy|adresatowi|adresata|do rąk własnych)`)],
  // Chinese: the label of who signed, or the sentence of the station the recipient collected at.
  [COLLECTED, 'zh', /[（(]凭取件码|在.{1,60}(?:取件|领取)|(?:已|被)(?:取走|领取|取件|自提)|(?:已从|从).{1,60}取出/u],
  [NEIGHBOR, 'zh', /邻居/u],
  [RECEPTION, 'zh', /前台|门卫|保安|物业|传达室|收发室|门岗|值班室/u],
  [MAILBOX, 'zh', /信箱|信报箱/u],
  [LOCKER, 'zh', /丰巢|快递柜|智能柜|自提柜|蜂巢/u],
  [DOOR, 'zh', /(?:家|房|厂|厂房|公司|单位|办公室)门口|门口(?=$|\s*[】）)\]。，,；]|代?签收)|家门前/u],
  [SOMEONE, 'zh', /家人|家属|亲属|亲友|同事|同学|朋友|室友/u],
  [RECIPIENT, 'zh', /本人|收件人已签收|(?:由|交付)收件人(?:签收)?(?=$|[。，,；])/u],
];

/** The label a carrier fills in at the end, as in "[Name] [Receptionist]": it outweighs a name before it, whose words can be a courier's. */
const LABEL = /[[【]([^[\]【】]+)[\]】]\s*[.。]?\s*$/u;
const LABELS: ReadonlyArray<readonly [template: string, words: RegExp]> = [
  [NEIGHBOR, /^neighbou?r$/iu], [RECEPTION, /^receptionist$/iu], [SOMEONE, /^family member$/iu],
];

/** The language of no reader: each reads the template, and not the carrier's words, which are in two languages. */
const NOBODYS = 'und';

/** Whether a sentence the words of `language` were found in is in another, as an English label at the end of a Portuguese one. */
const mixed = (language: string, sentence: string) => language === 'en' ? /[^\P{L}A-Za-z]/u.test(sentence)
  : language === 'zh' && /[A-Za-z]{4,}/u.test(sentence);

/** How a delivery in the words of `text` was handed over, and the language they say it in. What they name first counts, since a second is where that lies or whom to ask. */
function told(text: string): ScanTemplate | undefined {
  const label = LABEL.exec(text)?.[1]?.trim();
  const named = label ? LABELS.find(([, words]) => words.test(label)) : undefined;
  if (named) return { id: named[0], language: NOBODYS };
  const end = AFTERWORDS.exec(text)?.index ?? text.length;
  const sentence = text.slice(0, end).normalize('NFC').replace(/\s+/gu, ' ').replace(ASIDE, ' ').trim();
  if (!sentence || OPEN.test(sentence) || DUES.test(sentence)) return undefined;
  const found = TOLD.flatMap(([id, language, words]) => {
    const at = words.exec(sentence)?.index;
    return at === undefined ? [] : [{ id, language, at }];
  });
  // A parcel collected from a locker was in one: who has it now counts.
  const first = found.find(({ id }) => id === COLLECTED) ?? found.sort((a, b) => a.at - b.at)[0];
  return first && { id: first.id, language: mixed(first.language, sentence) ? NOBODYS : first.language };
}

const AT_ADDRESS: ReadonlySet<string> = new Set([NEIGHBOR, RECEPTION, MAILBOX, DOOR, SAFE_PLACE, NO_HANDOVER]);
/** "Brought up to the door" and "delivered to the address", which name no spot. */
const UP_TO_DOOR = /送货上门|按址投递/u;

/** Whether the words of a delivery put it at an address, by its door, box, desk or neighbour: whatever scan came before, nobody collected the parcel. */
export function broughtToAddress(description: string | undefined): boolean {
  const text = description ?? '';
  return AT_ADDRESS.has(told(text)?.id ?? '') || UP_TO_DOOR.test(text.slice(0, AFTERWORDS.exec(text)?.index));
}

/**
 * The template of a scan whose entries name `template` for it, or none: of a delivery they say nothing more of, the handover its
 * words tell. In words of another language than the entry's, the template is for every reader.
 */
export function handoverTemplate(scan: TemplatedScan, template: ScanTemplate | undefined): ScanTemplate | undefined {
  if (scan.stage !== 'delivered' || (template && template.id !== 'delivered')) return template;
  const handover = told(scan.description);
  if (!handover || !template) return handover ?? template;
  const alike = template.language.split('-')[0] === handover.language;
  return { id: handover.id, language: alike ? template.language : NOBODYS };
}
