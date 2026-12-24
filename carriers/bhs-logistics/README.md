# BHS Logistics

BHS Logistics waybills are tracked on its own tracker.

BHS Logistics, formerly Bech-Hansen & Studsgaard, is a Danish carrier based in Rønne on Bornholm,
with road transport across Europe, sea and air freight, and pharmaceutical transport.

## Numbers

The tracker asks for the waybill (fragtbrev) number. No public page shows one, so there is no rule.

## How it works

The tracking page's script reads the waybill from `n.tntbhstrans.dk/api/tracktrace/<number>` without a
session or CAPTCHA. The adapter asks for the number the same way and reads the waybill's latest status: its
wording, code and time. A lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with an empty body is a number the tracker does not hold: not found. The page words any failed
  lookup "Kunne ikke hente tracking oplysninger".
- A waybill without a status has no history yet.
- A reply for another waybill is inconclusive. HTTP 429 is a rate limit, and another HTTP answer, a 404 that
  names a missing route included, an unavailable tracker.

## Notes

- The tracker gives the latest status alone, so the answer is marked as a truncated history and enabled
  universal providers may add earlier scans.
- The page shows the status code and wording as they come, with no table of codes, so the shared wording rules
  stage the status.
- A status time with an offset is an instant, as the page reads it; one without is kept as a wall clock.
- The recipient is read, and the reference stays out. The unloading date is named as an unread estimate
  until the delivery: nothing says whether it is planned or done.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads and the tracker answers, and no rule offers BHS Logistics.

## Links

The page reads no number from its address, so the catalog sends people to the tracking page.

## Testing

Set `BHS_LOGISTICS_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/bhs-logistics`. The not-found check asks an invented number, or
`BHS_LOGISTICS_UNKNOWN_NUMBER` when set.
