# Australian Regional Xpress

Australian Regional Xpress parcels use enabled universal providers. There is no dedicated adapter.

17TRACK, AfterShip, ParcelsApp and TrackingMore list it as Australian Regional Xpress Pty Ltd, ARX and Australian Regional Express.

## Numbers

The tracking form on its own site, arxp.com.au, gave as its example `ARX` followed by ten
digits, which `australian-regional-xpress-1` claims. The prefix is the carrier's own short name
and no other carrier prints the layout, so the rule is high confidence.

## Why there is no adapter

The tracking form on its front page sends the numbers as a JSON list in a `PUT` to `/v1/jpd/api/arx/trackParcels`
on the same host, which answers with each parcel's `articleId` and `trackingEvents`, without an account, and with an
empty list for the example. No public number is known to see a found reply.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
