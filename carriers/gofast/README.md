# GoFast

Tracks shipments of GoFast (够快供应链), founded in Dallas and now based in Guangzhou, which ships
online orders from China to the United States: dedicated air and sea lines, small parcels, air
express and freight to marketplace warehouses. It clears them through its own US customs broker,
stores them in its own US warehouses and hands them to UPS, FedEx, USPS and other last-mile carriers
or its own trucks. Its site is gofastcn.com.

## How it works

GoFast runs its own tenant of the Hualei (华磊) platform at `gzgk.hailei2018.com`, over HTTPS, like
[Yingtu Supply Chain's](../yingtu/README.md). The adapter is the platform's
([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- No GoFast parcel has been seen. The tenant answers an unknown number with the platform's own
  no-row reply and bare echo page, which the shared reader reads unchanged; a found record is read
  in the layout the platform's other tenants give. GoFast's own wordings have not been seen, so
  the status map holds none: the shared wording rules stage the rows they read, and the rest keep
  no stage.
- Rows from the United States can come on that country's clocks, which the record does not name,
  so every row keeps its wall clock.
- The record's product name is the service name. A record found by the shipper's reference gives
  its tracking number as the canonical one.

## Limitations

- No number shape is known, so a delivery carrier's number in the record is not told from
  GoFast's own and no delivery carrier is named.
- No delivery estimate or weight.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and the
corpus holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier
or a universal provider's carrier name.

## Links

Tracking links carry the number as `documentCode` on the tracker's `trackIndex.htm`.

## Testing

Set `GOFAST_TRACKING_NUMBER` (and `GOFAST_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/gofast`.
