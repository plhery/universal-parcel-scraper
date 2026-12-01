/**
 * Freight carriers in the catalog by their Standard Carrier Alpha Code. A broker's record names
 * the carrier moving a load by its SCAC, with that carrier's PRO number, and the parcel can be
 * handed to the carrier's own tracker under it. Each listed carrier's adapter tracks PRO numbers.
 */
const FREIGHT_CARRIERS: Readonly<Record<string, string>> = {
  AACT: 'aaa-cooper', ABFS: 'abf-freight', AVRT: 'averitt', CNWY: 'xpo-ltl', CTII: 'central-transport',
  DAFG: 'dayton-freight', EXLA: 'estes', FXFE: 'fedex-freight', FXNL: 'fedex-freight', OAKH: 'oak-harbor',
  ODFL: 'old-dominion', PITD: 'pitt-ohio', PYLE: 'a-duie-pyle', RNLO: 'rl-carriers', SAIA: 'saia',
  SEFL: 'southeastern-freight-lines', UPGF: 'tforce-freight', WARD: 'ward-trucking',
};

/** The catalog id of the freight carrier a SCAC names, or null when the catalog has none. */
export function freightCarrierOfScac(scac: string): string | null {
  const code = scac.trim().toUpperCase();
  return Object.hasOwn(FREIGHT_CARRIERS, code) ? FREIGHT_CARRIERS[code]! : null;
}

/** Every SCAC the table knows, for tests. */
export const FREIGHT_SCACS: readonly string[] = Object.keys(FREIGHT_CARRIERS);
