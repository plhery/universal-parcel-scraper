# DingJu Supply Chain

Tracks shipments of DingJu Supply Chain (鼎桔供应链, 上海鼎桔供应链科技有限公司), a Shanghai forwarder with lines to Australia, Europe, North America and Southeast Asia, from warehousing, trucking and full containers to air freight, small parcels, overseas warehouses, clearance and delivery. Its site is shdingju.com.

## How it works

DingJu Supply Chain runs its own tenant of the Hualei (华磊) platform at `118.25.195.193:8082`, over plain HTTP only.
The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No DingJu Supply Chain parcel has been seen. The tenant answers an unknown number with the platform's own
  no-row reply and echo page, which the shared reader reads unchanged; a found record is read in
  the layout the platform's other tenants give. Its own wordings have not been seen, so the status
  map holds none: the shared wording rules stage the rows they read, and the rest keep no stage.
- Rows from abroad can come on their country's clocks, which the record does not name, so every
  row keeps its wall clock.
- The record's product name is the service name. A record found by the shipper's reference gives
  its tracking number as the canonical one.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from the
  carrier's own and no delivery carrier is named.
- No delivery estimate or weight.
- The tracker has no HTTPS, so the number crosses the network in clear text, and the weekly probe
  has no canary page for the carrier.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the
corpus holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier
or a universal provider's carrier name.

## Links

Tracking links carry the number as `documentCode` on the tracker's `trackIndex.htm`.

## Testing

Set `DINGJU_TRACKING_NUMBER` (and `DINGJU_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/dingju`.
