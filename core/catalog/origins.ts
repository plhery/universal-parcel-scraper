/**
 * Carriers that follow some parcels under the number of the carrier that
 * delivers them.
 *
 * Cainiao shows AliExpress buyers the delivery carrier's own number on some
 * lanes, from the day the parcel ships, Sengi Express carries parcels to
 * Italy under the SDA waybill Poste Italiane delivers them with, and 360Lion
 * parcels to Mexico under the J&T Express waybill of their last mile, and Sunyou
 * parcels to Chile under the Correos Chile number that delivers them, and Manzhouli
 * Yuanhao parcels to Russia under its number, which CSE delivers them with. Both
 * carriers then know one number, at different stages of the same journey.
 * Others do so for one shape of a partner's number, beside numbers of their own.
 * This module imports nothing, so detection can read it.
 */
const PARTNER_NUMBER_ORIGINS: ReadonlySet<string> = new Set(['360lion', 'aliexpress', 'manzhouli-yuanhao', 'sengi-express', 'sunyou']);

export function followsPartnerNumbers(carrier: string): boolean {
  return PARTNER_NUMBER_ORIGINS.has(carrier);
}

/** The shape of a delivery carrier's numbers that a carrier follows from the sender on. */
const PARTNER_NUMBER_SHAPES: ReadonlyMap<string, RegExp> = new Map([
  // Emile's barcodes on the parcels 4PX hands over to it in Canada, and the items it sends from China through
  // Singapore Post, DHL, Royal Mail and Poczta Polska, which know them only once they have them.
  ['four-px', /^(?:EM\d{16}CA|L[FT]\d{9}SG|CM\d{9}DE|QP\d{9}GB|PX\d{10})$/],
  // The postal items ePost Global hands over to USPS, which USPS can know as their label alone while they are abroad.
  ['epost-global', /^(?:LV|RL|UM)\d{9}US$/],
  // Emirates Post's items that MailAmericas flies to the Emirates.
  ['mailamericas', /^LA\d{9}AE$/],
  // Shein's parcels to Spain and Portugal, which CACESA clears before Ecoscooting has them.
  ['cacesa', /^CN(?:ESP|PRT)\d{20}$/],
  // The barcodes of the network's members, which EURODIS's page follows from one member to the other.
  ['eurodis', /^(?:158|563)\d{21}$/],
  // Post Haste's labels on imports, which Freightways Global's page reads from the day they are allocated abroad, and the
  // barcodes of the parcels under them and under New Zealand Couriers' labels: the label and two digits.
  ['freightways-global', /^(?:PHC\d{9}|(?:NZC|PHC)\d{11})$/],
  // Aramex New Zealand's labels on the parcels SXW Express brings from China, which Aramex reads only from their customs clearance on.
  ['sxw-express', /^MX\d{10}$/],
  // DPD's and SEUR's numbers on the Colissimo parcels La Poste hands over to them abroad, which hold La Poste's own number.
  ['la-poste', /^11[57]\d(?:59|68)\d{8}$/],
  // JS Express's waybills without their J, under which iMile delivers its parcels.
  ['js-express', /^SE[A-Z]{2}\d{10}YQ$/],
  // GLS's parcel numbers, on the parcels GLS and Vinted Go carry between them: Vinted Go shows the scans, GLS only with the postcode of the address it delivers to.
  ['vinted-go', /^\d{12}$/],
  // Australia Post's article ids and consignments of three senders, on the parcels Lingdong International flies from China, which Australia Post
  // knows only once it scans them there.
  ['lingdong', /^\d{2}(?:(?:B36|BRK)\d{9}00\d{7}|EQE\d{7})$/],
]);

/** Whether a carrier that numbers its parcels itself also follows some under this number, which their delivery carrier issues. */
export function followsPartnerShape(carrier: string, number: string): boolean {
  return PARTNER_NUMBER_SHAPES.get(carrier)?.test(number) === true;
}
