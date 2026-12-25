# BlueSky Parcel

BlueSky Parcel parcels are tracked on its own tracker.

BlueSky Parcel, a company registered in Estonia, carries online orders into Europe as a forwarding
agent working with other carriers: it clears them through EU customs, trucks them across Europe and
hands them to local delivery partners or its own network for the last mile. Its site is
blueskyparcel.com.

## Numbers

No public page shows one of its tracking numbers or states their layout, so there is no rule.

## How it works

The tracking page, `blueskyparcel.com/tracking/<number>`, starts a lookup for the number and holds its reply in
the page's data once the tracker has it. Until then it marks the number pending and polls
`/tracking/<number>/poll` every two seconds without a session or CAPTCHA. The adapter opens the page for the
number alone, then polls the same way until the reply is ready or the lookup's time runs out. It reads the
scans' times, places, words and status codes, and the carrier's word on the delivery. A page request that fails
to reach the tracker or hangs gets one more try.

- A reply without the found flag is not found; the page shows it so.
- A found reply without scans has no history yet.
- A page without the number is inconclusive, and a lookup still pending when the time runs out is over budget,
  never not found. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- `statuses.json` holds the page's English labels for its codes, which it shows when a scan has no words of its
  own. Air cargo codes come first: DLV, the air waybill delivered to its consignee at the destination airport,
  stays in transit, and the last-mile codes follow. Notices such as a delay or an appointment keep the stage of
  the scan before.
- A parcel the carrier marks delivered is delivered, unless its newest scan already ends the trip at a parcel
  shop or locker or on the way back.
- The day the page shows after "Delivered on" (`deliverDate`) is not read: no reply seen fills it, and the
  delivered scan has its own clock.
- A scan's time without an offset is kept as a wall clock.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers BlueSky Parcel.

## Links

Tracking links carry one or more numbers, separated by commas, in the path after `/tracking/`.

## Testing

Set `BLUESKY_PARCEL_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/bluesky-parcel`. The not-found check asks an invented number, or
`BLUESKY_PARCEL_UNKNOWN_NUMBER` when set.
