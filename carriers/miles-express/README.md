# Miles Express

Miles Express parcels are tracked on its own tracker.

Miles Express Cargo Systems Ltd of Marsa is a Maltese forwarder with air, road and sea freight,
warehousing and same-day and next-day distribution in Malta by truck, van and motorcycle. It is on
the Malta Communications Authority's register of postal service providers.

## Numbers

Its tracker finds a booking by its Miles reference or by its air waybills. No public page shows a
whole number, so there is no rule. The adapter takes 6 to 30 letters, digits and hyphens, with a
digit, one number at a time.

## How it works

Its site's form opens the booking site's tracker, `booking.milesxp.com/tracking`, a Bizhandle white
label, with the number as `tracking_no`.

1. `direct`: the tracker's own lookup. A GET of the tracking page opens a Laravel session and gives
   the form's `_token`; a POST of the number as `tracking_ids`, with the token and the session's
   cookies, to `/ajax/tracking/searchTrackings` answers JSON.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply holds one row per number. A booking found holds its references, its latest status with
the time it was set and, when it has them, its milestones, each with a time, a status and a country.

- A row with `exists` false that names the number asked is not found.
- A booking without milestones answers its latest status alone, marked summary only.
- HTTP 419 or a page without a session is a rejected session, which is inconclusive. HTTP 429 is a
  rate limit, a browser check a challenge, and a redirect, a page that is not JSON or another HTTP
  answer an unavailable tracker.

## Notes

- The booking must carry the number asked as one of its references; a booking found by an air
  waybill gives its Miles reference as the canonical number.
- The latest status sets the stage by its wording; one whose wording names no stage leaves it to the
  milestones. A time without an offset is kept as a wall clock, as the page shows it.
- A found row carries many more fields than the page shows and can run to several megabytes. Right
  after parsing, each row is cut down to its references, its latest status, its milestones and the
  consignee's country code; every other field is dropped before anything reads it, so none reaches a
  result, an error or a log.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers Miles Express.

## Links

`booking.milesxp.com/tracking?tracking_no=<number>` opens one shipment; the former
`milesbooking.bizhandle.com` address redirects there.

## Testing

Set `MILES_EXPRESS_TRACKING_NUMBER` outside the repository for a found booking and run
`npm run test:carriers:live -- carriers/miles-express`. The not-found check asks an invented number,
or `MILES_EXPRESS_UNKNOWN_NUMBER` when set.
