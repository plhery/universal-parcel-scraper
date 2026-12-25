# Xinshi Tongda International

Tracks shipments of Xinshi Tongda International (新时通达国际物流, 深圳市新时通达国际物流有限公司), a Shenzhen forwarder. The tracker names the company on its own member login page.

## How it works

Xinshi Tongda International runs its own tenant of the Hualei (华磊) platform at `xstd.hailei2018.com:8082`, which answers over plain
HTTP only. The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- Its records hold the rows [DHLink](../dhlink/README.md) shows for the same number, at the same clocks, after the
  platform's own order row, so its rule names the forwarder rather than DHLink. The map stages the platform's rows as its other
  tenants write them; the shared wording rules stage the rest, and a row naming the flight booked ahead keeps no stage.
- Rows a partner abroad writes can come on its clock, which the record does not name, so every row
  but the order's keeps its wall clock. The order's row is the platform's own, on China's clock: the
  last-mile carrier can register the parcel abroad before the warehouse's first scan, and the order
  would take that carrier's clock.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- No delivery carrier is named.
- No delivery estimate or weight.

## Numbers

Its own numbers are `XSTD`, eight digits and `CN`, the forwarder's code as the prefix. A high rule names it for them.
No public page shows one, so the corpus holds a made-up number in that shape.

## Links

Tracking links open the tracker's `trackIndex.htm` with the number as `documentCode`.

## Testing

Set `XINSHI_TONGDA_TRACKING_NUMBER` (and `XINSHI_TONGDA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/xinshi-tongda`.
