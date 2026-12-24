# EAC

EAC parcels are tracked on its own tracker.

EAC (Fuhuang Meiyun) is a Shenzhen forwarder shipping marketplace stock and parcels from China to North
America and Europe. Its site is szeac.com.

## Numbers

No public page shows an EAC number, so there is no rule.

## How it works

The tracking page posts the numbers, one per line, as `number` to `www.szeac.com/query.html` without a session
or CAPTCHA, and the service answers `code` 1 and a row per number it holds: the origin and destination
countries, the signing time and the scans with their time, place, wording and status. The adapter posts the
number alone. A lookup that fails to reach the tracker or hangs gets one more try.

- An empty list is a number the service does not hold: not found.
- A row without scans has no history yet. Another `code`, or a reply without a row for the number, is
  inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- Scans carry no codes, so the shared wording rules stage them. A signing time sets the parcel delivered.
- A time without an offset is kept as a wall clock, as the page shows it.
- The destination country is read; the country of departure is not.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers EAC.

## Links

Its tracker has no address for a single number, so no link names it.

## Testing

Set `EAC_CN_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/eac-cn`. The not-found check asks an invented number, or
`EAC_CN_UNKNOWN_NUMBER` when set.
