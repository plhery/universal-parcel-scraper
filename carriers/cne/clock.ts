// The place CNE gives its own scans at an import airport: the airport, then its country
// ("Schiphol International Airport - Netherlands").
const AIRPORT = /\bairport\s+-\s+(\p{L}[\p{L} .']*)$/iu;

/**
 * Whether CNE's row was scanned at an airport outside China. Its clock is the airport's own: read on
 * Beijing's, a flight without a stop from Shanghai reached Amsterdam four hours after its take-off.
 */
export function cneAirportAbroad(location: string): boolean {
  const country = AIRPORT.exec(location.trim())?.[1];
  return country !== undefined && !/^china$/i.test(country.trim());
}
