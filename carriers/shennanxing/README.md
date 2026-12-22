# Shennanxing International

Tracks shipments of Shennanxing International (深圳市深南兴国际货运代理有限公司), a forwarder from Shenzhen. Its site, szsnx.com, links the tracker.

## How it works

Shennanxing International runs its own tenant of the Hualei (华磊) platform at `www.szsnx.com:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- Its line to Latin America writes most of a parcel's rows ahead by script, from the warehouse to the delivery
  carrier's sorting, so the reader holds those back as planned steps and shows the order's data, the hand-over to the
  delivery carrier and the delivery. The shared wording rules stage the rows.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  keeps its wall clock.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- The record names no delivery carrier, even once it has handed the parcel over.
- No delivery estimate or weight.

## Numbers

Its waybills are `SNX`, the initials of its name, and eleven digits, and `shennanxing-1` claims them. Other layouts
reach it by an explicit carrier or a universal provider's carrier name.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `SHENNANXING_TRACKING_NUMBER` (and `SHENNANXING_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/shennanxing`.
