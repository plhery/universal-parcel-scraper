# Kun Express

Tracks shipments of Kun Express (鲲辰, 杭州鲲辰跨境供应链管理有限公司), a Hangzhou forwarder whose
site is kun-express.com, on its own tenant of the Hualei (华磊) forwarder platform. Its lines
fly parcels from China to the United States, Canada and Europe; on the US line USPS, GOFO or
SwiftX delivers and the tracker copies their scans into its own record. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host,
status map and the reading of the rows it copies.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `1.117.249.36:8082`, then, when the interface holds no row for the number, one POST of the
   same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only, on a bare address that can move. No account, key, cookie,
CAPTCHA or browser is needed.

## Notes

- The forwarder writes its own rows in English: the order data, its warehouse's receipt
  (`ARRIVAL`) and departure (`SHIPMENT`, a row without text whose place `KUN Warehouse` stands
  as the wording), Hangzhou sorting, export clearance and the flight. [status.ts](status.ts)
  maps them, and the departure written as the goods leaving the warehouse (`货物离开`) with its
  place. The rows copied from USPS keep USPS's wording. The map lists those seen, which read in
  transit, USPS's acceptance included: it comes after the flight, when USPS takes the parcel
  over from the line. USPS's "Returned to Sender" starts the way back rather than ends it: the
  scans after it are the return under way and a delivery is the sender's, until a new shipping
  label shows that the sender sends the parcel again on the same record. Other copied rows are
  staged by the shared wording rules. The map also
  lists two rows of a line that copies its own English scans, which those rules leave unstaged:
  its collection after the warehouse's receipt and its hand-over to the local courier, both
  transit.
- Scan times are wall clocks without an offset. The forwarder writes its own rows to the
  second, on the platform's Beijing clock. The rows it copies from USPS come to the minute on
  the facility's clock, as USPS's explanation of each row states, so a row to the minute keeps
  its wall clock in `local_time`, and one at midnight, USPS's row without a time, only its day.
  GOFO's rows, under a US town and state, come to the second on their station's clock
  ([gofo-rows.ts](../gzyl/gofo-rows.ts)): on Beijing's, a parcel would leave for delivery in the
  evening and arrive before dawn. So does its move between two sites, which names neither.
  SwiftX's scans, under the country, the town and the hub ("US, EXAMPLE TOWN, EWR HUB"), are to
  the second on the hub's clock too: on Beijing's, its first hub would send the truck off in the
  afternoon, where the other trackers that copy it have it leave before dawn.
  A row dated after the lookup on Beijing time is held back.
- The tracker can copy one USPS scan three times: alone, after its place, and with USPS's
  explanation after an arrow, which can add the scan's category before the wording. The place
  and the explanation are cut, and at one clock and place a wording that ends with another after
  a comma counts once, as the shorter. A place keeps its ZIP code. A step at a facility copied
  again with the facility's kind ("Departed USPS Facility" and "Departed USPS Regional Facility")
  counts once, as the longer ([copies.ts](copies.ts)). USPS's step between two facilities has a
  forecast only while it is the newest scan ("On the Way, In Transit, Arriving On Time"): copied
  again as "In Transit to Next Facility", it counts once, as that. A row copied without USPS's
  status before the arrow keeps the explanation as its wording, its only words: the map reads USPS's note that the item
  goes to the Mail Recovery Center as an exception.
- The record's product name is the service name. Records name no channel or transfer number,
  so no delivery carrier or USPS number is handed over.
- A record can carry its origin warehouse departure again weeks after USPS's delivery. Such a
  row, dated a day or more after a delivery, is dropped so the delivery stays the latest scan.
- The tracker also finds a parcel by the shipper's reference, and then names the KUN number.

## Limitations

The USPS number is never shown, so USPS cannot be asked directly; the history goes only as far
as the forwarder has copied it.

## Numbers

Kun Express's tracking numbers are KUN and ten digits. The prefix is the brand's and no other
carrier issues the layout, so the rule has high confidence. Kunyoung Express, a Korean carrier
with numeric invoices, is unrelated.

## Links

The forwarder's tracking page is `1.117.249.36:8082/trackIndex.htm`. Since it is plain HTTP on a
bare address, portal links use plain HTTP, and the weekly canary lists the carrier instead of
probing it.

## Testing

`npm run test:carriers:live -- carriers/kun-express`, with `KUN_EXPRESS_TRACKING_NUMBER` and
optionally `KUN_EXPRESS_UNKNOWN_NUMBER` set outside the repository.
