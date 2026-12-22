import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * PTT words each scan as its own status in capitals, such as "TESLİM EDİLEMEDİ",
 * with a reason or a relayed foreign event around it in mixed case. The scans
 * carry no code. These rules read the wording with Turkish letters folded to
 * Latin ones, in order: a return comes first, since a return handed back to
 * its sender would also read as a delivery, a failed delivery also reads
 * "teslim", a hold at the office also reads "PTT İŞYERİNDE", and customs
 * released comes before customs.
 */
const RULES: readonly (readonly [RegExp, Stage])[] = [
  // "İADE" and its reason, as "Tanınmıyor": on its way back to the sender.
  [/\biade\b/, 'returned'],
  // "TESLİM EDİLEMEDİ" and the reason, as "Adreste Yok"; abroad, the attempt the foreign post relays.
  [/\bteslim edilemedi\b/, 'failed_attempt'],
  // "Dağıtım Adreste Yok/Kapalı-Haber Kağıdı Bırakıldı": nobody in, a notice left.
  [/\bdagitim adreste yok\b/, 'failed_attempt'],
  [/\bteslim edildi\b/, 'delivered'],
  // Out with the postman, or handed to them.
  [/\b(?:dagitimda|dagiticiya verildi)\b/, 'out_for_delivery'],
  // "(MEVKUF) Elde Kalmış Gönderi": the office holds an item nobody collected.
  [/\bmevkuf\b/, 'exception'],
  // The UPU's "Stop item import (Inb)", relayed in English alone: the destination post stopped the import, as after it
  // could not deliver the item, which may go back.
  [/^stop item import \(inb\)$/, 'exception'],
  // Waiting at the PTT office the scan names, not "PTT İşyerine Girdi" or "İşyerinden Çıktı",
  // or in a Kargomat locker.
  [/\b(?:ptt isyerinde|kargomata birakildi)\b/, 'ready_for_pickup'],
  // Abroad, the UPU's arrival at the point where the recipient collects the item (EDH), relayed with the English beside
  // PTT's "Gönderi teslim merkezine alindi (Gelen)": the item waits there, as the destination post's own rows say.
  [/\breceive item at collection point for pick-?up\b/, 'ready_for_pickup'],
  // Abroad, the foreign post's customs events.
  [/\bgumrukten cikti\b/, 'in_transit'],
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
  // "Zimmet Edildi" alone: the item signed over to whoever carries it on, after it was sent on from an office and
  // before the next office records its bag. "Zimmet Alındı" is that other side taking it.
  [/^zimmet (?:edildi|alindi)$/, 'in_transit'],
  // "Cihet Hazırlama Listesine Eklendi": put on a delivery route's list at the delivering office, before the postman takes it.
  [/\bcihet hazirlama listesine eklendi\b/, 'in_transit'],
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
const INSTRUCTION = /^talimat (?:verildi|etiketi uretildi)\b/;
const INSTRUCTION_NOTE = 'An instruction given for the item, such as a new holding period at the office that keeps it: the item does not move, so it keeps the stage of the scan before it.';
// "Depodan Gönderi Çıkartıldı": the office taking the item out of its store, at the same minute as its wait at
// the office ("PTT İşyerinde Bekliyor"). The item stays at the office.
const OUT_OF_STORE = /^depodan gonderi cikartildi$/;
const OUT_OF_STORE_NOTE = 'The office taking the item out of its store, beside its wait at the office: it keeps the stage of the scan before it.';
// "Teslim Edilen Gönderi Ücreti Yatırıldı": the amount collected on delivery paid in to the sender, two days after the
// delivery. Money, not a movement.
const COLLECTED_PAID = /^teslim edilen gonderi ucreti yatirildi\.?$/;
const COLLECTED_PAID_NOTE = 'The amount collected on delivery paid in to the sender, after the delivery: not a movement, so the item keeps the stage of the scan before it.';

/** The scans carry wording only. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : pttScanStage(wording)),
  gaps: [],
  gapNote: (code, wording) => {
    if (code) return undefined;
    const key = foldPttWording(wording);
    return INSTRUCTION.test(key) ? INSTRUCTION_NOTE : OUT_OF_STORE.test(key) ? OUT_OF_STORE_NOTE
      : COLLECTED_PAID.test(key) ? COLLECTED_PAID_NOTE : undefined;
  },
};
