# SAMUS

SAMUS parcels are tracked on its own tracker.

SAMUS, UAB "SAMUS" of Vilnius, is a Lithuanian courier for letters and parcels with its own
couriers and sorting. An item it does not deliver itself is handed to a post, which tracks it
under its own code.

## Numbers

SAMUS's API documentation shows a parcel number of `LT`, nine digits and `LT`, and a label barcode
of two letters, nine digits and `LT`. Both take the UPU S10 layout with Lithuania's code and a
valid check digit, so detection reads them as postal items, and there is no rule.

## How it works

The tracking page reads the number from its address and asks
`pinky.samus.lt/webservice/websiteDetails/{number}/` without a session or CAPTCHA. The adapter asks the same
and reads the parcel's numbers, its current status code and its steps' codes and times. A lookup that fails to
reach the tracker or hangs gets one more try.

- `status` 1, which the service words "Letter not found", is a number the tracker does not hold: not found.
- A parcel whose steps the page would not list has no history yet.
- A reply without the parcel, or for numbers that do not include the one asked, is inconclusive. HTTP 429 is
  a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- Steps carry numeric codes, which the page words from a status table it embeds; `statuses.json` records
  that table and the stage of each code. The page hides codes its table does not list, and so does the adapter.
- The page keeps one row per code. The adapter keeps every step, so a second delivery round stays in the history.
- The post's code for a parcel handed over (`foreign_barcode`) becomes the delivery tracking number. The steps
  do not say which post holds it, so no delivery carrier is set.
- A step's time has no offset and the page shows it unchanged, so it is kept as a wall clock.
- No number the tracker holds is public, so the found reply is synthetic, in the layout the tracking page's
  script reads.

## Links

`https://www.samus.lt/siuntu-sekimas/?id={trackingNumber}` opens the tracking page on the number.

## Testing

Set `SAMUS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/samus`. The not-found check asks an invented number, or
`SAMUS_UNKNOWN_NUMBER` when set.
