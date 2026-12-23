/**
 * The number, or UPU's code of an office of exchange, and the kind CTT writes before the name of one of its sites or of
 * CTT Express's: "009999 - (PL) EXAMPLE CENTRE" for a CTT Express centre, "9999999 - (CO) C.O. EXAMPLE" or
 * "PTEXAP - (CO) C.O. EXAMPLE" for a CTT sorting centre, "PTEXAA - (OUTRO) EXAMPLE" for an office of exchange, and
 * (CDP), (PC), (CTC), (PARC) or (OFC) for its other kinds. Providers copy it. The name is the place; clocks read the
 * whole location first (clock.ts).
 */
const SITE_NUMBER = /^(?:\d{6,7}|[A-Z]{6})\s+-\s+\((?:PL|CO|CDP|PC|CTC|PARC|OFC|OUTRO)\s*\)\s*(?=\S)/;

/** A CTT location without the site's number or code and its kind before its name. */
export const withoutSiteNumber = (location: string): string => location.replace(SITE_NUMBER, '');
