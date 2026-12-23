/** Regional families described by GOFO's national support pages. */
export type GofoRegion = 'FR' | 'IT' | 'NL' | 'ES';

export function isRegionalGofoWaybill(number: string, region: GofoRegion): boolean {
  return new RegExp(`^(?:GF|CI)${region}\\d{13,14}$`).test(number);
}

/**
 * The shipper's references GOFO France's tracker is known to answer by: PK and twenty digits, and
 * shopping agents' Y, a date and ten digits, which Hipobuy closes with W and the parcel's number.
 */
const FRENCH_REFERENCE = /^(?:PK\d{20}|Y\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{10}(?:W\d)?)$/;

export function isRegionalGofoNumber(number: string, region: GofoRegion): boolean {
  return isRegionalGofoWaybill(number, region) || region === 'FR' && FRENCH_REFERENCE.test(number);
}

/** The French public request builder preserves the hyphens of a shipper's PK reference. */
export function regionalGofoRequestNumber(number: string): string {
  return /^PK\d{20}$/.test(number) ? `PK-${number.slice(2, -1)}-${number.slice(-1)}` : number;
}
