# PostNord

Tracks individual parcels through the anonymous JSON service used by PostNord's official tracking widget.
Døgnposten, Post Danmark's parcel-locker brand, carried PostNord numbers, so its name counts as PostNord's.

An SSCC typed with its 00 identifier is suggested with PostNord first when it
carries a Danish (57) or Swedish (73) GS1 prefix and its check digit passes.
Early Bird stays first for SSCCs under its GS1 company prefix. Those, the 00370 and 00373 series
[Bring](../bring-posten/README.md) prints too, and Norwegian and Finnish prefixes keep PostNord among the other candidates. Several carriers share
twenty digits, so recognition asks PostNord through the same lookup. A 17-digit consignment
number with a Nordic GS1 prefix and a valid check digit offers PostNord after Bring.

Mail from abroad reaches PostNord when a caller names it, a provider names it, or a
result gives Sweden or Denmark as the destination of an S10 item. Pasted links carry the
number as `id` on `tracking.postnord.com` and as `shipmentId` on the national sites'
tracking pages.

PostNord delivers DPD parcels in the Nordic countries under DPD's fourteen-digit number. One
typed with the letter DPD's label prints after it is asked by the fourteen digits when the
letter is the number's check character; PostNord answers with the digits as the shipment id.
A check character that is a digit is asked with the rest, and the answer is read by the fourteen digits.

## How it works

One GET returns the shipment and scans. The request carries the widget's bounded SHA-512
nonce proof and tracking-site origin. Both are required: an incomplete request can look
like a missing shipment. Only the service's structured not-found response is a clean negative.

## Notes

The requested identifier must match the returned identifier and one item. A parcel of a
consignment the sender booked under a GS1 shipment number (GSIN, 17 digits) comes back with
that number as its shipment, and the GSIN itself is read through the consignment's parcel
when it has only one. A consignment of several parcels is inconclusive (`several_parcels`): each
parcel's own number tracks it. Shipment group references and aliases need an exact item reference. Offset timestamps
are ordered by instant; incomplete scans fail rather than allowing older progress to appear current.
A scan PostNord has by EDI comes to the minute under a Z, with a country alone (`locationType` UNDEF) or
at a terminal (`HUB`), and the Z is not always right. Letter mail's scans (code `OTHER`, and the
drop-off by the sender) are on their country's wall clock: Poczta Polska's posting came two hours after
Poczta Polska's own instant, and an airport letter terminal's scans were answered before their labelled
time. Every scan of such a terminal is on that clock, whatever its code: bpost's own record of an item to
Sweden has the same digits an hour earlier, at its arrival and at its departure. The other scans had their wall clock taken for Sweden's and turned to UTC, so the label is the
instant wherever the clock is Sweden's, as at the parcel terminals and in Germany. From Taiwan or Finland it is
off by the hours between the two clocks. A country of several clocks keeps the wall clock, and a twin
labelled with the instant counts once. Every scan of the post that delivers abroad was turned to UTC
that way, letter mail's too: in China the label is hours after the scan. Without a
destination a foreign post's scan stays as labelled. PostNord's own scans carry seconds. A foreign
post's scan placed in no country (`999`) and no named place, to the minute, had the sender's wall clock
taken for Sweden's the same way, the sender's country being the one the postal number ends with: a Ukrainian item's
departure steps each came an hour after Ukrposhta's own scan, and a Polish or a German item's label is Poczta Polska's
or DHL's instant. With any other number the label stands.
A scan whose place is PostNord's own name, or "Ukendt" ("unknown"), or that names none, has its country for a
place, as the page shows it.
Each event uses its own code and, where the code covers several milestones, exact portal wording.
The parcel app's review asks the same map (`statusMap`); a copy without a code gets a stage only
from wording that names a milestone or a hold of its own.
Pickup availability remains distinct from parcel delivery. Confirmed notification and
recipient-choice notices, a chosen pickup point among them, are omitted from shipment
history, so a delivered message cannot become a parcel-delivery milestone. A notice-only
response is inconclusive.
Summary status comes from the selected item's current status. EN_ROUTE's heading, "The shipment
item is under transportation", labels every milestone of the code, so under it the newest scan
names the stage. STOPPED's, "The shipment item has been stopped during transport", labels a hold for a
booked delivery as it does a trouble, so the scan of that code decides, or a newer customs scan, as when the import
charge is asked for. A drop-off by the sender, even after the day's last collection, reads as
accepted. Customs clearance, a delay and a hold for a booked delivery are not exceptions. Nor is "The shipment item
has been stored", also under STOPPED, which a depot scans while the parcel waits at its service point and a
terminal before the round of the same day: the parcel keeps the stage it had. An item PostNord returns
keeps the state "being returned" once its sender has it: the scans from the return on are the way back, and
a delivery among them is the parcel returned. The sender the portal names, usually the shop, the
destination country, the recipient's name and address and the shipment's `serviceName` are kept. A parcel of a
consignment gives the consignment's number and its parcels'.
"Signature Assurance" among the services the sender booked says that the parcel is handed over against a signature
only. "Attended" asks for a person at the address, not for a signature, and is not read.
Sender references and the planned place of delivery (`deliveryTo`) are excluded. `isPayableCustomsVat`, behind the page's customs and VAT button, gives no amount
and is not read.

Days come as an instant, midnight, noon or an evening hour of the country of delivery, and are read on its clock. The
estimated day (`estimatedTimeOfArrival`) is read under the states that show it on the page, `ESTIMATED_DELIVERY_DAYS`
("Estimated 2 days left") and `DELIVERY_TODAY` ("Estimated delivery today"), and named as an unread estimate under any
other. The page shows no hour, so none is kept. Both states carry EN_ROUTE's heading, and the newest scan names the stage.

A parcel waiting at a service point gets that point as its pickup point: the shipment's
`servicePoint` record, which the widget shows under a parcel ready for pickup, gives its
name, street, postcode and town, and its opening hours. Without it, the name the scan gives stands alone.
A parcel collected there keeps the point when the delivery, scanned at the same point,
directly follows its arrival there. The reply no longer carries the record once the
parcel is collected, and scans name the point without an id to look it up by, so a
collected parcel keeps only the name. The return date, "Last day to pickup" on the page, is the pickup deadline
while the parcel waits there; the reply still gives it after the collection.

## Testing

`npm run test:carriers:live -- carriers/postnord` checks a structured negative.
Set `POSTNORD_TRACKING_NUMBER` to check history for an authorized real parcel.
