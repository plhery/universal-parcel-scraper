# BYT

Tracks shipments of BYT (上海佰邮通), a Shanghai forwarder whose site is byt56.com.cn, on its
own tenant of the Hualei (华磊) forwarder platform. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host,
status map and row cleaning.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `tms.byt56.com.cn`, then, when the interface holds no row for the number, one POST of the
   same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker's HTTPS host gives the same answers as the plain-HTTP port 8082 the site links to,
so the number never travels in the clear. No account, key, cookie, CAPTCHA or browser is needed. The
search box on the site's home page opens a page of placeholder rows, whatever the number, so portal
links open the tracker's own `trackIndex.htm` with the number as `documentCode`.

## Notes

- The forwarder writes its scans in English: warehouse receipt and departure, export centre,
  export clearance, the hand-over to the airline, the landing and import clearance. Many rows
  repeat their wording after `(中文:`, mostly in English again, or in parentheses; the copy is
  dropped. Only the warehouse rows carry a kind code (`ARRIVAL`, `SHIPMENT`), and their place,
  "The carrier", is no place. The stage comes from the wording in [status.ts](status.ts). For
  parcels it posts, BYT also relays China Post's scans in Chinese, read by their label without
  the places in 【】, or in a machine English ("The email has left the […] and is currently being
  sent to […]") read without the places in square brackets. Those rows give the step's own label
  as their place ("目的地转运"), which is no place: only a town in 【】 after it, or an airport's code
  after it, is kept. It relays USPS's scans in English, some with USPS's sentence after an arrow
  ("Arrived at USPS Facility -> Your item arrived at our USPS facility in …"), which are read by
  the status before the arrow, whatever facility, office and clock the sentence names. Beside
  some of them, at the same minute, BYT writes a row of its own ("Arriving at overseas self pickup
  point" beside "Available for Pickup"), which takes the stage of USPS's step: its "Arriving at"
  rows are arrivals. The post office that "Available for Pickup" gives as its place, with its
  address and hours, is the `pickup_point` while the parcel waits, and the row is at its town.
- When the warehouse changes the last-mile carrier, a row gives the new number ("the new
  tracking number is …"). A number GOFO's own high-confidence rule claims whole becomes the
  delivery carrier's number, so GOFO can be asked for the last leg. Sunyou's departure names its last mile's number the same
  way (`Carrier Tracking Number: …`), Speedaf's in Nigeria. A row can also be a
  waybill alone, written when the parcel is labelled for the last mile. It hands the parcel to GOFO,
  SpeedX or USPS when that carrier's rule claims it, since nothing else names the carrier, and is then left out;
  any other stays, without a stage.
- Scan times are wall clocks without an offset on the platform's Beijing clock, as
  [GZYL's](../gzyl/README.md) are, and are read on it; a row dated after the lookup is held
  back. USPS's rows carry the facility's wall clock, with its offset after the place
  ("TOWN;ST;00000;-05:00", shown as "TOWN, ST, US", or "US-05:00"). From the first row whose
  state, or the state its sentence names, keeps that offset, every row is read under a US offset:
  its own, or for BYT's row at a USPS row's second, even under the platform's "+08:00", that row's
  on its state's zone, or on the last state's when that row's place ends in the offset alone ("TOWN, ST -05:00"). If one row there has neither, the record stays on Beijing's clock, as China's
  rows under "-05:00" before it do, so that no row sorts half a day out of place.
- GOFO's scans, in GOFO's words at a station GOFO names or at a town and its state's code
  ("EXAMPLE TOWN,IL"), and its label without a place, come at the digits GOFO's own reply gives: they
  are read on the station's zone or the state's, and the label on Pacific time ([GOFO](../gofo/README.md)).
  A hub scan without its town stays the hub's wall clock.
- After a row that is SpeedX's waybill, the rows under a town, its state's code and ZIP code
  ("Example Town, IL 00000") are SpeedX's, on the town's wall clock, which the state dates.

## Limitations

The not-found reply comes from the platform's shared tracking page, not from a live lookup of an
unknown BYT number.

Only the warehouse rows are written as they happen. BYT writes the rest in batches, often a day or more
after their own clocks (the creation time the interface gives each row), the order's information row
included, so a parcel can show nothing past the warehouse for days and then several earlier steps at once.
Such rows are scans, not rows written ahead, and are read from the first lookup after BYT writes them.

## Numbers

BYT's waybills are BYT and fourteen digits. The prefix is the forwarder's name and no other
carrier issues the layout, so the rule has high confidence. Its tracker also answers client
numbers of YY and nine digits with its own warehouse scans. Nothing in that shape names the
forwarder, so a low rule offers BYT and recognition asks its tracker. No public number has been
found, so the corpus holds synthetic ones.

## Testing

`npm run test:carriers:live -- carriers/byt`, with `BYT_TRACKING_NUMBER` and optionally
`BYT_UNKNOWN_NUMBER` set outside the repository.
