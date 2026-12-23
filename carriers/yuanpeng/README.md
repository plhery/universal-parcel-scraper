# Yuanpeng Supply Chain

Tracks shipments of Yuanpeng Supply Chain (远朋, 深圳市远朋跨境供应链有限公司), a Shenzhen
forwarder whose site is yuanpeng56.com, on its own tenant of the Hualei (华磊) forwarder platform.
Its lines fly parcels from Shenzhen to the United States, Canada, the United Kingdom and New Zealand,
where the national post delivers them, and the tracker copies the post's scans into its own record. The client is shared with [GZYL](../gzyl/README.md),
whose README describes the platform.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `www.yuanpeng56.com:8082`, then, when the interface holds no row for the number, one POST of
   the same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The forwarder's own rows are its Shenzhen warehouse's receipt (`ARRIVAL`) and departure
  (`SHIPMENT`), mapped in [status.ts](status.ts). The platform adds a script of rows from the
  airport to customs (`CO_C_CR`), which are named as written ahead rather than kept as scans.
- The rows copied from USPS are read as [Kun Express](../kun-express/README.md) reads its own
  copies: the place they lead with and USPS's explanation after an arrow are cut, a wording
  that ends with another's at one clock and place counts once, and rows to the
  minute keep USPS's wall clock while the forwarder's rows, to the second, are on Beijing time.
- SpeedX's scans on the US line come to the second, at a town, its state's code and its ZIP code, on
  the town's clock.
- The lines to the United Kingdom and New Zealand copy Royal Mail's and NZ Post's rows to the
  second, on the post's own clock, which NZ Post's tracking of the same parcel confirms: they are
  dated in London and Auckland, not Beijing. NZ Post's note that the shipment's data was submitted
  keeps the stage of the scan before it, as the parcel has not landed yet.
- The line to Canada copies Canada Post's rows, the town before the wording. Canada Post's own
  tracking dates the same scans to the second on the town's clock, but for its pickup, which it
  gives in UTC; its receipt of the shipper's data, which names no place, is on Ontario's.
- A row names the last mile's number as `Last Mile Tracking Number …`; the result gives it with USPS
  as the delivery carrier when USPS's own rule claims it, and with Canada Post when a row names
  Canada Post. The row itself moves nothing and keeps the stage of the scan before it.
- The record's product name is the service name. The tracker also finds a parcel by the
  shipper's reference, and then names the YP number.

## Limitations

The record gives no delivery estimate or weight. Its history goes only as far as the forwarder
has copied USPS's scans.

## Numbers

Waybills are YP, ten digits and KD. The tracker answers every public sample, so the rule is high confidence.
The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The tracking page is plain HTTP, so its links use it, and the weekly canary lists the carrier
instead of probing it.

## Testing

`YUANPENG_TRACKING_NUMBER=… YUANPENG_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/yuanpeng`
