import { nextSlsReference, NEXTSLS_CARRIERS } from '../../carriers/hosto/number.js';
import { iqfulfillmentReference } from '../../carriers/iqfulfillment/number.js';
import { jrsReference } from '../../carriers/jrs-express/number.js';
import { postaBezHranicReference } from '../../carriers/posta-bez-hranic/number.js';
import { postlogisticsIdentifier } from '../../carriers/postlogistics/number.js';
import { zmcReference } from '../../carriers/zmc-express/number.js';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { australiaPostBarcodeArticleId } from './australiaPost.js';
import { CHECKSUMS } from './checksums.js';
import { colissimoBarcodeParcelNumber } from './colissimo.js';
import { dpdShipmentParcel } from './dpd.js';
import { withCodeOnce, withLettersRight } from './letterSlips.js';
import { restsOnCheckDigit, ruleFits } from './rules.js';
import { noLimitShipmentNumber } from './noLimit.js';
import { plainNumber } from './plainText.js';
import { hasS10CheckDigit } from './s10CheckDigit.js';
import { withoutSlip } from './s10Slips.js';
import { tiuiFolio } from './tiui.js';

/**
 * Tracking-number normalization and display formatting.
 *
 * What it is: the one place that decides what "the same number" means, plus
 * the printed grouping carriers use on their labels.
 * What it is not: no carrier lookup and no provider I/O. It reads check digits only to tell
 * a typed letter O from a zero in an S10 serial or a UPS number and a whole barcode from a number pasted twice.
 */

/**
 * The number once, when `typed` is a number of ten to forty capitals and digits pasted twice:
 * in a row, or into itself, its start before the whole number and its end after it, when the
 * number once has three different characters or more and is a checked shape whose check digit
 * holds. Not one character repeated, nor what a checked shape takes whole.
 */
function pastedTwice(typed: string): string | undefined {
  const half = typed.length / 2;
  if (!Number.isInteger(half) || half < 10 || half > 40 || !/^[A-Z0-9]+$/.test(typed)) return undefined;
  for (let at = 0; at < half; at += 1) {
    const once = typed.slice(at, at + half);
    if (typed.slice(0, at) + typed.slice(at + half) !== once || (at > 0 && (new Set(once).size < 3 || !hasCheckedShape(once)))) continue;
    return /^(.)\1*$/.test(once) || hasCheckedShape(typed) ? undefined : once;
  }
  return undefined;
}

// A repeated block may itself be a whole barcode, as a USPS one whose halves repeat. A shape with
// its own prefix and a check digit that holds tells it from a number pasted twice; a length or a check
// digit alone does not, nor a shape whose check digit fails.
// A check that normalizes the number it is given (USPS's) reads it whole meanwhile.
let checking = false;
function hasCheckedShape(number: string): boolean {
  if (checking) return true;
  checking = true;
  try {
    return Object.values(CARRIER_DEFINITIONS).some(carrier => carrier.detectionRules.some(rule => rule.checksum !== undefined
      && !restsOnCheckDigit(rule) && ruleFits(rule, number, number) && CHECKSUMS[rule.checksum](number)));
  } finally {
    checking = false;
  }
}

/**
 * Whether a carrier's own rule takes the number as typed. A rule that takes it with other first letters too, as
 * E24 Metro's fourteen hexadecimal characters do, doesn't say whose it is.
 */
function carriersOwn(number: string): boolean {
  const relettered = (number.startsWith('AB') ? 'BA' : 'AB') + number.slice(2);
  return Object.values(CARRIER_DEFINITIONS).some(({ detectionRules }) => detectionRules.some((rule) => ruleFits(rule, number, number)
    && (rule.checksum === undefined || CHECKSUMS[rule.checksum](number)) && !ruleFits(rule, relettered, relettered)));
}

/** A postal item's number without the slip it was typed with, unless a carrier issues it as typed. */
function slipRead(number: string): string | undefined {
  const read = withoutSlip(number);
  return read !== undefined && !carriersOwn(number) ? read : undefined;
}

/**
 * Uppercase and strip spaces, dots and dashes (Swiss Post prints 99.34.…).
 * A label prints its SSCC behind the bracketed GS1 identifier, "(00) 3 7012345
 * 678901234 7", and carriers track it as the twenty digits without brackets.
 * A label can also print a number's last digit in brackets, as PIN AG's FAQ
 * shows its registered letters, "000000000000(0)": the number reads without them.
 * Other bracketed identifiers stay as typed: (420), for one, carries a ZIP.
 * An Australia Post label's linear barcode, (01), a GTIN, (91) and the article
 * ID, reads as the article ID, which Australia Post's tracker knows. A Colissimo
 * label's barcode, the postcode, 11, the parcel number without its key, a service, a country and a
 * check character, reads as the parcel number, which is all La Poste's tracker knows.
 * An S10 serial holds only digits, so a letter O in it ("CIO…NL") is a zero
 * typed as a letter when the check digit then holds, except in Egypt Post's own
 * ENO, eight digits and EG. The other way round, a zero
 * typed for the second letter ("R0…AT") leaves a letter, ten digits and two
 * letters, a shape no carrier issues after any letter but P: it is the letter O
 * when the nine digits after it hold the check digit. Flash Express Philippines
 * numbers a parcel P, four digits, six or seven letters or digits and a letter,
 * so P0 stays as typed. No carrier issues "JDO1"
 * and sixteen digits either: it is a DHL Express piece, JD01, with its zero
 * typed as a letter. Nor does any carrier issue JD, 000030 and eighteen digits:
 * it is a DHL licence plate, JJD000030 and eighteen digits, typed without the
 * (J) its label prints before JD, and DHL's tracker answers the plate with it. Nor does any carrier issue "JRTO", ten digits and MM: it
 * is a JRT number with a letter O typed after its prefix, and JRT's tracker
 * knows it only without the O. Its ten digits hold no letter either, so a
 * letter O among them is a zero typed as a letter. A JS Express waybill, JSE, two letters, ten
 * digits and YQ, holds only digits between its letters, so a letter O there is
 * a zero typed as a letter: the tracker knows the number with the zero. A zero
 * typed for its second letter, which leaves eleven digits, is the letter O: the
 * tracker knows the number with the letter. WanbExpress's WNB waybills, two
 * letters, ten digits and YQ, hold only digits between their letters too, and
 * their public numbers' digits open with a zero, so a letter O among them is a
 * zero typed as a letter. GOFO's GFUS and GFCA waybills go on
 * with a zero, so a letter O there is that zero: no carrier issues GFUS or GFCA,
 * a letter O and thirteen digits, and GOFO's tracker knows the number with the
 * zero. Speedaf's numbers are a country's code and digits, with a letter only at their end, so a letter O
 * among the digits (NGO, eleven digits) is a zero typed as a letter: no carrier issues such a number, and
 * Speedaf's tracker knows it with the zero. Evri UK's C00HHA barcodes hold two zeros after the C, so a letter O there is a zero typed
 * as a letter: no carrier issues C, a letter O, HHA and ten digits, and Evri's tracker knows the
 * number with the zeros. Its H and T barcodes go on with a zero and another digit, or with two letters other than O, and end in
 * ten digits, so a letter O in any of these places is a zero typed as a letter when Evri's check digit fails as typed
 * and holds with the zeros: no carrier issues such a number with the letter, and Evri's tracker knows it with the zeros. The service
 * code IAA in them is easily read off a label as 1AA, which no known Evri barcode holds, so that 1 is the letter I when the check digit
 * fails as typed and holds with the letter: Evri's tracker knows the number with it. JiaYou's references, JY or GV and two digits, go on with CAA0, a letter and nine digits,
 * so a letter O after CAA is that zero: no carrier issues them with CAAO, and JiaYou's tracker
 * knows the number with the zero. OMGO's waybills hold the letter O after OMG and thirteen digits after it, so a zero
 * there is that letter typed as a digit: no carrier issues OMG and fourteen digits, and OMGO's
 * tracker knows the number with the letter. Meiteshun Logistics' AMTS waybills hold nine digits before FS, so a letter O
 * among them is a zero typed as a letter: no carrier issues AMTS, a letter O and eight
 * digits, and Meiteshun's tracker knows the number with the zero. Nor does any carrier
 * issue AMTS and nine digits without FS: it is a Meiteshun waybill typed without its last
 * two letters, which Meiteshun's tracker needs to find it. Nor does any carrier issue MTS,
 * nine digits and FS: it is a Meiteshun waybill typed without its A, and Meiteshun's tracker
 * knows it only with the A, nor AMT, nine digits and FS: one typed without its S, which the
 * tracker knows only with the S, nor ATMS, nine digits and FS: one typed with its M and T swapped,
 * which the tracker knows only as AMTS. TopYou's TYZR waybills, a fifth letter, ten digits and YQ, open
 * their digits with two zeros, so a letter O among the digits is a zero typed as a letter, and a
 * letter O before eight digits stands for those two zeros: no carrier issues TYZR, two letters and
 * nine or eight digits before YQ, and TopYou's tracker knows the number with the zeros. Its waybills open with
 * TYZRB and those zeros, so an I or a V for the Y there is that letter misread: no carrier issues TIZRB or TVZRB, ten
 * digits and YQ, and TopYou's tracker knows the number with the Y. AnserX's waybills, BTYCN, ten digits and
 * YQ, hold only digits between their letters, so a letter O among them is a zero typed as a letter, also when the
 * code's T and Y are swapped: no carrier issues such a number. Nor does any carrier issue 4PX, thirteen
 * digits and C: it is a 4PX number typed without its last N when its GS1 check digit holds, and
 * 4PX's tracker knows it with the N. A waybill whose
 * letters are all one forwarder's own, as Shouwu's SWECN, twelve digits and YQ, typed with a slip in those
 * letters (SWENC, or Y for YQ) reads with them right (letterSlips.ts, which also lists slips a tracker
 * confirmed, as YNC for TipTop's YHC), and such a waybill or a 4PX
 * number with its code typed twice (GZXHGZXH, 4PX4PX) reads with it once: the trackers know neither
 * otherwise, and no carrier issues a number that opens with one of these codes twice. YWE's
 * waybills hold fourteen digits after YWE, and its public numbers open with zeros, so a letter O
 * among them is a zero typed as a letter, and a letter J one of its ones read as a letter: no
 * carrier issues YWE with a letter among fourteen digits, and YWE's tracker knows the number with
 * the digit. Its public numbers open with four zeros and a one, so YWE and thirteen digits opening
 * with three zeros and a one is such a waybill typed with one zero fewer when its GS1 check digit,
 * which leading zeros leave alone, holds: no carrier issues YWE and thirteen digits, and YWE's
 * tracker knows the number only with the zero. A Straightship Canada waybill, STRCA and thirteen digits closing with a Luhn check
 * digit, reads the same without a letter S after it: no carrier issues STRCA, thirteen digits and
 * S, and Straightship's tracker knows the number only without the S. Allegro One's AD0 numbers hold no vowel after AD0, so a letter O in one
 * is a zero typed as a letter. SPX Brazil's BR numbers hold twelve digits
 * before their last character, so a letter O among them is a zero typed as a
 * letter: no carrier issues such a number, and SPX's tracker knows it with the
 * zero. Juxi Express's JXC waybills name their line in two letters before ten
 * digits and YQ, so a 1 or a 0 in the line's second place is the letter I or O
 * typed as a digit: no carrier issues JXC, a letter and eleven digits. HuaHan's HHW
 * waybills name their line in two letters too, so a zero in the line's second place
 * is the letter O: no carrier issues HHW, a letter and eleven digits. Nor does any
 * carrier issue JTDE and thirteen digits whose third to fifth are 0: it is a J&T Express
 * Germany waybill, JTDE, two digits, 00 and eight digits, with a zero of that run typed
 * twice, when one zero fewer holds its check digit, and J&T's tracker knows it with one
 * zero fewer. Nor does any carrier issue a Packlink reference's market, year and COM or PRO with
 * eleven digits opening with four zeros: it is such a reference, whose ten digits open with three
 * zeros, with a zero of that run typed twice, and Packlink's tracker knows it with one zero fewer.
 * A letter O in a UPS 1Z number whose check digit fails as typed and holds
 * with each O read as a zero is that zero typed as a letter: UPS's tracker knows the number
 * with the zero. Nor does
 * any carrier issue five letters, ten digits and QY: it is a waybill of the
 * layout JS Express, WanbExpress and 17FEIA share, five letters, ten digits and
 * YQ, with its last two letters swapped, and JS Express's tracker knows such a
 * number with YQ. Nor does any carrier issue five letters, ten digits and YO: it
 * is such a waybill with its Q typed as the letter O, and FAR International's
 * tracker knows such a number with YQ. Any other letter after the Y is that Q too, and
 * TopYou's tracker knows such a number with YQ, except after the codes of the
 * forwarders whose waybills end in letters of their own (17FEIA's FEI, UTEC's UTECP, WanbExpress's
 * WNB, WIIO's ZLX and Yatatong's YTTGJ). A NO
 * LIMIT shipment number, P/1234/LABC/2026, reads the same without its slashes,
 * which are dropped. MRW's receipts print a slash after the office's five
 * digits, 01234/A567890, and its tracker knows the twelve characters without it.
 * A number of ten characters or more pasted twice in a row reads once, unless it
 * repeats one character, which is no number. So does one pasted into itself, as
 * with the cursor before its last letters (EN, nine digits, the number again and
 * JP), when its own shape's check digit holds. The word COPIED after a number is what a page's copy
 * button said beside it: no carrier issues a number that ends with it. An S10 number with one digit typed
 * twice, or a letter of its country typed as the digit it looks like, reads as the item its check digit
 * gives (s10Slips.ts), unless it is a carrier's own number as typed (THHY's AT, ten digits and TH).
 */
export function normalizeTrackingNumber(raw: string): string {
  const entered = plainNumber(raw).toUpperCase().replace(/[\s.-]/g, '');
  const typed = /^([A-Z\d]*\d{6}[A-Z]{0,3})COPIED$/.exec(entered)?.[1] ?? entered;
  const read = pastedTwice(typed) ?? typed;
  const misread = /^([A-Z]{5}[\dO]{10})(?:QY|YO)$/.exec(read)
    ?? /^((?!FEI|UTECP|WNB|YTTGJ|ZLX)[A-Z]{5}[\dO]{10})Y[A-Z]$/.exec(read);
  const value = misread ? `${misread[1]}YQ` : read;
  if (/^\(00\)\d{18}$/.test(value)) return `00${value.slice(4)}`;
  const article = australiaPostBarcodeArticleId(value);
  if (article) return article;
  const colissimo = colissimoBarcodeParcelNumber(value);
  if (colissimo) return colissimo;
  const lastDigit = /^(\d{12,})\((\d)\)$/.exec(value);
  if (lastDigit) return `${lastDigit[1]}${lastDigit[2]}`;
  const shipment = value.includes('/') ? noLimitShipmentNumber(value) : undefined;
  if (shipment) return shipment;
  const mrw = /^(\d{5})\/(\d{7}|[A-Z]\d{6})$/.exec(value);
  if (mrw) return `${mrw[1]}${mrw[2]}`;
  const piece = /^(J?JD)O(1\d{16}J?)$/.exec(value);
  if (piece) return `${piece[1]}0${piece[2]}`;
  if (/^JD000030\d{18}$/.test(value)) return `J${value}`;
  const jrt = /^JRTO(\d{10}MM)$/.exec(value);
  if (jrt) return `JRT${jrt[1]}`;
  const jrtZero = /^JRT([\dO]{10})MM$/.exec(value);
  if (jrtZero?.[1]!.includes('O')) return `JRT${jrtZero[1]!.replace(/O/g, '0')}MM`;
  const gofo = /^(GF(?:US|CA))O(\d{13})$/.exec(value);
  if (gofo) return `${gofo[1]}0${gofo[2]}`;
  const speedaf = /^([A-Z]{2})((?=\d*O)[\dO]{9,12}[ERT]?)$/.exec(value);
  if (speedaf) {
    const zeros = `${speedaf[1]}${speedaf[2]!.replace(/O/g, '0')}`;
    if (CARRIER_DEFINITIONS.speedaf.detectionRules.some((rule) => ruleFits(rule, zeros, zeros))) return zeros;
  }
  const evri = /^C([0O]{2})(HHA\d{10})$/.exec(value);
  if (evri?.[1]!.includes('O')) return `C00${evri[2]}`;
  // Evri's H and T barcodes, with digits in their second and third places and ten digits after three more characters.
  const evriParcel = /^([HT])([\dO]{2})([\dA-Z]{3})([\dO]{10})$/.exec(value);
  if (evriParcel && (evriParcel[2]! + evriParcel[4]!).includes('O') && !CHECKSUMS.evri(value)) {
    const zero = `${evriParcel[1]}${evriParcel[2]!.replace(/O/g, '0')}${evriParcel[3]}${evriParcel[4]!.replace(/O/g, '0')}`;
    if (CHECKSUMS.evri(zero)) return zero;
  }
  const evriService = /^([HT]\d{2})1(AA\d{10})$/.exec(value);
  if (evriService && !CHECKSUMS.evri(value)) {
    const lettered = `${evriService[1]}I${evriService[2]}`;
    if (CHECKSUMS.evri(lettered)) return lettered;
  }
  const jiayou = /^((?:JY|GV)\d{2}CAA)O([A-Z]\d{9})$/.exec(value);
  if (jiayou) return `${jiayou[1]}0${jiayou[2]}`;
  const omgo = /^OMG0(\d{13})$/.exec(value);
  if (omgo) return `OMGO${omgo[1]}`;
  const meiteshun = /^AMTS([\dO]{9})(FS)?$/.exec(value);
  if (meiteshun && (!meiteshun[2] || meiteshun[1]!.includes('O'))) return `AMTS${meiteshun[1]!.replace(/O/g, '0')}FS`;
  const meiteshunWithoutA = /^MTS([\dO]{9})FS$/.exec(value);
  if (meiteshunWithoutA) return `AMTS${meiteshunWithoutA[1]!.replace(/O/g, '0')}FS`;
  const meiteshunWithoutS = /^AMT([\dO]{9})FS$/.exec(value);
  if (meiteshunWithoutS) return `AMTS${meiteshunWithoutS[1]!.replace(/O/g, '0')}FS`;
  const meiteshunSwapped = /^ATMS([\dO]{9})FS$/.exec(value);
  if (meiteshunSwapped) return `AMTS${meiteshunSwapped[1]!.replace(/O/g, '0')}FS`;
  const topYou = /^(TYZR[A-Z])([\dO]{10})YQ$/.exec(value);
  if (topYou?.[2]!.includes('O')) return `${topYou[1]}${topYou[2]!.replace(/O/g, '0')}YQ`;
  const topYouZeros = /^(TYZR[A-Z])O(\d{8})YQ$/.exec(value);
  if (topYouZeros) return `${topYouZeros[1]}00${topYouZeros[2]}YQ`;
  const topYouLetter = /^T[IV]ZRB(00\d{8}YQ)$/.exec(value);
  if (topYouLetter) return `TYZRB${topYouLetter[1]}`;
  const anserX = /^B(?:TY|YT)CN([\dO]{10})YQ$/.exec(value);
  if (anserX?.[1]!.includes('O')) return `BTYCN${anserX[1]!.replace(/O/g, '0')}YQ`;
  if (/^4PX\d{13}C$/.test(value) && CHECKSUMS['gs1-digits'](value)) return `${value}N`;
  const lettersRight = withLettersRight(value) ?? withCodeOnce(value) ?? slipRead(value);
  if (lettersRight) return lettersRight;
  const ywe = /^YWE([\dOJ]{14})$/.exec(value);
  if (ywe && /[OJ]/.test(ywe[1]!)) return `YWE${ywe[1]!.replace(/O/g, '0').replace(/J/g, '1')}`;
  const yweShort = /^YWE(0001\d{9})$/.exec(value)?.[1];
  if (yweShort && CHECKSUMS['gs1-digits'](yweShort)) return `YWE0${yweShort}`;
  const straightship = /^(STRCA\d{13})S$/.exec(value)?.[1];
  if (straightship && CHECKSUMS['luhn-digits'](straightship)) return straightship;
  const allegro = /^AD[0O][0-9B-DF-HJ-NP-TV-XZO]{14}$/.test(value) ? value.slice(2) : '';
  if (allegro.includes('O')) return `AD${allegro.replace(/O/g, '0')}`;
  const jsExpress = /^(JSE[A-Z])([A-Z0])([\dO]{10})YQ$/.exec(value);
  if (jsExpress && (jsExpress[2] === '0' || jsExpress[3]!.includes('O'))) {
    return `${jsExpress[1]}${jsExpress[2] === '0' ? 'O' : jsExpress[2]}${jsExpress[3]!.replace(/O/g, '0')}YQ`;
  }
  const wanb = /^(WNB[A-Z]{2})([\dO]{10})YQ$/.exec(value);
  if (wanb?.[2]!.includes('O')) return `${wanb[1]}${wanb[2]!.replace(/O/g, '0')}YQ`;
  const spxBrazil = /^BR([\dO]{12})([0-9A-Z])$/.exec(value);
  if (spxBrazil?.[1]!.includes('O')) return `BR${spxBrazil[1]!.replace(/O/g, '0')}${spxBrazil[2]}`;
  const juxi = /^JXC([A-Z])([01])(\d{10})YQ$/.exec(value);
  if (juxi) return `JXC${juxi[1]}${juxi[2] === '1' ? 'I' : 'O'}${juxi[3]}YQ`;
  const huahan = /^(HHW[A-Z])0(\d{10})YQ$/.exec(value);
  if (huahan) return `${huahan[1]}O${huahan[2]}YQ`;
  const jAndTDe = /^JTDE(\d{2})0(00\d{8})$/.exec(value);
  if (jAndTDe && CHECKSUMS['j-and-t-de'](`JTDE${jAndTDe[1]}${jAndTDe[2]}`)) return `JTDE${jAndTDe[1]}${jAndTDe[2]}`;
  const packlink = /^([A-Z]{2}20\d{2}(?:COM|PRO))0(000\d{7})$/.exec(value);
  if (packlink) return `${packlink[1]}${packlink[2]}`;
  const ups = /^1Z[\dA-Z]{16}$/.test(value) && value.includes('O') && !CHECKSUMS.ups(value) ? value.replace(/O/g, '0') : '';
  if (ups && CHECKSUMS.ups(ups)) return ups;
  const letterTypedAsZero = /^([A-OQ-Z])0(\d{9})([A-Z]{2})$/.exec(value);
  if (letterTypedAsZero && hasS10CheckDigit(letterTypedAsZero[2]!)) return `${letterTypedAsZero[1]}O${letterTypedAsZero[2]}${letterTypedAsZero[3]}`;
  const serial = /^(?!ENO\d{8}EG$)([A-Z]{2})([\dO]{9})([A-Z]{2})$/.exec(value);
  if (!serial?.[2]!.includes('O')) return value;
  const digits = serial[2]!.replace(/O/g, '0');
  return hasS10CheckDigit(digits) ? `${serial[1]}${digits}${serial[3]}` : value;
}

/**
 * The number as its carrier knows it, to store and look up: the normalized number, except a Tiui
 * folio, a JRS Express reference, an airbill and its branch code, an IQ Fulfillment order
 * reference with a suffix, a ZMC Express reference, a Pošta bez hranic package number and a client's
 * reference on a NextSLS forwarder's tracker, which keep their hyphens since the digits alone do not
 * give them back, and a DPD Germany shipment id, `MPS`, `EXP` or `B2C`, the parcel number and its
 * shipping day, which reads as the fourteen-digit parcel number it holds: the number DPD's emails
 * print and a my.dpd.de link to the parcel reads. Each exception is the carrier's alone: another
 * carrier's number of the same shape, Seino's, Flip Post's or another DPD unit's, normalizes.
 */
export function carrierTrackingNumber(entered: string, carrier: string | undefined): string {
  const raw = plainNumber(entered);
  const kept = raw.length > 64 ? undefined : carrier === 'tiui' ? tiuiFolio(raw) : carrier === 'jrs-express' ? jrsReference(raw)
    : carrier === 'iqfulfillment' ? iqfulfillmentReference(raw) : carrier === 'zmc-express' ? zmcReference(raw)
    : carrier === 'posta-bez-hranic' ? postaBezHranicReference(raw) : carrier && NEXTSLS_CARRIERS.has(carrier) ? nextSlsReference(raw) : undefined;
  const number = kept ?? normalizeTrackingNumber(raw);
  return carrier === 'dpd-de' ? dpdShipmentParcel(number) ?? number : number;
}

/** Capability-link shipment numbers look like 999.90.########. */
export function isPlanzerSharedTrackingNumber(raw: string): boolean {
  return /^99990\d{8}$/.test(normalizeTrackingNumber(raw));
}

/** Swiss carriers show 18-digit barcodes as 99.34.123456.12345678; a Tiui folio and a JRS Express, an IQ Fulfillment or a ZMC Express reference and a Pošta bez hranic package number show their hyphens. */
export function formatTrackingNumber(raw: string, carrier?: string): string {
  if (carrier === 'postlogistics') return postlogisticsIdentifier(raw);
  const value = carrierTrackingNumber(raw, carrier);
  if (isPlanzerSharedTrackingNumber(value)) {
    return `${value.slice(0, 3)}.${value.slice(3, 5)}.${value.slice(5)}`;
  }
  if (/^\d{18}$/.test(value)) {
    return `${value.slice(0, 2)}.${value.slice(2, 4)}.${value.slice(4, 10)}.${value.slice(10)}`;
  }
  return value;
}
