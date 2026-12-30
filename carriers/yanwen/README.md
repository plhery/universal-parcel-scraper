# Yanwen

The adapter signs the anonymous tracking form with the MD5 convention embedded
in the public browser script, then submits it through HTTP. The fixed browser
salt is public protocol data; no account credential, cookies or browser session
are needed.

The English result contains desktop and mobile copies. The adapter binds both
to the requested number, requires them to agree, and reads the actual dated
timeline rather than the progress rail. Each scan carries its own GMT offset.
The external link carries the same signature ([number.ts](number.ts)) and opens the parcel's page.
Without it, as in the catalog's template, the page is the form with the number filled in.

Detection also selects Yanwen for the numbers of its US last-mile service: `YW`,
a hub code and twelve digits. Its last-mile numbers in Canada, `YW` and nine
digits, share their shape with [GLS Italy](../gls-it/README.md)'s, so detection
offers them at low confidence, where the ninth digit is S10's check of the eight
before it, and recognition asks the tracker. The tracker answers either kind with its
parcel's page. The adapter accepts that page only when its identity field and
every summary copy give the number as the parcel's last-mile number, and returns
the parcel's own number as `canonical_tracking_number`.

Yanwen gives some parcels a new number of the same series on the way. Asked for
the first one alone, the tracker answers with that one parcel under its new
number and names the first nowhere; the scans are those providers give for the
first. The adapter reads such a page and returns the new number as
`canonical_tracking_number`. A page that lists several parcels, a number of
another series or the asked number elsewhere is refused as another shipment's.

The newest scan decides the status when the map knows its wording, in capitals
or not, as partners write the same scan both ways; the LM40
icon marks the delivery scan whatever the last-mile carrier wrote. Otherwise
the category on the identity field, which the page's status filter labels,
gives the status. In transit names no stage, because it spans customs and the
partners' legs, and a delivery still needs a delivered scan.
Information input and a label created in the seconds after Yanwen's pickup scan
are its intake, so they read as accepted rather than as an announcement.
China Post's domestic scans, which Yanwen relays in Chinese, read as China
Post's map reads them; a centre's security-check return is an exception the
centre deals with before it sends the parcel on. 17TRACK's English copy of
those scans, and of Correios' on the lines to Brazil, reads the same way. China
Post's receipt follows Yanwen's outbound scan, so it is a hand-over in transit.
J&T Express Australia's scans, relayed with its customer service line, read as
J&T's map reads them, except its pickup after Yanwen's batch handover at the
destination port: that is a hand-over in transit too, as is InPost's "Parcel
Picked Up" before Yanwen's outbound scan, and Yanwen's "Despatched and en route
to Inpost" after it. YWE's scans in the United States, relayed
without YWE's codes, read as YWE's map reads them, its hub's receipt of the
container and of the parcel as that handover, in transit. So are Poste Italiane's
first scan and DHL eCommerce's distribution centre receipt after the handover. iMile's scans in Germany, relayed without iMile's
codes, read as iMile's map reads them. DAO's scans in Denmark come in Danish
without DAO's codes; its terminal sort and the way to a daoSHOP are in transit.
Colis Privé's scans in French read as Colis Privé's map reads them, its
take-over after the handover as transit, so the way to a relay point after a
missed delivery is not yet a parcel waiting there, whatever the category says.
So is GAASH's way to the pickup point in Israel, which the category files as
out for delivery. Its arrival there, relayed with the point's address and
opening hours, is ready to collect, as GAASH's map reads it.
A last mile's scan that keeps the parcel at a shop, a locker or a post office can
give the point's address where its other scans give a town: such a place, one with a
house number, is the `pickup_point`, and so are the name and address in GAASH's.
A partner's wording that came with its accents misread ("reÃ§u") is read back.
"Arrived at domestic terminal station" is the terminal in China the parcel is exported from, after
Yanwen's outbound scan. The page gives it no place, and a reader abroad takes "domestic" for their
own country, so the adapter places it in China.
USPS's "Shipping Label Created, USPS Awaiting Item", relayed while Yanwen still
has the parcel in China, is a notice: it keeps the stage of the scan before it
and loses its place, the label's US origin, where the parcel has not been.
DHL's and InPost's records of the sender's data and of the recipient's delivery
choice are notices too, and so is a delivering post's "Initial item information
received", relayed on the way with "In Transit" as its place. A partner's order
("Shipping Order Created.", "Shipment created", DAO's "Forsendelse er oprettet"), written while Yanwen still has the
parcel, is a notice as well, and so are "Order information received", alone or with the sentence that can follow it,
"Waybill Generated" and Royal Mail's "Sender has despatched item", relayed then. So are a partner's arrival rows relayed at the second of
its announcement before any scan took the parcel in: bpost's "Arrival at facilities"
came hours before Yanwen's pickup and days before the flight.
USPS dates its "In Transit to Next Facility" steps by their day alone; Yanwen
relays them at midnight, so one at 00:00:00 keeps its day as `local_time`. So does
"Vehicle Arrives at the cargo terminal" in Australia.
UPS's scans in the United States name no place and come under -05:00 with the digits of the
facility's own clock. Those at the hub of the batch's hand-over, up to the first departure, are read
on the hand-over's clock. Where the parcel is after it, no row says, and the offset stays.
USPS's "Shipping Label Created, USPS Awaiting Item" comes at the destination's offset. For the label
service Yanwen mostly uses its digits are at UTC-4, a few seconds from Yanwen's own "shipping label
created" ([USPS](../usps/README.md)), and the row is read there.

Partner scans can start with their country's code, as in "UA.In the New Post
Office"; the map reads the words after it. A scan of the code alone names no
stage: it keeps its place and the stage of the scan before it, and the parcel's
status and status text come from that scan. On Nova Poshta's leg, "Delivered to customs terminal" is customs holding
the parcel, and the branch's hold ending uncollected, through storage to the
unclaimed cargo area, is an exception, its "Delivery is not possible" at the same
second included: the parcel waited at the branch, and no door was tried.

Some relayed histories come twice: once on the local wall clock and once on
the UTC wall clock under the same offset, so their US scans read hours late. A
scan repeated with the same wording, icon and offset exactly that offset away,
in the same place or with one place missing, is the UTC copy: the adapter drops
it and the local scan keeps its place. Repeats at other intervals stay, as does
a scan that could pair with more than one other. The app scan-identity
policy lets a stored scan gain its place this way without showing twice.

A parcel bound for France gets La Poste's scans in Yanwen's English as their
UTC copy alone, under France's offset: "Arrived at destination" at 13:34:37
[GMT+02] is La Poste's 15:34:37+02:00. So when no copy was dropped, a placed
scan without an icon, under France's offset at the instant its wall clock gives
in UTC, is read on UTC's clock. La Poste's own French sentences, relayed word
for word, come on the local clock like the delivery under its icon, and keep
it. Elsewhere, a scan that arrived only as its UTC copy cannot be told apart and
keeps that clock.

The last mile's scans in a country on winter time come one hour ahead of that
country's clock: Royal Mail's 01:48 UTC as "01:48 [GMT+01]", Helthjem's
12:06+01:00 as "12:06 [GMT+02]", each an hour before the last mile's own row.
A placed scan after the batch's hand-over to the local carrier (LH40), under an
offset an hour ahead of the destination's, keeps its wall clock on the
destination's own. In a country with several zones the scan's town names that
clock: Canada Post's Kitchener scans come as "[GMT-04]" in December, an hour
ahead of Ontario's. A town the places don't know keeps Yanwen's offset, and
France keeps the reading above. A row without a place at the instant of such a
scan goes with it. So do the notices Canada Post, DHL, Swiss Post and Royal Mail write
themselves, such as Canada Post's new delivery date, whose own trackers give
them at the same wall clock an hour behind; Canada Post's are on Ottawa's clock.
Swiss Post's arrival, customs and sorting of a letter to Switzerland come that way
too, and so does a delivery under its icon that names no place, in a country of one
clock. Swiss Post's notice that a letter will shortly be handed over, and the close of the
posting list at the same digits, are on the sender's Beijing clock, as in
[Swiss Post's own reply](../swiss-post/README.md).
PostNL's sentences about a parcel on its way through the Netherlands, wherever
it is bound, come at +00:00 with the digits PostNL gives on Amsterdam's clock,
and are read there.
iMile dates every scan of its Australian network on Brisbane's clock, and Yanwen
states the ones with the place in 【】 so. The plain ones ("Out for delivery" at
"Coffs Harbour Station") come at +00:00 with the same digits, ten hours after
China Post's relay of the same round, and are read on Brisbane's clock too.
Emile's scans keep Toronto's offset, which its feed states for every depot. Its
remark comes after a full stop, and at times in the place too, where it is left out.
Ecoscooting's hub near Madrid, on the way to Portugal, comes under Lisbon's
offset with the digits of Madrid's clock.
Morning Global's steps come without a place at the destination's offset, cut to whole hours
("[GMT+05]" for Sri Lanka). Their digits are the ones [its own page](../morning-global/README.md)
gives: China's clock up to the flight, the destination's from the landing on.
OCK's line to Canada comes without the hand-over scan: its parcels have OCK's
number as the last mile's, and their rows an hour ahead keep the digits OCK's own
page shows, on the town's clock, or Ontario's where they name none.
A scan stored at Yanwen's offset keeps its row when it is read an hour later.

Canada Post's scans can come twice: under the town's offset, and one hour later
under Beijing's. The later row is dropped. A sorting scan in British Columbia can
come under Beijing's offset alone: it has the -05:00 with which
[Canada Post](../canada-post/README.md) labels some of them, and its digits at that
offset are the town's clock. Canada Post's notices ("Expected delivery date
updated") stand an hour after the scan or notice they go with and take its time.
The page lists its rows by their digits, so the adapter orders them by instant.

Where USPS's or GOFO's delivery says it left the parcel ("Delivered, Front Door/Porch") is the
`delivery_note`.

The parcel summary provides the last-mile reference. The notes name its
distributor and site; that carrier becomes `delivery_carrier` when the catalog
knows it and its own detection offers the reference. A bare brand ("DHL", "J&T")
and a site on a carrier's host, written with or without its scheme, name the
networks the reference then picks one of: Yanwen names itself beside YWE's site
for YWE's references. A reference the partner's detection does not offer still goes to it when the
notes' name and site agree on one carrier: Yanwen numbers Intelcom's parcels in a series of its own,
and Matkahuolto and Quantium deliver under a post's number, whose letters name the post that issued
it. Another carrier's own number stays with that carrier, as JiaYou's under UniUni's name. A name new
to the catalog ("YTO") stands behind its site; a bare brand on one network's site ("DPD" with
Speedy's) names none. UPS hands its lightest parcels to USPS under a USPS
package number, which goes to USPS, as UPS's own tracker hands it. Without notes,
a scan place that starts with a carrier's name ("iMile Köln DC Center") names
the partner on the same terms, and an `NZC` or `PHC` label bound for New Zealand
goes to Freightways Global, whose page shows the scans Yanwen relays and later ones. The partner's site and
contact number in the notes are its own, the order number is the shop's, and the page's
proof-of-delivery photos ask for the recipient's postcode: none is read. Scan locations keep the town and region, then a
Canadian postcode or a US ZIP code as a part of its own ("EXAMPLE TOWN, ZZ, 00000"). A partner's "Not Available", bare
"AA", a code of one or two digits and the partner's own name ("INPOST") are no
place. Scans stored with such a placeholder as their place keep their row, on
the stage the map now gives them. Relayed wording keeps GOFO's PIN and door
number, and the stage is read without them.

Run `npm run test:carriers:live -- carriers/yanwen`.
Set `YANWEN_TRACKING_NUMBER` outside the repository to check a real parcel.
