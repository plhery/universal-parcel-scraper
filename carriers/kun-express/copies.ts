// The step at a facility, whose kind USPS names or not: "Arrived at USPS Facility", "Arrived at USPS Regional Origin Facility".
const FACILITY_STEP = /(?:^|, )(arrived at|departed|accepted at) usps ((?:regional )?(?:origin |destination )?)facility$/;

/**
 * Whether a wording is USPS's step at a facility whose kind the other names more closely: "Departed USPS Facility" beside
 * "Departed USPS Regional Facility". A line that asks USPS in two ways copies both for one scan, at one clock and place.
 */
export function repeatsUspsFacilityStep(wording: string, other: string): boolean {
  const plain = FACILITY_STEP.exec(wording.toLowerCase());
  const named = FACILITY_STEP.exec(other.toLowerCase());
  return plain !== null && named !== null && plain[1] === named[1] && plain[2] !== named[2] && named[2]!.includes(plain[2]!);
}
