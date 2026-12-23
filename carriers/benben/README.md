# Benben International

Tracks shipments of Benben International (犇犇国际), a Chinese forwarder whose site is
bbgjwl.cn, on its own tenant of the Hualei (华磊) forwarder platform. Its US lines fly parcels
from China to the United States; the tracker copies the destination's scans into its own
record. The client is shared with [GZYL](../gzyl/README.md), whose README describes the
platform.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `119.29.253.160:8082`, then, when the interface holds no row for the number, one POST of the
   same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only, on a bare address that can move. No account, key or browser is
needed. The page answers the posted number with the platform's picture check, which the adapter
reads as [GZYL's README](../gzyl/README.md) describes.

## Notes

- [status.ts](status.ts) maps the warehouse's receipt (`ARRIVAL`), whose wording "Arrive at the
  delivery point" means where the shipper hands the parcel over, and its departure (`SHIPMENT`),
  the line's own rows up to the destination airport, the row naming the last-mile number as a
  notice that moves nothing, and the rows it copies from SwiftX, from its first hub to the
  delivery. USPS's and GOFO's rows go through the shared rules.
- The forwarder's rows are on the platform's Beijing clock, in the United States too, where they name
  the country alone: it has written the landing within the hour of its clock. SwiftX's and GOFO's scans,
  under their site's town, keep that town's wall clock. SwiftX's label, which the tracker lists before the
  warehouse's receipt, is made as the warehouse takes the parcel in and is on -07:00, in winter too.
  GOFO's is on Pacific time, where GOFO's own reply gives it the same digits.
- The line from a warehouse in the United States copies USPS's scans on the facility's clock, as the
  explanation after their arrow says, also where the place is a distribution center or `US` alone. It
  can copy one scan twice, alone and under USPS's category with that explanation: the scan counts once,
  and the explanation is cut, as [Kun Express](../kun-express/README.md)'s are.
- Rows written well before their own clocks, such as the flight's, are named as written ahead
  rather than kept as scans.
- The record's product name is the service name. Records name no channel or transfer number. A
  US line parcel's row `Last Mile Tracking Number:` names the number that delivers it without naming
  its carrier, and the parcel is handed to SwiftX or GOFO, whose own rule claims it. The tracker also
  finds a parcel by the shipper's reference, and then names the BEN number.

## Limitations

Other lines' records name no delivering carrier or number. No delivery estimate or weight.

## Numbers

BEN, eight digits and BEN is the forwarder's own layout: its tracker answers every public sample, so the
rule is high confidence. SUY and eleven digits, the US line's numbers, only suggest Benben: no public
sample shows one, and recognition asks Benben's tracker, which answers its own.
The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The tracking page is plain HTTP on a bare address, so its links use plain HTTP, and the weekly
canary lists the carrier instead of probing it.

## Testing

`BENBEN_TRACKING_NUMBER=… BENBEN_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/benben`
