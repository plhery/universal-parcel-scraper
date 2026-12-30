import { namedCourier } from '../result/courier.js';
import { escapeRegExp } from '../transport/text.js';

/** A PIN, a one-time password or passcode, or an access, pickup, delivery or verification code. */
const CODES = /\bpin\s*:|\b(?:pin|otp)\s*(?:is\s*)?[=#-]?\s*\d|\botp\b|one[- ]time (?:password|passcode|code|pin)|pass ?code|(?:access|security|pickup|collection|delivery|verification|secret|locker|unlock|retrieval) code|取件[码碼]|取[货貨][码碼]|提[货貨][码碼]|提件[码碼]|取件密[码碼]|[验驗][证證][码碼]|[开開]箱[码碼]|code (?:secret|de livraison|de v[ée]rification|confidentiel)|(?:teslimat|do[gğ]rulama|teslim) kodu|kode (?:verifikasi|pengambilan|ambil)|codice (?:di )?(?:sblocco|verifica|segreto)|c[oó]digo de (?:verificaci[oó]n|verifica[cç][aã]o|confirmaci[oó]n)|code (?:de retrait|d['’]acc[eè]s)|abholcode|zugangscode|codice (?:di ritiro|di accesso)|c[oó]digo (?:pin|secreto|de (?:recogida|retirada|retiro|acceso|acesso|entrega|seguridad|seguran[cç]a|levantamento|recolha|desbloqueo|desbloqueio|apertura|abertura))/i;
/** Who signed, a door or house number, or the code of the gate before it. */
const PEOPLE_AND_DOORS = /(?:door|house) (?:no\b|number)|\bgate code\b|bezorgd\s*[-–—]\s*ontvangen door\b|signed (?:for )?by|signature|numero civico|firmato da|signe par|signé par|num[eé]ro de (?:rue|maison)|hausnummer|unterschrieben von|firmad[oa] por|firma del destinatari|assinad[oa] por|assinatura|n[uú]mero (?:de (?:portal|puerta|casa|piso|vivienda|pol[ií]cia)|da (?:porta|casa))|(?:porta|puerta) n\.?\s?[º°]|n\.?\s?[º°] (?:de |da )?porta|\bporte\s+(?:n[º°.]?\s*)?\d{1,4}\b|\besc(?:alier)?\.?\s+\d{1,3}\b/i;

/** The recipient, the person who brings the parcel and the neighbour who took it, as carriers label them. */
const PEOPLE = [
  String.raw`recipient|receiver|consignee|addressee|destinat[aá]ri[oa]|destinataire|empf[aä]nger(?:in)?|ontvanger|geadresseerde|odbiorc[ay]|p[rř][ií]jemc[eai]|c[ií]mzett|destinatar(?:ul)?|al[ıi]c[ıi]`,
  String.raw`mottagare|modtager|mottaker|vastaanottaja|gav[eė]jas|sa[nņ][eē]m[eē]js|saaja|primatelj|primalac|prejemnik|penerima|ng[uư][oờ]i nh[aậ]n|παραλ[ηή]πτης|получател[ьяю]|одержувач[ау]?|отримувач[ау]?|المستلم|הנמען|ผู้รับ`,
  String.raw`(?<!to )courier|driver|delivery ?(?:man|person|agent|rider|associate|executive)|rider|postman|repartidora?|mensajer[oa](?: de entrega)?|entregadora?|motorista|motoboy|carteir[oa]|livreu(?:r|se)|coursier|facteur|factrice|chauffeur`,
  String.raw`zusteller(?:in)?|kurier|fahrer(?:in)?|bezorger|corriere|autista|postino|kur[yý]r|kuri[eé]r|[rř]idi[cč]|doru[cč]ovate[lľ]|fut[aá]r|curier(?:ul)?|kurye|da[gğ][ıi]t[ıi]c[ıi]|s[uü]r[uü]c[uü]|kurjeris|kuller|dostavlja[cč]`,
  String.raw`kurir|pengemudi|penghantar|b[uư]u t[aá]|t[aà]i x[eế]|курьер|кур['’]?[єе]р|куриер|водител[ья]|водій|διανομ[εέ]ας|المندوب|السائق|השליח|พนักงาน(?:จัดส่ง|นำส่ง)|คนขับ`,
  String.raw`neighbou?r|vecin[oa]|vizinh[oa]|voisine?|nachbar(?:n|in)?|buren|buur(?:man|vrouw)|s[aą]siad(?:a|ka)?|soused[ae]?|szomsz[eé]d|kom[sş]u|granne|nabo|naapuri|сосед[ау]?|сусід[ау]?`,
].join('|');
/** Where the parcel is brought, and what the recipient asked for its delivery or where it is left. */
const DOORSTEP = [
  String.raw`(?:delivery|shipping|(?:consignee|recipient|receiver|customer|client)s?(?:['’]s)?(?: full)?) address|delivery (?:note|instruction|remark)s?|(?:note|instruction)s? (?:for|to) (?:the )?(?:courier|driver)|safe ?place`,
  String.raw`(?:direcci[oó]n|domicilio) (?:de entrega|del destinatario)|(?:endere[cç]o|morada) de entrega|(?:notas?|instruc[cç]?[ioõ][oõn]es|observa[cç][ioõ][oõn]es) (?:de|para la) entrega|lugar seguro|local seguro`,
  String.raw`adresse de (?:livraison|distribution)|(?:notes?|consignes?|instructions?) de livraison|lieu s[uû]r|(?:zustell|liefer|empf[aä]nger)(?:adresse|anschrift)|(?:zustell|liefer)hinweise?|abl(?:age|iefer)ort|abstellort|wunschort`,
  String.raw`(?:aflever|bezorg)(?:adres|instructies?)|indirizzo (?:di consegna|del destinatario)|(?:note|istruzioni) (?:di|per la) consegna|adres (?:dostawy|dor[eę]czenia|odbiorcy)|(?:uwagi|instrukcj[ae]) (?:do |dla )?(?:dostawy|dor[eę]czenia|kuriera)`,
  String.raw`adresa (?:doru[cč]en[ií]|dodania|de livrare|dostave)|(?:sz[aá]ll[ií]t[aá]si|k[eé]zbes[ií]t[eé]si) c[ií]m|teslimat (?:adresi|notu)|leveransadress|leveringsadresse|toimitusosoite`,
  String.raw`адрес[ау]? (?:доставки|получателя|одержувача|отримувача|вручения)|комментарий (?:к доставке|для курьера)|عنوان التسليم|ที่อยู่(?:จัดส่ง|ผู้รับ)|đ[iị]a ch[iỉ] (?:giao|nh[aậ]n)(?: h[aà]ng)?|alamat (?:pengiriman|penerima)|catatan pengiriman`,
].join('|');
const EASTERN = [
  '收件人|收[货貨]人|[签簽][收]人|快[递遞][员員]|小件[员員]|派[件送][员員人]|配送[员員]|投[递遞][员員]|[揽攬](?:收[人员員]|件[员員])|[业業][务務][员員]|司[机機]|[骑騎]手|小哥|[邻鄰]居|(?:收件|派送|派件|配送|收[货貨]|送[货貨])地址',
  '受取人|配達員|配達担当者?|ドライバー|隣人|お届け先|配達先|수령인|받는 ?(?:분|사람)|(?:배송|택배|담당) ?기사|배달원|집배원|이웃|배송 ?주소|배송지',
].join('|');
/**
 * What stands behind a label when nothing of a person does: a mask, a telephone or its label (a host can cut the number
 * alone), no value, the recipient in person, a sentence, or a shop or a locker that takes the parcel in.
 */
const NO_DETAIL = String.raw`(?!\s*(?:\p{L}{0,2}\*{2,}|\+?\d[\d -]{6,}|如有|本人|(?:电话|電話|tel|phone|null|none|n\/a|unknown|undefined|packstation|pa[ck]+(?:et|age)?shop|parcel ?shop|(?:post)?filiale|pickup)(?!\p{L})))\s*[\p{L}\p{N}]`;
/**
 * A label and what it names: "Recipient: …", "Courier [ … ]", "Delivery note: …", "快递员【…】". A label in brackets itself
 * ("[Recipient not at home]"), one a sentence goes on after, and what somebody asked for ("Order triggered by recipient:
 * Forward") name nobody. A second pair of brackets after the first gives sites ("O entregador [town] [branch]").
 */
const LABELLED = new RegExp([
  String.raw`(?<![\p{L}\p{N}]|(?<!\p{L})by (?:the )?)(?:${PEOPLE})(?:['’]s)?(?: (?:name|details?|info(?:rmation)?|asignado|assigned))?(?:\s*[:：]|\s+(?:is\s+)?(?=[[【][^\]】]*[\]】](?!\s*[[【]))[[【])${NO_DETAIL}`,
  String.raw`(?<![\p{L}\p{N}])(?:neue )?(?:${DOORSTEP})\s*[:：]${NO_DETAIL}`,
  // The same in brackets, "delivered to a safe place (…)", where a neighbour's name stands too. "ATL" is the authority to leave.
  String.raw`\bsafe ?place\s*[(（](?!\s*ATL\s*[)）])${NO_DETAIL}`,
  String.raw`(?:${EASTERN})(?:姓名)?\s*[:：【[(（]${NO_DETAIL}`,
  // The keeper of the branch that holds the parcel, whom the recipient can call: Jańa Post's "Manager: 【…】, phone: 【…】".
  String.raw`(?<![\p{L}\p{N}])manager\s*[:：]\s*[[【]?${NO_DETAIL}`,
  // J&T's Mexican wording, which other carriers pass on: "El mensajero de J&T asignado … recolectó tu envío".
  String.raw`mensajero de(?: J&T)? asignado ${NO_DETAIL}`,
].join('|'), 'iu');

// Who comes for a parcel in China, and the words that follow them where no name does: "快递员已送达", "快递员正在派送", "快递员上门取件".
const STAFF = '快[递遞][员員]|小件[员員]|(?:派[件送]|配送|投[递遞]|[揽攬][收投件]|收[派件]|取件|[业業][务務]|送[货貨])[员員]|司[机機]|小哥';
const NOT_A_PERSON = String.raw`[已将將正会會未不无無没沒再暂暫尽盡可即就在到把代帮幫派送取揽攬收你您预預稍很因按根与與前接等们們]|[今明][天日早晚]|多次|原因|安排|工作|[上中下]午|上[门門]|于\s*\d|[马馬]上|[电電][话話]|[手联聯]|(?:师|師)傅`;

/**
 * The courier where a carrier's own words name them without such a label: a staff number before the name ("派件员12345+…"),
 * "快件交给…（电话:…）" unless a shop or a locker takes the parcel, "to your address by …" unless a day or an hour follows,
 * and a round's "Delivering (…, <telephone>)". Speedaf, JD, Flash Express, Delhivery, Pathao, J&T in Brazil, Pos Indonesia,
 * Uzbekistan Post and DPD UK have a sentence of their own for the round, whose courier no label announces. RAM's collections name the driver, or the sender who asked for them:
 * "COLLECTION ASSIGNED TO <driver> (<plate>)", "RAMMobile Collected by <driver>", "COLLECTION REQUESTED BY <sender>".
 */
const UNLABELLED_COURIER = new RegExp([
  String.raw`(?:快[递遞][员員]|派[件送][员員人]|配送[员員])\s*[a-z]?\d+\+\p{Script=Han}`,
  // "快递员…送达代收点", "由快递员…上门取件", "揽收员…已取件", "极兔小哥…正在派件": a name between who comes and what they do.
  String.raw`(?:${STAFF})\s*(?!${NOT_A_PERSON})\p{L}[^，,。；;：:（(【\[]{0,60}?(?:送[达達]|上[门門][取揽攬收]|已[取揽攬收]件|[揽攬]收|已?[电電][话話][联聯][系繫]|正在(?:[为為]您)?派|在[^，,。；;]{2,30}[暂暫]存)`,
  String.raw`(?:${STAFF}|送[货貨]人|[揽攬]件人|[扫掃]描人)(?:姓名\s*[:：]|是)\s*[【\[]?${NO_DETAIL}`,
  String.raw`快件交[给給][【\[]?(?!\p{Script=Han}*(?:站|柜|櫃|店|巢|超市|代收|物[业業]|中心|[递遞件送][员員]|司[机機]|小哥))\p{Script=Han}{2,4}(?:[（(]|[】\]]?[，,][^，,。]{0,20}(?:[联聯][系繫][电電][话話]|派[送件]))`,
  // Who collected it, right before their mobile: "…营业部<name>（<phone>）已揽收", where a branch's own name ends in what it is.
  String.raw`\p{Script=Han}(?<![部站店点點司处處厅廳仓倉队隊组組心所局])[（(]1[3-9]\d[\d*]{8}[)）]\s*已?[揽攬][收件]`,
  // Yunda's "【branch】的<name>已取件", whose phone goes before the scan is kept.
  String.raw`】的(?!(?:${STAFF}|[快邮郵][件递遞]|包裹|[货貨][物品]?|物品|[订訂][单單])\s*已)[^，,。；;：:（(【】]{1,20}(?:[（(][^）)]{0,30}[）)])?\s*已(?:[取揽攬收]件|[揽攬]收)`,
  // YTO's round with the courier and their phone behind it: "派件扫描 (<name>, <phone>)".
  String.raw`(?:派[件送]|投[递遞])[^()（）]{0,10}\([^()]{2,80}, ?\+?\d[\d -]{6,}\)`,
  // Korea Post's "배달준비(집배원 <name> <phone>)", and the round STO writes with the courier alone in the brackets.
  String.raw`집배원\s*\p{Script=Hangul}{2,4}[\s/]+\d[\d-]{7,}|\bout for delivery \((?!派|配|正在|快[递遞])\p{Script=Han}{2,4}\)`,
  String.raw`\bto your address by\s+(?!(?:the|our|your|an?|end|close|to(?:day|morrow|night)|noon|midnight|(?:early |late )?(?:morning|afternoon|evening)|(?:next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|[a-z]{3,9}\.? \d{1,2}(?!\d)|couriers?|drivers?)(?!\p{L}))\p{L}`,
  String.raw`\b(?:delivering|out for delivery|delivery scheduled|courier)\b[^()]*\([^()]{2,80}, ?\+?\d[\d -]{6,}\)`,
  String.raw`\bcourier is\s*(?:【${NO_DETAIL}|(?!(?:on|at|in)(?!\p{L}))\p{L}[^,，()【】]{1,60}[,，]\s*(?:(?:tele)?phone(?!\p{L})|\+?\d[\d -]{6,}))`,
  // Speedaf's "Received in <site>, Pick-Up Courier is <name>", also "The pick-up is <name>", and ZTO International's "the scanner is <name>".
  String.raw`(?:\bpick-?up courier|\breceived in\s*[^,，]{1,80}[,，]\s*the pick-?up|\bthe (?:scanner|dispatcher|picker)) is\s*[【@]?(?!(?:on|at|in|the|an?|your|not|now|being|currently|already|assigned|scheduled|ready)(?!\p{L}))\p{L}`,
  String.raw`操作[员員]\s*\p{Script=Han}{2,4}\s*进行处理`,
  String.raw`\bbeing delivered by [^()]{2,40}\(${NO_DETAIL}`,
  String.raw`\bexecutive (?!is\b)\p{L}[^()]{0,60} is on (?:the|their|his|her) way\b`,
  String.raw`\bassigned to \(?\p{L}[^()]{0,80}[(-]\+?\d[\d -]{6,}\) for delivery\b|\bdeliver(?:y)? man \(${NO_DETAIL}`,
  String.raw`\bJ&T courier\s*(?!(?:is|has|will|already|just|successfully)\b)\p{L}[^,，。]{1,60}(?:Delivering|Picked up)`,
  // SiCepat's "Paket dibawa [SIGESIT - …]", J&T's "at … Drop Point by …" and "Courier […] [<telephone>]", Thailand Post's round.
  String.raw`\[\s*SIGESIT\s*-\s*\p{L}|\bDrop Point by \p{L}|\bcourier \[${NO_DETAIL}[^\]]{0,60}\]\s*\[\+?[\d ]*\]|\bout for delivery \[[^\]]{0,80}\] \(${NO_DETAIL}`,
  String.raw`\bmensajero de (?:J&T )?Express\s+(?!(?:ya |asignado )?está )[\p{L}\d][^()]{1,80}?(?: ?\([^()]{0,30}\))? está en camino`,
  String.raw`\bpackage (?:has been|was) (?:given|handed) to (?!(?:the|our|your|an?|local)(?!\p{L}))\p{L}[^,()]{1,60}[,.]+ (?:and )?it is (?:currently )?on the way for delivery`,
  String.raw`\bcourier['’]s name is ${NO_DETAIL}|\bparcel created by (?!(?:the|an?|our|your|sender|shipper|merchant|customer|seller|partner)(?!\p{L}))\p{L}`,
  String.raw`\|\s*(?!kurir|petugas)\p{L}[^|]{1,60} sudah ditugaskan`,
  // Pos Indonesia names who did each step: "melewati proses Penerimaan (…) oleh : <name> di SPP …", "selesai dikirim oleh <name> (<staff number>)".
  // Wahana's round has its office first: "pengantaran oleh kurir <office>, <name>".
  String.raw`\bmelewati proses [^,|]{1,60}? oleh\s*:?\s*(?!(?:kurir|petugas|agen|mitra|tim|pihak|sistem|system|kantor|gudang|penjual|pengirim)(?!\p{L}))\p{L}|\bdikirim oleh \p{L}[^()]{0,60}\(\d+\)|\boleh kurir [^,|]{1,60}, ?\p{L}`,
  String.raw`(?:В пути для доставки|(?:первая|вторая|третья) попытка доставки|адресу не найден) \(${NO_DETAIL}`,
  String.raw`\byour driver (?!won\b)\p{L}[^.,;!?]{0,59} won['’]t be back\b|\byour DPD driver (?!has\b)\p{L}[^.,;!?]{0,59} has been delayed\b|\bby \p{L}[^,;]{0,59}, your DPD driver\b`,
  // iMile's driver before the round, "Dispatch assigned to DA (DA：<name>, Tel：<phone>)".
  String.raw`\bdispatch assigned to DA\s*[(（]\s*DA\s*[:：]${NO_DETAIL}`,
  String.raw`\b(?:collection (?:assigned to|requested by)|RAMMobile collected by)\s+(?!(?:the|our|your|an?|driver|courier|customer|client|sender|shipper|seller|merchant|shop|store|warehouse|agent|branch|depot)(?!\p{L}))\p{L}`,
].join('|'), 'iu');

/**
 * The courier in brackets behind the milestones of Emile, "OUT FOR DELIVERY (<name>)", in its own capitals: what others write
 * behind "Out for delivery" is a town or a remark.
 */
const EMILE_COURIER = /^(?:OUT FOR DELIVERY|OUTBOUND SCANNED|TASK ASSIGNED|Delivery task assigned) \(\p{L}[^()]*\)$/u;

/**
 * Who handed a parcel over, or was told, where only the carrier's own line names them: Hepsijet's return "Teslim Alındı - <name>
 * (Kendi)", Liccardi's "ASSENTE (Avvisato <name> <phone>)", Kalitta Air's "Documentation delivered to <name>", Flash Express's
 * "Return handover (<name>)", and the drop-off point SPX Brazil names by its keeper, "[<name>] Seu pacote foi recebido pelo ponto de coleta".
 */
const NAMED_ALONE = /\bteslim al[ıi]nd[ıi] - \p{L}[^()]*\(|\(avvisat[oa] \p{L}[^()\d]{1,60}\d{3}[\s/-]?\d{6,7}\)|\bdocumentation delivered to (?!(?:the|our|your|an?|consignee|agent|broker|customs|forwarder|airline)(?!\p{L}))\p{L}|\breturn handover \(\p{L}|^\[\p{L}[^\]]*\] ?seu pacote foi recebido pelo ponto de coleta/iu;

/**
 * The recipient's town or street with the postcode, which some lines from China write before a step of the last mile without
 * a label: "Exampletown Ohio 00000, Delivery in progress". The postcode, of nine digits in the US, can tell the street, and
 * so can a full British, Irish or Canadian one.
 */
const RECIPIENT_POSTCODE = new RegExp([
  String.raw`^(?=[^,]*(?:\d{4}|\d{3} \d{2}|[a-z]\d[a-z] ?\d[a-z]\d|\d[a-z]? \d[a-z]{2}))\p{L}[^,]{5,120}, ?(?:delivery in progress|accepted at logistics carrier|arrived? at the last mile|leaving the sorting cent)`,
  // CTTYEX's commas: "Exampletown, South Carolina, 00000 Leaving the sorting center", and StarinTlship's postcode of four digits without one.
  String.raw`^\p{L}\D{4,120}(?:\d{4}|\d{5}(?:-\d{4})?),? (?:delivery in progress|accepted at logistics carrier|arrived? at the last mile|leaving the sorting cent)`,
  // JETSPEED's and Quick Fort's "Parcel arrived at the local delivery station, serving Exampletown,AB1 2CD,GB", JCEX's "delivery, Exampletown,00000-0000 MI,USA",
  // and JETSPEED's "Arrived at the delivery station Exampletown,Examplearea,0000-000", sometimes without the area.
  String.raw`(?:(?:\bserving|^delivery,) ?[^,\d]{2,60}|\barrived at the delivery station [^,\d]{2,60}(?:,[^,\d]{1,60})?), ?(?=[^,]*\d)[\p{L}\d -]{3,14}(?=[,.]|$)`,
  // A Japanese address ends in the block, the house and the postcode, "0-00-00 0000000", whatever step follows.
  String.raw`(?<!\d)\d{1,2}-\d{1,3}-\d{1,3} \d{3}-?\d{4}(?!\d)`,
].join('|'), 'iu');

/**
 * A street that stands behind a step without a label: ICS Courier's "Delivery Attempt: 1 Example St", the recipient's, and its
 * "Picked Up <shop>,<sender> <street and town> A0A 0A0", which can be a person's who sends from home.
 */
const STREET = /^Delivery Attempt: \d+[a-z]?(?:-\d+)? (?!of\b|attempts?\b)\p{L}|^Picked Up \p{L}.* [a-z]\d[a-z] ?\d[a-z]\d$/iu;

/**
 * A place that is a state's or a country's code and a postcode alone, "NY, 00000": no facility's name, but what a line has of an
 * address. QTrack and FedEx's "Shipment information sent to FedEx" write it before anybody has scanned the parcel, and nothing
 * tells whether it is the recipient's. Some lines repeat it before FedEx's words.
 */
const ADDRESS_POSTCODE = /^[A-Z]{2,3}, ?\d{4,5}(?:-\d{3,4})?(?:$|, ?Shipment information sent\b)/;

/**
 * Whether a scan's wording or place names what lets someone other than the recipient collect
 * the parcel or find its door: a PIN, a one-time password or passcode, an access, pickup,
 * delivery or verification code, a gate's code, a door or house number, a signature or the person who signed, the
 * recipient, the courier or who else handed the parcel over, a neighbour, a branch's manager, the delivery address or a
 * delivery note behind a label that says so, the recipient's postcode before a step of the last mile, a street behind a
 * step, or a state and a postcode alone, which can be the recipient's. A host can hide such a scan where people other than
 * the parcel's owner read the history, as a shared link's viewers do. A name in
 * another sentence of a carrier's own has no label: the adapter reads it into the result's field, which holds the newest
 * courier only. The sentences of couriers in China, whose earlier rounds stay in the history, are read for the courier here too.
 *
 * Raw text, so accented and plain spellings are both listed, and Chinese labels in simplified and
 * traditional characters (取件码, 取件碼). A carrier receiving the
 * parcel ("Recibido por Estafeta") and German "Firma" (a business) are not private.
 */
export function hasPrivateDeliveryDetails(description: string): boolean {
  return CODES.test(description) || PEOPLE_AND_DOORS.test(description) || LABELLED.test(description)
    || UNLABELLED_COURIER.test(description) || EMILE_COURIER.test(description) || NAMED_ALONE.test(description)
    || RECIPIENT_POSTCODE.test(description) || ADDRESS_POSTCODE.test(description) || STREET.test(description)
    || (/\p{Script=Han}/u.test(description) && !!namedCourier(description).name);
}

// A telephone that tells it is one: with a country's prefix or an area's zero, or a Chinese mobile. A host cuts these from the words it shows.
const PLAIN_PHONE = /(?<![\p{L}\d.-])(?:\+\d(?:[\s.-]?\d){7,14}|0[1-9](?:[\s.-]?\d){7,10}|1[3-9]\d{9})(?![\p{L}\d])/gu;
// A letter or digit of a script with spaces between its words: a Chinese name stands against the words beside it.
const IN_WORD = String.raw`(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}])[\p{L}\p{M}\p{N}]`;

/**
 * Whether a host that hides texts by the result's private fields needs the field to hide this one: it holds the value,
 * in whole words and whatever their case, and neither `hasPrivateDeliveryDetails` nor the look of a telephone tells.
 */
export function hiddenByFieldAlone(text: string | null | undefined, value: string): boolean {
  if (!text || hasPrivateDeliveryDetails(text)) return false;
  const words = text.replace(PLAIN_PHONE, ' ').toLocaleLowerCase();
  return new RegExp(`(?<!${IN_WORD})${escapeRegExp(value.trim().toLocaleLowerCase())}(?!${IN_WORD})`, 'u').test(words);
}

/**
 * Whether a text holds a code that collects or opens the parcel, for an adapter that leaves a scan's
 * code out: the names and door numbers `hasPrivateDeliveryDetails` also finds stay in the scan.
 */
export function holdsCollectionCode(text: string): boolean {
  return CODES.test(text);
}
