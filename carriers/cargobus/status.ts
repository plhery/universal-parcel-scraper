/**
 * The statuses of an Opter tracking log. Opter's documentation of the log
 * (https://docs.opter.com/en/track-and-trace-007.htm, and its Swedish,
 * Danish, Estonian, Norwegian and Finnish versions) lists the statuses a
 * system sets on an order and its scans, each in the language the page shows
 * the customer, and names Delivered and Nobody home as examples of the
 * office's own proof-of-delivery types. A row carries no code, only that
 * name. No found reply has been seen, so no carrier's wording is listed
 * beyond the documentation's; other wording falls to the shared rules.
 * Shared by every Opter tenant.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// Each status in English, Swedish, Danish, Estonian, Norwegian and Finnish, as the documentation words it.
const STATUSES: readonly (readonly [Stage, readonly string[]])[] = [
  // The order has been entered into the system.
  ['registered', ['Order created', 'Order skapad', 'Ordre oprettet', 'Tellimus tehtud', 'Ordre opprettet', 'Tilaus on luotu']],
  // Collected from the sender, and scanned there.
  ['accepted', ['Pickup', 'Hämtad', 'Afhentet', 'Korje', 'Hentet', 'Noudettu']],
  ['accepted', ['Pickup registration', 'Upphämtningsregistrering', 'Afhentningsscanning', 'Korje skän', 'Henteregistrering', 'Noutorekisteröinti']],
  // On a linehaul between two terminals.
  ['in_transit', ['Loaded on linehaul', 'Lastad på linjebil', 'Læsset på linjebil', 'Laetud liiniveole', 'Lastet på linjebil', 'Lastattu runkokuljetukseen']],
  // A leg that ended at a terminal; English and Estonian word it as the arrival scan.
  ['in_transit', ['Arrived at terminal', 'Levererat till terminal', 'Leveret til terminal', 'Saabus terminali', 'Levert på terminal', 'Saapunut terminaaliin']],
  // Scanned on departure from a terminal, on arrival at one, and at one without being loaded or unloaded.
  ['in_transit', ['Departure registration', 'Avgångsregistrering', 'Afgangsregistrering', 'Laetud sõidukile (skaneeritud)', 'Avgangsregistrering', 'Lähtemisrekisteröinti']],
  ['in_transit', ['Ankomstregistrering', 'Saapumisrekisteröinti']],
  ['in_transit', ['Floor check scan', 'Inventeringsskanning', 'Floorcheck', 'Põranda kontrolli skaneerimine', 'Inventarskanning', 'Inventointiskannaus']],
  // Loaded for delivery to the recipient.
  ['out_for_delivery', ['Loaded on distribution truck', 'Lastad på distributionsbil', 'Læsset på distributionsbil', 'Laetud jaotusautole', 'Lastet på distribusjonsbil', 'Lastattu toimitusautoon']],
  // At the recipient's premises, and scanned there; Delivered is also the documentation's example of a proof-of-delivery type.
  ['delivered', ['Delivered', 'Levererad', 'Leveret', 'Kohale toimetatud', 'Levert', 'Toimitettu']],
  ['delivered', ['Delivery registration', 'Leveransregistrering', 'Leveringsregistrering', 'Kohaletoimetamise skaneerimine', 'Toimitusrekisteröinti']],
  // It was not possible to deliver; Nobody home is the documentation's other example of a proof-of-delivery type.
  ['failed_attempt', ['Failed delivery', 'Bomkörning', 'Forgæves kørsel', 'Tühisõit', 'Bomtur', 'Turha käynti']],
  ['failed_attempt', ['Nobody home', 'Ingen hemma', 'Ingen hjemme', 'Kedagi pole kodus', 'Ei kotona']],
  // The order has been deactivated.
  ['exception', ['Cancelled', 'Makulerad', 'Slettet', 'Eemaldatud', 'Makulert', 'Mitätöity']],
];

const WORDINGS: ReadonlyMap<string, Stage> = new Map(STATUSES.flatMap(([stage, names]) =>
  names.map((name) => [normalizeStatusWording(name), stage] as const)));

/** The stage Opter's documentation gives a row's status, or undefined for a name it does not list. */
export function opterMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording));
}

/** A row's stage: its status in Opter's list, else the shared wording rules, else nothing. */
export function opterStage(wording: string): ClassifiedWording | null {
  const mapped = opterMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => opterMappedStage(wording),
  gaps: [],
  wholeWording: true,
};
