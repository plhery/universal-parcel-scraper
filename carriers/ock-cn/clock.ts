// The customs broker's row on the line to Canada, as OCK, Juxi and Yanwen word it, and as 4PX and JS Express do.
const CLEARED = /^(?:customs clearance completed|cleared customs)$/i;
const KENNEDY = /^kennedy(?:,? ca)?$/i;

/**
 * Whether a row is the customs broker's at Kennedy, on the line to Canada, whose digits are UTC whoever relays it:
 * Yanwen's and 4PX's copies state it so, and Mississauga's row of the same release, on Toronto's clock, comes seconds
 * before it.
 */
export function kennedyCustomsInUtc(description: string, location: string): boolean {
  return CLEARED.test(description.trim()) && KENNEDY.test(location.trim());
}
