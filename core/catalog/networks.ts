/**
 * Brands that run several catalog networks ("DPD" is `dpd` and `dpd-fr`).
 *
 * Kept apart from the provider-name hints so browser code can use it without
 * their country tables.
 */

// Brands whose other networks keep the brand in front ("DHL Express", "GLS
// Italy"). "post" is left out: it also starts unrelated names.
export const NETWORK_BRANDS: readonly string[] = ['dhl', 'dpd', 'gls', 'hermes', 'evri', 'gofo', 'jumppoint'];

// Carriers under a brand's name that run a system of their own, which providers always name with
// their country. GLS US, once Golden State Overnight, and GLS Canada, once Dicom, track none of
// GLS's European parcels, and bare "GLS" stays the European networks' name, with their clocks.
const OWN_SYSTEMS: ReadonlySet<string> = new Set(['gls-ca', 'gls-us']);

// DPD's networks share one guest service that answers for any DPD parcel, and
// 17TRACK writes "DPD (BE)" for parcels DPD places in the Netherlands. Only
// recognition, from DPD's current country for the parcel, names the network.
export const GROUP_LOOKUP_BRANDS: readonly string[] = ['dpd'];

// Brands whose networks each know the whole group's parcel numbers, runs of digits. One that names the
// network it comes from is asked first of the network in the caller's own country. A Track ID isn't.
export const SHARED_NUMBER_BRANDS: readonly string[] = ['gls'];

/** The multi-network brand a catalog carrier belongs to ("dpd" for `dpd-fr`), if any. */
export function carrierBrand(id: string): string | undefined {
  if (OWN_SYSTEMS.has(id)) return undefined;
  return NETWORK_BRANDS.find((brand) => id === brand || id.startsWith(`${brand}-`));
}
