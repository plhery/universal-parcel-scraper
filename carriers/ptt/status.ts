import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// "21.MAD. GORE MUHTARA TESLiM": a notice left with the neighbourhood's headman, council or police.
const LEFT_WITH_OFFICIAL = /\b(?:muhtara|azaya|zabita amiri\/memura) teslim\b/;

/**
 * PTT words each scan as its own status in capitals, such as "TESLİM EDİLEMEDİ",
 * with a reason or a relayed foreign event around it in mixed case. The scans
 * carry no code. These rules read the wording with Turkish letters folded to
 * Latin ones, in order: the item handed back to its sender comes first, since
 * it would also read as a delivery, then a return's start, since its reason
 * can be a failed delivery's; a failed delivery also reads
 * "teslim", a hold at the office also reads "PTT İŞYERİNDE", and customs
 * released comes before customs.
 */
const RULES: readonly (readonly [RegExp, Stage])[] = [
  // "Göndericisine Teslim Edildi": handed back to its sender, the end of every return.
  // "İadeten Banka Şubesine Teslim": a bank's item given back to it.
  [/\bgondericisine teslim edildi\b|\biade teslim edildi\b|\biadeten\b.*\bteslim\b/, 'returned'],
  // "İade İptal Edildi": the return called off, so the item stays on its way to the recipient.
  [/\biade iptal edildi\b/, 'in_transit'],
  // "İADE" and its reason, as "Tanınmıyor" or "Bekleme Süresi Bitti": on its way back to the sender.
  [/\biade\b/, 'exception'],
  // "TESLİM EDİLEMEDİ" and the reason, as "Adreste Yok"; abroad, the attempt the foreign post relays.
  [/\bteslim edilemedi\b/, 'failed_attempt'],
  // "Dağıtım Adreste Yok/Kapalı-Haber Kağıdı Bırakıldı": nobody in, a notice left.
  [/\bdagitim adreste yok\b/, 'failed_attempt'],
  // The round's other results: nobody known by that name there, a wrong or incomplete address, the recipient moved away,
  // or the item refused.
  [/^(?:adreste taninmiyor|adres hatali\b.*|adresten ayrilmis\b.*|kabul edilmedi)$/, 'failed_attempt'],
  // The other results PTT's own list files under "TESLİM EDİLEMEDİ": nobody in, a notice left, no way into the building,
  // an unreadable address or name, no identity shown, the weather, or a tax notice not served in its first round.
  [/^(?:adreste yok\/kapali|(?:2\.kez )?haber kagidi birakildi|(?:dagitim )?binaya girilemedi\b.*|ptt ye teslim (?:adreste yok|binaya girilemedi)\b.*|yerinde yok)$/, 'failed_attempt'],
  [/^(?:adres okunmuyor|taninmiyor|isim\/soyad hatali|gecici olarak adresten ayrilmis|askerde|sorunlu alici\b.*|kimlik bilgisi alinamadi|hava sartlari\/.*)$/, 'failed_attempt'],
  [/\bdagitimda teblig edilemedi\b/, 'failed_attempt'],
  // "Teslim İptal Edildi": the delivery recorded before it did not happen. "İptal Edildi": the acceptance cancelled.
  [/^(?:teslim )?iptal edildi$/, 'exception'],
  // "PTT İşyerine Teslim (Edildi)", also at the recipient's request: handed to the PTT office, where the recipient collects
  // it. PTT's own list does not count it as delivered.
  [/^(?:alicinin talebi ile )?ptt isyerine teslim(?: edildi)?$/, 'ready_for_pickup'],
  // An official notice left with the neighbourhood's headman, council or police, who keep it for the addressee.
  [LEFT_WITH_OFFICIAL, 'ready_for_pickup'],
  // "İhb-Kargomatiğe Bırakıldı": left in a locker, and "Kargomatikten Teslim Alındı", collected from it.
  [/\bkargomatige birakildi$/, 'ready_for_pickup'],
  [/^kargomatikten teslim alindi$/, 'delivered'],
  [/\bteslim edildi\b/, 'delivered'],
  // Handed to the recipient, their family, their workplace or its mail clerk, at whichever of the item's addresses.
  [/\badreste (?:kendisine|aile bireyine|is yeri yetkilisine) teslim$|\bmuhataba bizzat teslim$|\bayni konutta yakina teslim$/, 'delivered'],
  [/\bisyerinde (?:amirine|daimi calisana) teslim$|^evrak memuruna teslim$/, 'delivered'],
  // "Banka Şubesine Teslim": a bank card handed to the bank's branch, as instructed. "Sözleşme Teslim (Banka)": the
  // contract its recipient signed, handed to the bank.
  [/^(?:banka subesine teslim|sozlesme teslim \(banka\))$/, 'delivered'],
  // Lost, after PTT opened an inquiry.
  [/^(?:kayip|arastirma baslatildi)$/, 'exception'],
  [/^(?:kayip \(tasfiye\)|tasfiye edildi|gonderi akibeti (?:arastiriliyor|belirlenemedi\/kayip))$/, 'exception'],
  // Damaged, seized, a problem item, refused entry by customs, or destroyed.
  [/^(?:hasar|el koyma|problemli gonderi|gonderinin ithaline gumrukce izin verilmedi|imha|imha-.*)$/, 'exception'],
  // The recipient died, nobody collected the item in time, or its sender asked for it back.
  [/^(?:alicisi vefat etmis|suresinde aranilmadi|kargomatta bekleme suresi bitti|geri istendi|banka istegiyle geri cekildi|gonderici talebi ile geri alindi)$/, 'exception'],
  // The office waits to be told what to do with an item it could not deliver, or holds it as its sender asked.
  [/^(?:talimat (?:icin )?bekleniyor|gonderici talimati ile bekletiliyor)$/, 'exception'],
  // Out with the postman, or handed to them.
  [/\b(?:dagitimda|dagiticiya verildi)\b|\bsend item out for physical delivery \(inb\)$/, 'out_for_delivery'],
  // "(MEVKUF) Elde Kalmış Gönderi": the office holds an item nobody collected, which it can destroy ("… İmhası").
  [/\bmevkuf\b|\belde kalmis gonderi\b/, 'exception'],
  // The UPU's "Stop item import (Inb)", relayed in English alone: the destination post stopped the import, as after it
  // could not deliver the item, which may go back.
  [/^stop item import \(inb\)$/, 'exception'],
  // Waiting at the PTT office the scan names, not "PTT İşyerine Girdi" or "İşyerinden Çıktı",
  // or in a Kargomat locker.
  [/\b(?:ptt isyerinde|kargomata birakildi)\b/, 'ready_for_pickup'],
  // Abroad, the UPU's arrival at the point where the recipient collects the item (EDH), relayed with the English beside
  // PTT's "Gönderi teslim merkezine alindi (Gelen)": the item waits there, as the destination post's own rows say.
  [/\breceive item at collection point for pick-?up\b/, 'ready_for_pickup'],
  // Abroad, the foreign post's customs events. "Gonderi gumrukten geri alindi (Giden) Return item from customs (Otb)":
  // the sending country's customs gave the item back to its post, which sends it abroad.
  [/\bgumrukten (?:cikti|geri alindi)\b/, 'in_transit'],
  [/\bgumru[gk]/, 'customs'],
  // Also "Yurtdışı Kabul Edildi", accepted from abroad.
  [/\bkabul edildi\b/, 'accepted'],
  // Sent on, within a city, between cities or abroad, loaded onto a vehicle, or arrived at an office.
  [/\b(?:transfer surecinde|il ici aktarmada|araca yuklendi|ptt isyerine geldi)\b/, 'in_transit'],
  // Its delivery list at the exchange service, after it entered a centre; entering alone stays unread.
  [/\bmubadele servisine geldi\b/, 'in_transit'],
  // "PTT İşyerine Girdi Yurtdışı Kabul Geliş Kaydı Yapıldı": an item from abroad entering the PTT office that records its
  // arrival in Türkiye, before it is sent to customs.
  [/\byurtdisi kabul gelis kaydi yapildi\b/, 'in_transit'],
  // Put in a bag, the bag closed, its arrival recorded and opened at the receiving centre, or sent on from one office to another.
  [/\b(?:torbaya eklendi|torba kapandi|torba gelis kaydi yapildi|torbayi acti|isyerine sevk edildi)\b/, 'in_transit'],
  // "PTT İşyerinden Çıktı … Merkezine Sevk İşlemi Gerçekleşti.": left the office, sent on to the sorting centre it names.
  [/\bmerkezine sevk islemi gerceklesti\b/, 'in_transit'],
  // "Sevk Edildi" alone: dispatched from a PTT site.
  [/^sevk edildi$/, 'in_transit'],
  // "Zimmet Edildi": the item signed over to whoever carries it on, after it was sent on from an office and before the
  // next office records its bag. "Zimmet Alındı" is that other side taking it.
  [/\bzimmet (?:edildi|alindi)$/, 'in_transit'],
  // "Cihet Hazırlama Listesine Eklendi": put on a delivery route's list at the delivering office, before the postman takes it.
  [/\bcihet hazirlama listesine eklendi\b/, 'in_transit'],
  // Taken off that list, or off the route after a round that did not reach it: at the office for another one.
  [/^(?:cihet hazirlama listesinden cikarildi|cihetten gonderi cikarildi)$/, 'in_transit'],
  // "Köy Dağıtımına Tabi Bekliyor": waiting at the office for the day of its village's round.
  [/^koy dagitimina tabi bekliyor$/, 'in_transit'],
  // "İliçi Diğer Adrese Sevk": sent on to another address in the province.
  [/^ilici diger adrese sevk$/, 'in_transit'],
  // Sent on to another of the item's addresses or outside the province, put on the wrong route, or kept as the recipient asked.
  [/^(?:(?:ildisi )?diger|ikinci|ucuncu|[23]\.) adrese sevk$|^(?:yanlis cihet|koy dagitimina tabi gonderi|alici talimati ile bekletiliyor)$/, 'in_transit'],
  // Its bag dispatched, received or opened, and the item received or entered in a centre's register.
  [/^(?:torbasi sevk edildi|(?:torbasinin|gonderinin) gelis kaydi yapildi|torbadan (?:alindi|cikarildi)|merkez kayit defterine eklendi)$/, 'in_transit'],
  // "PTT İşyerine Girdi Yurtdışına Sevk Edildi": sent abroad from the exchange office.
  [/\byurtdisina sevk edildi$/, 'in_transit'],
  // Abroad, the UPU's "Receive item from customer (Otb)": the sending post accepted the item.
  [/\breceive item from customer \(otb\)$/, 'accepted'],
  // Abroad, the UPU's "Hold item at point of delivery (Inb)", relayed before the item enters the delivering office.
  [/\bhold item at point of delivery \(inb\)$/, 'in_transit'],
  // The exchange office's "Gonderi yurt disina sevk edildi (Giden)": an outgoing item sent on to the destination country.
  [/\byurt disina sevk edildi \(giden\)/, 'in_transit'],
  // "Gonderi yurtdisina sevk edildi Send item abroad (EDI-received)": the despatch abroad as a post records it from the
  // sending post's electronic data, with the English beside it.
  [/\byurtdisina sevk edildi send item abroad\b/, 'in_transit'],
  // "Gonderi (Gelen) alip verme merkezinde alindi Receive item at office of exchange (Inb)": the destination country's
  // exchange office receiving an item PTT sent abroad, before its customs, relayed with the English beside it.
  [/\balip verme merkezinde alindi\b/, 'in_transit'],
  // "Gönderi Yurt Içi Merkezine Sevk Edildi Send item to domestic location (Inb)": that post sending it on to a domestic
  // centre after its customs, in its own words rather than PTT's "TRANSFER SÜRECİNDE".
  [/\byurt ici merkezine sevk edildi\b/, 'in_transit'],
  // "Gonderi aktarma merkezine alindi (Gelen) Receive item at sorting centre (Inb)": that post's sorting centre receiving
  // it on the way to the recipient.
  [/\baktarma merkezine alindi\b/, 'in_transit'],
  // "Gonderi teslim merkezinde alindi (Gelen) Receive item at delivery office (Inb)": the office that delivers it has it.
  [/\bteslim merkezinde alindi\b/, 'in_transit'],
  // "Send item out of sorting centre (Inb)", the UPU's event in English alone: that sorting centre sending it on.
  [/^send item out of sorting centre \(inb\)$/, 'in_transit'],
];

/** Lower case with Turkish letters folded to Latin ones: "İL İÇİ" and "il ici" read alike. */
export function foldPttWording(wording: string): string {
  return wording.toLocaleLowerCase('en-US').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i')
    .split(/\s+/).join(' ').trim();
}

/** Whether the item waits with a headman, a council or the police, not at the PTT office the scan names. */
export function pttLeftWithOfficial(wording: string): boolean {
  return LEFT_WITH_OFFICIAL.test(foldPttWording(wording));
}

/** The stage PTT's own wording gives a scan, if the rules know it. */
export function pttScanStage(wording: string): Stage | undefined {
  const key = foldPttWording(wording);
  return RULES.find(([pattern]) => pattern.test(key))?.[1];
}

/**
 * A scan's stage from the rules, else from the shared wording rules. Wording
 * neither knows stays without a stage, so it remains visible for review.
 */
export function pttStage(wording: string): ClassifiedWording | null {
  const mapped = pttScanStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

// "Talimat Verildi (Bekleme Süresini Değiştirme)": an instruction given for the item, such as a
// new holding period at the office that keeps it, then "Talimat Etiketi Üretildi (…)", the label
// printed for it. They move nothing, so the office's store exit after them keeps the stage the item had too.
const INSTRUCTION = /^talimat (?:verildi|etiketi uretildi|yerine getirildi|iptal edildi)\b/;
const INSTRUCTION_NOTE = 'An instruction given for the item, such as a new holding period at the office that keeps it: the item does not move, so it keeps the stage of the scan before it.';
// "Depodan Gönderi Çıkartıldı": the office taking the item out of its store, at the same minute as its wait at
// the office ("PTT İşyerinde Bekliyor"). The item stays at the office.
const OUT_OF_STORE = /^depodan gonderi cikartildi$/;
const OUT_OF_STORE_NOTE = 'The office taking the item out of its store, beside its wait at the office: it keeps the stage of the scan before it.';
// "Teslim Edilen Gönderi Ücreti Yatırıldı": the amount collected on delivery paid in, two days after the
// delivery. Money, not a movement.
const COLLECTED_PAID = /^teslim edilen gonderi ucreti yatirildi\.?$/;
// A bank card's contract: its label printed at the start, and its check after the recipient signed it.
const CONTRACT = /^sozlesme (?:etiketi yazdirildi|kontrol edildi|kontrol iptal edildi|imza surecinde|tamamlandi)$/;
const CONTRACT_NOTE = "A bank card's contract printed or checked: paperwork, so the item keeps the stage of the scan before it.";
// "Mutemetin Gelmesi Bekleniyor": the office waits for the person who collects an institution's mail, between two rounds.
const COLLECTOR = /^mutemetin gelmesi bekleniyor$/;
const COLLECTOR_NOTE = "The office waits for the person who collects an institution's mail: the item keeps the stage of the scan before it.";
// "PTB'den Çıkarıldı": taken off a dispatch list at the counter, minutes before the item is accepted.
const OFF_LIST = /^ptb['’]?den cikarildi$/;
const OFF_LIST_NOTE = 'Taken off a dispatch list at the counter: not a movement.';
const COLLECTED_PAID_NOTE = 'The amount collected on delivery paid in to the sender, after the delivery: not a movement, so the item keeps the stage of the scan before it.';

// The recipient told by phone, text message or e-mail that the item waits, or not reached that way.
const TOLD = /^(?:telefon(?:la)?|sms|e-posta)\b.*\b(?:haber|mesaj|gonderilemedi)\b/;
const TOLD_NOTE = 'A message to the recipient, sent or not: the item does not move, so it keeps the stage of the scan before it.';
// The item's data or the price asked for it changed, or the signed receipt going back to the sender.
const RECORD = /^(?:guncelleme yapildi|posta ceki guncellendi|odeme (?:bedeli|sart turu) guncellendi|pal ebay ucret odemesi yapildi|(?:alma haber karti|mazbata) teslimi?)$/;
const RECORD_NOTE = "The item's data or payment changed, or its signed receipt given back: the item keeps the stage of the scan before it.";

const NOTES: readonly (readonly [RegExp, string])[] = [
  [INSTRUCTION, INSTRUCTION_NOTE], [OUT_OF_STORE, OUT_OF_STORE_NOTE], [COLLECTED_PAID, COLLECTED_PAID_NOTE],
  [CONTRACT, CONTRACT_NOTE], [COLLECTOR, COLLECTOR_NOTE], [OFF_LIST, OFF_LIST_NOTE],
  [TOLD, TOLD_NOTE], [RECORD, RECORD_NOTE],
];

/** Whether PTT's wording starts the return of an item to its sender. */
export function pttReturnStarts(wording: string): boolean {
  return /\biade(?:ten)?\b(?! iptal edildi)|\bgondericisine teslim edildi\b/.test(foldPttWording(wording));
}

/**
 * Whether the scan sends an item out of the country it is in. The exchange office taking it in for that, "(Giden) alip
 * verme merkezinde alindi", does not: an item can still be delivered after it.
 */
export function pttSentAbroad(wording: string): boolean {
  return /\byurt ?disina sevk edildi\b/.test(foldPttWording(wording));
}

/** Whether the scan is a country's exchange office taking in an item from abroad. */
export function pttTakenIn(wording: string): boolean {
  return /\(gelen\) alip verme merkezinde alindi\b|\byurtdisi kabul (?:gelis kaydi yapildi|edildi)\b/.test(foldPttWording(wording));
}

/** Whether PTT's wording calls a return off. */
export function pttReturnCalledOff(wording: string): boolean {
  return /\biade iptal edildi\b/.test(foldPttWording(wording));
}

/** The scans carry wording only. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : pttScanStage(wording)),
  gaps: [],
  gapNote: (code, wording) => {
    if (code) return undefined;
    const key = foldPttWording(wording);
    return NOTES.find(([pattern]) => pattern.test(key))?.[1];
  },
};
