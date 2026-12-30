# NZ Post

Tracks domestic parcel barcodes, courier labels and postal references through
the anonymous consumer service used by NZ Post's tracking page.

## How it works

One GET returns the parcel reference and actual tracking events. No account,
API license, cookie or browser is required. Only one exact returned reference
is accepted; consignments that expand into several parcels are inconclusive.

## Notes

A courier label is sixteen digits followed by a depot code, three digits and a
two-letter suffix. The tracker answers only the whole label, so detection claims
that shape and the adapter sends it unchanged.

Its twenty-digit labels share their shape with other carriers' SSCC labels and
national numbers, so recognition asks NZ Post about twenty digits only for a
lookup from New Zealand. A label is mostly an SSCC behind `00` with New
Zealand's GS1 prefix, 940 to 942, after the extension digit. Such a number lists
NZ Post first, and NZ Post is asked about it wherever the lookup comes from. It
stays a suggestion: a New Zealand sender can print one for another carrier too.

The short status and depot name provide the timeline. International mail scans
carry their own EDIFACT codes; the border agency's hold is customs and its
release resumes transit. Pending border clearance comes hours before an item
from abroad reaches the office of exchange, so it is a notice that keeps the
transit stage and does not take that office as its place; the item's
presentation to the border agency after its arrival is customs. So are the codes
the tracking page's script labels as held for clearance, an import entry required or import
duty. The depot placeholder for a scan with no place is
dropped. A delivery, a missed one, a delay, a parcel ready to collect and the authority to
leave keep their longer description in brackets after the short status,
"Delivered (Signed for by …)", and the [identity policy](identity.ts) lets such a
scan take over the row stored under the short status. `signed_by` is the name NZ Post
gives beside the last delivery, or the one its description names. Nobody signed when that name
ends in `ATL`, the authority to leave, or `PHOTO`, a photo of the delivery. Signature
pictures and courier run names are left out.
The receiver's authority to leave the parcel (`203`) is a notice that keeps the
stage of the scan before it, and so is a flight the airline reports after the
delivery. Pickup requests remain pre-advice until a collection scan occurs. Empty history
is inconclusive; only the service's specific absence response is negative.

## Limitations

Explicit offsets establish event instants, except abroad. NZ Post reads the
wall clock of a scan abroad as New Zealand's: a Guangzhou customs scan at 12:47
local came as `00:47Z`, 12:47 in Auckland, where UPU dates it 12:47 at the
Guangzhou office of exchange (checked 2026-10-10). So on an item NZ Post sends
abroad (an S10 number ending `NZ`), each scan after the international departure
gets its wall clock back on Auckland's. It is read on the clock of the country
its depot names ("Hong Kong"), or of the office of exchange it names ("MILANO CSI",
Italy's in Milan). When the depot names a town ("GUANGZHOU") or
nothing, it borrows a country, a guess: that of the nearest earlier scan after
the departure whose depot names one, an airline's included ("China"), else of
the nearest later one. NZ Post names no destination. The borrowed country can
be a transit hub's, but Hong Kong, Singapore and China all keep `+08:00`, and
the guess beats Auckland's clock, 4 to 17 hours off abroad. In a country of
several clocks the town the depot names gives the clock, else the zone most of
the country lives on. When no country is named, the scan keeps NZ Post's
Auckland reading, the last guess: hours off, but the reply keeps its instant,
and the history keeps NZ Post's order. The airline scans of a postal item (`5064` and
`528x`) are taken as sent: their clocks were not checked.

On an item from abroad (an S10 number another post issued), NZ Post relays the
origin post's scans on the same Auckland reading: China Post's acceptance at
14:51 in Guiyang came as `01:51Z`. Each scan before the item's international
departure gets its wall clock back, unless the item is already in New Zealand
(a depot there, its arrival or its border clearance). It is read on the clock
of the country its depot names, else of the nearest scan before the departure
that names one, else of the post that issued the number, chosen the same way in
a country of several clocks. A courier parcel, under twenty digits or a courier label,
names no post in its number, so only a scan whose depot names another country, as at
"Guangzhou Baiyun International Apt, China", gets its wall clock back, on that country's
clock.

The app identity policy in
[identity.ts](identity.ts) (`relabelledFrom: 'Pacific/Auckland'`) lets a scan
on its own clock take over the row stored under Auckland's reading, by wall
clock, provider code and location, and a scan placed in another country than an
earlier release guessed take over the row it stored at the same wall clock
(`matchWallClock`).
Missing, malformed or offsetless clocks preserve the source order without
borrowing an older scan's timestamp.
See [ROUTING.md](https://github.com/plhery/delivery-tracker/blob/main/docs/ROUTING.md) for unresolved history handling.
Delivery estimates and account-only delivery controls are not retrieved.

## Testing

Run `npm run test:carriers:live -- carriers/nz-post`.
Set `NZ_POST_TRACKING_NUMBER` outside the repository for a real parcel.
