# Paxy

Paxy parcels are tracked on its own tracker.

Paxy collects Polish online shops' parcels with its own vans or at its hub in Wodzisław Śląski and delivers them to
customers across Europe through local couriers and pickup points.

## Numbers

No public page shows one of its numbers, so there is no rule.

## How it works

The tracking page posts the number as JSON (`tracking_number`) to `tracking.paxy.pl/tracking/check` without a
session or CAPTCHA. The adapter posts the number alone and reads the parcel's states: their code, time, city and
country, and the courier the parcel is handed to. A lookup that fails to reach the tracker or hangs gets one more
try.

- A reply with no states and no courier is a number the tracker does not hold: not found. The page words it
  "No history for this number".
- A courier, or its link, without states has no history yet.
- A reply with `status` "error" is inconclusive, apart from `error_invalid_format`, a number the tracker refuses.
  HTTP 429 is a rate limit, Cloudflare's browser check a challenge, and another HTTP answer an unavailable tracker.

## Notes

- The states are codes, staged by Paxy's map. The page's English label is the scan's wording. A state the page has
  no label for is left out, as the page leaves it out. "In preparation" and the two claim states keep the stage the
  parcel had.
- The courier comes from the courier link the page offers, when it opens one catalog carrier's tracking for another
  number and the courier's name does not say otherwise. That number becomes the delivery tracking number. The
  courier's logo is dropped.
- The reply does not repeat the number, so it cannot be checked against the one asked.
- The page reads the courier's time, else Paxy's. A time without an offset is kept as a wall clock.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads, and no
  rule offers Paxy.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Set `PAXY_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/paxy`. The not-found check asks an invented number, or `PAXY_UNKNOWN_NUMBER`
when set.
