# MVP Courier

MVP Courier parcels are tracked on its tracking page on the Synlog platform.

MVP Courier is a courier in Athens, Greece, for postal items and temperature-controlled medicines.
Its site is mvpcourier.gr.

## Numbers

No public page shows an MVP Courier number or its layout, so there is no rule.

## How it works

The tracking page, a white label of the Synlog platform, asks `mvp.synlog.io/events?barcode=` for one number
without a session or CAPTCHA. The reply echoes the number and lists the shipment's status changes: when each was
written, the platform's status code before and after it, and whether it is the shipment's or the route's carrying
it. The adapter reads each change's new status in the Greek the page shows, staged by its code, and skips the
route rows the page hides (assigned, preparation finished, route ended). A lookup that fails to reach the
platform or hangs gets one more try.

- An empty list is a number the platform does not hold: not found. The page words it as no shipment found with
  this code.
- Changes without a status have no history yet.
- A reply for another number, or an error message, is inconclusive. HTTP 429 is a rate limit, Cloudflare's
  browser check a challenge, and another HTTP answer an unavailable tracker.

## Notes

- The page shows the times in UTC, as its table's caption says: a time without an offset is read as UTC.
- A route started is out for delivery. The route's notices that some of its shipments are partly or not loaded
  say nothing of this one, so they set no stage, nor do the platform's initial, unset and unused statuses.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers MVP Courier.

## Links

The tracking page opens numbers from its `barcode` parameter.

## Testing

Set `MVP_COURIER_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/mvp-courier`. The not-found check asks an invented number, or
`MVP_COURIER_UNKNOWN_NUMBER` when set.
