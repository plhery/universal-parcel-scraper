# EPS Cross Border

Tracks shipments of EPS Cross Border (易办事跨境, 易办事, 广州易办事科学技术有限公司), a Guangzhou forwarder selling international express through DHL, UPS, FedEx and TNT, and dedicated lines. Its site is eps56.com.

## How it works

EPS Cross Border runs its own tenant of the Hualei (华磊) platform at `www.eps56.com:8082`, over plain HTTP only.
The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No EPS Cross Border parcel has been seen. The tenant answers an unknown number with the platform's own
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

Set `EPS_CROSS_BORDER_TRACKING_NUMBER` (and `EPS_CROSS_BORDER_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/eps-cross-border`.
