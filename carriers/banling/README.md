# Banling International Logistics

Banling International Logistics parcels are tracked on its own tracker.

Banling International Logistics (斑羚国际物流), based in Shenzhen, ships cash-on-delivery parcels from China
to European countries such as Romania, Hungary, Poland, Spain and Italy. Its site is banlingwuliu.com.

## Numbers

No public page shows one of its numbers, so there is no rule.

## How it works

The tracking page asks `banlingwuliu.com/api/track/logistics/query?number=` without a session or CAPTCHA,
and the service answers `code` 1 and the parcel: the onward channel and number, the origin and destination
countries, the parcel's status and the scans with their time, place, wording and status. A lookup that fails
to reach the tracker or hangs gets one more try.

- An empty parcel is a number the service does not hold: not found.
- A parcel without scans has no history yet. Another `code`, or a parcel for another number, is
  inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- The scan statuses are those of the sample reply in the page's script; a scan without one is staged by the
  shared wording rules. A delivered parcel status sets the parcel delivered.
- Scan times carry their offset, which is kept.
- The onward number is kept for the last-mile carrier, and the destination country when it is a country code.
  The origin country is left out.
- No public number is known, so the found reply is synthetic, in the layout of the page's sample, and no rule
  offers Banling.

## Links

Its tracking page looks numbers up in place, so no address names one.

## Testing

Set `BANLING_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/banling`. The not-found check asks an invented number, or
`BANLING_UNKNOWN_NUMBER` when set.
