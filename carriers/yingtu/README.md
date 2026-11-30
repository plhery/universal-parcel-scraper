# Yingtu Supply Chain

Tracks shipments of Yingtu Supply Chain (盈途供应链), based in Guangzhou, which flies online orders
from mainland China and Hong Kong to Los Angeles and New York on its US small-parcel line, where
USPS delivers them, and runs a European small-parcel line and a US warehouse. Its site is
yingtu56.com.

## How it works

Yingtu runs its own tenant of the Hualei (华磊) platform at `tms.yingtu56.com`, over HTTPS, like
[GoFast's](../gofast/README.md). The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts))
with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No Yingtu parcel has been seen. The tenant answers an unknown number with the platform's own
  no-row reply and bare echo page, which the shared reader reads unchanged; a found record is read
  in the layout the platform's other tenants give. Yingtu's own wordings have not been seen, so
  the status map holds none: the shared wording rules stage the rows they read, and the rest keep
  no stage.
- Rows from the United States can come on that country's clocks, which the record does not name,
  so every row keeps its wall clock.
- The record's product name is the service name. A record found by the shipper's reference gives
  its tracking number as the canonical one.

## Limitations

- No number shape is known, so a USPS number in the record is not told from Yingtu's own and
  USPS is not named as the delivery carrier.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the
corpus holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier
or a universal provider's carrier name.

## Links

Tracking links carry the number as `documentCode` on the tracker's `trackIndex.htm`.

## Testing

Set `YINGTU_TRACKING_NUMBER` (and `YINGTU_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/yingtu`.
