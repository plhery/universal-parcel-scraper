# U-DEL

U-DEL (优递) is a London last-mile carrier that delivers parcels across the United Kingdom, much of them
cross-border e-commerce from China. Its site, www.u-del.com, has its own tracking page.

## How it works

1. `direct`: one request, as the tracking page at `https://www.u-del.com/tracking` sends it, with no
   cookie, token or CAPTCHA: `GET /prod-api/trackQuery/list?number=<number>`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is code 0 with the number's events, newest first. A number the tracker does not hold gets an
empty `data` object: that is not found. Any other code is a refusal, which is inconclusive. The events
name no number, so the reply is read as the parcel's only because the request asks for that number alone.
No number layout is published, so the adapter accepts what the tracker takes: 4 to 40 letters, digits,
hyphens and underscores, with a digit.

## Notes

- An event's `time_iso` is kept as the instant it states when it carries an offset, else as its wall
  clock in `local_time`. The page shifts the times it shows by eight hours for numbers ending in GB and
  seven for those ending in AU; that shift is a display choice and is not applied.
- Events are staged by the shared wording rules.

## Limitations

- The found reply is read as the tracking page's script reads it: no U-DEL parcel has been seen found, so
  the fixture is synthetic. The live check covers the endpoint and its not-found answer.
- No places, delivery estimate or weight.

## Numbers

No public page shows a U-DEL number, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name.

## Testing

Set `UDEL_TRACKING_NUMBER` (and `UDEL_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/udel`.
