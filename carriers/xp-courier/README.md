# XP Courier

XP Courier is a courier in Metamorfosi, Athens, Greece, with its own sorting hub. Its network covers
most of Attica, and ACS delivers for it in the rest of Greece. Its site is xpcourier.gr.

## How it works

1. `direct`: one `GET https://www.xpcourier.gr/api/track?identifier=<number>`, the request the tracking page makes,
   with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only HTTP 404 with `{"error":"not_found"}` is not found. HTTP 429 is a rate limit (the API allows 30 lookups a
  minute); any other status but 200 and a reply without `events` are errors.
- A shipment is a list of `Status` codes with the time each was recorded, `ExecutedOn`. Each becomes a scan in the
  Greek wording the page's script gives its code, staged by that code. An empty list is no history: the page shows
  it as "no tracking records found", but the API keeps its 404 for unknown numbers.
- The page reads `ExecutedOn` with `new Date` and shows it on Athens' clock. A time with an offset is kept as an
  instant, one without as its wall clock.
- The reply does not repeat the number; the request names it.

## Limitations

- No XP Courier parcel has been seen found: the found reply is read as the tracking page's script draws it. The live
  check covers the route and its not-found answer.
- No place, weight or expected delivery.

## Numbers

No public page shows an XP Courier number or its layout, so there is no rule and detection never offers the carrier.
The adapter takes 4 to 40 letters, digits and hyphens with a digit.

## Links

The tracking page opens numbers from its `identifier` parameter.

## Testing

Set `XP_COURIER_TRACKING_NUMBER` outside the repository for a found parcel (and `XP_COURIER_UNKNOWN_NUMBER` to
replace the invented number) and run `npm run test:carriers:live -- carriers/xp-courier`.
