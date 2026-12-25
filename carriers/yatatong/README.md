# YTT Express

Tracks shipments of YTT Express (Yatatong International Logistics, 亚塔通国际, 深圳市亚塔通国际物流有限公司), a Shenzhen forwarder whose main line is the United States, selling dedicated small-packet lines, express and overseas warehouses. Its site is yttgj.com.

## How it works

YTT Express runs its own tenant of the Hualei (华磊) platform at `www.yttgj.com:8082`, over plain HTTP only.
The adapter is the platform's ([hualei.ts](../gzyl/hualei.ts)) with this carrier's host:

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>`, then, when the interface holds no
   row for the number, one POST of the same `documentCode` to `trackIndex.htm`, which settles
   not-found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

Recognition asks the same lookup. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The tenant answers an unknown number with the platform's own no-row reply and echo page, which
  the shared reader reads unchanged, and a found record in the layout the platform's other tenants
  give, its rows in English. The status map ([statuses.json](statuses.json)) reads the warehouse's and
  the line's rows by their wording, whatever their kind code; the shared wording rules stage the rest
  they read, and the others keep no stage.
- Some rows tell their scan twice, the second time in brackets after a colon: the first words are kept.
  A row at the forwarder's own site has its initials, YTT, for a place, which is left out.
- The warehouse's receipt (`ARRIVAL`) reads "Arrived at the delivery point": the point where the
  shipper hands the parcel over, at the forwarder's own site, so it is the acceptance.
- Rows from abroad can come on their country's clocks, which the record does not name, so every
  row keeps its wall clock.
- The record's product name is the service name. A record found by the shipper's reference gives
  its tracking number as the canonical one.

## Limitations

- A delivery carrier's number in the record is not told from the carrier's own, so no delivery
  carrier is named.
- No delivery estimate or weight.
- The tracker has no HTTPS, so the number crosses the network in clear text, and the weekly probe
  has no canary page for the carrier.

## Numbers

A parcel the app tracked was numbered `YTTGJ`, the forwarder's own abbreviation, ten digits and two
letters. A provider reported it from YTTGJ, and YTT Express's tracker answered it. No public page
shows a whole number, so the rule offering YTT Express for that layout is low and recognition asks
its tracker. Other parcels reach it by an explicit carrier or a universal provider's carrier name.
The synthetic sample is in [`numbers.json`](numbers.json), and the tests use made-up numbers.

## Links

Tracking links carry the number as `documentCode` on the tracker's `trackIndex.htm`.

## Testing

Set `YATATONG_TRACKING_NUMBER` (and `YATATONG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/yatatong`.
