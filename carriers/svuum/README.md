# Svuum

Svuum parcels are tracked on its own tracker.

Svuum (SVUUM Α.Ε.), a licensed postal operator in Aigaleo near Athens, delivers parcels and bulky
goods for online shops and retailers, mainly in Attica, with installation on delivery,
temperature-controlled deliveries for businesses and moves. Its site is svuum.gr.

## Numbers

Its tracker takes the order number the sending shop gives, which follows each shop's own scheme, so
no rule offers Svuum. One public number, from an open-source client, is in `numbers.json`.

## How it works

The tracker is Svuum's tenant of FarEye, a delivery management platform, at live.svuum.com. Its page
asks `/track-referenceNo/get_status_multiple` with the company code `svm`, the number as
`referenceNumber`, the delivery process `5630` and `onlyLatest=true`, as Svuum's links open it,
without a login or CAPTCHA. The service answers a list of deliveries; the adapter reads the one of
that number with the newest status, and its statuses' wording, codes and times. A lookup that fails
to reach the tracker or hangs gets one more try.

- An empty list is not found; the page shows "No Tracking Status Found".
- A delivery without statuses has no history yet.
- A list without the number asked for, such as a delivery found by another of its details, is
  inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- Statuses carry a code, such as `S400` for a delivery; `statuses.json` stages the codes seen, and the
  shared wording rules stage a status of another code.
- The tracker writes a status's time to the minute in twelve-hour time, as "Oct-21-2026 10:22 AM", on
  the company's clock without a zone, and the page shows it unchanged, so it is kept as a wall clock.
  The layout FarEye writes for [E24](../e24metro-ca/README.md), "2026-08-04 14:28:57", reads too.
- The order's details, which the public sample's reply leaves empty, are not kept, nor the statuses' remarks,
  which repeat their clocks.

## Links

Tracking links carry the number as `tracking_number` on the `track.html` page at live.svuum.com.

## Testing

Run `npm run test:carriers:live -- carriers/svuum`. The found check asks the public number, or
`SVUUM_TRACKING_NUMBER` when set outside the repository; the not-found check asks an invented number,
or `SVUUM_UNKNOWN_NUMBER` when set.
