# BRT

Tracks shipment numbers, BRTcodes, BRT parcel IDs, the barcodes of BRT's parcel labels and `EOB` customer parcel IDs
through BRT's anonymous detailed event portal. Other shipment references use universal providers.
Universal providers call it BRT Bartolini, its former company name, with the
identifier type in brackets; those names are its aliases.

## How it works

One HTTP request retrieves the event table and shipment metadata. The returned
identifier must exactly match its own metadata field. Shipment numbers use the
form's POST route; BRTcodes use its linked event page. The [official tracking form](https://vas.brt.it/vas/sped_numspe_par.htm?lang=en)
keeps these identifier types separate, and so do the reader's links: the BRTcode page calls a shipment
number or a parcel ID invalid. The modern consumer portal exposes a shorter
progress view and requires recipient verification for more details; the linked
event portal supplies the scan history without that extra input.
Detection and adapter eligibility use the same catalog shapes. Twelve digits, a shipment number's
length, are FedEx's numbers too, which readers abroad hold far more often: recognition asks BRT about
them beside the other carriers for a lookup from Italy, and from elsewhere once the others miss them
(`servedCountriesOnly`). A shipment number typed after BRT's name, `BRT` and twelve digits, is asked
of BRT as the twelve digits. Other numbers open with those letters, so the shape only suggests BRT
(`brt-shipment-number-named`).

The page labels scans in Italian or English, as its `lang` asks, with the same
dates, times and places. A lookup whose `language` is Italian asks for `lang=it`,
any other for `lang=en`; recognition reads English. The status map reads both
labels. BRT's [legend of its events](https://wsr.brt.it:10052/web/GetLegendaEventiService/GetLegendaEventi?wsdl),
a web service that takes only a language, settles the Italian labels no parcel has shown. An
Italian page with a label the map cannot read, such as a
locker's scans, is asked for again in English, and stands if that fails. A
delivery reads `Consegnata` in Italian and `Delivered` in English. A scan stored
with one language's label takes the other's in place, at the same instant and place.

Fifteen-digit parcel IDs go through the form's
parcel search, which only covers about the last two months. Its result page does
not repeat the parcel ID, so a second request reads the shipment's own parcel
list and the result is accepted only when that list names the requested ID.
For some shipments the list masks each ID but its last four digits with
asterisks; such an ID names it when its length and those digits agree.
Fifteen digits opening 089, 166 or 179 rank BRT first (`brt-parcel-id-089`): every parcel of that
shape the app saw scanned was BRT's, and about one in ten passes FedEx's check digit, which would
otherwise put FedEx first.

The barcode of a BRT parcel label has eighteen digits: the parcel ID, then the delivery zone and a check digit
([BRT's shipping API](https://github.com/agservizi/gestiio/tree/fb5e01cc7ee060d976d28c141119a9870f0e30cf/documents/brt),
in a shop's copy of its documentation, calls the barcode `parcelID` and its first fifteen digits `trackingByParcelID`).
The adapter searches for the fifteen and names them as the parcel's own number (`canonical_tracking_number`).
A parcel ID opens with the depot it left from, which keeps `brt-parcel-label` to first digits 0 to 2. The barcode's
Luhn check digit passes for other senders' numbers too, so the rule only suggests BRT. It leaves out five digits
and `0000`, the opening of [Ecoscooting](../ecoscooting/README.md)'s labels, and digits in groups: the label
prints no number under its barcode, and a shorter number with a postcode after it can add up to eighteen digits.

The page declares the whole shipment's weight beside its parcel count, so the
result keeps it as the parcel's weight only for a shipment of one parcel.

The same search finds a customer parcel ID ("ID collo cliente"), the barcode a
sender applies to its parcels. The adapter takes those of `EOB` and seventeen
digits. Because the sender chooses them, their rule is low confidence: BRT is
asked and named only when it finds the ID. BRT reads them case sensitively.
Several shipments can share one, and the adapter only reads a reply that shows
a single shipment.

Chronopost and the DPD network bring parcels from abroad under a BRTcode they
track too. BRT's history of such a parcel starts at their import depot, named
`CHR-…` or `DPD…`, often with only the shipping data the partner sent. Tracking
that BRTcode also asks the partner, with what is left of the budget:
Chronopost's own tracking service, or DPD's guest service, which answers for
the whole group with each milestone once, at its newest date and without a
place. Without its answer BRT's stands; recognition reads BRT alone. BRT's page
prints the day it expects some deliveries on ("Consegna stimata"), without hours, or the day a
delivery was asked for ("Consegna richiesta"). That day,
or without it the partner's estimate, stands until BRT delivers the parcel, misses the delivery that day, holds it for
collection or scans it on a later day; a partner that expects the same day adds its hours. DPD's
map leaves its hand-over, depot intake and transit scans unstaged, because an
origin depot can follow an import's customs. Before BRT's hand-over they are the
acceptance and transit, unless DPD staged the parcel past acceptance first; the same
hand-over or intake again days later moves the parcel on. Back at the
delivery center after a missed delivery, the parcel keeps the attempt's stage. The status map
answers a partner's scan, which has a code, by that partner's map. It leaves the transit
scans DPD had before it took the parcel in out on purpose, and has no answer for the
hand-over and intake, whose stage the scans before them decide.

BRT's COLLECTED in a shipment that starts at such an import depot is its hand-over from
the partner, which had already accepted and moved the parcel, so it is in transit, with or
without the partner's leg and whichever depot records it. Only in a shipment that starts at
one of BRT's own depots is the collection the acceptance, which is what the status map
answers for the wording. A depot named by carriers alone, as `DPD-COLISSIMO`
is after the parcels Colissimo hands the DPD network, names no place, so its scans have
no location. The app's scan-identity policy lets a row stored with that place keep its
identity when its instant and wording agree, and its stage too, or the acceptance read
now as the hand-over.

Until BRT has processed such a BRTcode it answers TIS0564 and names no partner.
On that answer, and on TIS0734, tracking asks Chronopost, then DPD, under the same code. BRT is the DPD
group's network in Italy, so a partner's answer stands for BRT's only when it
shows the parcel bound for Italy: an Italian destination or a scan placed in
Italy. Otherwise BRT's inconclusive answer stands and none of the partner's
scans become BRT's. DPD's guest answer, which names no places, seldom shows it.

While its tracker is down for maintenance, BRT redirects every page to a notice and the
lookup fails as maintenance. BRT's own site then sends a BRTcode to mybrt.it, the DPD group's
consumer portal, whose milestones the group's guest service gives too: each once, at its
newest date and without a place. A BRTcode is asked there, and its answer
stands for BRT's when DPD places the parcel in Italy. The milestones are staged as in DPD's
leg, and the hand-over is to BRT. The page dates a scan to the minute and the service to the second, so
the app's scan-identity policy lets a milestone and the page's scan less than a minute away, at the
same stage, share one row. The portal archives a parcel after thirty days. Any other
answer leaves the outage, so enabled providers answer. A BRTcode is asked the same way while
BRT's gateway answers HTTP 502, 503 or 504 for the server behind it, as it does for a while
most nights, or while BRT cannot be reached. The gateway can hold a request for fifteen seconds
before answering, so for a BRTcode each of BRT's pages gets at most eight seconds; BRT otherwise
answers in a couple. Shipment numbers and parcel IDs have no such route.

While a BRTcode no partner brought is on its way (accepted, in transit, in customs or out for delivery) and no
DPD network abroad delivers it, tracking also asks the DPD group's guest service, as
BRT's unit, and adds only its estimate, under the same rules as a partner's. The service
answers only for a parcel DPD places in Italy. Shipment numbers and parcel IDs have no such
route, and recognition reads BRT alone.

BRT also sends parcels abroad through the DPD network. For a shipment of one
parcel that started at one of BRT's depots and names no delivering depot in
Italy, the detail gives the parcel's DPD number ("Parcel number dpd"). Once the
newest scan is at a DPD depot named after a single country with a DPD network
in the catalog, such as `DPD DE …`, that network is the `delivery_carrier` and
the DPD number the `delivery_tracking_number`. A `DPD CHR …` depot is Chronopost's, which
delivers in France and tracks the parcel under the DPD number, down to the relay it waits
at: BRT's page names no parcel shop. BRT copies that network's scans,
often with their dates alone; the network dates them. Its FOR DELIVERY at such a
depot is that network's round of the day, listed up to hours before it starts, so it
is in transit until the network's own scan of the round. At a depot of a partner tracking
can't ask (`CHR-FR SUD`, `DPD-GE-SPAGNA`) it is the only word of the round and
reads as one. Before that, while BRT's newest scan is its own, the parcel is
already on DPD's network, and BRT's page can stay at its departure for days:
tracking asks DPD's guest service about the DPD number, and DPD's milestones
after BRT's newest scan come first and give the current status. The parcel was
BRT's already, so a hand-over or intake among them is in transit.

## Notes

BRT's depots in Italy keep Italian civil time, which San Marino and the
Vatican share, so their scans become instants. A scan counts as one of them
when its place has BRT's depot form and names neither DPD nor a country, and
either the page names the depot delivering the shipment in Italy, the scan
is at the depot where the shipment started, or the depot is BRT's out-of-home
one, `OOH` and its town, which serves BRT-fermopoint points and lockers: a
page for a parcel going to such a point names no delivering depot. The DPD network's depots abroad
come in the same form, and a shipment BRT hands to a partner abroad names no
delivering depot, so its other places are not known to be in Italy. A depot
named after a country, such as `DPD-ROV-AUSTRIA`, shows either that country's
clock or BRT's own; where both read the same, as for Austria, Germany or
France, its scans become instants too, and so do those at a depot in Portugal, which BRT shows on
Italy's clock: DPD Portugal gives the same scans at Lisbon's. So do a depot's two letters, as in
`CHR-FR SUD`, where it is not known to be in Italy and they are the code of a
country on Italy's clock. BRT's own depots open with their province's two
letters, so a code of a country on another clock proves nothing: `GE` is
Genoa's and Georgia's, and `DPD-GE` keeps local times. Other clocks stay local times, as do
places without a depot code and a clock that the change to or from summer time
repeats or skips. A scan BRT dates by its day alone, as it does a delivery
round, keeps that day as `local_time`, and the catalog's `dateOnlyScans` tells
consumers no copy has its clock; a date that is no calendar day remains
provider text. BRT lists a delivery round from the day before, dated by the
round's day: a scan dated by a day that has not begun on any clock its place
may keep is held back from the scans and named as a planned step
(`planned_events`) until that day, and from then on it is the newest scan, also when the page
lists it under the evening before's. BRT dates its collection and departure
scans, COLLECTED (RITIRATA) and DEPARTED (PARTITA), on the hour that ends the
depot's round, 12:00 or 18:00 for a collection, and can enter them hours
before. A scan dated more than five minutes after the lookup is held back until
it is due (`plannedScans`): it comes back then at the same instant, so its key
does not change, and a shipment with no other scan reads as listed. A collection
dated after a scan that moved the parcel is `in_transit`.
BRT delivers only in Italy, so its catalog zone is Rome's: a host starts such a day there, and a local time no place settles is dated on
it. The newest scan, when dated, gives the last update
and, for a delivery, the delivery instant. Source order determines current
status even when the newest clock is unresolved.

Arrival at a locker or BRT-fermopoint, or at the parcel shop of the partner
abroad that delivers, means ready for pickup; collection from a locker or
BRT-fermopoint means delivery. While the parcel waits there, the page's own
line on it gives the last day to collect it. A notice left after a missed delivery is a failed attempt. A shipment returned to its sender ends with a delivery scan
at the origin depot; after a return scan that delivery reads as returned, and the
return scan and the moves before it as a return under way: the parcel is no longer
coming to its recipient.
The English page's TURMOIL is the scan the Italian page names MANIFESTAZIONE
PUBBLICA, a public demonstration holding the parcel up: an exception until a
later scan moves the parcel on. BRT can file a claim (DAMAGE WARNING, TRANS. SETTLEMENT PROPOSAL)
weeks after the delivery: the parcel then stays delivered, or returned. Held-parcel records and links to a delivering partner are not part of the
history.

The partner's dated scans before BRT's first scan beyond the shipping data
join the history below BRT's other scans, with the shipping data, in time order
when every clock among them is dated. A BRT clock without an offset may be up to
14 hours ahead of UTC, so a partner scan must be older than that. While BRT has only
the shipping data, a newer partner scan gives the current status.

The page names the sender, with their province or country after a no-break space: the name is
read. It leaves the recipient's cell empty for a guest. Sender references and shipment identifiers
other than the requested identifier and that DPD number are excluded from the result.

A negative requires the portal's matching parcel-label error, in either language. BRT answers a
shipment number it has not found with its TIS0564 error, "Shipment not found or
still being processed" ("Spedizione non trovata oppure ancora in elaborazione"),
and the parcel search gives the same sentence without the code. It also answers a shipment not
processed yet and a parcel ID older than the search reaches, so these exact replies stay inconclusive
with the reason `portal_not_found`, unless a partner shows a BRTcode bound for Italy. So does TIS0734,
"Spedizione mancante o errata" (missing or wrong shipment), for a BRTcode: it is an answer and no
outage, but not the parcel-label error. Recognition takes TIS0734 as a failed ask, so BRT is asked
again soon. A shipment shown with an empty scan table is a `NoHistoryError`.
Empty replies, redirects and generic HTTP errors remain inconclusive.

BRT labels some parcels again under a BRTcode of its own, and answers the fourteen-digit code the
sender printed with the parcel-label error. The DPD group's guest service finds such a parcel by
that code and names it as the parcel's original code: tracking then reads BRT's page for the
BRTcode DPD gives, when DPD places the parcel in Italy. A reply naming another original code, as
one for another parcel of the shipment can, leaves BRT's negative. While the service can't be read,
nobody has said whether BRT labelled the code again, and the lookup fails with the service's error.
Recognition reads BRT alone, and for such a code BRT's page for that BRTcode too: DPD binds the
code to it, and BRT holds the parcel.
Another network's lookup need not know a code it printed once BRT has labelled the parcel again.

Fourteen digits can also be a shipment number after the two digits of its year: the code of BRT's
own [tracking form](https://vas.brt.it/vas/sped_numspe_par.htm?lang=en) takes the shipment number from
the third digit on. BRT's BRTcode page does not know them, so when they open with this year or the last,
tracking and recognition then ask for the shipment number, and take the page only when its link to the
shipment's parcels names that year. The shipment is not found otherwise, as a number can come back in another year.

The page a parcel's link opens depends on its number: the BRTcode page calls a shipment number and a
parcel ID invalid, so twelve digits go to the shipment page as `Nspediz` and fifteen, a label's first fifteen or an `EOB` number, as
`ChiSono`, the parameters of BRT's own form.

Links to the shipment pages (`/vas/sped_…`) and the root of vas.brt.it name
BRT; its other pages, such as pickup orders and help, name none. Any link to
mybrt.it, the consumer portal, names BRT: La Poste names its partner DPD with
that link for parcels BRT delivers, under a BRTcode.

Providers relay BRT's labels, in English or Italian, under BRT's name, and BRT's map reads them.

## Testing

Set `BRT_TRACKING_NUMBER` to an authorized shipment number, BRTcode or parcel ID and optionally
`BRT_UNKNOWN_NUMBER` to a valid-looking unknown code, then run
`npm run test:carriers:live -- carriers/brt`.
