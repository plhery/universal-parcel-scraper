# ZipasGo

ZipasGo parcels are tracked on its own tracker.

ZipasGo, run by Zipas, UAB of Vilnius and formerly called Parcel Stars, collects, sorts and
carries parcels from its centres in the Baltics and elsewhere in Europe, and hands them to partner
carriers for the last leg. Its tracking number is its own, and its page names the partner.

## Numbers

Its tracking form's example, two letters and ten digits, is a placeholder in the layout of Amazon's
German numbers. No public page shows a real number, so there is no rule.

## How it works

The tracking page reads the number from its address and asks `zipasgo.com/api/customer/tracking?trackingId=`
without a session or CAPTCHA. The reply echoes the number and lists the matching packages, each with its events
and its partner carrier's number. The adapter asks the same and reads the package that carries the whole number,
as its own or as its partner's. A lookup that fails to reach the tracker or hangs gets one more try.

- An empty list is a number the tracker does not hold: not found.
- A package without events has no history yet; the page words it "Kol kas nėra užregistruotų įvykių".
- A reply that echoes another number, or lists only packages without the whole number, is inconclusive. HTTP 429
  is a rate limit, and another HTTP answer an unavailable tracker; the route answers 404 only when the number is
  missing.

## Notes

- Events carry no codes, so the shared wording rules stage them. The adapter asks for English wording.
- The page shows an event's date at its UTC clock and says that is the event's local time, so the adapter keeps
  that clock as a wall clock.
- The partner carrier's number becomes the delivery tracking number. Its name is free text, so no delivery
  carrier is set.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads.

## Links

`https://zipasgo.com/lt/siuntimas?tid={trackingNumber}` opens the tracking page on the number.

## Testing

Set `ZIPASGO_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/zipasgo`. The not-found check asks an invented number, or
`ZIPASGO_UNKNOWN_NUMBER` when set.
