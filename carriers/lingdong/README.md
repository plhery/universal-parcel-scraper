# Lingdong International

Tracks shipments of Shenzhen Lingdong International Freight Forwarding (领东国际,
深圳市领东国际货运代理有限公司), a Chinese forwarder whose site is lingdong56.com, on its own
tenant of the Hualei (华磊) forwarder platform. The client is shared with
[GZYL](../gzyl/README.md), whose README describes the platform; this carrier keeps its host and
status map.

## How it works

1. `direct`: one GET to `selectTrack.htm?documentCode=<number>` on the tracker at
   `tms.lingdong56.com:8082`, then, when the interface holds no row for the number, one POST
   of the same `documentCode` to the tracking page `trackIndex.htm`, which settles not-found
   ([hualei.ts](../gzyl/hualei.ts)).
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers plain HTTP only. No account, key, cookie, CAPTCHA or browser is needed.

## Notes

- The forwarder writes its scans in English: its Shenzhen warehouse's arrival (`ARRIVAL`) and
  departure (`SHIPMENT`) rows, each with a place, then the flight, customs and hand-over rows in
  Chinese and English, and the delivery partner's scans as it relays them, such as Poste
  Italiane's in Italy and GOFO's in the United States. The stage comes from the wording in
  [status.ts](status.ts). A row in Chinese and then the same in English, after a slash or in
  `【】`, shows its English half; the map reads either. The flight booked before it flies ("Expected
  flight on …", "Flight ETD …") and its expected landing once it flies ("It is expected to arrive at the local time on
  the …", after a delay to the schedule or not, "Flight ETA …") are forecasts, notices on the stage of the scan before them. A partner's scan can be listed twice at one clock and place, its
  headline alone ("In transito") and with the partner's sentence after it, or after UPS's category
  ("On the Way, Arrived at Facility"): when both give one stage, only the fuller row is kept. So is a scan of
  the forwarder's own listed in both languages and again in Chinese alone; one in Chinese alone shows its English. A row of punctuation alone, as the full stop the tracker can
  show after the warehouse's departure, names nothing and is left out.
  USPS's rows come as its status alone or with its sentence
  after an arrow ("Arrived at USPS Facility -> Your item arrived …"), read by the status. A row
  the tracker echoes after it ("Departed USPS Facility(中文:Departed USPS Facility)") is read by the
  row before the echo. After "Returned to Sender", the parcel's way back is the return under way,
  an exception, and its delivery to the original sender is returned, not a delivery.
- The tracker lists a USPS scan once for each time the platform wrote it, as its status alone or
  with its sentence: when both come at one clock and place, only the fuller row is kept. USPS's
  "In Transit to Next Facility" comes with its status for the parcel's schedule, whose sentence
  names that move ("In Transit, Arriving On Time -> … currently in transit to the next
  facility."), and folds into it too. Two statuses alone stay two rows.
- The flight's landing, a row without a place, is on the destination's clock when Beijing's would have the flight last less
  than eight hours, as five to Spain, and so is the unloading that would then come before it. Longer flights fit either clock
  and stay on Beijing's, as do the clearance and the hand-over.
- Scan times are wall clocks without an offset on the platform's Beijing clock, as
  [GZYL's](../gzyl/README.md) are, and are read on it; a row dated after the lookup is held
  back. Poste Italiane's relayed scans are on it too: the platform wrote one hours after its
  Beijing clock, and before the same clock read on Rome's. So are USPS's scans, written from
  the facility's zone, its label among them, under the town, its state and ZIP code, except in
  two kinds of write ([usps-rows.ts](../gzyl/usps-rows.ts)). The rows the tracker echoes after
  their English ("Accepted at USPS Facility(中文:Accepted at USPS Facility)"), with `US` after the
  place and seconds or without, keep the facility's wall clock: they are dated on the facility's zone,
  and a move between two facilities, listed under `US` alone, on that of the facility before it.
  Other writes take Eastern time for every facility, or Central time for those in Florida and
  Indiana, an hour off. Where USPS's sentence in the same write states the facility's clock
  ("on … at 5:08 am"), the write's rows there are read on the zone it took, and a scan's other rows
  by its own sentence. A row no sentence tells is a copy when it shows, on the zone such a write takes, the clock another write's row of that
  status at that place has on the place's zone. Of two rows of one scan at one minute, the
  platform's own on Beijing time is kept, so a scan already stored stays as it is.
- GOFO's scans are not. The tracker copies them in GOFO's English under the town and its state's
  code ("EXAMPLE TOWN,IL"), and GOFO's label ("Shipping Label Created") without a place, unlike USPS's, on GOFO's
  clocks, as [JRT's](../jrt/README.md) tracker does: a station GOFO dates on its zone takes that
  zone and the label Pacific time ([GOFO](../gofo/README.md)). A row at another US town and state
  keeps its wall clock, which the state dates. Read on Beijing time, an Illinois hub scan came 14
  hours early. On a record whose rows name GOFO, its scan at a station without the state takes the
  station's zone, and one without a place the zone of the GOFO scan the tracker wrote in the same second.
- Nor are the rows of the couriers in Europe: GOFO France's data row ("Your package is being prepared by
  the sender …") and its scans at a French town are on Paris time, and DPD's rows from its hand-over on
  the destination's clock. Royal Mail's scans under `GB` and La Poste's sentences are on theirs
  ([europe-rows.ts](../gzyl/europe-rows.ts)), and the last mile's rows in capitals under `ES` alone on
  Spain's, while CTT Express's own Spanish sentences for the same scans come on Beijing time.
- On a line UPS delivers, the tracker copies each UPS scan twice: in Chinese, as
  [JRT's](../jrt/README.md) does, on UPS's wall clock under the town, its state's code and `US`
  ("EXAMPLE TOWN,PA,US"), and in UPS's English, after UPS's category or not, on Beijing time under
  the town, state and `United States`, or `US` alone for the delivery. Read on Beijing time, the
  Chinese copies came 13 hours early. The English row at that town whose instant shows the Chinese
  row's wall clock on a US clock is that scan, kept once in English. A Chinese row without one shows
  UPS's English and keeps its wall clock, which its town dates.

- On the line to Australia the tracking number is Australia Post's: an article id, or a consignment
  number. Australia Post knows the parcel only once it scans it there, so its number is passed on as
  the delivery carrier's once a row has the flight landed, the goods through customs or in the
  warehouse after it, or names Australia Post, other than its approval of the data before the
  flight. A consignment's shape is not Australia Post's alone, so that needs a row naming it.
  The line writes these steps in Chinese, with the booked flight's day and the batch declared for
  Hong Kong read as ellipses.

## Limitations

The record names no delivery carrier, so the delivery partner's scans are only those the
forwarder relays. Once the forwarder hands an order on, the delivery carrier's number can take
its tracking number, and the tracker then finds the order by the SZLD number without showing it:
a lone order it finds that way answers the number, and the number it shows is passed on as the
delivery tracking number. On the line into Switzerland the rows that send DPD the order's data
and hand it the parcel name DPD, and DPD Switzerland's depot range picks it among DPD's networks,
so the number goes on as DPD Switzerland's.

## Numbers

Lingdong International's waybills are SZLD and ten digits. The prefix is the forwarder's
Shenzhen and Lingdong initials and no other carrier issues the layout, so the rule has high
confidence. The tracker also answers LD, six digits and JP; one such waybill is little evidence,
so `lingdong-2` offers the carrier for that layout at low confidence and recognition settles it.
No public number of either layout has been found, so the corpus holds synthetic ones.

Two more low rules are for the parcels to Australia under Australia Post's number. The tracker
answers article ids of the senders whose location IDs are `B36` and `BRK`, and consignments of
`EQE`'s, though not every parcel of theirs: other forwarders bring some. An article id makes Lingdong
an origin beside Australia Post, asked while Australia Post has nothing, and a consignment a second
suggestion, which recognition asks the tracker about. Anhua International's public examples are such
numbers, and Lingdong's tracker answers both.

## Links

`tms.lingdong56.com:8082/trackIndex.htm?documentCode={number}` opens one parcel on the forwarder's
tracker, which its site links to. Since it is plain HTTP, portal links use plain HTTP.

The help link is the contact page on lingdong56.com, the company's own site, over plain HTTP as that
site serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/lingdong`, with `LINGDONG_TRACKING_NUMBER` and
optionally `LINGDONG_UNKNOWN_NUMBER` set outside the repository.
