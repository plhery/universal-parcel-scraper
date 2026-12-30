# TopYou

The `topyou` adapter reads TopYou's own tracker for its waybills.

TopYou is 深圳市通邮物流科技（集团）股份有限公司 (通邮集团), a Shenzhen cross-border forwarder with
international lines, whose site is szty56.com.

## Numbers

Its waybills are TYZR, a letter, ten digits and YQ, and the adapter takes any TYZ waybill of that length. Forwarders on the Hualei (华磊) platform end
their waybills with YQ and open them with their own code, as [Juxi Express](../juxi-express/README.md)
does. A sample on ParcelPanel's TopYou page and a parcel a universal provider files under TopYou
share the layout, TopYou's own tracker answers the sample, and no other carrier's rule takes it, so
`topyou-1` has high confidence. Track123 files TopYou under the code TYZ, and a universal provider
filed a parcel of TYZ, two other letters, ten digits and YQ under TopYou, so `topyou-2` suggests
TopYou for that wider layout at low confidence and recognition asks its tracker. A waybill typed with
a slip in its closing letters, as Y or Q for YQ, is read with them right, which the tracker knows
([`letterSlips.ts`](../../core/detection/letterSlips.ts)), and so is an I or a V typed for the Y of TYZRB
([`normalize.ts`](../../core/detection/normalize.ts)).

## Retrieval

`track.szty56.com` posts `{"ids": [number]}` to `/order/track` and gets JSON without a token or
session: one entry per number with its scans, oldest first, each with a clock, an offset, a status
code and an English wording. The adapter sends the waybill in capitals, since the tracker matches
it case for case, and reads the entry that echoes it.

When the direct connection fails or returns a browser check, configured TRAWL repeats that
POST through its HTTP tier. It launches no browser and uses the same identity and scan parser.
A reply that says the lookup was not completed, which the tracker sends after about four seconds, is
asked for once more by the `retry` step. Other answers, rate limits and changed schemas are not repeated. HTTP recognition always
uses the direct connection. A missing API route is a transport failure, not a missing parcel, and so
is TRAWL's HTTP 500 after a failed direct connection: neither reached the tracker.

TopYou's own scans carry `+08:00`. The delivery carrier's scans it relays, USPS's in the United
States, come without an offset and keep their wall clock, which their place dates. GOFO's in France
and Italy come with the destination's offset on a UTC wall clock: stated `+01:00`, each came an hour
before GOFO's own instant for it and showed twice beside GOFO's scan. DPD's in Austria come the same
way, each at DPD's own instant read as UTC. So a relayed scan's clock other than `+08:00` is read as UTC. iMile's in Germany state TopYou's own `+08:00` on a UTC wall
clock, eight hours before iMile's instants, and so do GOFO's in the Netherlands and some in France,
eight hours before GOFO's, CTT Express's in Spain ("Enviado, Tu envío está en camino") and Cainiao's there
("Sorting Center Outbound, Your shipment has been processed …"). DHL's sentences and headlines in Germany ("The shipment …", "Delivery not possible. …"), La Poste's in France and GOFO's in Italy stated
`+08:00` match those carriers' own instants read as UTC too, and Landmark Global's in Belgium follow the
hand-over only when read so. PostNL's and PostNord's in English ("The item …", "The parcel …") are on the same wall clock. SpeedX's in the United States state
`+08:00` eight hours before SpeedX's own instants and are told by their place, a town with its state and ZIP code, since TopYou's own scans
name countries alone. A scan relayed from any of these carriers is read as UTC
whatever it states, and so is the delivery carrier's "Delivered .", which comes without an offset at times. TopYou's own rows for the hand-over to the delivery carrier and the delivery ("Shipment is out
for delivery", "Shipment delivered to customer") are written from that carrier's scans and state `+08:00` on a UTC
wall clock too: each that had the delivery carrier's scan beside it, GOFO's in France and the Netherlands or
Ecoscooting's, came eight hours before that scan to the second, so they are read as UTC as well. TopYou's own end of the
destination's clearance ("Shipment completed the customs clearance process at destination") and
its post line's airline legs and clearances ("Airline arrived at destination country", "Export
clearance success", "Import clearance success" and the like), which it states `+08:00` on other waybills, can come at times
without an offset and are read on China's clock all the same, which the scan names: read on the
destination's, the clearance fell after the hand-over TopYou scans next, or after the lookup that
first found it, and the arrival in the destination country came after the lookup that found it,
hours after 17TRACK's copy of it. So do its "Arrived in destination country/region" and the cargo
terminal's notice after it, which each came after the lookup that found it when read on Germany's
clock, and its import clearance and release, its clearance warehouse's entry and exit and its cargo
handling's end on lines into Germany, which read so came after Ship24 had found them. So does
"Parcel in transit", which TopYou writes two days after the scan before it when no other came: its
wall clock follows that scan's by two days and a few minutes, and read on Israel's clock it came
after the lookup that found it.

Most of TopYou's steps between its warehouse and the delivery are its timetable, not scans: each comes a whole number of
hours after the row before it, plus one to ten minutes. They stay in the history, since nothing in TopYou's reply
contradicts them, but the delivery carrier can scan the parcel before TopYou writes the end of the customs clearance.
[`timetabled`](../../core/status/timetable.ts) names them for a consumer that holds both carriers' scans.

On lines into Germany the timetable can go on to the delivery: "Shipment is out for delivery" comes as long after the
clearance on one parcel as on the next, and "Shipment delivered to customer" an hour later to the second, with no scan
of the delivery carrier between them. Neither is a scan, so the adapter answers with both as `planned_events` and leaves
the summary's "delivered" aside. A delivery written from the carrier's scans stands at that carrier's second and stays.

A reply with no
scans and no destination is the page's "查询不到" (not found); one with a destination and no scans
is an order announced but not received, and the number's own entry with `success: "false"` is the
page's "暂无轨迹信息" (no tracking yet): both are known numbers without history. A reply whose
envelope says `success` is false did not complete the lookup and is inconclusive.

A scan's wording in [statuses.json](statuses.json) gives its stage first; a delivered (30) or
returned (40) code settles it next, then the shared wording rules, then the code. Code 15 covers
the delivery carrier's scans up to the delivery, out for delivery included, so it says only that
the parcel moves, and USPS's acceptance after the flight is no first acceptance. "Shipment is out
for delivery" is the hand-over to GOFO, at GOFO's first sorting-centre scan days before its
delivery round, so it is transit and shown as "Handed over to the delivery carrier". "Shipment is
undeliverable and will be destroyed" (35) comes at the second of iMile's "Route not completed", and
iMile brings the parcel on a later round, so it is transit, shown as "Delivery round not completed"; a
wording under 35 that no rule knows is an exception. iMile's scans, in Germany, come as iMile's label for the step,
a comma and iMile's sentence ("Delivery, Our delivery associate is out for delivery."), and iMile's
own map stages the sentence, whose depot is the scan's place when TopYou gives none. CTT Express's, in Spain, come as CTT's label alone or before a comma and CTT's sentence,
and CTT's own map stages the label. After its "En devolución" the parcel goes back to the sender, so a delivery then is
the return's end. A sentence of DHL's that DHL's own list of wordings has is staged as there, so a round
DHL missed for its own reasons is transit. DHL's announcement and its acceptance are not: TopYou relays them
after the flight. The end of iMile's attempt after the driver's reason is that attempt told again, and
after "Route not completed" it is the parcel back at the station, as in iMile's own results. DPD's scans in Austria come in DPD Austria's English wording, up to
its notice that a parcel left at a Pickup parcelshop was not collected, a problem before DPD sends
it back. On a line a post delivers, the first-mile warehouse's outbound scan
ends with ", Lastmile Number:" and the post's number, which the wording shown leaves aside: the
result gives it as the hand-off when the reply has no `transferNo`. The tracker's
summary code settles a delivered or returned parcel. Its import clearance and release, its clearance
warehouse's entry and its exit come after customs let the parcel go, so they are transit; a universal
provider's copies read so too, the release by the shared rules and the warehouse's lines by rules
scoped to TopYou, since elsewhere a parcel entering a clearance warehouse can be held for customs.

TopYou's own scans name the destination country even at the origin airport, so a place that is
only countries, by name, code or both ("France,FRA", "PRT"), is left out of them. The destination
can come by name or by a two- or three-letter code. A wording loses a closing "of" whose country the tracker left
empty. `transferNo` is the delivery carrier's number, reported as `delivery_tracking_number`.
`carrierCode` names TopYou's own line rather than that carrier (a parcel USPS delivered came under
"DHL Paket"), so the adapter names no delivery carrier. The tracker also finds a parcel by its
transfer number, but the adapter takes TopYou's waybills only.

## Links

The tracker fills its box from the `track` parameter but looks the number up only when its button
is pressed, so the parcel's link opens the search with the number in place.

## Testing

`npm run test:carriers:live -- carriers/topyou`, with `TOPYOU_TRACKING_NUMBER` and optionally
`TOPYOU_UNKNOWN_NUMBER` set outside the repository. `FLARESOLVERR_URL` enables TRAWL recovery
for the tracking check.
