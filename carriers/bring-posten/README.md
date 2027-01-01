# Bring / Posten Norway

Tracks consignments, their pieces and S10 postal items, Norwegian or from
abroad, through the current anonymous consumer service. A consignment number
with several pieces is inconclusive; each piece's own number still tracks that
piece. Mail from abroad reaches Bring when a caller names it, a provider names
it, or a result gives Norway as the destination of an S10 item.

Norwegian S10 numbers select Bring. Parcel SSCCs starting 370 or 373 and 17-digit
consignment numbers starting 70 or 73
(the series [Bring's label specification](https://developer.bring.com/files/Appendix%20E%2020210601.pdf)
prints beside its 373 parcel numbers) are suggested with Bring first when their GS1 check digit passes. The same SSCC
typed with its 00 identifier, as PostNord prints it, is a sender's own number that PostNord and others deliver
more often than Bring, so it lists Bring among them, and one under Early Bird's
GS1 company prefix is Early Bird's. A shipper's own 18-digit SSCC under a Swedish or
Norwegian GS1 prefix other than Early Bird's, which Bring's tracker answers when Bring carries the parcel, is suggested
with Bring among the others. Other carriers share these lengths, so recognition asks Bring
through the same lookup. Links
from the Posten and Bring tracking sites resolve to Bring, and a link naming one
piece of a consignment tracks that piece.

## How it works

One bounded GET reads the data route of the
[consumer portal](https://sporing.bring.no/sporing/)'s tracking page
(`/sporing/{number}.data`, limited to the tracking route's loader), which React
Router streams as turbo-stream. The consignment or parcel identifier must match
exactly. A parcel's SSCC typed with its 00 identifier is asked as the 18-digit
parcel number, which the result reports. An item from abroad is its own
consignment: the reply counts no items and names the piece by the number asked,
the consignment by that number or, on Posten's page, by a short id of Posten's
own. A return from Norway under a Norwegian S10 counts no items either and names its one
piece by the sender's reference (`senderReference`): it is read when the page says it
is for the number asked (`trackingNumber`). Before Posten handles such an item, the page names it under no brand with
the sending post's scans: Posten lists the item without a scan of its own yet,
which is not a changed reply. The page's not-found is a thrown 404 named
`NOT_FOUND`. For some items from abroad that Posten handles, the page instead
redirects to Posten's own tracking page (`sporing.posten.no`) for the same
number, whose data route shows the item; the adapter follows only that redirect.
This route is separate from the authenticated
[developer API](https://developer.bring.com/api/tracking/).

The portal's former JSON route (`/sporing/json/{number}`) now answers a bare
`NOT FOUND` for every number, so the adapter no longer asks it.

## Notes

Current progress follows the latest significant scan identified by the portal,
which a newer delivery change notice can sit above. Notifications and delivery
changes remain in history without a stage. Return transport and completed return
use different codes: from the first on, a scan is the way back, an exception until the
sender has the parcel. A parcel handed in after the day's deadline reads as
accepted, and a delayed one or one too late at a terminal as in transit; other deviations are exceptions. A delivery due
"within the next few days" is in transit, not out for delivery. Per-scan offsets establish instants;
incomplete clocks remain local evidence. The sending post's scans of an item from
abroad, before its arrival in Norway, carry that post's wall clock with Oslo's
offset: they are read on the sending country's clock, named by the S10 suffix, or
kept as wall clocks when that country has several.

The sender the portal names, usually the shop, the destination country and the
parcel's `productName`, the Bring service it travels under, are kept. The estimated
day, with the hours the portal gives for it, is kept while the parcel travels and the portal marks the
estimate available. A deviation on the way, such as a parcel sent to a wrong town first, keeps the day
while it is ahead of the scans.

A result carries its consignment's number, with the pieces' own numbers once the reply lists
as many as the sender announced: it can list more, and mail from abroad counts none.

The pickup point is named while the parcel waits there, and after it is collected
there: the delivery, and the movement before it that made the parcel ready for
pickup, were both scanned at the unit the portal names as the pickup point
(`expectedPickupUnitId`). A parcel taken back out for delivery keeps none. The
reply gives the point's name, unit id and map link but not its address. The
national map the link opens, Norway's, Sweden's or Denmark's, has the address and hours
under the same id, in one list of every unit in the country
(`/_/service/no.posten.map/enonicUnits?country=…`) that takes no id: the adapter
reads it for a parcel with a pickup point, within the time left, and keeps the
units for a day. A list that fails leaves the name alone. `pickup_hours` are the unit's
`apningstider` of type 1000, the others being its post boxes', while the parcel waits. A weekday left
out is unknown. A unit the map calls temporarily closed (`openingStatus` 2), or with a notice (`messages`) or other
hours for a time (`temporaryOpeningHours`) within the week, as around Christmas, gives none: its ordinary week may
not count. The day the parcel goes back to its sender is the
pickup deadline while it waits.

Status wording comes from public event and cause codes. A delivery, an attempt, a round
out for delivery, a parcel ready for pickup, a deviation and a delivery change show
Bring's own sentence, which can say where the parcel was left, who took it or why it was
not delivered; a deviation keeps its label before it. A sentence that gives a pickup code
is not shown, and proof images are not read. The recipient's name and address are read
when the reply gives them. Weight and dimensions have explicit units. The consumer's negative response does not name the number, so
it remains inconclusive; the tracking page's own not-found carries the reason
`portal_not_found`, so a consumer can tell it from an outage.

## Live test

Set `BRING_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/bring-posten/adapter.live.test.ts`.
Optionally set `BRING_UNKNOWN_NUMBER` to check the inconclusive absence response.
